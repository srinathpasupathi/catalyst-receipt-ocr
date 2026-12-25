'use strict';

// Money as integer minor units, plus reading amounts as printed on receipts.

// A currency that isn't listed is never detected. Add a code together with its
// ISO 4217 minor unit.
const CURRENCY_DIGITS = Object.freeze({
  AED: 2, AUD: 2, BHD: 3, BRL: 2, CAD: 2, CHF: 2, CLP: 0, DKK: 2, EUR: 2, GBP: 2,
  INR: 2, JOD: 3, JPY: 0, KRW: 0, KWD: 3, MXN: 2, NOK: 2, NZD: 2, OMR: 3, SAR: 2,
  SEK: 2, SGD: 2, TND: 3, USD: 2, VND: 0, ZAR: 2
});

function isCurrency(code) {
  return typeof code === 'string' && Object.hasOwn(CURRENCY_DIGITS, code);
}

function toMinor(whole, fraction, digits) {
  const minor = BigInt(whole + fraction.padEnd(digits, '0'));
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : null;
}

const result = (minor, noDecimals) => (minor === null ? null : { minor, noDecimals });

/** Groups of two are allowed before the last three digits, as in 1,23,456. */
const isGrouped = (text, mark) => new RegExp(`^\\d{1,3}(\\${mark}\\d{2,3})*\\${mark}\\d{3}$`).test(text);

/**
 * Reads a printed amount such as '1,234.50', '1.234,50' or '1,23,456.00'.
 * Returns { minor, noDecimals }, or null when it could mean two things.
 */
function parsePrintedAmount(text, digits) {
  const separators = text.match(/[.,]/g) || [];
  if (separators.length === 0) return result(toMinor(text, '', digits), digits > 0);

  const last = separators.at(-1);
  const lastAt = text.lastIndexOf(last);
  const head = text.slice(0, lastAt);
  const tail = text.slice(lastAt + 1);

  if (new Set(separators).size === 2) {
    // '1,234.50': two kinds of mark, so the last one is the decimal mark.
    const mark = last === '.' ? ',' : '.';
    if (digits === 0 || tail.length !== digits || !isGrouped(head, mark)) return null;
    return result(toMinor(head.replaceAll(mark, ''), tail, digits), false);
  }
  if (separators.length > 1) {
    // '1,234,567': one kind of mark, repeated, so these are groups.
    if (!isGrouped(text, last)) return null;
    return result(toMinor(text.replaceAll(last, ''), '', digits), digits > 0);
  }
  if (tail.length === 3) {
    // '1,234' is clear in a currency without decimals. In one with 3 decimals,
    // only '1.234' is read as decimal. In one with 2, nobody can tell.
    if (digits === 0 && isGrouped(text, last)) return result(toMinor(head + tail, '', 0), false);
    if (digits === 3 && last === '.') return result(toMinor(head, tail, 3), false);
    return null;
  }
  if (digits === 0 || tail.length !== digits) return null;
  return result(toMinor(head, tail, digits), false);
}

/** Strict decimal typed by a person in the review form. '12.50' in USD is 1250. */
function parseTypedAmount(text, currency) {
  const digits = CURRENCY_DIGITS[currency];
  const match = typeof text === 'string' ? /^(\d{1,12})(?:\.(\d{1,3}))?$/.exec(text.trim()) : null;
  if (!match || (match[2] || '').length > digits) return null;
  return toMinor(match[1], match[2] || '', digits);
}

/** 1250 in USD becomes '12.50'. No grouping, so it can go back into the form. */
function formatMinor(minor, currency) {
  const digits = CURRENCY_DIGITS[currency];
  const text = String(minor).padStart(digits + 1, '0');
  return digits ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text;
}

module.exports = { CURRENCY_DIGITS, isCurrency, parsePrintedAmount, parseTypedAmount, formatMinor };
