import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const stateSrc = fs.readFileSync(path.resolve(__dirname, '../../frontend/js/state.js'), 'utf8');
const {
  sanitizeAmount,
  sanitizeDate,
  sanitizeTime,
  sanitizeExpense,
  sanitizeSettings,
  safeJsonParse,
  escapeHtml,
  expensesToCSV,
  getTodayISO,
} = new Function(
  `${stateSrc.replace(/^export /gm, '')}\nreturn { sanitizeAmount, sanitizeDate, sanitizeTime, sanitizeExpense, sanitizeSettings, safeJsonParse, escapeHtml, expensesToCSV, getTodayISO };`,
)();

test('getTodayISO uses local calendar date', () => {
  const d = new Date();
  const expected = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.equal(getTodayISO(), expected);
});

test('sanitizeAmount rejects invalid, negative, zero, and oversized values', () => {
  assert.equal(sanitizeAmount(195.556), 195.56);
  assert.equal(sanitizeAmount(0), null);
  assert.equal(sanitizeAmount(-10), null);
  assert.equal(sanitizeAmount(NaN), null);
  assert.equal(sanitizeAmount(1e12), null);
});

test('sanitizeDate enforces format and real calendar dates', () => {
  assert.equal(sanitizeDate('2026-12-24'), '2026-12-24');
  assert.equal(sanitizeDate('2026-02-30'), null);
  assert.equal(sanitizeDate('24-12-2026'), null);
  assert.equal(sanitizeDate(''), null);
});

test('sanitizeTime accepts strict 24h HH:MM only', () => {
  assert.equal(sanitizeTime('09:05'), '09:05');
  assert.equal(sanitizeTime('23:59'), '23:59');
  assert.equal(sanitizeTime('24:00'), '');
  assert.equal(sanitizeTime('12.50'), '');
  assert.equal(sanitizeTime(''), '');
});

test('sanitizeSettings preserves monthlyBudget=0 and rejects bad currencies', () => {
  const s = sanitizeSettings({ monthlyBudget: 0, currency: 'BTC', theme: 'dark' });
  assert.equal(s.monthlyBudget, 0);
  assert.equal(s.currency, '₹');
  assert.equal(s.theme, 'dark');
});

test('safeJsonParse strips prototype pollution keys', () => {
  const parsed = safeJsonParse('{"ok":true,"__proto__":{"polluted":true},"constructor":{"bad":1}}');
  assert.equal(parsed.ok, true);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.hasOwn(parsed, '__proto__'), false);
  assert.equal(Object.hasOwn(parsed, 'constructor'), false);
});

test('escapeHtml neutralizes XSS characters', () => {
  assert.equal(
    escapeHtml('<script>alert("x")</script>'),
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;',
  );
});

test('expensesToCSV neutralizes spreadsheet formula injection (CWE-1236)', () => {
  const exp = sanitizeExpense({
    id: 't1',
    amount: 100,
    place: '=CMD|" /C calc"!A0',
    category: 'food',
    date: '2026-12-24',
    time: '14:30',
    payment: 'UPI',
    note: '+SUM(1,2)',
  });
  const csv = expensesToCSV([exp], [{ id: 'food', name: 'Food' }]);
  assert(csv.includes('"\'=CMD|"" /C calc""!A0"'), 'formula prefix missing on place');
  assert(csv.includes("'+SUM(1,2)"), 'formula prefix missing on note');
  assert(csv.includes('2:30 PM') || csv.includes('14:30'), 'time column missing');
});
