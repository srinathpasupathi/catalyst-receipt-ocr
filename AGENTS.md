# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

## Layout

- `functions/receipt_ocr/index.js`: routes, access key, body limits, error mapping
- `functions/receipt_ocr/lib/parse.js`: OCR text to values or reasons. Pure
- `functions/receipt_ocr/lib/money.js`: printed and typed amounts. Pure
- `functions/receipt_ocr/lib/service.js`: claim, store, read, save, review
- `functions/receipt_ocr/lib/catalyst.js`: the only file that calls Catalyst
- `client/`: the page. Plain HTML, CSS and JavaScript, no build step
- `test/sdk-contract.test.js`: runs the real SDK with a fake `https.request`
- `test/preview.js`: serves the page with fake data

## Commands

- `npm ci`, then `npm test`. Use Node 24.
- `npm run preview` to see the page. The access key is `preview`.
- `catalyst deploy`. Ask the user first.

## Catalyst rules this code relies on

- The SDK is the modular `@zcatalyst/*` 1.x. `zcatalyst-sdk-node` is [deprecated](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/), so don't add it.
- Keep exact versions, the same in both `package.json` files. On Node 20 a loose install silently gives 0.0.x packages.
- Pass `{ scope: 'admin' }` to `zcAuth.init`. Always pass the app to the service class, so calls run with the scope you chose.
- `catalyst.json` uses `source` for the functions and client folders.
- The page is at `/app/`, the function at `/server/receipt_ocr/`. They share an origin, so there are no CORS headers. There is no `/execute` suffix.
- `putObject` returns nothing and throws on failure. `overwrite` and `expiryIn` are strings.
- To let one of several requests win, insert into a unique column. Reviews do that with `ReceiptRef`.
- `AttemptCount = AttemptCount + 1` returns the new number, which picks one retry. Keep `ImageHash` unique, the counter depends on it.
- Catalyst answers 429 when too many calls run at once, also for SDK calls inside a function.
- The project's first Stratus bucket has to be created in the console.
- The SDK sends a write again after a socket error. Before you conclude that someone else won, read the row and compare `OwnerToken`, or the values of the review.
- Integer columns come back as strings, and ROWID can be too large for a JavaScript number. Convert in `lib/catalyst.js` only.
- The SDK rejects API errors with plain objects (`statusCode`, `code`, `message`), not `Error` instances.

## Don't change

- Never guess. If a value can mean two things, return `null`, a reason and the candidates. Add a test for each new rule.
- Never pick the largest amount as the total.
- `ReceiptReviews` holds what a person entered. After OCR saves its values, it looks for a review and applies it again. That keeps a late retry from overwriting a person.
- Every value in ZCQL goes through `equals()` and its pattern. Free text such as names and `OcrText` is written with `insertRow` or `updateRow`, never in a query.
- An empty `RECEIPTS_ACCESS_KEY` must reject every request.
- The page uses `textContent`, never `innerHTML`.
- Don't log request headers or receipt text.
- Use only made-up receipts in `samples/` and `test/`.
- Never commit `catalyst-config.json`.
- A new reason code also needs a sentence in `client/main.js`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
