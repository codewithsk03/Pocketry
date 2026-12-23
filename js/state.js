export const DEFAULT_CATEGORIES = [
  { id: 'food', name: 'Food & Dining', emoji: '🍽️', color: '#a67c34' },
  { id: 'groceries', name: 'Groceries', emoji: '🛒', color: '#4c7555' },
  { id: 'transport', name: 'Transport', emoji: '🚗', color: '#6b5344' },
  { id: 'shopping', name: 'Shopping', emoji: '🛍️', color: '#8e5160' },
  { id: 'bills', name: 'Bills & Recharge', emoji: '⚡', color: '#b98f3e' },
  { id: 'rent', name: 'Rent & Home', emoji: '🏠', color: '#7d6c5d' },
  { id: 'health', name: 'Health', emoji: '💊', color: '#a6443d' },
  { id: 'entertainment', name: 'Entertainment', emoji: '🎬', color: '#70586d' },
  { id: 'education', name: 'Education', emoji: '📚', color: '#8d6c45' },
  { id: 'chai', name: 'Chai & Snacks', emoji: '☕', color: '#7b5438' },
  { id: 'other', name: 'Other', emoji: '📦', color: '#8c8075' },
];

export const EMOJI_SUGGESTIONS = [
  '⛽', '🏋️', '🐾', '✈️', '🎁', '💈', '📱', '💻', '🧺', '☕', '🚕', '🏥', '🎉', '🧾', '💰', '🏷️',
];

export const CURRENCIES = [
  { symbol: '₹', label: 'INR (₹)', locale: 'en-IN' },
  { symbol: '$', label: 'USD ($)', locale: 'en-US' },
  { symbol: '€', label: 'EUR (€)', locale: 'de-DE' },
  { symbol: '£', label: 'GBP (£)', locale: 'en-GB' },
  { symbol: 'AED', label: 'AED', locale: 'en-AE' },
];

export const ALLOWED_PAYMENTS = ['UPI', 'Cash', 'Card', 'Bank', 'Wallet'];
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_IMPORT_EXPENSES = 50000;
export const MAX_IMPORT_CATEGORIES = 100;
export const MAX_AMOUNT = 1000000000; // 100 crore cap against absurd overflow

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_24_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function sanitizeString(str, maxLen = 120) {
  return String(str ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .trim()
    .slice(0, maxLen);
}

export function sanitizeColor(color, fallback = '#a67c34') {
  const s = String(color ?? '').trim();
  return HEX_COLOR_RE.test(s) ? s.toLowerCase() : fallback;
}

export function sanitizeId(id, fallbackFn = uid) {
  const s = String(id ?? '').trim();
  return SAFE_ID_RE.test(s) ? s : fallbackFn();
}

export function sanitizePayment(mode) {
  return ALLOWED_PAYMENTS.includes(mode) ? mode : 'UPI';
}

export function sanitizeDate(dateStr) {
  const s = String(dateStr ?? '').trim();
  if (!ISO_DATE_RE.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return s;
}

export function sanitizeTime(timeStr) {
  const s = String(timeStr ?? '').trim();
  if (!s) return '';
  return TIME_24_RE.test(s) ? s : '';
}

export function getCurrentTime24() {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatTime12h(time24) {
  const clean = sanitizeTime(time24);
  if (!clean) return '';
  const [h, m] = clean.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${pad2(m)} ${ampm}`;
}

export function getExpenseDisplayTime(exp) {
  if (!exp) return '';
  if (exp.time && TIME_24_RE.test(String(exp.time))) {
    return formatTime12h(exp.time);
  }
  const ts = Number(exp.createdAt);
  if (Number.isFinite(ts) && ts > 0) {
    const d = new Date(ts);
    return formatTime12h(`${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
  }
  return '';
}

export function getExpenseTime24(exp) {
  if (!exp) return '';
  if (exp.time && TIME_24_RE.test(String(exp.time))) return String(exp.time);
  const ts = Number(exp.createdAt);
  if (Number.isFinite(ts) && ts > 0) {
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  return '';
}

export function buildTimestampFromDateTime(isoDate, time24, fallback = Date.now()) {
  const cleanDate = sanitizeDate(isoDate);
  const cleanTime = sanitizeTime(time24);
  if (!cleanDate || !cleanTime) return fallback;
  const [y, mo, d] = cleanDate.split('-').map(Number);
  const [h, mi] = cleanTime.split(':').map(Number);
  const dt = new Date(y, mo - 1, d, h, mi, 0, 0);
  return Number.isFinite(dt.getTime()) && dt.getTime() > 0 ? dt.getTime() : fallback;
}

export function sanitizeAmount(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_AMOUNT) return null;
  return Math.round(n * 100) / 100;
}

export function sanitizeExpense(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const amount = sanitizeAmount(raw.amount);
  const date = sanitizeDate(raw.date);
  const place = sanitizeString(raw.place, 80);
  if (amount === null || !date || !place) return null;
  const now = Date.now();
  return {
    id: sanitizeId(raw.id),
    amount,
    place,
    category: sanitizeId(raw.category, () => 'other'),
    date,
    time: sanitizeTime(raw.time),
    payment: sanitizePayment(raw.payment),
    note: sanitizeString(raw.note, 160),
    createdAt: Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : now,
  };
}

export function sanitizeCategory(raw, idx = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const name = sanitizeString(raw.name, 24);
  if (!name) return null;
  return {
    id: sanitizeId(raw.id, () => `cat_${uid().slice(0, 8)}`),
    name,
    emoji: sanitizeString(raw.emoji, 8) || '🏷️',
    color: sanitizeColor(raw.color),
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : idx,
  };
}

export function sanitizeSettings(raw, base = DEFAULT_SETTINGS) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...base };
  const allowedCurrencies = new Set(CURRENCIES.map((c) => c.symbol));
  const currency = allowedCurrencies.has(raw.currency) ? raw.currency : base.currency;
  const budgetNum = Number(raw.monthlyBudget);
  const monthlyBudget = Number.isFinite(budgetNum) && budgetNum >= 0 && budgetNum <= MAX_AMOUNT
    ? Math.round(budgetNum * 100) / 100
    : base.monthlyBudget;
  const theme = raw.theme === 'dark' ? 'dark' : 'light';
  const lastBackupAt = typeof raw.lastBackupAt === 'string' && !Number.isNaN(Date.parse(raw.lastBackupAt))
    ? raw.lastBackupAt
    : null;
  return {
    currency,
    monthlyBudget,
    theme,
    lastBackupAt,
    installDismissed: Boolean(raw.installDismissed),
    hideAmounts: Boolean(raw.hideAmounts),
  };
}

/**
 * Safely parse JSON while stripping prototype-pollution keys (__proto__, constructor, prototype).
 */
export function safeJsonParse(text) {
  return JSON.parse(text, (key, value) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return undefined;
    }
    return value;
  });
}

export const DEFAULT_SETTINGS = {
  currency: '₹',
  monthlyBudget: 0,
  theme: 'light',
  lastBackupAt: null,
  installDismissed: false,
  hideAmounts: false,
};

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function getTodayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function getMonthKey(year, monthIndex) {
  return `${year}-${pad2(monthIndex + 1)}`;
}

export function getDaysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

export function formatMonthLabel(year, monthIndex) {
  return new Date(year, monthIndex, 1).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });
}

export function formatDateHeading(isoDate) {
  const today = getTodayISO();
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const yest = new Date();
  yest.setDate(yest.getDate() - 1);
  const yestISO = `${yest.getFullYear()}-${pad2(yest.getMonth() + 1)}-${pad2(yest.getDate())}`;

  const short = dt.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  if (isoDate === today) return `Today · ${short}`;
  if (isoDate === yestISO) return `Yesterday · ${short}`;
  return short;
}

export function formatMoney(amount, currency = '₹', compact = false) {
  const num = Number(amount) || 0;
  const cfg = CURRENCIES.find((c) => c.symbol === currency) || CURRENCIES[0];
  if (compact && Math.abs(num) >= 100000 && cfg.symbol === '₹') {
    return `${cfg.symbol}${(num / 100000).toFixed(1)}L`;
  }
  if (compact && Math.abs(num) >= 10000) {
    return `${cfg.symbol}${(num / 1000).toFixed(1)}k`;
  }
  const hasDecimals = Math.abs(num % 1) > 0.004;
  const formatted = new Intl.NumberFormat(cfg.locale, {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  }).format(num);
  return cfg.symbol === 'AED' ? `AED ${formatted}` : `${cfg.symbol}${formatted}`;
}

export function uid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `id_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function expensesToCSV(expenses, categories) {
  const catMap = new Map(categories.map((c) => [c.id, c.name]));
  const esc = (v) => {
    let s = String(v ?? '').replace(CONTROL_CHARS_RE, '');
    // Prevent CSV formula injection when opened in Excel / Google Sheets
    if (/^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['Date', 'Time', 'Amount', 'Where', 'Category', 'Payment Mode', 'Note'];
  const rows = [...expenses]
    .sort((a, b) => b.date.localeCompare(a.date) || (getExpenseTime24(b) || '').localeCompare(getExpenseTime24(a) || '') || (b.createdAt || 0) - (a.createdAt || 0))
    .map((e) => [
      e.date,
      getExpenseDisplayTime(e),
      Number(e.amount).toFixed(2),
      e.place,
      catMap.get(e.category) || e.category,
      e.payment || 'UPI',
      e.note || '',
    ]);
  return [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
}

export function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
