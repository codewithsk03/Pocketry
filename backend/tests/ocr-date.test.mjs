import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const stateSrc = fs.readFileSync(path.resolve(__dirname, '../../frontend/js/state.js'), 'utf8');
const ocrSrc = fs.readFileSync(path.resolve(__dirname, '../../frontend/js/ocr.js'), 'utf8');

const { sanitizeDate, getTodayISO, pad2 } = new Function(
  `${stateSrc.replace(/^export /gm, '')}\nreturn { sanitizeDate, getTodayISO, pad2 };`,
)();

const monthsMatch = ocrSrc.match(/const MONTHS = \{[\s\S]*?\};/);
const dateMatch = ocrSrc.match(/function extractDate\(text\) \{[\s\S]*?\n\}/);
const extractDate = new Function(
  'pad2',
  'sanitizeDate',
  'getTodayISO',
  `${monthsMatch[0]}\n${dateMatch[0]}\nreturn extractDate;`,
)(pad2, sanitizeDate, getTodayISO);

test('extractDate parses full, short-year, bare, and numeric Indian receipt dates', () => {
  const yr = new Date().getFullYear();
  assert.equal(extractDate('Paid on 24 Dec 2026'), '2026-12-24');
  assert.equal(extractDate("Paid on 25 Dec '26"), '2026-12-25');
  assert.equal(extractDate('Paid on 24 Dec, 7:15 PM'), `${yr}-12-24`);
  assert.equal(extractDate('23 Dec'), `${yr}-12-23`);
  assert.equal(extractDate('Dec 23'), `${yr}-12-23`);
  assert.equal(extractDate("Dec 25, '26"), '2026-12-25');
  assert.equal(extractDate('25/12/2026'), '2026-12-25');
  assert.equal(extractDate('2026-12-25'), '2026-12-25');
});
