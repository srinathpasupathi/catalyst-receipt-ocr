# Test results

What happened when this version ran on a live Catalyst project.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development |
| Data centre | India |
| Function | Advanced I/O, `node24` |
| Data | The two made-up receipts in `samples/`, and changed copies of them |

Other tests ran in the same project at the same time. Treat timings and limits as observations, not guarantees.

## Main path

```bash
curl -X POST "YOUR_FUNCTION_URL/receipts" -H "x-access-key: $KEY" \
  -H "content-type: image/png" --data-binary @samples/clear.png
```

| Request | Answer | Time |
|---|---|---|
| `clear.png` | 201 `parsed`: BLUE HERON CAFE, 2026-12-14, 10.45 EUR | 1.4 to 2.1 s |
| `unclear.png` | 201 `needs_review`: `date_ambiguous`, `currency_ambiguous` | 1.1 to 1.2 s |
| The same image again | 200 with the same ID | 0.1 s |
| Image link | Opens the exact same bytes that were uploaded | |
| Image link after its 5 minutes | 400 `Request has expired` | |
| The link without its signature | 400 | |
| The plain object address | 403 | |
| Review with `O'Brien's 'Cafe' & Söhne 茶` | 200, stored unchanged | 0.2 s |
| Same review again | 200 | 0.2 s |
| Another review with a different total | 409 | 0.1 s |

## Refused requests

| Request | Answer |
|---|---|
| No key, wrong key | 401 |
| Unknown receipt | 404 |
| Text instead of an image | 415 |
| Empty body | 400 |
| 6 MB image | 413 |
| `?status=x' OR '1'='1` | 400 |
| `DELETE` | 405 |
| Broken JSON | 400 |
| `2026-02-30` and `1,2` in a review | 422, both listed in `problems` |
| PNG cut off after 60 bytes | 502 `ocr_failed`, and the receipt is kept |

## At the same moment

| Test | Result |
|---|---|
| 20 overlapping reviews with different values, inside one function, 12 rounds | One saved, 19 got 409, and the row held the winner's values, every round |
| 20 overlapping retries of a failed receipt, 12 rounds | One OCR call, 19 told to wait, every round |
| 8 uploads of the same new image over HTTP, 12 rounds | One 201, seven 202 and one row, every round |

## OCR confidence

Zia returned both sample texts without a mistake, with a confidence of 99. To see what a low number looks like, 44 damaged copies were read:

| Copies | Confidence | Text |
|---|---|---|
| Slight blur, faint print, light noise, turned by 90 degrees | 98 to 99 | Correct |
| Half size, stronger noise, more blur | 96 to 99 | Small mistakes, such as "MERON" for "HERON" |
| Turned by 8 to 45 degrees | 86 to 95 | Mostly wrong |
| Strong blur, a third of the size or less | 79 to 95 | Mostly wrong |
| Upside down | 99 and 88 | One correct, one mostly wrong |
| Strongest blur, or blur with noise | 0 | None |

No damaged copy gave a wrong date or total. The rules left them empty instead. Wrong merchant names did get through. The limit for a review used to be 80, which let nearly all of the wrong text pass, so it is now 95.

| Image | OCR time |
|---|---|
| Samples, about 540 x 500 pixels | 0.8 to 1.0 s |
| 2.3 MB JPEG, 3000 pixels wide | 4.0 to 4.1 s |

## Data Store

- Images up to 4.9 MB reached the function byte for byte, with `image/png`, `image/jpeg` and `application/octet-stream`.
- `ORDER BY CREATEDTIME DESC` returned the newest receipt first.
- Text with apostrophes, double quotes, backslashes and emoji came back unchanged.
- A Text column took 10,000 characters of Latin, Chinese and emoji text.

## Bugs this found

1. Overlapping reviews of one receipt were not kept apart reliably. A review is now its own row with a unique column, and the first one stays.
2. The confidence limit of 80 was too low to be useful.
3. Emoji were removed from the stored text for no reason.
4. The setup steps didn't say that a project's first bucket has to be made in the console.

## Not tested

- Photos of real paper receipts
- The page hosted on Catalyst. It was tried with `npm run preview`
- Production environment and other data centres
- Sustained load
- A dropped connection or a stopped function on the live service
