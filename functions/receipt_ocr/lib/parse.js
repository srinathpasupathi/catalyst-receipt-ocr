'use strict';

// Turns OCR text into merchant, date, total and currency. English labels only.
//
// The rule everywhere: when the text can mean two things, leave the value empty,
// add a reason, and keep what was seen as a candidate for the reviewer.

const { CURRENCY_DIGITS, parsePrintedAmount } = require('./money');

// Zia gave up to 95 to text that was mostly wrong. See RESULTS.md.
const MIN_CONFIDENCE = 95;
const MAX_AGE_YEARS = 5;
const DAY_MS = 86400000;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH = '(JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUNE?|JULY?|AUG(?:UST)?|SEPT?(?:EMBER)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)(?![A-Z])';

const CODES = Object.keys(CURRENCY_DIGITS).join('|');
const CLEAR_SIGNS = { '€': 'EUR', '£': 'GBP', '₹': 'INR', '₩': 'KRW', '₫': 'VND' };
const DOLLAR_PREFIXES = { US: 'USD', C: 'CAD', CA: 'CAD', A: 'AUD', AU: 'AUD', NZ: 'NZD', S: 'SGD', MX: 'MXN' };
// Signs that several currencies use. They never decide the currency alone.
const SHARED_SIGNS = {
  $: ['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'MXN', 'CLP'],
  '¥': ['JPY'],
  Rs: ['INR']
};

// Skips percentages, times, dates and phone numbers.
const AMOUNT = /(?<![\d/:.,]|\d-)\d+(?:[.,]\d+)*(?![\d/:%]|[.,-]\d|\s*%)/g;
const MONEY_MARK = `(?:[$€£₹₩₫¥]|RS\\.?|(?:${CODES}))`;
const BARE_AMOUNT = new RegExp(`^(?:[A-Z]{0,2}${MONEY_MARK})?\\s*\\d+(?:[.,]\\d+)*\\s*${MONEY_MARK}?$`);
const NEGATIVE = /-\s*(?:[$€£₹₩₫¥]|RS\.?)?\s*\d|\(\s*\D?\d[\d.,]*\s*\)|\d\s?-(?:\s|$)|\bCR$/;

const TOTAL_LABEL = /\b(?:TOTAL|AMOUNT DUE|BALANCE DUE|AMOUNT PAYABLE|NET PAYABLE|TO PAY)\b/;
const GRAND_TOTAL = /\bGRAND TOTAL\b/;
const SUBTOTAL = /\bSUB[ -]?TOTAL\b/;
const NOT_A_TOTAL = new RegExp([
  SUBTOTAL.source,
  '\\bTOTAL (?:TAX|VAT|GST|SAVINGS?|SAVED|DISCOUNTS?|ITEMS?|QTY|QUANTITY|POINTS|TIPS?|EXCL|BEFORE|INCLUDES)\\b',
  '\\b(?:TAX|VAT|GST|ITEMS?|SAVINGS?|DISCOUNTS?|POINTS|TIPS?) TOTAL\\b',
  '\\bTOTAL (?:NUMBER|NO\\.?) OF\\b'
].join('|'));
const TAX_LINE = /\b(?:TAX|VAT|GST|CGST|SGST|IGST)\b/;
const TAX_NUMBER = /\b(?:INVOICE|ID|NO|REG|NUMBER)\b/;
const ANY_LABEL = /\b(?:TOTAL|SUB[ -]?TOTAL|TAX|VAT|GST|CASH|CHANGE|CARD|TIP|DISCOUNT|AMOUNT|BALANCE)\b/;
const NOT_PURCHASE_DATE = /\b(?:DUE|EXP|EXPIRY|EXPIRES?|RETURNS?|VALID|BEST BEFORE|BIRTH|UNTIL)\b/;

const GREETING = /^(?:WELCOME|THANK)/;
const NOT_A_MERCHANT = new RegExp([
  '^(?:TAX )?(?:INVOICE|RECEIPT)\\b',
  '^(?:SALES?|CASH|CUSTOMER|MERCHANT) (?:RECEIPT|COPY|BILL|MEMO|INVOICE)\\b',
  '^(?:TEL|PHONE|PH|FAX|MOB|MOBILE|EMAIL|WEB|WWW|HTTPS?)\\b',
  '^(?:DATE|TIME|ORDER|TABLE|CASHIER|SERVER|STORE|TERMINAL|BILL|INV)\\b',
  '^(?:VAT|GST|GSTIN|TAX|ABN|TRN)\\b',
  '@',
  '^\\d'
].join('|'));

// What a reviewer may enter as a merchant. It goes into a ZCQL statement, so it
// is an allow-list: letters, marks, digits, spaces and a few signs that shop
// names use, and nothing outside the Basic Multilingual Plane.
const MERCHANT_NAME = /^(?!.*[\u{10000}-\u{10FFFF}])[\p{L}\p{M}\p{N} &.,'()/+:-]{1,200}$/u;

const unique = (list) => [...new Set(list)];
const isTotalLine = (upper) => TOTAL_LABEL.test(upper) && !NOT_A_TOTAL.test(upper);

function cleanLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function findMerchant(lines) {
  let greeted = false;
  for (const line of lines.slice(0, 6)) {
    const upper = line.toUpperCase();
    if (GREETING.test(upper)) {
      greeted = true; // The name may be inside the greeting, so don't trust the next line.
      continue;
    }
    if (NOT_A_MERCHANT.test(upper)) continue;
    if (ANY_LABEL.test(upper)) break; // The header is over.
    const letters = (line.match(/\p{L}/gu) || []).length;
    if (letters < 3) continue;
    const mostlyLetters = letters / line.replace(/\s/g, '').length >= 0.6;
    return { value: line.slice(0, 100), reasons: mostlyLetters && !greeted ? [] : ['merchant_unclear'] };
  }
  return { value: null, reasons: ['merchant_missing'] };
}

function isoDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

const fullYear = (text) => (text.length === 2 ? 2000 + Number(text) : Number(text));
const monthNumber = (name) => MONTHS.indexOf(name.slice(0, 3)) + 1;

/** One entry per printed date. Each entry lists the ways that date can be read. */
function readDates(upper) {
  const found = [];
  const add = (readings) => {
    const valid = readings.filter((r) => r.iso);
    if (valid.length) found.push(valid);
  };
  for (const m of upper.matchAll(/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g)) {
    add([{ order: 'YMD', iso: isoDate(+m[1], +m[2], +m[3]) }]);
  }
  for (const m of upper.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?:ST|ND|RD|TH)?[ ./-]*${MONTH}[ .,/'-]*(\\d{4}|\\d{2})(?![\\d:])`, 'g'))) {
    add([{ order: 'NAMED', iso: isoDate(fullYear(m[3]), monthNumber(m[2]), +m[1]) }]);
  }
  for (const m of upper.matchAll(new RegExp(`(?<![A-Z])${MONTH}[ .]*(\\d{1,2})(?:ST|ND|RD|TH)?[ ,]+(\\d{4})(?!\\d)`, 'g'))) {
    add([{ order: 'NAMED', iso: isoDate(+m[3], monthNumber(m[1]), +m[2]) }]);
  }
  for (const m of upper.matchAll(/(?<![\d/.-])(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?![\d/-]|\.\d)/g)) {
    const year = fullYear(m[4]);
    const readings = [
      { order: 'DMY', iso: isoDate(year, +m[3], +m[1]) },
      { order: 'MDY', iso: isoDate(year, +m[1], +m[3]) }
    ];
    if (m[1].length === 2 && m[4].length === 2) readings.push({ order: 'YMD', iso: isoDate(fullYear(m[1]), +m[3], +m[4]) });
    add(readings);
  }
  return found;
}

function findDate(lines, { dateOrder, now }) {
  const usable = lines.map((line) => line.toUpperCase()).filter((line) => !NOT_PURCHASE_DATE.test(line));
  const labelled = usable.filter((line) => /\bDATE\b/.test(line)).flatMap(readDates);
  const printed = labelled.length ? labelled : usable.flatMap(readDates);
  if (!printed.length) return { value: null, reasons: ['date_missing'], candidates: [] };

  // One day of slack, because the shop may be ahead of UTC.
  const latest = new Date(now + DAY_MS).toISOString().slice(0, 10);
  const earliest = new Date(now - MAX_AGE_YEARS * 365.25 * DAY_MS).toISOString().slice(0, 10);
  const plausible = ({ iso }) => iso >= earliest && iso <= latest;

  const candidates = unique(printed.flat().map((r) => r.iso)).slice(0, 6);
  const fail = (reason) => ({ value: null, reasons: [reason], candidates });
  const values = [];
  for (const readings of printed) {
    const configured = readings.find((r) => r.order === dateOrder);
    const possible = unique((configured ? [configured] : readings).filter(plausible).map((r) => r.iso));
    if (possible.length === 0) return fail('date_implausible');
    if (possible.length > 1) return fail('date_ambiguous');
    values.push(possible[0]);
  }
  if (unique(values).length > 1) return fail('date_conflict');
  return { value: values[0], reasons: [], candidates };
}

function findCurrency(lines, defaultCurrency) {
  const clear = [];
  const shared = [];
  for (const line of lines) {
    const upper = line.toUpperCase();
    for (const m of upper.matchAll(new RegExp(`\\b(${CODES})\\s*\\d|\\d\\s*(${CODES})\\b`, 'g'))) clear.push(m[1] || m[2]);
    // 'TOTAL (EUR)': here the code has to be in capitals on the receipt itself.
    if (TOTAL_LABEL.test(upper)) for (const m of line.matchAll(new RegExp(`\\b(${CODES})\\b`, 'g'))) clear.push(m[1]);
    for (const [sign, code] of Object.entries(CLEAR_SIGNS)) if (line.includes(sign)) clear.push(code);
    for (const m of upper.matchAll(/(?<![A-Z])([A-Z]{1,2})\$|\$/g)) {
      const code = DOLLAR_PREFIXES[m[1]];
      if (code) clear.push(code);
      else shared.push('$');
    }
    if (line.includes('¥')) shared.push('¥');
    if (/\bRS\.?\s*\d/.test(upper)) shared.push('Rs');
  }

  const codes = unique(clear);
  const signs = unique(shared);
  const fits = (code) => signs.every((sign) => SHARED_SIGNS[sign].includes(code));
  const candidates = unique([...codes, ...signs]).slice(0, 6);

  if (codes.length > 1 || (codes.length === 1 && !fits(codes[0]))) return { value: null, reasons: ['currency_conflict'], candidates };
  if (codes.length === 1) return { value: codes[0], reasons: [], candidates };
  if (defaultCurrency && fits(defaultCurrency)) return { value: defaultCurrency, reasons: [], candidates };
  return { value: null, reasons: [signs.length ? 'currency_ambiguous' : 'currency_missing'], candidates };
}

/** The one amount on a line. text is null when there is none, or when several could be it. */
function amountOnLine(upper) {
  const matches = [...upper.matchAll(AMOUNT)];
  const seen = matches.map((m) => m[0]);
  const negative = NEGATIVE.test(upper);
  if (matches.length === 0) return { text: null, seen, negative };
  if (matches.length === 1) return { text: seen[0], seen, negative };
  // '1 234,50' may be one number with a space in it, or two numbers.
  const last = matches.at(-1);
  const previous = matches.at(-2);
  const gap = upper.slice(previous.index + previous[0].length, last.index);
  if (gap === ' ' && /^\d{3}(?:\D|$)/.test(last[0])) return { text: null, seen, negative };
  const withDecimals = seen.filter((text) => /[.,]\d{2,3}$/.test(text));
  return { text: withDecimals.length === 1 ? withDecimals[0] : null, seen, negative };
}

function findTotal(lines, currency) {
  const upper = lines.map((line) => line.toUpperCase());
  const found = [];
  upper.forEach((line, i) => {
    if (!isTotalLine(line)) return;
    let amount = amountOnLine(line);
    if (!amount.seen.length) {
      // Take the next line only when label and amount clearly belong together.
      // Some receipts come out as a column of labels, then a column of amounts.
      const previous = upper[i - 1] || '';
      const columns = BARE_AMOUNT.test(upper[i + 2] || '') || (ANY_LABEL.test(previous) && !/\d/.test(previous));
      if (columns || !BARE_AMOUNT.test(upper[i + 1] || '')) return;
      amount = amountOnLine(upper[i + 1]);
    }
    found.push({ ...amount, grand: GRAND_TOTAL.test(line) });
  });
  if (!found.length) return { value: null, reasons: ['total_missing'], candidates: [] };

  const used = found.some((f) => f.grand) ? found.filter((f) => f.grand) : found;
  const candidates = unique(found.flatMap((f) => f.seen)).slice(0, 6);
  const fail = (reason) => ({ value: null, reasons: [reason], candidates });

  if (used.some((f) => f.negative)) return fail('total_negative');
  if (used.some((f) => f.text === null)) return fail('total_ambiguous');
  // Without a currency there is no way to know how many decimals to expect.
  // The currency reason already sends this receipt to a person.
  if (!currency) return { value: null, reasons: [], candidates };

  const digits = CURRENCY_DIGITS[currency];
  const amounts = used.map((f) => parsePrintedAmount(f.text, digits));
  if (amounts.includes(null)) return fail('total_ambiguous');
  if (unique(amounts.map((a) => a.minor)).length > 1) return fail('total_conflict');
  const value = amounts[0].minor;
  if (value === 0) return fail('total_zero');

  const reasons = [];
  if (amounts.every((a) => a.noDecimals)) reasons.push('total_without_decimals');
  if (!addsUp(upper, value, digits)) reasons.push('total_does_not_add_up');
  return { value, reasons, candidates };
}

/** Says no only when subtotal and tax could be read and don't lead to the total. */
function addsUp(upper, total, digits) {
  const read = (line) => {
    const { text } = amountOnLine(line);
    const amount = text === null ? null : parsePrintedAmount(text, digits);
    return amount && amount.minor;
  };
  const subtotals = upper.filter((line) => SUBTOTAL.test(line)).map(read);
  if (subtotals.length !== 1 || subtotals[0] === null) return true;
  const taxes = upper
    .filter((line) => TAX_LINE.test(line) && !SUBTOTAL.test(line) && !isTotalLine(line) && !TAX_NUMBER.test(line))
    .map(read);
  if (taxes.includes(null)) return true;
  const extra = total - subtotals[0];
  // Zero is fine: many prices already include tax. One tax line may repeat the sum of the others.
  return extra === 0 || taxes.includes(extra) || extra === taxes.reduce((sum, tax) => sum + tax, 0);
}

function parseReceipt({ text, confidence }, { dateOrder = null, defaultCurrency = null, now = Date.now() } = {}) {
  const lines = cleanLines(text);
  if (!lines.length) {
    return {
      status: 'needs_review', merchant: null, date: null, totalMinor: null, currency: null,
      reasons: ['no_text'], candidates: { dates: [], totals: [], currencies: [] }
    };
  }
  const merchant = findMerchant(lines);
  const date = findDate(lines, { dateOrder, now });
  const currency = findCurrency(lines, defaultCurrency);
  const total = findTotal(lines, currency.value);
  const reasons = [...merchant.reasons, ...date.reasons, ...currency.reasons, ...total.reasons];
  if (!(confidence >= MIN_CONFIDENCE)) reasons.unshift('low_ocr_confidence'); // Also when it is missing.
  return {
    status: reasons.length ? 'needs_review' : 'parsed',
    merchant: merchant.value,
    date: date.value,
    totalMinor: total.value,
    currency: currency.value,
    reasons,
    candidates: { dates: date.candidates, totals: total.candidates, currencies: currency.candidates }
  };
}

module.exports = { MERCHANT_NAME, parseReceipt, isoDate };
