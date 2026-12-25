# The prompt

Open this folder in Claude Code, Codex or Cursor, fill in the last lines, and paste this:

```text
Set up this repo as a receipt reader on Catalyst. Read README.md and AGENTS.md first.

1. Check that Node.js is 22 or later, the Catalyst CLI is installed and I'm logged in.
   If not, tell me what to run and wait.
2. Show me my Catalyst projects and ask which one to use. Don't pick one for me.
3. Run `catalyst init` for that project. Keep the existing catalyst.json, functions and client folders.
4. Create the Receipts and ReceiptReviews tables from README.md, if you have a tool for it. Otherwise tell me
   what to click and wait. Check that ImageHash and ReceiptRef are unique and mandatory before going on.
   Remove the App User role's permissions from both tables.
5. Do the same for the Stratus bucket. Ask me for a name, and make it Authenticated, not Public.
   If it's the project's first bucket, I have to create it in the console.
6. Copy functions/receipt_ocr/catalyst-config.example.json to catalyst-config.json in the same folder.
   Fill in the bucket name, a new random RECEIPTS_ACCESS_KEY, and my settings below.
   Don't print the key and don't commit it.
7. Run `npm ci` and `npm test`. Then show me what will be deployed and ask before you deploy.
   If the project already has a web client, warn me that this will replace it.
8. Run `catalyst deploy`.
9. Upload samples/clear.png and samples/unclear.png. Show me the values, the reasons and the
   confidence for each. Upload one again and check that no second row appears.
10. Tell me the page's address, where to find the access key, and which rows and images the test left behind.

Date order on my receipts (DMY, MDY or mixed): <write it here>
Usual currency, or "mixed": <write it here>
```
