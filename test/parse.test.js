'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseReceipt } = require('../functions/receipt_ocr/lib/parse');

const NOW = Date.parse('2026-12-25T12:00:00Z');
const sample = (name) => fs.readFileSync(path.join(__dirname, '..', 'samples', `${name}.txt`), 'utf8');
const read = (text, options = {}, confidence = 95) => parseReceipt({ text, confidence }, { now: NOW, ...options });

/** A complete receipt with one part replaced, so only that part can cause a reason. */
function receipt({ merchant = 'BLUE HERON CAFE', date = 'Date: 2026-12-14', total = 'TOTAL EUR 10.45' } = {}) {
  return [merchant, date, 'Coffee 10.45', total].join('\n');
}

function table(cases, check) {
  for (const [input, ...expected] of cases) check(input, expected, `case: ${JSON.stringify(input)}`);
}

test('reads the clear sample without a doubt', () => {
  assert.deepEqual(read(sample('clear')), {
    status: 'parsed', merchant: 'BLUE HERON CAFE', date: '2026-12-14', totalMinor: 1045, currency: 'EUR', reasons: [],
    candidates: { dates: ['2026-12-14'], totals: ['10.45'], currencies: ['EUR'] }
  });
});

test('leaves the unclear sample empty where it is unclear, with candidates', () => {
  const result = read(sample('unclear'));
  assert.equal(result.status, 'needs_review');
  assert.equal(result.merchant, 'PAPER LANTERN BOOKS');
  assert.equal(result.date, null);
  assert.equal(result.totalMinor, null);
  assert.deepEqual(result.reasons, ['date_ambiguous', 'currency_ambiguous']);
  assert.deepEqual(result.candidates, { dates: ['2026-12-05', '2026-05-12'], totals: ['12.50'], currencies: ['$'] });
});

test('settings for date order and currency resolve the unclear sample', () => {
  const result = read(sample('unclear'), { dateOrder: 'DMY', defaultCurrency: 'USD' });
  assert.equal(result.status, 'parsed');
  assert.equal(result.date, '2026-12-05');
  assert.equal(result.totalMinor, 1250);
  assert.equal(read(sample('unclear'), { dateOrder: 'MDY' }).date, '2026-05-12');
});

test('reads dates that have one meaning', () => {
  table([
    ['2026-12-14', '2026-12-14'], ['14/12/2026', '2026-12-14'], ['12/14/2026', '2026-12-14'], ['14.12.26', '2026-12-14'],
    ['14 Dec 2026', '2026-12-14'], ['14th December 2026', '2026-12-14'], ['14DEC2026', '2026-12-14'], ['14-Dec-26', '2026-12-14'],
    ['December 14, 2026', '2026-12-14'], ['Date: 14/12/2026 09:41', '2026-12-14'], ['12/12/2026', '2026-12-12'], ['26-12-01', '2026-12-01']
  ], (date, [iso], label) => {
    const result = read(receipt({ date }));
    assert.equal(result.date, iso, label);
    assert.deepEqual(result.reasons, [], label);
  });
});

test('does not guess a date', () => {
  table([
    ['05/12/2026', 'date_ambiguous'], ['No date here', 'date_missing'], ['31/02/2026', 'date_missing'],
    ['14/12/2030', 'date_implausible'], ['14/12/2011', 'date_implausible'], ['2026-12-14 2026-12-13', 'date_conflict'],
    ['Expires 2026-12-14', 'date_missing'], ['5 markers 12', 'date_missing']
  ], (date, [reason], label) => {
    const result = read(receipt({ date }));
    assert.equal(result.date, null, label);
    assert.deepEqual(result.reasons, [reason], label);
  });
});

test('a labelled date wins over other dates', () => {
  assert.equal(read(receipt({ date: 'Member since 2024-01-01\nDate 2026-12-14' })).date, '2026-12-14');
});

test('reads totals in several formats', () => {
  table([
    ['TOTAL EUR 1,234.50', 123450], ['TOTAL EUR 1.234,50', 123450], ['Total: €10,45', 1045], ['GRAND TOTAL 10.45 EUR', 1045],
    ['TOTAL INR 1,23,456.00', 12345600], ['TOTAL JPY 1,200', 1200], ['TOTAL KWD 1.500', 1500], ['TOTAL (EUR) 10.45', 1045],
    ['TOTAL\nEUR 10.45', 1045], ['TOTAL 3 EUR 10.45', 1045], ['AMOUNT DUE £10.45', 1045], ['TOTAL EUR 9.00\nGRAND TOTAL EUR 10.45', 1045],
    ['SUBTOTAL 9.50\nVAT 0.95\nTOTAL EUR 10.45', 1045], ['TOTAL EUR 10.45\nTOTAL SAVINGS 3.00', 1045]
  ], (total, [minor], label) => {
    const result = read(receipt({ total }));
    assert.equal(result.totalMinor, minor, label);
    assert.deepEqual(result.reasons, [], label);
  });
});

test('does not guess a total', () => {
  table([
    ['CARD EUR 10.45', 'total_missing'], ['SUBTOTAL EUR 9.50', 'total_missing'], ['TOTAL ITEMS 3\nCARD EUR 5.00', 'total_missing'],
    ['TOTAL EUR 1,234', 'total_ambiguous'], ['TOTAL 1 234,50 EUR', 'total_ambiguous'], ['TOTAL EUR 10.45 9.50', 'total_ambiguous'],
    ['TOTAL EUR 10.45\nBALANCE DUE 0.00', 'total_conflict'], ['TOTAL EUR -10.45', 'total_negative'], ['TOTAL EUR (10.45)', 'total_negative'],
    ['TOTAL EUR 0.00', 'total_zero']
  ], (total, [reason], label) => {
    const result = read(receipt({ total }));
    assert.equal(result.totalMinor, null, label);
    assert.deepEqual(result.reasons, [reason], label);
  });
});

test('a column of labels followed by a column of amounts is not matched up', () => {
  const result = read(receipt({ total: 'SUBTOTAL\nTAX\nTOTAL\n€9.50\n€0.95\n€10.45' }));
  assert.equal(result.totalMinor, null);
  assert.deepEqual(result.reasons, ['total_missing']);
});

test('keeps a readable total but asks for a check when something is odd', () => {
  table([
    ['TOTAL EUR 45', 4500, 'total_without_decimals'],
    ['SUBTOTAL 9.50\nTAX 0.95\nTOTAL EUR 70.45', 7045, 'total_does_not_add_up']
  ], (total, [minor, reason], label) => {
    const result = read(receipt({ total }));
    assert.equal(result.totalMinor, minor, label);
    assert.deepEqual(result.reasons, [reason], label);
  });
});

test('finds the currency, or says why not', () => {
  table([
    ['TOTAL US$ 10.45', 'USD', []], ['TOTAL A$10.45', 'AUD', []], ['TOTAL ₹10.45', 'INR', []], ['TOTAL USD $10.45', 'USD', []],
    ['TOTAL $10.45', null, ['currency_ambiguous']], ['TOTAL Rs. 10.45', null, ['currency_ambiguous']], ['TOTAL 10.45', null, ['currency_missing']],
    ['TOTAL €10.45 / £9.00', null, ['currency_conflict', 'total_ambiguous']], ['TOTAL EUR $10.45', null, ['currency_conflict']],
    ['MOCA$4\nTOTAL 10.45', null, ['currency_ambiguous']]
  ], (total, [currency, reasons], label) => {
    const result = read(receipt({ total }));
    assert.equal(result.currency, currency, label);
    assert.deepEqual(result.reasons, reasons, label);
  });
});

test('the default currency never overrules a sign on the receipt', () => {
  assert.equal(read(receipt({ total: 'TOTAL 10.45' }), { defaultCurrency: 'EUR' }).currency, 'EUR');
  assert.equal(read(receipt({ total: 'TOTAL $10.45' }), { defaultCurrency: 'EUR' }).currency, null);
  assert.equal(read(receipt({ total: 'TOTAL £10.45' }), { defaultCurrency: 'EUR' }).currency, 'GBP');
});

test('skips lines that are not a merchant name', () => {
  table([
    ['TAX INVOICE\nBLUE HERON CAFE', 'BLUE HERON CAFE', []], ['14 Sample Street\nTel: 555-0100\nBLUE HERON CAFE', 'BLUE HERON CAFE', []],
    ['Welcome to Blue Heron\nUnit 4, Sample Lane', 'Unit 4, Sample Lane', ['merchant_unclear']],
    ['B1u3 #4 5@', null, ['merchant_missing']], ['***', null, ['merchant_missing']]
  ], (merchant, [name, reasons], label) => {
    const result = read(receipt({ merchant }).replace('Coffee 10.45', '10.45'));
    assert.equal(result.merchant, name, label);
    assert.deepEqual(result.reasons, reasons, label);
  });
});

test('low or missing OCR confidence always needs a person', () => {
  for (const confidence of [94.9, 0, null, NaN]) {
    const result = read(receipt(), {}, confidence);
    assert.equal(result.status, 'needs_review');
    assert.deepEqual(result.reasons, ['low_ocr_confidence']);
  }
  assert.deepEqual(parseReceipt({ text: receipt() }, { now: NOW }).reasons, ['low_ocr_confidence']);
  assert.equal(read(receipt(), {}, 95).status, 'parsed');
});

test('empty or strange text does not crash', () => {
  for (const text of ['', '   \n\n', undefined, null]) assert.deepEqual(read(text).reasons, ['no_text']);
  assert.equal(read('TOTAL').status, 'needs_review');
  assert.equal(read('9'.repeat(400)).status, 'needs_review');
  assert.equal(read(receipt({ total: `TOTAL EUR ${'9'.repeat(40)}.00` })).totalMinor, null);
});

test('long hostile input is handled quickly', () => {
  const started = performance.now();
  for (const part of ['1,', '1 ', 'TOTAL ', '$', '1/1/', 'DATE 1', 'A']) read(part.repeat(20000));
  assert.ok(performance.now() - started < 3000);
});
