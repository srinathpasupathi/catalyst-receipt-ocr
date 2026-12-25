'use strict';

const http = require('node:http');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
/** A different image each time: extra bytes after the end of a PNG are ignored. */
const png = (label = '') => Buffer.concat([PNG, Buffer.from(label)]);

const EMPTY = { merchant: null, date: null, totalMinor: null, currency: null, confidence: null, details: {} };

/** In-memory stand-in for lib/catalyst.js, with its two unique columns. */
function fakeBackend(overrides = {}) {
  const rows = new Map();
  const images = new Map();
  const reviews = new Map();
  const calls = { readText: 0, insert: 0 };
  const copy = (row) => (row ? structuredClone(row) : null);
  return {
    rows, images, reviews, calls,
    async findByHash(hash) { return copy([...rows.values()].find((row) => row.hash === hash)); },
    async findById(id) { return copy(rows.get(id)); },
    async listByStatus(status, limit) { return [...rows.values()].filter((row) => row.status === status).reverse().slice(0, limit).map(copy); },
    async insertReceipt(receipt) {
      calls.insert += 1;
      if ([...rows.values()].some((row) => row.hash === receipt.hash)) throw { statusCode: 409, code: 'DUPLICATE_VALUE', message: 'duplicate' };
      const id = String(1000 + rows.size);
      rows.set(id, { ...EMPTY, ...receipt, id });
    },
    async saveValues(id, values) { Object.assign(rows.get(id), values); },
    async countAttempt(id) { return (rows.get(id).attempts += 1); },
    async insertReview({ receiptId, ...values }) {
      if (reviews.has(receiptId)) throw { statusCode: 409, code: 'DUPLICATE_VALUE', message: 'duplicate' };
      reviews.set(receiptId, values);
    },
    async findReview(id) { return copy(reviews.get(id)); },
    async saveImage(key, image) { images.set(key, image); },
    async readText() {
      calls.readText += 1;
      return { text: require('node:fs').readFileSync(`${__dirname}/../samples/clear.txt`, 'utf8'), confidence: 95 };
    },
    async imageLink(key, seconds) { return `https://files.example.test/${key}?ttl=${seconds}`; },
    ...overrides
  };
}

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

module.exports = { png, fakeBackend, withServer };
