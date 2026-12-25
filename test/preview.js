'use strict';

// Shows the page on this machine with made-up data. No Catalyst, no real OCR:
// every new image is "read" as the next text file in samples/.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createHandler } = require('../functions/receipt_ocr/index');
const { fakeBackend } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const KEY = 'preview';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const texts = ['unclear', 'clear'].map((name) => fs.readFileSync(path.join(ROOT, 'samples', `${name}.txt`), 'utf8'));

const backend = fakeBackend({ readText: async () => ({ text: texts[backend.calls.readText++ % 2], confidence: 95 }) });
backend.imageLink = async (key) => `/preview-image/${key}`;
const api = createHandler({ connect: async () => backend, env: { RECEIPTS_ACCESS_KEY: KEY, STRATUS_BUCKET: 'preview' } });

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname.startsWith('/server/receipt_ocr/')) {
    req.url = req.url.slice('/server/receipt_ocr'.length);
    return api(req, res);
  }
  if (pathname.startsWith('/preview-image/')) {
    const image = backend.images.get(pathname.slice('/preview-image/'.length));
    res.writeHead(image ? 200 : 404);
    return res.end(image);
  }
  if (pathname === '/') return res.writeHead(302, { location: '/app/index.html' }).end();
  const file = path.join(ROOT, 'client', path.basename(pathname));
  if (!pathname.startsWith('/app/') || !TYPES[path.extname(file)] || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': `${TYPES[path.extname(file)]}; charset=utf-8` });
  return res.end(fs.readFileSync(file));
});

server.listen(Number(process.env.PORT || 4173), '127.0.0.1', () => {
  console.log(`Preview with fake data: http://127.0.0.1:${server.address().port}/app/index.html (access key: ${KEY})`);
});
