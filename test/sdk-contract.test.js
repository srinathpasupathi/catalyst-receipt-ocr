'use strict';

// Runs lib/catalyst.js with the installed @zcatalyst packages and fakes only
// the network. This catches a wrong method name, argument or return shape. It
// does not prove that the live service behaves like the fake.

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../functions/receipt_ocr/lib/catalyst');
const { submitReceipt, reviewReceipt } = require('../functions/receipt_ocr/lib/service');
const { installFakeHttps, CATALYST_HEADERS } = require('./fake-https');
const { png } = require('./helpers');

const LINK = 'https://test-bucket-development.zohostratus.com/_signed/x?sig=1';
const NOW = Date.parse('2026-12-25T12:00:00Z');
const options = { now: () => NOW };
const TEXT = fs.readFileSync(path.join(__dirname, '..', 'samples', 'unclear.txt'), 'utf8');
const VALUES = { merchant: "O'Example & Co.", date: '2026-12-05', total: '12.50', currency: 'USD' };

function fakeCatalyst() {
  const state = { row: null, review: null };
  const respond = ({ method, path: url, body }) => {
    if (url.endsWith('/query')) {
      const { query } = JSON.parse(body);
      if (query.includes('FROM ReceiptReviews')) return { body: { data: state.review ? [{ ReceiptReviews: { ...state.review } }] : [] } };
      if (query.startsWith('UPDATE')) {
        assert.match(query, /^UPDATE Receipts SET AttemptCount = AttemptCount \+ 1 WHERE ROWID = \d+$/);
        state.row.AttemptCount = String(Number(state.row.AttemptCount) + 1);
      }
      return { body: { data: state.row ? [{ Receipts: { ...state.row } }] : [] } };
    }
    if (url.endsWith('/table/ReceiptReviews/row') && method === 'POST') {
      if (state.review) return { status: 409, body: { data: { error_code: 'DUPLICATE_VALUE', message: 'duplicate' } } };
      const row = JSON.parse(body)[0];
      state.review = { ...row, TotalMinor: String(row.TotalMinor), ROWID: '22345678901234567' };
      return { body: { data: [state.review] } };
    }
    if (url.endsWith('/table/Receipts/row') && method === 'POST') {
      if (state.row) return { status: 409, body: { data: { error_code: 'DUPLICATE_VALUE', message: 'duplicate' } } };
      state.row = { ...JSON.parse(body)[0], ROWID: '12345678901234567' };
      return { body: { data: [state.row] } };
    }
    if (url.endsWith('/table/Receipts/row') && method === 'PATCH') {
      const changes = JSON.parse(body)[0];
      // Live, integer columns come back as strings.
      if ('TotalMinor' in changes) changes.TotalMinor = String(changes.TotalMinor);
      Object.assign(state.row, changes);
      return { body: { data: [state.row] } };
    }
    if (url.endsWith('/ml/ocr')) return { body: { data: { confidence: 95, text: `${TEXT}\u{1F600}` } } };
    if (url.endsWith('/bucket/signature')) return { body: { data: { signature: 'sig=abc', expiry_time: Date.now() + 60000 } } };
    if (method === 'PUT') return { body: Buffer.alloc(0) };
    if (url.endsWith('/bucket/object/signed-url')) return { body: { data: { signature: LINK } } };
    throw new Error(`Unexpected call: ${method} ${url}`);
  };
  return { state, respond };
}

async function withFake(respond, run) {
  const fake = installFakeHttps(respond);
  try {
    return await run(await connect({ headers: CATALYST_HEADERS }, { bucketName: 'test-bucket' }), fake.calls);
  } finally {
    fake.restore();
  }
}

/** Handles the call, but loses the first answer that matches. */
function dropFirst(respond, matches) {
  let dropped = false;
  return (call) => {
    const reply = respond(call);
    if (dropped || !matches(call)) return reply;
    dropped = true;
    return { drop: true };
  };
}

test('upload and review work through the real SDK', async () => {
  const { state, respond } = fakeCatalyst();
  await withFake(respond, async (backend, calls) => {
    const { httpStatus, receipt } = await submitReceipt(png(), backend, options);
    assert.equal(httpStatus, 201);
    assert.equal(receipt.status, 'needs_review');
    assert.equal(receipt.confidence, 95);
    assert.equal(receipt.id, '12345678901234567');
    assert.ok(!('PurchaseDate' in state.row), 'an unclear value is left out');
    assert.ok(state.row.OcrText.endsWith('\u{1F600}'));

    const ocr = calls.find((c) => c.path.endsWith('/ml/ocr'));
    assert.match(ocr.headers['content-type'], /^multipart\/form-data/);
    assert.match(ocr.body.toString('latin1'), /name="image"; filename="receipt\.png"/);
    assert.ok(ocr.body.includes(png()), 'the image bytes are sent unchanged');
    assert.equal(calls.find((c) => c.method === 'PUT').headers['content-type'], 'image/png');

    const reviewed = await reviewReceipt(receipt.id, VALUES, backend, options);
    assert.equal(reviewed.receipt.merchant, VALUES.merchant);
    assert.equal(reviewed.receipt.totalMinor, 1250);
    assert.equal(state.row.ReceiptStatus, 'reviewed');
    assert.equal(state.review.ReceiptRef, receipt.id);
    assert.equal(await backend.imageLink('receipts/a.png', 300), LINK);
  });
});

test('writes that the SDK sends twice are recognised as our own', async () => {
  const { respond } = fakeCatalyst();
  const insert = (call) => call.method === 'POST' && call.path.endsWith('/row');
  const id = await withFake(dropFirst(respond, insert), async (backend, calls) => {
    const { httpStatus, receipt } = await submitReceipt(png(), backend, options);
    assert.equal(calls.filter(insert).length, 2);
    assert.equal(httpStatus, 201);
    return receipt.id;
  });
  await withFake(dropFirst(respond, insert), async (backend, calls) => {
    assert.equal((await reviewReceipt(id, VALUES, backend, options)).receipt.status, 'reviewed');
    assert.equal(calls.filter(insert).length, 2);
  });
});

test('a retry after a failed OCR call works through the real SDK', async () => {
  const { state, respond } = fakeCatalyst();
  let broken = true;
  await withFake((call) => (broken && call.path.endsWith('/ml/ocr') ? { status: 500, body: { data: { error_code: 'X', message: 'x' } } } : respond(call)), async (backend) => {
    await assert.rejects(submitReceipt(png(), backend, options), { status: 502 });
    assert.equal(state.row.ReceiptStatus, 'ocr_failed');
    broken = false;
    assert.equal((await submitReceipt(png(), backend, options)).httpStatus, 201);
    assert.equal(state.row.AttemptCount, '2');
  });
});

test('unsafe values never reach ZCQL', async () => {
  await withFake(() => { throw new Error('no call expected'); }, async (backend) => {
    const refused = /Refusing/;
    await assert.rejects(backend.findByHash("a' OR '1'='1"), refused);
    await assert.rejects(backend.findById('1 OR 1=1'), refused);
    await assert.rejects(backend.listByStatus("x'", 5), refused);
    await assert.rejects(backend.countAttempt('1 OR 1=1'), refused);
    await assert.rejects(backend.findReview("1' OR '1'='1"), refused);
  });
});

test('an OCR answer without text is an error, and text confidence becomes a number', async () => {
  await withFake(() => ({ body: { data: {} } }), async (backend) => assert.rejects(backend.readText(png(), 'a.png'), /no text field/));
  await withFake(() => ({ body: { data: { text: 'x', confidence: '87.5' } } }), async (backend) =>
    assert.deepEqual(await backend.readText(png(), 'a.png'), { text: 'x', confidence: 87.5 }));
  await withFake(() => ({ body: { data: { text: 'x' } } }), async (backend) =>
    assert.deepEqual(await backend.readText(png(), 'a.png'), { text: 'x', confidence: null }));
});

test('the 1.x packages are installed, not the 0.0.x ones', () => {
  const pins = require('../functions/receipt_ocr/package.json').dependencies;
  for (const [name, version] of Object.entries(pins)) {
    assert.equal(require(`../node_modules/${name}/package.json`).version, version, name);
    assert.equal(require('../package.json').devDependencies[name], version, name);
  }
});
