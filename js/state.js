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
  const header = ['Date', 'Amount', 'Where', 'Category', 'Payment Mode', 'Note'];
  const rows = [...expenses]
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0))
    .map((e) => [
      e.date,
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

export function buildDemoExpenses(year, monthIndex) {
  const maxDay = Math.min(getDaysInMonth(year, monthIndex), new Date().getDate());
  const mkDate = (d) => `${year}-${pad2(monthIndex + 1)}-${pad2(Math.max(1, Math.min(d, maxDay)))}`;

  const prev = new Date(year, monthIndex - 1, 1);
  const py = prev.getFullYear();
  const pm = prev.getMonth();
  const mkPrevDate = (d) => `${py}-${pad2(pm + 1)}-${pad2(Math.max(1, Math.min(d, getDaysInMonth(py, pm))))}`;

  const samples = [
    { d: mkDate(maxDay), amount: 45, place: 'Tapri Chai & Samosa', category: 'chai', payment: 'UPI', note: 'Evening break' },
    { d: mkDate(maxDay), amount: 280, place: 'Zomato — Lunch Bowl', category: 'food', payment: 'UPI', note: 'Office lunch' },
    { d: mkDate(maxDay - 1), amount: 1450, place: 'D-Mart Groceries', category: 'groceries', payment: 'Card', note: 'Weekly ration & fruits' },
    { d: mkDate(maxDay - 1), amount: 60, place: 'Delhi Metro Recharge', category: 'transport', payment: 'UPI', note: '' },
    { d: mkDate(maxDay - 2), amount: 799, place: 'Airtel Wi-Fi Bill', category: 'bills', payment: 'UPI', note: 'Monthly broadband' },
    { d: mkDate(maxDay - 3), amount: 340, place: 'PVR Snacks', category: 'entertainment', payment: 'Card', note: 'Weekend movie' },
    { d: mkDate(maxDay - 4), amount: 520, place: 'Apollo Pharmacy', category: 'health', payment: 'UPI', note: 'Vitamins' },
    { d: mkDate(maxDay - 5), amount: 1299, place: 'Myntra T-Shirt', category: 'shopping', payment: 'Card', note: '' },
    { d: mkDate(maxDay - 6), amount: 8500, place: 'Room Rent', category: 'rent', payment: 'Bank', note: 'Monthly rent' },
    { d: mkDate(maxDay - 7), amount: 420, place: 'Petrol Pump', category: 'transport', payment: 'Cash', note: 'Bike tank' },
    // Last month entries so the Last Month Recap & Top 3 card can be previewed immediately
    { d: mkPrevDate(2), amount: 8500, place: 'Room Rent', category: 'rent', payment: 'Bank', note: 'Last month rent' },
    { d: mkPrevDate(8), amount: 2950, place: 'D-Mart Groceries', category: 'groceries', payment: 'Card', note: 'Monthly kitchen stock' },
    { d: mkPrevDate(14), amount: 1840, place: 'Swiggy Dinner', category: 'food', payment: 'UPI', note: 'Weekend orders' },
    { d: mkPrevDate(19), amount: 1260, place: 'Electricity Bill', category: 'bills', payment: 'UPI', note: 'Home bill' },
    { d: mkPrevDate(24), amount: 950, place: 'Petrol Pump', category: 'transport', payment: 'Cash', note: 'Bike fuel' },
  ];
  const now = Date.now();
  return samples.map((s, idx) => ({
    id: uid(),
    amount: s.amount,
    place: s.place,
    category: s.category,
    date: s.d,
    payment: s.payment,
    note: s.note,
    createdAt: now - idx * 1000,
    updatedAt: now - idx * 1000,
  }));
}
