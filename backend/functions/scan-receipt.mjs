import {
  checkScanRateLimit,
  getClientIp,
  isRedisConfigured,
  redisGetJson,
  redisSetJson,
  sha256Hex,
} from './lib/redis.mjs';

const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';
const MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const CACHE_TTL_SECONDS = 86400; // 24h cache-aside TTL for extracted receipt JSON (no image bytes stored)
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_PAYMENTS = new Set(['UPI', 'Cash', 'Card', 'Bank', 'Wallet']);
const MAX_BASE64_CHARS = 8 * 1024 * 1024; // ~6 MB decoded image
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_24_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function isAllowedOrigin(req) {
  const origin = req.headers.get('origin');
  if (!origin) return true; // Same-origin fetch in some browsers omits Origin
  try {
    const reqUrl = new URL(req.url);
    const originUrl = new URL(origin);
    if (originUrl.host === reqUrl.host) return true;
    const host = originUrl.hostname.toLowerCase();
    return host === 'pocketry.netlify.app' || host === 'localhost' || host === '127.0.0.1';
  } catch {
    return false;
  }
}

function extractOutputText(data) {
  const steps = Array.isArray(data?.steps) ? data.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue;
    const text = step.content
      .filter((c) => c?.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('');
    if (text.trim()) return text.trim();
  }
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  return '';
}

function sanitizeOutput(raw, allowedCategoryIds) {
  const amountNum = Number(raw?.amount);
  const amount = Number.isFinite(amountNum) && amountNum > 0 && amountNum <= 1000000000
    ? Math.round(amountNum * 100) / 100
    : null;

  const place = String(raw?.place ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 80);

  const dateRaw = String(raw?.date ?? '').trim();
  const date = ISO_DATE_RE.test(dateRaw) ? dateRaw : '';

  const timeRaw = String(raw?.time ?? '').trim();
  const time = TIME_24_RE.test(timeRaw) ? timeRaw : '';

  const payRaw = String(raw?.payment ?? '').trim();
  const payment = ALLOWED_PAYMENTS.has(payRaw) ? payRaw : 'UPI';

  const catRaw = String(raw?.category ?? '').trim();
  const category = SAFE_ID_RE.test(catRaw) && allowedCategoryIds.has(catRaw)
    ? catRaw
    : (allowedCategoryIds.has('other') ? 'other' : '');

  return { amount, place, date, time, payment, category, note: '' };
}

async function callGemini({ apiKey, model, base64, mimeType, categoriesList, todayISO }) {
  const categoryPrompt = categoriesList.length
    ? categoriesList.map((c) => `${c.id} (${c.name})`).join(', ')
    : 'food, groceries, transport, shopping, bills, rent, health, entertainment, education, chai, other';
  const todayYear = todayISO.slice(0, 4);
  const shortYear = todayYear.slice(2);

  const prompt = [
    'You are reading an Indian payment screenshot or receipt (e.g. PhonePe, Google Pay, Paytm, super.money, BHIM, Amazon Pay, CRED, Navi, Slice, bank SMS/receipt, printed bill).',
    `Today's date is ${todayISO} (current year ${todayYear}). If a screenshot shows day and month without a year (e.g. "24 Dec"), ALWAYS use year ${todayYear} — never guess a past year. Treat 2-digit years like '${shortYear} as ${todayYear}.`,
    'Extract ONLY the actual PAYMENT transaction details as JSON:',
    '- amount: exact numeric amount PAID (number, no ₹ symbol or commas). Read every digit carefully (do NOT confuse ₹ with 7, 2 with 3, or 6 with 8). IGNORE cashback, reward, savings, balance, platform fee, GST, discount, network speed, or percentage numbers. Return null if unreadable.',
    '- place: exact merchant, shop, app, or person name paid TO (e.g. "Vishal General Store", "Zomato", "Rahul Sharma"). IGNORE phone status bar, cashback messages, bank names, UPI ref/transaction codes, or "Paid to" prefix. Return "" if unreadable.',
    '- date: payment date in YYYY-MM-DD format. Return "" if not visible.',
    '- time: exact PAYMENT time in 24-hour HH:MM format from the receipt body (NOT the phone top status bar clock!). Return "" if not visible on the receipt.',
    '- payment: one of "UPI", "Cash", "Card", "Bank", "Wallet". Default "UPI".',
    `- category: best matching id from: ${categoryPrompt}. Use "other" if unsure.`,
  ].join('\n');

  const schema = {
    type: 'object',
    properties: {
      amount: { type: ['number', 'null'], description: 'Exact numeric amount paid, or null if not readable.' },
      place: { type: 'string', description: 'Merchant or recipient name paid to, or empty string.' },
      date: { type: 'string', description: 'Payment date in YYYY-MM-DD format, or empty string.' },
      time: { type: 'string', description: 'Payment time in 24-hour HH:MM format (not phone status bar), or empty string.' },
      payment: { type: 'string', enum: ['UPI', 'Cash', 'Card', 'Bank', 'Wallet'] },
      category: { type: 'string', description: 'Best matching category id.' },
    },
    required: ['amount', 'place', 'date', 'time', 'payment', 'category'],
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 14000);
  try {
    const res = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
        'Api-Revision': API_REVISION,
      },
      body: JSON.stringify({
        model,
        store: false,
        input: [
          { type: 'text', text: prompt },
          { type: 'image', data: base64, mime_type: mimeType },
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema,
        },
      }),
    });
    return res;
  } finally {
    clearTimeout(timeout);
  }
}

export default async (req) => {
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }
  if (!isAllowedOrigin(req)) {
    return jsonResponse({ error: 'Forbidden origin' }, 403);
  }

  const apiKey = (globalThis.process?.env?.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return jsonResponse({ fallback: true, reason: 'unconfigured' }, 503);
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const mimeType = String(body?.mimeType || '').toLowerCase().trim();
  const base64 = String(body?.imageBase64 || '').replace(/^data:image\/[a-z+]+;base64,/i, '').trim();

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return jsonResponse({ error: 'Unsupported image type' }, 400);
  }
  if (!base64 || base64.length > MAX_BASE64_CHARS || !/^[A-Za-z0-9+/=]+$/.test(base64)) {
    return jsonResponse({ error: 'Invalid or oversized image' }, 400);
  }

  const rawCats = Array.isArray(body?.categories) ? body.categories.slice(0, 40) : [];
  const categoriesList = rawCats
    .map((c) => ({
      id: String(c?.id || '').trim(),
      name: String(c?.name || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 32),
    }))
    .filter((c) => SAFE_ID_RE.test(c.id) && c.name);
  const allowedCategoryIds = new Set(categoriesList.map((c) => c.id));

  const rawToday = String(body?.todayISO || '').trim();
  const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
  const serverTodayISO = istNow.toISOString().slice(0, 10);
  const todayISO = ISO_DATE_RE.test(rawToday) ? rawToday : serverTodayISO;

  // 1. Distributed Redis rate limiting (fail-open if Upstash env vars are not set)
  const ipHash = await sha256Hex(getClientIp(req));
  const perMinute = Math.max(1, Math.min(60, Number(globalThis.process?.env?.SCAN_RATE_LIMIT_PER_MIN) || 8));
  const perDay = Math.max(1, Math.min(500, Number(globalThis.process?.env?.SCAN_RATE_LIMIT_PER_DAY) || 30));
  const limit = await checkScanRateLimit(ipHash, { perMinute, perDay });
  if (!limit.allowed) {
    return jsonResponse(
      { fallback: true, reason: 'rate_limit', scope: limit.scope },
      429,
      {
        'Retry-After': String(limit.retryAfterSec || 60),
        'X-RateLimit-Remaining': String(limit.remainingDay ?? 0),
      },
    );
  }

  // 2. Cache-aside lookup in Redis (hashes image bytes; never stores raw receipt image!)
  let cacheKey = '';
  if (isRedisConfigured()) {
    const catSig = categoriesList.map((c) => c.id).sort().join(',');
    const imgHash = await sha256Hex(`${todayISO}|${mimeType}|${catSig}|${base64}`);
    cacheKey = `ocr:v1:${imgHash}`;
    const cached = await redisGetJson(cacheKey);
    if (cached && typeof cached === 'object') {
      const safeCached = sanitizeOutput(cached, allowedCategoryIds);
      return jsonResponse(
        { ok: true, engine: 'vision-cache', cached: true, data: safeCached },
        200,
        {
          'X-Cache': 'HIT',
          ...(limit.enabled ? { 'X-RateLimit-Remaining': String(limit.remainingDay) } : {}),
        },
      );
    }
  }

  let lastStatus = 502;
  for (const model of MODELS) {
    try {
      const apiRes = await callGemini({ apiKey, model, base64, mimeType, categoriesList, todayISO });
      lastStatus = apiRes.status;
      if (apiRes.status === 429 || apiRes.status >= 500) {
        continue; // Retry with next lightweight model
      }
      if (!apiRes.ok) {
        return jsonResponse({ fallback: true, reason: 'upstream_error' }, 502);
      }
      const data = await apiRes.json();
      const outText = extractOutputText(data);
      if (!outText) continue;

      let parsed;
      try {
        parsed = JSON.parse(outText);
      } catch {
        const cleaned = outText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        parsed = JSON.parse(cleaned);
      }
      const safeData = sanitizeOutput(parsed, allowedCategoryIds);
      if (cacheKey) {
        await redisSetJson(cacheKey, safeData, CACHE_TTL_SECONDS);
      }
      return jsonResponse(
        { ok: true, engine: 'vision', cached: false, data: safeData },
        200,
        {
          'X-Cache': cacheKey ? 'MISS' : 'BYPASS',
          ...(limit.enabled ? { 'X-RateLimit-Remaining': String(limit.remainingDay) } : {}),
        },
      );
    } catch {
      continue;
    }
  }

  return jsonResponse({ fallback: true, reason: lastStatus === 429 ? 'rate_limit' : 'unavailable' }, 503);
};
