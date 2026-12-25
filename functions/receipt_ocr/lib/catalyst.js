'use strict';

// The only file that talks to Catalyst.

const { Readable } = require('node:stream');
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { Stratus } = require('@zcatalyst/stratus');
const { Zia } = require('@zcatalyst/zia');

const TABLE = 'Receipts';
const REVIEWS = 'ReceiptReviews';
const FIELDS = 'ROWID, ImageHash, ObjectKey, ReceiptStatus, OwnerToken, StartedAtMs, MerchantName, ' +
  'PurchaseDate, TotalMinor, CurrencyCode, OcrConfidence, ReviewDetails, AttemptCount';
const TEXT_LIMIT = 10000; // Text columns hold up to 10,000 characters.

const COLUMNS = {
  id: 'ROWID', hash: 'ImageHash', objectKey: 'ObjectKey', status: 'ReceiptStatus', owner: 'OwnerToken',
  startedAt: 'StartedAtMs', merchant: 'MerchantName', date: 'PurchaseDate', totalMinor: 'TotalMinor',
  currency: 'CurrencyCode', confidence: 'OcrConfidence', text: 'OcrText', details: 'ReviewDetails',
  attempts: 'AttemptCount', receiptId: 'ReceiptRef'
};

// Values are placed inside the ZCQL text, so each one has to match its pattern.
// None of these patterns allows a quote.
const ZCQL_PATTERNS = {
  id: /^\d{1,20}$/,
  receiptId: /^\d{1,20}$/,
  hash: /^[0-9a-f]{64}$/,
  status: /^[a-z_]{1,20}$/
};

function equals(name, value) {
  const text = String(value);
  if (!ZCQL_PATTERNS[name] || !ZCQL_PATTERNS[name].test(text)) throw new Error(`Refusing to put this ${name} into a query.`);
  return `${COLUMNS[name]} = ${name === 'id' ? text : `'${text}'`}`;
}

function toRow(values) {
  const row = {};
  for (const [name, value] of Object.entries(values)) {
    if (value === null || value === undefined) continue; // Leave an empty value out instead of writing null.
    let stored = name === 'details' ? JSON.stringify(value) : value;
    if (name === 'text') stored = stored.slice(0, TEXT_LIMIT);
    row[COLUMNS[name]] = typeof stored === 'string' ? stored.toWellFormed() : stored; // The cut can split an emoji.
  }
  return row;
}

const orNull = (value) => (value === undefined || value === null || value === '' ? null : value);
// Integer columns come back as strings.
const numberOrNull = (value) => (orNull(value) === null ? null : Number(value));

function parseDetails(value) {
  try {
    return JSON.parse(value) || {};
  } catch {
    return {};
  }
}

function fromRow(result) {
  const row = result[TABLE];
  return {
    id: String(row.ROWID),
    hash: row.ImageHash,
    objectKey: row.ObjectKey,
    status: row.ReceiptStatus,
    owner: row.OwnerToken,
    startedAt: Number(row.StartedAtMs),
    attempts: Number(row.AttemptCount),
    merchant: orNull(row.MerchantName),
    date: orNull(row.PurchaseDate),
    totalMinor: numberOrNull(row.TotalMinor),
    currency: orNull(row.CurrencyCode),
    confidence: numberOrNull(row.OcrConfidence),
    details: parseDetails(row.ReviewDetails)
  };
}

async function connect(req, { bucketName }) {
  // Admin scope: people use this example with a shared access key, not as
  // signed-in Catalyst users, and Stratus only creates signed links in admin
  // scope. Nothing here runs until index.js has checked the key.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);
  const table = datastore.table(TABLE);
  const reviews = datastore.table(REVIEWS);
  const bucket = new Stratus(app).bucket(bucketName);
  const zia = new Zia(app);

  const select = async (rest) => (await datastore.executeZCQLQuery(`SELECT ${FIELDS} FROM ${TABLE} ${rest}`)).map(fromRow);

  return {
    async findByHash(hash) {
      return (await select(`WHERE ${equals('hash', hash)} LIMIT 1`))[0] || null;
    },
    async findById(id) {
      return (await select(`WHERE ${equals('id', id)} LIMIT 1`))[0] || null;
    },
    async listByStatus(status, limit) {
      return select(`WHERE ${equals('status', status)} ORDER BY CREATEDTIME DESC LIMIT ${Number(limit)}`);
    },
    async insertReceipt(receipt) {
      await table.insertRow(toRow(receipt));
    },
    async saveValues(id, values) {
      await table.updateRow({ ROWID: id, ...toRow(values) });
    },
    /**
     * Adds 1 and returns the new number, which decides which retry goes on.
     * Keep ImageHash unique, the counter depends on it.
     */
    async countAttempt(id) {
      const rows = await datastore.executeZCQLQuery(`UPDATE ${TABLE} SET AttemptCount = AttemptCount + 1 WHERE ${equals('id', id)}`);
      return rows.length ? Number(rows[0][TABLE].AttemptCount) : null;
    },
    async insertReview(review) {
      await reviews.insertRow(toRow(review));
    },
    async findReview(receiptId) {
      const rows = await datastore.executeZCQLQuery(
        `SELECT MerchantName, PurchaseDate, TotalMinor, CurrencyCode FROM ${REVIEWS} WHERE ${equals('receiptId', receiptId)} LIMIT 1`
      );
      if (!rows.length) return null;
      const row = rows[0][REVIEWS];
      return { merchant: row.MerchantName, date: row.PurchaseDate, totalMinor: Number(row.TotalMinor), currency: row.CurrencyCode };
    },
    async saveImage(key, image, contentType) {
      // Same image, same key, so overwriting is harmless. 'true' is a string
      // because the SDK sends it as a header.
      await bucket.putObject(key, image, { contentType, overwrite: 'true' });
    },
    async readText(image, fileName) {
      // The SDK builds a multipart upload from any readable stream and takes the
      // file name from its path, so there is no need for a temporary file.
      const stream = Object.assign(Readable.from([image]), { path: fileName });
      const result = await zia.extractOpticalCharacters(stream);
      if (!result || typeof result.text !== 'string') throw new Error('Zia OCR returned no text field.');
      const confidence = Number.parseFloat(result.confidence);
      return { text: result.text, confidence: Number.isFinite(confidence) ? confidence : null };
    },
    async imageLink(key, seconds) {
      const result = await bucket.generatePreSignedUrl(key, 'GET', { expiryIn: String(seconds) });
      if (!result || typeof result.signature !== 'string') throw new Error('Stratus did not return a signed link.');
      return result.signature;
    }
  };
}

module.exports = { connect };
