'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { submitReceipt, listReceipts, getImageLink, reviewReceipt, STALE_AFTER_MS } = require('../functions/receipt_ocr/lib/service');
const { png, fakeBackend } = require('./helpers');

const NOW = Date.parse('2026-12-25T12:00:00Z');
const options = { now: () => NOW };
const UNCLEAR = { text: 'PAPER LANTERN BOOKS\n05/12/2026\nTOTAL $12.50', confidence: 95 };
const VALUES = { merchant: "O'Example & Co.", date: '2026-12-05', total: '12.50', currency: 'USD' };
const onlyRow = (backend) => [...backend.rows.values()][0];

async function unclearReceipt() {
  const backend = fakeBackend({ readText: async () => UNCLEAR });
  const { receipt } = await submitReceipt(png(), backend, options);
  return { backend, id: receipt.id };
}

test('a clear receipt is stored and needs no review', async () => {
  const backend = fakeBackend();
  const { httpStatus, receipt } = await submitReceipt(png(), backend, options);
  assert.equal(httpStatus, 201);
  assert.equal(receipt.status, 'parsed');
  assert.equal(receipt.total, '10.45');
  assert.equal(backend.images.size, 1);
  assert.match(onlyRow(backend).text, /BLUE HERON/);
});

test('an unclear receipt waits for a person, with empty values', async () => {
  const { backend, id } = await unclearReceipt();
  const { receipts, more } = await listReceipts('needs_review', backend);
  assert.equal(more, false);
  assert.equal(receipts[0].id, id);
  assert.equal(receipts[0].date, null);
  assert.equal(receipts[0].total, null);
  assert.deepEqual(receipts[0].reasons, ['date_ambiguous', 'currency_ambiguous']);
});

test('the same image twice is read once', async () => {
  const backend = fakeBackend();
  await submitReceipt(png(), backend, options);
  const again = await submitReceipt(png(), backend, options);
  assert.equal(again.httpStatus, 200);
  assert.equal(backend.calls.readText, 1);
  assert.equal(backend.rows.size, 1);
});

test('two uploads of one image at the same time: one works, the other gets 202', async () => {
  const backend = fakeBackend();
  const results = await Promise.all([submitReceipt(png(), backend, options), submitReceipt(png(), backend, options)]);
  assert.equal(backend.calls.insert, 2);
  assert.equal(backend.calls.readText, 1);
  assert.deepEqual(results.map((r) => r.httpStatus).sort(), [201, 202]);
});

test('an insert that reports a duplicate of our own row is still ours', async () => {
  const backend = fakeBackend();
  const insert = backend.insertReceipt;
  backend.insertReceipt = async (receipt) => { await insert(receipt); await insert(receipt); };
  assert.equal((await submitReceipt(png(), backend, options)).httpStatus, 201);
});

test('a review that reports a duplicate of our own row is still ours', async () => {
  const { backend, id } = await unclearReceipt();
  const insert = backend.insertReview;
  backend.insertReview = async (review) => { await insert(review); await insert(review); };
  assert.equal((await reviewReceipt(id, VALUES, backend, options)).receipt.status, 'reviewed');
});

test('an insert that really failed is reported', async () => {
  const backend = fakeBackend({ insertReceipt: async () => { throw { statusCode: 403, code: 'NO_ACCESS' }; } });
  await assert.rejects(submitReceipt(png(), backend, options), { statusCode: 403 });
  assert.equal(backend.calls.readText, 0);
});

test('a failed OCR call keeps the image, and sending it again retries', async () => {
  const backend = fakeBackend();
  const readText = backend.readText;
  backend.readText = async () => { throw new Error('OCR is down'); };
  await assert.rejects(submitReceipt(png(), backend, options), (error) => {
    assert.equal(error.status, 502);
    assert.equal(error.extra.receipt.status, 'ocr_failed');
    return true;
  });
  assert.equal(backend.images.size, 1);
  backend.readText = readText;
  const retry = await submitReceipt(png(), backend, options);
  assert.equal(retry.httpStatus, 201);
  assert.equal(retry.receipt.status, 'parsed');
  assert.deepEqual(retry.receipt.reasons, []);
  assert.equal(backend.rows.size, 1);
});

test('20 retries of a failed receipt at the same time: only one reads it', async () => {
  const backend = fakeBackend();
  const readText = backend.readText;
  backend.readText = async () => { throw new Error('OCR is down'); };
  await submitReceipt(png(), backend, options).catch(() => {});
  backend.readText = readText;
  const results = await Promise.all(Array.from({ length: 20 }, () => submitReceipt(png(), backend, options)));
  assert.equal(backend.calls.readText, 1);
  assert.equal(results.filter((r) => r.httpStatus === 201).length, 1);
  assert.equal(results.filter((r) => r.httpStatus === 202).length, 19);
});

test('a retry that is still running does not overwrite a review', async () => {
  const backend = fakeBackend({ readText: async () => { throw new Error('OCR is down'); } });
  await submitReceipt(png(), backend, options).catch(() => {});
  const { id } = onlyRow(backend);
  // The reviewer read the row before the retry changed it.
  const before = structuredClone(onlyRow(backend));
  const findById = backend.findById;
  for (const answer of [async () => UNCLEAR, async () => { throw new Error('still down'); }]) {
    backend.reviews.clear();
    Object.assign(onlyRow(backend), { status: 'ocr_failed' });
    backend.readText = async () => {
      let first = true;
      backend.findById = async (key) => { if (!first) return findById(key); first = false; return before; };
      await reviewReceipt(id, VALUES, backend, options);
      return answer();
    };
    const { receipt } = await submitReceipt(png(), backend, options);
    assert.equal(receipt.status, 'reviewed');
    assert.equal(receipt.merchant, VALUES.merchant);
    assert.equal(receipt.totalMinor, 1250);
  }
});

test('a receipt stuck in processing is taken over, but only once it is old', async () => {
  const backend = fakeBackend({ saveValues: async () => { throw new Error('function was stopped'); } });
  await assert.rejects(submitReceipt(png(), backend, options));
  backend.saveValues = fakeBackend().saveValues;
  assert.equal(onlyRow(backend).status, 'processing');
  assert.equal((await submitReceipt(png(), backend, options)).httpStatus, 202);
  backend.saveValues = async (id, values) => { Object.assign(backend.rows.get(id), values); };
  const later = { now: () => NOW + STALE_AFTER_MS + 1 };
  assert.equal((await submitReceipt(png(), backend, later)).httpStatus, 201);
});

test('a review stores the values a person entered', async () => {
  const { backend, id } = await unclearReceipt();
  const { receipt } = await reviewReceipt(id, VALUES, backend, options);
  assert.equal(receipt.status, 'reviewed');
  assert.equal(receipt.merchant, VALUES.merchant);
  assert.equal(receipt.totalMinor, 1250);
  assert.deepEqual(receipt.reasons, ['date_ambiguous', 'currency_ambiguous']);
});

test('of 20 reviewers at the same time, exactly one gets through', async () => {
  const { backend, id } = await unclearReceipt();
  const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => reviewReceipt(id, { ...VALUES, total: `${i + 1}.00` }, backend, options)));
  const winners = results.flatMap((r, i) => (r.status === 'fulfilled' ? [i] : []));
  assert.equal(winners.length, 1);
  assert.ok(results.every((r) => r.status === 'fulfilled' || r.reason.status === 409));
  assert.equal(onlyRow(backend).totalMinor, (winners[0] + 1) * 100);
  await assert.rejects(reviewReceipt(id, { ...VALUES, total: '77.00' }, backend, options), { status: 409 });
  assert.equal(onlyRow(backend).totalMinor, (winners[0] + 1) * 100);
});

test('a review that stopped halfway is finished by the next attempt', async () => {
  const { backend, id } = await unclearReceipt();
  const save = backend.saveValues;
  backend.saveValues = async () => { throw new Error('function was stopped'); };
  await assert.rejects(reviewReceipt(id, VALUES, backend, options), /stopped/);
  assert.equal(onlyRow(backend).status, 'needs_review');
  backend.saveValues = save;
  await assert.rejects(reviewReceipt(id, { ...VALUES, total: '99.00' }, backend, options), { status: 409 });
  assert.equal(onlyRow(backend).totalMinor, 1250);
  assert.equal((await reviewReceipt(id, VALUES, backend, options)).receipt.status, 'reviewed');
});

test('a receipt that is still being read cannot be reviewed', async () => {
  const { backend, id } = await unclearReceipt();
  backend.rows.get(id).status = 'processing';
  await assert.rejects(reviewReceipt(id, VALUES, backend, options), { status: 409, code: 'still_processing' });
});

test('review values are checked', async () => {
  const { backend, id } = await unclearReceipt();
  const cases = {
    merchant: ['', '   ', 'x'.repeat(201), 'back\\slash', 'semi;colon', 'line\nbreak', 'smile \u{1F600}', 7],
    date: ['', '05/12/2026', '2026-02-30', '2027-06-01', null],
    total: ['', '0', '-5', '12.505', '1,250.00', 12.5, '1e3'],
    currency: ['', 'usd', 'XXX', 'constructor']
  };
  for (const [field, values] of Object.entries(cases)) {
    for (const value of values) {
      await assert.rejects(reviewReceipt(id, { ...VALUES, [field]: value }, backend, options), (error) => {
        assert.equal(error.status, 422);
        assert.deepEqual(error.extra.problems.map((p) => p.path), [field], `${field}: ${value}`);
        return true;
      });
    }
  }
  for (const input of [null, [], 'x']) await assert.rejects(reviewReceipt(id, input, backend, options), { status: 422 });
  assert.equal(onlyRow(backend).status, 'needs_review');
  await reviewReceipt(id, { ...VALUES, currency: 'JPY', total: '1250' }, backend, options);
  assert.equal(onlyRow(backend).totalMinor, 1250);
});

test('only PNG and JPEG files are accepted, going by their content', async () => {
  const backend = fakeBackend();
  for (const body of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '%PDF-1.7', 'GIF89a', '\x89PN']) {
    await assert.rejects(submitReceipt(Buffer.from(body, 'latin1'), backend, options), { status: 415 });
  }
  await assert.rejects(submitReceipt(Buffer.alloc(0), backend, options), { status: 400 });
  assert.equal(backend.rows.size, 0);
  await submitReceipt(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), backend, options);
  assert.match([...backend.images.keys()][0], /\.jpg$/);
});

test('the list says when there are more than 50', async () => {
  const backend = fakeBackend();
  for (let i = 0; i < 51; i += 1) await submitReceipt(png(String(i)), backend, options);
  const { receipts, more } = await listReceipts('parsed', backend);
  assert.equal(receipts.length, 50);
  assert.equal(more, true);
  await assert.rejects(listReceipts("x' OR '1'='1", backend), { status: 400 });
});

test('image links are short-lived, and unknown receipts are 404', async () => {
  const { backend, id } = await unclearReceipt();
  assert.match((await getImageLink(id, backend)).url, /ttl=300$/);
  await assert.rejects(getImageLink('1', backend), { status: 404 });
});
