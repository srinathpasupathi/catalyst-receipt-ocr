'use strict';

const crypto = require('node:crypto');
const { MERCHANT_NAME, parseReceipt, isoDate } = require('./parse');
const { CURRENCY_DIGITS, isCurrency, parseTypedAmount, formatMinor } = require('./money');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const PAGE_SIZE = 50;
const IMAGE_LINK_SECONDS = 300;
const STATUSES = ['processing', 'parsed', 'needs_review', 'ocr_failed', 'reviewed'];
// Longer than an Advanced I/O function may run, so an older claim is dead.
const STALE_AFTER_MS = 120000;

class ServiceError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'ServiceError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** Goes by the first bytes. A file name or header can say anything. */
function imageType(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { extension: 'jpg', contentType: 'image/jpeg' };
  return null;
}

function present(row) {
  const known = row.totalMinor !== null && isCurrency(row.currency);
  return {
    id: row.id,
    status: row.status,
    merchant: row.merchant,
    date: row.date,
    total: known ? formatMinor(row.totalMinor, row.currency) : null,
    totalMinor: row.totalMinor,
    currency: row.currency,
    confidence: row.confidence,
    reasons: row.details.reasons || [],
    candidates: row.details.candidates || {}
  };
}

async function mustFind(id, backend) {
  const row = await backend.findById(id);
  if (!row) throw new ServiceError(404, 'not_found', 'There is no such receipt.');
  return row;
}

/**
 * One row per image, found by its SHA-256. The unique column decides who
 * creates the row. Returns the row and, if this request owns the work, `mine`.
 */
async function claimReceipt(hash, objectKey, backend, now) {
  const row = await backend.findByHash(hash);
  if (!row) {
    const owner = crypto.randomUUID();
    let insertError = null;
    try {
      await backend.insertReceipt({ hash, objectKey, status: 'processing', owner, startedAt: now, attempts: 1 });
    } catch (error) {
      insertError = error; // A duplicate, possibly of our own insert, or a real failure.
    }
    const created = await backend.findByHash(hash);
    if (!created) throw insertError || new Error('The new receipt row could not be read back.');
    return { row: created, mine: created.owner === owner };
  }
  const stale = row.status === 'processing' && now - row.startedAt > STALE_AFTER_MS;
  if (row.status !== 'ocr_failed' && !stale) return { row, mine: false };
  // Everyone who read the same number adds 1. Only one gets the next number back.
  if (await backend.countAttempt(row.id) !== row.attempts + 1) return { row: { ...row, status: 'processing' }, mine: false };
  await backend.saveValues(row.id, { status: 'processing', startedAt: now });
  return { row, mine: true };
}

/**
 * Copies a stored review into the receipt's row. A review never changes, so
 * this can run any number of times.
 */
async function applyReview(id, review, backend) {
  const { merchant, date, totalMinor, currency } = review;
  await backend.saveValues(id, { merchant, date, totalMinor, currency, status: 'reviewed' });
}

async function submitReceipt(image, backend, { parseOptions = {}, now = Date.now } = {}) {
  if (!image.length) throw new ServiceError(400, 'empty', 'Send the image as the request body.');
  const type = imageType(image);
  if (!type) throw new ServiceError(415, 'not_an_image', 'Only PNG and JPEG images are accepted.');

  const hash = crypto.createHash('sha256').update(image).digest('hex');
  const objectKey = `receipts/${hash}.${type.extension}`;
  const { row, mine } = await claimReceipt(hash, objectKey, backend, now());
  if (!mine) return { httpStatus: row.status === 'processing' ? 202 : 200, receipt: present(row) };

  let values;
  let failure = null;
  try {
    // The image is saved first, so a person can still look at it if OCR fails.
    await backend.saveImage(objectKey, image, type.contentType);
    const ocr = await backend.readText(image, `receipt.${type.extension}`);
    const parsed = parseReceipt(ocr, { ...parseOptions, now: now() });
    values = {
      status: parsed.status,
      merchant: parsed.merchant,
      date: parsed.date,
      totalMinor: parsed.totalMinor,
      currency: parsed.currency,
      confidence: ocr.confidence,
      text: ocr.text,
      details: { reasons: parsed.reasons, candidates: parsed.candidates }
    };
  } catch (error) {
    failure = error;
    values = { status: 'ocr_failed', details: { reasons: ['ocr_failed'], candidates: {} } };
  }
  await backend.saveValues(row.id, values);
  // Someone may have reviewed a failed receipt while this retry was running.
  // The person's values win. A review stored after this check is applied by its own request.
  const review = await backend.findReview(row.id);
  if (review) await applyReview(row.id, review, backend);

  const receipt = present(await mustFind(row.id, backend));
  if (failure && !review) {
    throw new ServiceError(502, 'ocr_failed', 'The image could not be read. Send it again, or fill in the values by hand.', { cause: failure, receipt });
  }
  return { httpStatus: 201, receipt };
}

async function listReceipts(status, backend) {
  if (!STATUSES.includes(status)) throw new ServiceError(400, 'invalid_status', `status must be one of ${STATUSES.join(', ')}.`);
  const rows = await backend.listByStatus(status, PAGE_SIZE + 1);
  return { receipts: rows.slice(0, PAGE_SIZE).map(present), more: rows.length > PAGE_SIZE };
}

async function getReceipt(id, backend) {
  return { receipt: present(await mustFind(id, backend)) };
}

async function getImageLink(id, backend) {
  const row = await mustFind(id, backend);
  return { url: await backend.imageLink(row.objectKey, IMAGE_LINK_SECONDS), expiresInSeconds: IMAGE_LINK_SECONDS };
}

function validateReview(input, now) {
  const problems = [];
  const body = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {};

  const merchant = typeof body.merchant === 'string' ? body.merchant.trim() : '';
  if (!MERCHANT_NAME.test(merchant)) {
    problems.push({ path: 'merchant', message: "must be 1 to 200 letters, digits, spaces or & . , ' ( ) / + : -" });
  }
  const parts = typeof body.date === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(body.date) : null;
  const date = parts && isoDate(+parts[1], +parts[2], +parts[3]);
  if (!date || date > new Date(now + 86400000).toISOString().slice(0, 10)) {
    problems.push({ path: 'date', message: 'must be a real date as YYYY-MM-DD, not in the future' });
  }
  let totalMinor = null;
  if (!isCurrency(body.currency)) {
    problems.push({ path: 'currency', message: `must be one of ${Object.keys(CURRENCY_DIGITS).join(', ')}` });
  } else {
    totalMinor = parseTypedAmount(body.total, body.currency);
    if (!totalMinor) {
      const digits = CURRENCY_DIGITS[body.currency];
      problems.push({ path: 'total', message: `must be more than 0, ${digits ? `with a dot and at most ${digits} decimals` : 'without decimals'}, and no commas` });
    }
  }
  if (problems.length) throw new ServiceError(422, 'invalid_review', 'Some values are not valid.', { problems });
  return { merchant, date, totalMinor, currency: body.currency };
}

async function reviewReceipt(id, input, backend, { now = Date.now } = {}) {
  const values = validateReview(input, now());
  const row = await mustFind(id, backend);
  if (row.status === 'processing') {
    throw new ServiceError(409, 'still_processing', 'This receipt is still being read. If that lasts more than two minutes, upload the image again.');
  }
  // The insert claims the receipt and stores the values in one step. ReceiptRef
  // is unique, so of several reviewers one gets in.
  let insertError = null;
  try {
    await backend.insertReview({ receiptId: id, ...values });
  } catch (error) {
    insertError = error; // A duplicate, possibly of our own insert, or a real failure.
  }
  const review = await backend.findReview(id);
  if (!review) throw insertError || new Error('The new review could not be read back.');
  // Also finishes a review whose request stopped before this line.
  if (row.status !== 'reviewed') await applyReview(id, review, backend);
  if (Object.entries(values).some(([name, value]) => review[name] !== value)) {
    throw new ServiceError(409, 'already_changed', 'Someone else has already handled this receipt.');
  }
  return { receipt: present(await mustFind(id, backend)) };
}

module.exports = {
  MAX_IMAGE_BYTES, PAGE_SIZE, STALE_AFTER_MS, STATUSES, ServiceError,
  imageType, submitReceipt, listReceipts, getReceipt, getImageLink, reviewReceipt
};
