'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler } = require('../functions/receipt_ocr/index');
const { png, fakeBackend, withServer } = require('./helpers');

const KEY = 'test-only-key';
const ENV = { RECEIPTS_ACCESS_KEY: KEY, STRATUS_BUCKET: 'test-bucket' };
const image = (body = png()) => ({ method: 'POST', body, headers: { 'content-type': 'image/png' } });

function run(callback, { env = ENV, backend = fakeBackend(), connect = async () => backend, logs = [] } = {}) {
  return withServer(createHandler({ connect, env, log: (...args) => logs.push(args) }), (base) =>
    callback((path, init = {}) => fetch(base + path, { ...init, headers: { 'x-access-key': KEY, ...init.headers } }), backend));
}

test('upload, list, open, get the image link, review', () => run(async (request) => {
  const created = await request('/receipts', image());
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const { receipt } = await created.json();
  assert.equal((await (await request('/receipts?status=parsed')).json()).receipts.length, 1);
  assert.equal((await (await request('/receipts')).json()).receipts.length, 0);
  assert.equal((await (await request(`/receipts/${receipt.id}`)).json()).receipt.merchant, 'BLUE HERON CAFE');
  assert.match((await (await request(`/receipts/${receipt.id}/image`)).json()).url, /^https:/);
  const review = { method: 'POST', body: JSON.stringify({ merchant: 'Blue Heron', date: '2026-12-14', total: '10.45', currency: 'EUR' }) };
  assert.equal((await request(`/receipts/${receipt.id}/review`, review)).status, 200);
  assert.equal((await request(`/receipts/${receipt.id}/review`, review)).status, 200, 'the same values again');
  const other = { ...review, body: review.body.replace('10.45', '99.00') };
  assert.equal((await request(`/receipts/${receipt.id}/review`, other)).status, 409);
}));

test('a missing, wrong or unset key is 401 and never reaches Catalyst', async () => {
  let connected = 0;
  const connect = async () => { connected += 1; return fakeBackend(); };
  await run(async (request) => {
    for (const key of ['', 'wrong']) assert.equal((await request('/receipts', { headers: { 'x-access-key': key } })).status, 401);
    assert.equal((await request('/receipts', { ...image(), headers: { 'x-access-key': 'wrong' } })).status, 401);
  }, { connect });
  await run(async (request) => {
    for (const key of ['', 'undefined']) assert.equal((await request('/receipts', { headers: { 'x-access-key': key } })).status, 401);
  }, { connect, env: { STRATUS_BUCKET: 'test-bucket' } });
  assert.equal(connected, 0);
});

test('bad requests get a 4xx answer', () => run(async (request) => {
  assert.equal((await request('/receipts', image('not an image'))).status, 415);
  assert.equal((await request('/receipts', image(Buffer.concat([png(), Buffer.alloc(5 * 1024 * 1024)])))).status, 413);
  assert.equal((await request('/receipts?status=nope')).status, 400);
  assert.equal((await request('/receipts/abc')).status, 404);
  assert.equal((await request('/receipts/1')).status, 404);
  assert.equal((await request('/other')).status, 404);
  assert.equal((await request('/receipts/1/review', { method: 'POST', body: '{' })).status, 400);
  assert.equal((await request('/receipts/1/review', { method: 'POST', body: '{}' })).status, 422);
  const wrongMethod = await request('/receipts/1', { method: 'DELETE' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'GET');
}));

test('a failed OCR call is 502 with the stored receipt, and the log has no receipt text', async () => {
  const logs = [];
  await run(async (request) => {
    const response = await request('/receipts', image());
    assert.equal(response.status, 502);
    const { error } = await response.json();
    assert.equal(error.receipt.status, 'ocr_failed');
    assert.ok(!JSON.stringify(error).includes('internal detail'));
  }, { logs, backend: fakeBackend({ readText: async () => { throw { statusCode: 500, code: 'X', message: 'internal detail' }; } }) });
  assert.equal(logs[0][1].message, 'internal detail');
});

test('a Catalyst concurrency limit is a 429 that says when to retry', () => run(async (request) => {
  const response = await request('/receipts');
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '3');
}, { connect: async () => { throw { statusCode: 429, code: 'TOO_MANY_REQUESTS', message: 'Concurrency limit reached' }; } }));

test('wrong settings are refused', async () => {
  for (const extra of [{ RECEIPT_DATE_ORDER: 'YDM' }, { RECEIPT_DEFAULT_CURRENCY: 'usd' }, { STRATUS_BUCKET: '' }]) {
    await run(async (request) => assert.equal((await request('/receipts')).status, 500), { env: { ...ENV, ...extra } });
  }
});
