import { getTodayISO, pad2, sanitizeAmount, sanitizeDate, sanitizeString } from './state.js';

const TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js';
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/heic', 'image/heif']);
const ALLOWED_EXT_RE = /\.(png|jpe?g|webp|heic|heif)$/i;

const MONTHS = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const CATEGORY_RULES = [
  { id: 'food', re: /\b(zomato|swiggy|domino|pizza|kfc|mcdonald|burger|subway|biryani|restaurant|cafe|bakery|dhaba|kitchen|bistro|eats|dining|food|haldiram|barbeque)\b/i },
  { id: 'chai', re: /\b(chai|tea|coffee|starbucks|barista|tapri|samosa|snack|juice|shake|lassi|chaayos|third wave)\b/i },
  { id: 'groceries', re: /\b(dmart|d-mart|blinkit|zepto|instamart|bigbasket|jiomart|reliance fresh|more supermarket|supermarket|kirana|grocer|vegetable|fruit|dairy|milk|amul|mother dairy|nature'?s basket)\b/i },
  { id: 'transport', re: /\b(uber|ola|rapido|metro|irctc|railway|rail|petrol|diesel|fuel|hpcl|bpcl|iocl|indian oil|bharat petroleum|shell|fastag|toll|bus|redbus|auto|cab|indigo|air india|spicejet|flight|parking)\b/i },
  { id: 'shopping', re: /\b(amazon|flipkart|myntra|ajio|meesho|nykaa|zudio|westside|croma|reliance digital|decathlon|h&m|zara|mall|fashion|apparel|shoe|watch|store)\b/i },
  { id: 'bills', re: /\b(airtel|jio|vodafone|\bvi\b|bsnl|electric|electricity|bescom|tata power|adani power|mseb|tneb|gas|indane|bharatgas|hp gas|broadband|wifi|fibernet|act|recharge|dth|tata play|bill|netflix|spotify|hotstar|prime video|youtube)\b/i },
  { id: 'rent', re: /\b(rent|landlord|maintenance|society|nobroker|broker|flat|house|pg|hostel|furniture|ikea|urban company|pepperfry)\b/i },
  { id: 'health', re: /\b(apollo|pharma|pharmacy|medplus|1mg|netmeds|hospital|clinic|doctor|diagnostic|pathology|lab|health|medicine|chemist|dental|optical|lenskart)\b/i },
  { id: 'entertainment', re: /\b(pvr|inox|cinepolis|bookmyshow|movie|cinema|concert|show|steam|playstation|xbox|gaming|event|club)\b/i },
  { id: 'education', re: /\b(udemy|coursera|school|college|university|tuition|coaching|books?|stationery|exam|course|fees?|library|allen|unacademy|pw|physicswallah)\b/i },
];

const NOISE_LINE_RE = /^(paid|sent|completed|success|successful|payment successful|transaction successful|money sent|to|from|powered by|upi|upi transaction|transaction id|utr|ref|reference|debited from|credited|view details|share|repeat|split|done|back|retry|need help|check balance|receipt|paid via|google pay|phonepe|paytm|bhim|amazon pay|cred|\d{1,2}:\d{2}\s*(am|pm)?)$/i;

let cachedTesseract = null;

function parseNumberToken(raw) {
  const cleaned = String(raw || '').replace(/,/g, '').trim();
  const n = parseFloat(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Filter out phone numbers / long reference IDs that sneak in
  if (n > 10000000) return null;
  return sanitizeAmount(n);
}

function extractAmount(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // 1. Highest confidence: explicit currency marker (₹, Rs, Rs., INR)
  const currencyMatches = [];
  const curRe = /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/gi;
  for (const m of text.matchAll(curRe)) {
    const val = parseNumberToken(m[1]);
    if (val !== null) currencyMatches.push(val);
  }
  if (currencyMatches.length > 0) {
    // Most Indian receipts put the main paid total as the largest currency amount (avoid tiny ₹2 platform fee)
    return Math.max(...currencyMatches);
  }

  // 2. Context-based: amount near "Paid", "Sent", "Debited", "Total", "Amount"
  const ctxRe = /(?:paid|sent|debited|total|amount|bill\s*amount)[^0-9]{0,18}([\d,]+(?:\.\d{1,2})?)/gi;
  const ctxMatches = [];
  for (const m of text.matchAll(ctxRe)) {
    const val = parseNumberToken(m[1]);
    if (val !== null) ctxMatches.push(val);
  }
  if (ctxMatches.length > 0) return ctxMatches[0];

  // 3. Fallback: standalone large formatted number on an early top-half line (common when OCR misses '₹')
  for (const line of lines.slice(0, 12)) {
    const m = /^[^0-9a-zA-Z]{0,2}\s*([\d]{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d{2,6}(?:\.\d{1,2})?)\s*$/.exec(line);
    if (m) {
      const val = parseNumberToken(m[1]);
      // Skip likely years (1999..2035) unless decimal present
      if (val !== null && !(val >= 1990 && val <= 2040 && !m[1].includes('.'))) {
        return val;
      }
    }
  }
  return null;
}

function cleanMerchantName(raw) {
  let s = String(raw || '')
    .replace(/^(paid\s+to|sent\s+to|transferred\s+to|payment\s+to|to|merchant)\s*[:\-]?\s*/i, '')
    .replace(/[|•·<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Remove trailing UPI IDs if glued onto same line
  s = s.replace(/\s+[a-z0-9._-]+@[a-z0-9.-]+$/i, '').trim();
  if (s.length < 2) return '';
  if (NOISE_LINE_RE.test(s)) return '';
  if (/^\d[\d\s\-()+]+$/.test(s)) return ''; // phone number only
  if (/^[a-z0-9._-]+@[a-z]+$/i.test(s)) {
    // Convert merchant UPI handle into readable label (e.g. zomato.pay@icici -> zomato)
    s = s.split('@')[0].replace(/[._-]+/g, ' ').trim();
  }
  return sanitizeString(s, 60);
}

function extractPlace(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // 1. Explicit "Paid to / Sent to / Payment to" label (same line or next line)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(?:paid\s+to|sent\s+to|transferred\s+to|payment\s+to|to)\b/i.test(line)) {
      const sameLine = cleanMerchantName(line);
      if (sameLine) return sameLine;
      if (lines[i + 1]) {
        const nextLine = cleanMerchantName(lines[i + 1]);
        if (nextLine) return nextLine;
      }
    }
    const inlineTo = /(?:paid\s+to|sent\s+to|payment\s+to)\s+(.+)/i.exec(line);
    if (inlineTo) {
      const m = cleanMerchantName(inlineTo[1]);
      if (m) return m;
    }
  }

  // 2. Look for first clean capitalized merchant-looking line near top of screenshot
  for (const line of lines.slice(0, 10)) {
    if (NOISE_LINE_RE.test(line)) continue;
    if (/^\d{1,2}[\/\-\s][a-z0-9]+[\/\-\s]\d{2,4}/i.test(line)) continue;
    if (/^[\d₹rs.,\s]+$/i.test(line)) continue;
    if (/(utr|transaction|debited|credited|account|bank|upi|balance|ifsc|masked|xxxx)/i.test(line)) continue;
    if (line.length >= 3 && line.length <= 42 && /[a-zA-Z]{2,}/.test(line)) {
      const cleaned = cleanMerchantName(line);
      if (cleaned) return cleaned;
    }
  }
  return '';
}

function extractDate(text) {
  const nowYear = new Date().getFullYear();

  // 1. DD MMM YYYY (e.g. 21 Dec 2026, 21 December, 2026)
  const dmyText = /\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[a-z]*[,\s]+(\d{4})?\b/i.exec(text);
  if (dmyText) {
    const day = Number(dmyText[1]);
    const month = MONTHS[dmyText[2].toLowerCase()];
    const year = dmyText[3] ? Number(dmyText[3]) : nowYear;
    const candidate = sanitizeDate(`${year}-${pad2(month)}-${pad2(day)}`);
    if (candidate) return candidate;
  }

  // 2. MMM DD, YYYY (e.g. Dec 21, 2026)
  const mdyText = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})[,\s]+(\d{4})?\b/i.exec(text);
  if (mdyText) {
    const month = MONTHS[mdyText[1].toLowerCase()];
    const day = Number(mdyText[2]);
    const year = mdyText[3] ? Number(mdyText[3]) : nowYear;
    const candidate = sanitizeDate(`${year}-${pad2(month)}-${pad2(day)}`);
    if (candidate) return candidate;
  }

  // 3. YYYY-MM-DD
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) {
    const candidate = sanitizeDate(iso[0]);
    if (candidate) return candidate;
  }

  // 4. DD/MM/YYYY or DD-MM-YYYY
  const numDmy = /\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})\b/.exec(text);
  if (numDmy) {
    const candidate = sanitizeDate(`${numDmy[3]}-${pad2(Number(numDmy[2]))}-${pad2(Number(numDmy[1]))}`);
    if (candidate) return candidate;
  }

  return getTodayISO();
}

function extractPaymentMode(text) {
  if (/\b(credit\s*card|debit\s*card|visa|mastercard|rupay|card\s+ending|pos)\b/i.test(text)) return 'Card';
  if (/\b(neft|imps|rtgs|net\s*banking|bank\s*transfer)\b/i.test(text)) return 'Bank';
  if (/\b(paytm\s*wallet|amazon\s*pay\s*balance|mobikwik|freecharge|wallet)\b/i.test(text)) return 'Wallet';
  return 'UPI';
}

function extractRefNote(text) {
  const utr = /\b(?:utr|upi\s*(?:ref|txn|transaction)?\s*(?:id|no\.?)?|ref(?:erence)?\s*(?:id|no\.?)?)\s*[:#\-]?\s*([A-Z0-9]{8,22})/i.exec(text);
  if (utr && utr[1]) {
    return sanitizeString(`Ref: ${utr[1]}`, 80);
  }
  return '';
}

function guessCategory(place, text, categories) {
  const validIds = new Set(categories.map((c) => c.id));
  const combined = `${place} ${text}`;
  for (const rule of CATEGORY_RULES) {
    if (rule.re.test(place) && validIds.has(rule.id)) return rule.id;
  }
  for (const rule of CATEGORY_RULES) {
    if (rule.re.test(combined) && validIds.has(rule.id)) return rule.id;
  }
  return validIds.has('other') ? 'other' : (categories[0]?.id || 'other');
}

/**
 * Parse raw OCR text from Indian UPI / payment confirmation screenshots
 * into structured Pocketry expense fields.
 */
export function parsePaymentReceiptText(rawText, categories = []) {
  const text = String(rawText || '');
  const amount = extractAmount(text);
  const place = extractPlace(text);
  const date = extractDate(text);
  const payment = extractPaymentMode(text);
  const note = extractRefNote(text);
  const category = guessCategory(place, text, categories);
  return {
    amount,
    place,
    date,
    payment,
    note,
    category,
    rawLength: text.trim().length,
  };
}

/**
 * Run OCR strictly on-device inside the browser via Tesseract.js WASM.
 * Images are NEVER uploaded to any server.
 */
export async function scanPaymentScreenshot(file, categories = [], onProgress = () => {}) {
  if (!file) throw new Error('No screenshot selected.');
  const mimeOk = file.type && ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase());
  const extOk = ALLOWED_EXT_RE.test(file.name || '');
  if (!mimeOk && !extOk) {
    throw new Error('Please choose a valid image (PNG, JPG, or WEBP).');
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error('Screenshot is too large (max 10 MB).');
  }

  onProgress({ label: 'Loading scanner (first time only)…', pct: 10 });
  if (!cachedTesseract) {
    cachedTesseract = await import(TESSERACT_CDN);
  }
  const createWorker = cachedTesseract.createWorker || cachedTesseract.default?.createWorker;
  if (typeof createWorker !== 'function') {
    throw new Error('Could not initialize OCR scanner.');
  }

  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text') {
        const pct = 25 + Math.round((m.progress || 0) * 70);
        onProgress({ label: `Reading screenshot… ${Math.round((m.progress || 0) * 100)}%`, pct });
      } else if (m.status) {
        onProgress({ label: 'Preparing on-device OCR…', pct: 18 });
      }
    },
  });

  try {
    const result = await worker.recognize(file);
    const text = result?.data?.text || '';
    onProgress({ label: 'Extracting payment details…', pct: 98 });
    return parsePaymentReceiptText(text, categories);
  } finally {
    await worker.terminate().catch(() => {});
  }
}
