'use strict';

const crypto = require('node:crypto');
const { isCurrency } = require('./lib/money');
const service = require('./lib/service');

const { ServiceError, MAX_IMAGE_BYTES } = service;
const MAX_JSON_BYTES = 16 * 1024;

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers
  });
  res.end(JSON.stringify(body));
}

function keyMatches(given, expected) {
  if (typeof given !== 'string' || !expected) return false;
  const digest = (value) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(digest(given), digest(expected));
}

function readConfig(env) {
  const dateOrder = env.RECEIPT_DATE_ORDER || null;
  const defaultCurrency = env.RECEIPT_DEFAULT_CURRENCY || null;
  if (!env.STRATUS_BUCKET) throw new Error('STRATUS_BUCKET is not set.');
  if (dateOrder && !['DMY', 'MDY'].includes(dateOrder)) throw new Error('RECEIPT_DATE_ORDER must be DMY, MDY or empty.');
  if (defaultCurrency && !isCurrency(defaultCurrency)) throw new Error('RECEIPT_DEFAULT_CURRENCY is not a supported code.');
  return { bucketName: env.STRATUS_BUCKET, parseOptions: { dateOrder, defaultCurrency } };
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk); // Read past the limit without keeping it, so the caller gets the answer.
  }
  if (size > limit) throw new ServiceError(413, 'too_large', `The body must be ${limit / 1024} KB or smaller.`);
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const body = await readBody(req, MAX_JSON_BYTES);
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw new ServiceError(400, 'invalid_json', 'The body must be valid JSON.');
  }
}

function createHandler({ connect, env = process.env, log = console.error }) {
  // The SDK rejects API errors with plain objects, so log the fields by name.
  // Never log the request (credentials) or the OCR text (personal data).
  const logFailure = (error) => log('receipt_ocr failed', {
    statusCode: error && error.statusCode,
    code: error && error.code,
    message: error && error.message
  });

  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const match = /^\/receipts(?:\/(\d{1,20})(?:\/(image|review))?)?\/?$/.exec(url.pathname);
      if (!match) throw new ServiceError(404, 'not_found', 'Unknown path.');
      // An unset key closes the API. It never opens it.
      if (!keyMatches(req.headers['x-access-key'], env.RECEIPTS_ACCESS_KEY)) {
        throw new ServiceError(401, 'unauthorized', 'The access key is missing or wrong.');
      }
      const [, id, action] = match;
      const allowed = !id ? ['GET', 'POST'] : action === 'review' ? ['POST'] : ['GET'];
      if (!allowed.includes(req.method)) {
        return send(res, 405, { error: { code: 'method_not_allowed', message: `Use ${allowed.join(' or ')}.` } }, { allow: allowed.join(', ') });
      }

      const config = readConfig(env);
      if (!id && req.method === 'POST') {
        const image = await readBody(req, MAX_IMAGE_BYTES);
        const { httpStatus, receipt } = await service.submitReceipt(image, await connect(req, config), config);
        return send(res, httpStatus, { receipt });
      }
      if (action === 'review') {
        const input = await readJson(req);
        return send(res, 200, await service.reviewReceipt(id, input, await connect(req, config)));
      }
      const backend = await connect(req, config);
      if (!id) return send(res, 200, await service.listReceipts(url.searchParams.get('status') || 'needs_review', backend));
      if (action === 'image') return send(res, 200, await service.getImageLink(id, backend));
      return send(res, 200, await service.getReceipt(id, backend));
    } catch (error) {
      if (error instanceof ServiceError) {
        const { cause, ...extra } = error.extra;
        if (cause) logFailure(cause);
        return send(res, error.status, { error: { code: error.code, message: error.message, ...extra } });
      }
      logFailure(error);
      if (error && error.statusCode === 429) {
        // Catalyst limits how many calls run at once, also for calls made by a function.
        return send(res, 429, { error: { code: 'busy', message: 'Too many requests at once. Retry in a few seconds.' } }, { 'retry-after': '3' });
      }
      return send(res, 500, { error: { code: 'internal', message: 'The request failed. Try again.' } });
    }
  };
}

// Loaded on first use, so the tests for the handler don't need the SDK.
module.exports = createHandler({ connect: (...args) => require('./lib/catalyst').connect(...args) });
module.exports.createHandler = createHandler;
