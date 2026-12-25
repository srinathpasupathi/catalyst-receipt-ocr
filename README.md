# Receipt OCR with review on Catalyst by Zoho

Reads receipt photos with Zia OCR on Catalyst by Zoho, stores the merchant, date, total and currency, and sends unclear receipts to a person.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

## What it does

- Takes a PNG or JPEG and keeps it in a private bucket.
- Reads the text, then looks for the four values with plain rules you can read and change.
- Leaves a value empty when the text can mean two things. `05/12/2026` could be May or December, and `$` could be several currencies. The receipt then waits for review, with the reasons and what was seen.
- Includes a small page to upload receipts and work through the review list.
- Recognises an image it has already read.

## How it fits together

```text
client/  upload and review page
  -> /server/receipt_ocr/receipts  (x-access-key)
       lib/service.js   order of steps, duplicates, retries, review
       lib/parse.js     text to values, or to reasons
       lib/money.js     printed and typed amounts as whole minor units
       lib/catalyst.js  the only file that calls Catalyst
         Data Store   one row per image and one per review, each with a unique constraint
         Stratus      the image and its signed link
         Zia          OCR
```

A receipt is `processing`, then `parsed`, `needs_review` or `ocr_failed`. After a person saves it, it is `reviewed`.

## Quickest way

Clone the repo, open it in Claude Code, Codex or Cursor, and paste the prompt from [PROMPT.md](PROMPT.md).

To look at the page first, run `npm run preview`. It uses made-up data and fake OCR, and needs no Catalyst project.

## Doing it yourself

You need Node.js 22 or later (I use 24), a Catalyst project, and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```bash
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

2. In the console, open **Data Store** and create a table named `Receipts` with these columns:

   | Column | Type | Settings |
   | --- | --- | --- |
   | `ImageHash` | Var Char, length 64 | **Unique** and **Mandatory** |
   | `ObjectKey` | Var Char, length 255 | Mandatory |
   | `ReceiptStatus` | Var Char, length 20 | Mandatory |
   | `OwnerToken` | Var Char, length 36 | Mandatory |
   | `StartedAtMs` | BigInt | Mandatory |
   | `MerchantName` | Var Char, length 255 | |
   | `PurchaseDate` | Var Char, length 10 | |
   | `TotalMinor` | BigInt | |
   | `CurrencyCode` | Var Char, length 3 | |
   | `OcrConfidence` | Double | |
   | `ReviewDetails` | Text | |
   | `OcrText` | Text | |
   | `AttemptCount` | Int | Mandatory |

   Create a second table named `ReceiptReviews`:

   | Column | Type | Settings |
   | --- | --- | --- |
   | `ReceiptRef` | Var Char, length 20 | **Unique** and **Mandatory** |
   | `MerchantName` | Var Char, length 255 | Mandatory |
   | `PurchaseDate` | Var Char, length 10 | Mandatory |
   | `TotalMinor` | BigInt | Mandatory |
   | `CurrencyCode` | Var Char, length 3 | Mandatory |

   Then open the permissions of both tables and remove every permission from the **App User** role. New tables let that role read every row. The function uses admin scope, so it doesn't need them.

3. In **Stratus**, create a bucket with the **Authenticated** permission, not Public. [Bucket names](https://docs.catalyst.zoho.com/en/cloud-scale/help/stratus/buckets/name-bucket/) are globally unique. If it's the project's first bucket, create it in the console: a tool or API call was refused until then.

4. Copy the config file and fill in the values. Git ignores the copy.

   ```bash
   cp functions/receipt_ocr/catalyst-config.example.json functions/receipt_ocr/catalyst-config.json
   ```

   | Variable | Value |
   | --- | --- |
   | `RECEIPTS_ACCESS_KEY` | A long random value, for example from `openssl rand -hex 32` |
   | `STRATUS_BUCKET` | Your bucket's name |
   | `RECEIPT_DATE_ORDER` | Optional. `DMY` or `MDY` if all your receipts use that order. Without it, unclear dates go to review |
   | `RECEIPT_DEFAULT_CURRENCY` | Optional. A code such as `USD`, used when a receipt shows no currency or a shared sign that fits it. Without it, those go to review |

5. Test and deploy the function and the page.

   ```bash
   npm ci
   npm test
   catalyst deploy
   ```

6. Open `/app/index.html` on your project's domain and enter the access key. Try the two pictures in `samples/`. They are made up.

## API

Every request needs the `x-access-key` header. `YOUR_FUNCTION_URL` ends in `/server/receipt_ocr`.

```bash
# Upload
curl -X POST "YOUR_FUNCTION_URL/receipts" -H "x-access-key: $KEY" \
  -H "content-type: image/png" --data-binary @samples/unclear.png

# List. status is processing, parsed, needs_review (the default), ocr_failed or reviewed
curl "YOUR_FUNCTION_URL/receipts?status=needs_review" -H "x-access-key: $KEY"

# One receipt, and a link to its image that works for 5 minutes
curl "YOUR_FUNCTION_URL/receipts/RECEIPT_ID" -H "x-access-key: $KEY"
curl "YOUR_FUNCTION_URL/receipts/RECEIPT_ID/image" -H "x-access-key: $KEY"

# Review. total is text with a dot, in the currency's normal unit
curl -X POST "YOUR_FUNCTION_URL/receipts/RECEIPT_ID/review" -H "x-access-key: $KEY" \
  -H "content-type: application/json" \
  --data '{"merchant":"Paper Lantern Books","date":"2026-12-05","total":"12.50","currency":"USD"}'
```

The upload of `samples/unclear.png` answers like this:

```json
{
  "receipt": {
    "id": "RECEIPT_ID",
    "status": "needs_review",
    "merchant": "PAPER LANTERN BOOKS",
    "date": null,
    "total": null,
    "totalMinor": null,
    "currency": null,
    "confidence": 99,
    "reasons": ["date_ambiguous", "currency_ambiguous"],
    "candidates": { "dates": ["2026-12-05", "2026-05-12"], "totals": ["12.50"], "currencies": ["$"] }
  }
}
```

| Code | Meaning |
| --- | --- |
| 201 | The image was read now |
| 200 | Done, or the image had been read before |
| 202 | Another request is reading this image right now |
| 400, 415, 422 | The request, the image or the review values are not valid |
| 401 | The access key is missing or wrong |
| 404 | There is no such receipt |
| 409 | Someone else has saved other values for this receipt, or it is still being read |
| 413 | The image is over 5 MB. That is this example's own limit |
| 429 | Too much is running at once. Retry after a few seconds. Catalyst can also send its own 429, without this API's error format |
| 502 | OCR failed. The receipt is kept as `ocr_failed`. Send the image again, or review it by hand |

## When a receipt goes to review

- OCR confidence is below 95, or missing. Measured on 25 December 2026 with blurred, noisy, turned and shrunk copies of the two sample receipts: text that was mostly wrong still got 85 to 95, and every copy with a readable date and total got 96 or more. Two made-up receipts are a small sample, so check the number against your own.
- A value is missing, or several different values were found.
- A date is in the future, more than five years old, or could be read two ways.
- A total is negative, zero, has no decimals, can be read two ways like `1,234`, or doesn't match subtotal plus tax.

Totals are only taken from lines with a label such as "Total" or "Amount due". The code never picks the largest number.

## Things that can catch you out

- **`parsed` means no doubt was found, not that it is right.** OCR can misread a letter or digit with high confidence. In one test, "HERON" became "MERON" with a confidence of 97. Look over receipts that matter.
- **The merchant is the weakest value.** It is the first line near the top that looks like a name. If the shop's name is only in a logo, OCR may miss it and a wrong line can be taken.
- **Only English labels are known.** OCR [reads more languages](https://docs.catalyst.zoho.com/en/sdk/javascript/v1/zia-services/ocr/), but the rules in `lib/parse.js` look for words like "Total". Other receipts go to review.
- **Everyone with the key sees every receipt.** Receipts can hold names and card digits. For access per person, use [Catalyst Authentication](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/introduction/) instead of a shared key. There is no rate limit either.
- **The full text is stored too,** cut at 10,000 characters, which is the default [size of a Text column](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). Remove `OcrText` if you don't need it. Nothing here deletes old receipts.
- **Only the exact same file counts as a duplicate.** Two photos of one receipt are two receipts.
- **Keep `ImageHash` and `ReceiptRef` unique.** They stop two uploads of one image from creating two rows, and two reviewers from both saving. The `AttemptCount` counter depends on `ImageHash` being unique too. You can't change that setting after the column is made.
- **The first review stays.** A review is inserted as its own row, and its unique `ReceiptRef` lets only one in. Measured on 25 December 2026 in the Development environment: of 20 overlapping reviews of one receipt, 1 was saved and 19 got a 409, in each of 12 rounds. That's an observation, not a documented guarantee. To correct a review, change the values in both tables.
- **The SDK may send a write again after a dropped connection.** The second copy then fails as a duplicate of your own row. For uploads, a random `OwnerToken` tells the two cases apart. For reviews, the stored values do.
- **If the function stops halfway, the receipt stays in `processing`.** Upload the same image again after two minutes to continue.
- **On Node 20, `npm install` without exact versions gives you the wrong SDK.** The 1.x `@zcatalyst` packages need Node 22, so npm quietly picks an old 0.0.x release instead. The versions here are pinned, and a test checks them.
- **An Advanced I/O function has [30 seconds](https://docs.catalyst.zoho.com/en/serverless/help/functions/advanced-io/) by default to answer.** In the tests OCR took about 1 second for the samples and 4 seconds for a 2.3 MB photo-sized image.

## When you don't need this

- You already use an expense product that scans receipts.
- You need every line item. This reads four values.
- You have a handful of receipts a month. Typing them in is quicker than running this.
- You need to read thousands at once. A queue or a job fits better than one request per image.

## Status

- **Run live on 25 December 2026** in the Development environment, India data centre: uploads, OCR of both samples and 44 damaged copies, reviews, bad input, a missing and a wrong key, repeated and overlapping uploads, retries and reviews, and the image link. See [RESULTS.md](RESULTS.md).
- **Tested only locally** with 47 automated tests: dropped connections, a function that stops halfway, and a review during a retry. They run the real `@zcatalyst` packages against a fake network. The page was tried only with `npm run preview`.
- **Not tested:** photos of real paper receipts, the page hosted on Catalyst, the Production environment, other data centres, and sustained load.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-spreadsheet-export](https://github.com/srinathpasupathi/catalyst-spreadsheet-export): export a table to an Excel file in the background
- [catalyst-appointment-booking](https://github.com/srinathpasupathi/catalyst-appointment-booking): take bookings without double booking
- [catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals): submit, approve and reject expenses with an audit trail
- [catalyst-feedback-board](https://github.com/srinathpasupathi/catalyst-feedback-board): collect ideas and votes from visitors

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
