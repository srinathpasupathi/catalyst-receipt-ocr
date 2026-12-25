'use strict';

// Everything from the server is shown with textContent, never as HTML.

const API = '/server/receipt_ocr/receipts';
const KEY_NAME = 'receipts-access-key';
const FIELDS = ['merchant', 'date', 'total', 'currency'];
const $ = (id) => document.getElementById(id);

const REASONS = {
  low_ocr_confidence: 'The text was hard to read.',
  no_text: 'No text was found.',
  ocr_failed: 'The image could not be read. Fill in the values, or upload it again.',
  merchant_missing: 'No merchant name was found.',
  merchant_unclear: 'The merchant name is uncertain.',
  date_missing: 'No date was found.',
  date_ambiguous: 'Day and month could be the other way round.',
  date_conflict: 'There are several different dates.',
  date_implausible: 'The date is in the future or more than five years ago.',
  currency_missing: 'No currency was found.',
  currency_ambiguous: 'The currency sign is used by several currencies.',
  currency_conflict: 'There are several different currencies.',
  total_missing: 'No total was found.',
  total_ambiguous: 'The total can be read in more than one way.',
  total_conflict: 'There are several different totals.',
  total_negative: 'The total is negative. This may be a refund.',
  total_zero: 'The total is zero.',
  total_without_decimals: 'The total has no decimals.',
  total_does_not_add_up: 'Subtotal and tax do not add up to the total.'
};

let openId = null;
let listRequest = 0;

function say(text, bad = false) {
  $('message').textContent = text;
  $('message').classList.toggle('bad', bad);
}

class ApiError extends Error {
  constructor(status, error) {
    super(error.message || 'The request failed. Try again.');
    this.status = status;
    this.details = error;
  }
}

async function call(path = '', options = {}) {
  let response;
  try {
    response = await fetch(API + path, {
      ...options,
      headers: { 'x-access-key': sessionStorage.getItem(KEY_NAME) || '', ...options.headers }
    });
  } catch {
    throw new ApiError(0, { message: 'No connection. Check your network and try again.' });
  }
  const body = await response.json().catch(() => ({}));
  if (response.ok) return body;
  if (response.status === 401) signOut();
  throw new ApiError(response.status, body.error || {});
}

function showApp(signedIn) {
  $('key-form').hidden = signedIn;
  $('app').hidden = !signedIn;
  $('sign-out').hidden = !signedIn;
}

function signOut() {
  sessionStorage.removeItem(KEY_NAME);
  closeDetail();
  $('list').replaceChildren();
  showApp(false);
}

/** Runs one action, with its button switched off, and shows any error. */
async function run(button, action) {
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    say(error.message, true);
  } finally {
    button.disabled = false;
  }
}

async function loadList() {
  const request = ++listRequest;
  const { receipts, more } = await call(`?status=${encodeURIComponent($('status').value)}`);
  if (request !== listRequest) return; // A newer choice is on its way.
  $('list').replaceChildren(...receipts.map((receipt) => {
    const button = document.createElement('button');
    button.type = 'button';
    const name = document.createElement('span');
    name.textContent = [receipt.merchant || 'Unknown merchant', receipt.date].filter(Boolean).join(', ');
    const amount = document.createElement('span');
    amount.className = 'amount';
    amount.textContent = receipt.total ? `${receipt.total} ${receipt.currency}` : 'No total';
    button.append(name, amount);
    button.addEventListener('click', () => run(button, async () => openDetail((await call(`/${receipt.id}`)).receipt)));
    const item = document.createElement('li');
    item.append(button);
    return item;
  }));
  $('empty').hidden = receipts.length > 0;
  $('more').hidden = !more;
}

function showErrors(problems = []) {
  for (const field of FIELDS) {
    const problem = problems.find((p) => p.path === field);
    $(`${field}-error`).textContent = problem ? `This ${problem.message}.` : '';
    $(field).setAttribute('aria-invalid', String(Boolean(problem)));
  }
  const first = FIELDS.find((field) => problems.some((p) => p.path === field));
  if (first) $(first).focus();
}

const seen = (values) => (values && values.length ? `Seen on the receipt: ${values.join(', ')}` : '');

async function openDetail(receipt) {
  openId = receipt.id;
  showErrors();
  const locked = receipt.status === 'reviewed' || receipt.status === 'processing';
  $('detail-title').textContent = locked ? 'Receipt' : 'Check this receipt';
  $('why').hidden = locked || receipt.reasons.length === 0;
  $('reasons').replaceChildren(...receipt.reasons.map((reason) => {
    const item = document.createElement('li');
    item.textContent = REASONS[reason] || reason;
    return item;
  }));
  for (const field of FIELDS) {
    $(field).value = receipt[field] || '';
    $(field).disabled = locked;
  }
  $('date-hint').textContent = locked ? '' : seen(receipt.candidates.dates);
  $('total-hint').textContent = locked ? '' : seen(receipt.candidates.totals);
  $('currency-hint').textContent = locked ? '' : seen(receipt.candidates.currencies);
  $('review-form').querySelector('[type=submit]').hidden = locked;
  $('photo').removeAttribute('src');
  $('photo').hidden = true;
  $('detail').hidden = false;
  $('detail-title').focus();
  const { url } = await call(`/${receipt.id}/image`);
  if (openId !== receipt.id) return; // Another receipt was opened meanwhile.
  $('photo').src = url;
  $('photo').hidden = false;
}

function closeDetail() {
  openId = null;
  $('detail').hidden = true;
  $('photo').removeAttribute('src');
}

$('key-form').addEventListener('submit', (event) => {
  event.preventDefault();
  run(event.submitter, async () => {
    sessionStorage.setItem(KEY_NAME, $('key').value);
    $('key').value = '';
    await loadList();
    say('');
    showApp(true);
  });
});

$('sign-out').addEventListener('click', () => {
  signOut();
  say('The key was removed from this tab.');
});

$('upload-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const file = $('image').files[0];
  if (!file) return;
  run(event.submitter, async () => {
    if (file.size > 5 * 1024 * 1024) throw new Error('The image is larger than 5 MB.');
    say('Reading the receipt. This can take a few seconds.');
    let receipt;
    try {
      ({ receipt } = await call('', { method: 'POST', body: file, headers: { 'content-type': file.type } }));
      const messages = {
        parsed: 'Read without doubts. Have a look anyway.',
        needs_review: 'Some values need your check.',
        processing: 'This image is already being read. Look again in a minute.',
        reviewed: 'This image was already added and reviewed.'
      };
      say(messages[receipt.status] || '');
    } catch (error) {
      receipt = error.details && error.details.receipt;
      if (!receipt) throw error;
      say(error.message, true);
    }
    $('image').value = '';
    $('status').value = receipt.status;
    await Promise.all([loadList(), openDetail(receipt)]);
  });
});

$('status').addEventListener('change', () => {
  closeDetail();
  loadList().catch((error) => say(error.message, true));
});

$('close').addEventListener('click', () => {
  closeDetail();
  $('status').focus();
});

$('review-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const id = openId;
  run(event.submitter, async () => {
    showErrors();
    const values = Object.fromEntries(FIELDS.map((field) => [field, $(field).value.trim()]));
    values.currency = values.currency.toUpperCase();
    try {
      await call(`/${id}/review`, { method: 'POST', body: JSON.stringify(values), headers: { 'content-type': 'application/json' } });
    } catch (error) {
      if (error.details && error.details.problems) showErrors(error.details.problems);
      throw error;
    }
    say('Saved.');
    closeDetail();
    await loadList();
    $('status').focus();
  });
});

if (sessionStorage.getItem(KEY_NAME)) {
  showApp(true);
  loadList().catch((error) => say(error.message, true));
}
