import { getTodayISO, pad2, sanitizeAmount, sanitizeDate, sanitizeString, sanitizeTime } from './state.js';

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

const NOISE_LINE_RE = /^(paid|sent|completed|success|successful|successfully paid|payment successful|transaction successful|payment completed|transaction completed|transaction details|money sent|to|from|powered by|upi|upi id|upi transaction|transaction id|txn id|utr|ref|reference|reference id|reference no|upi ref|upi ref no|debited from|credited|credited to|view details|share|share receipt|repeat|split|split expense|done|back|retry|need help|help|support|check balance|receipt|paid via|paid securely|google pay|gpay|phonepe|paytm|bhim|amazon pay|cred|super\.money|navi|slice|pay again|send again|add note|message|bank transfer|\d{1,2}:\d{2}\s*(am|pm)?)$/i;

const STATUS_BAR_RE = /(\b\d{1,3}\s*%\s*$|\b(5g\+?|4g\+?|3g|lte|volte|wifi|kb\/s|mb\/s)\b|^\d{1,2}:\d{2}\b.{0,30}\d{1,2}\s*%)/i;

const REF_SKIP_WORDS = /^(reference|transaction|successful|completed|available|transfer|payment|details|number|receipt|account|balance|message|merchant)$/i;

let cachedTesseract = null;

function parseNumberToken(raw) {
  const cleaned = String(raw || '').replace(/,/g, '').replace(/\s+/g, '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const n = parseFloat(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Filter out phone numbers / long reference IDs that sneak in
  if (n > 10000000) return null;
  return sanitizeAmount(n);
}

const RECEIPT_DATE_WORD_RE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|today|yesterday|paid|completed|sent)\b/i;

function isLikelyStatusBarLine(line) {
  const s = String(line || '').trim();
  if (!s) return true;
  if (STATUS_BAR_RE.test(s)) return true;
  // Never treat a real payment date/timestamp line (e.g. "23 Dec 26 | 2:15 PM" or "02:15 PM, 23 Dec") as status bar
  if (RECEIPT_DATE_WORD_RE.test(s)) return false;
  // Detect OCR'd icon-bar soup like "2:35 ut Wa See? 56+ tl il J 18%"
  if (/^\d{1,2}:\d{2}\b/.test(s) && s.split(/\s+/).length >= 3) return true;
  const tokens = s.split(/\s+/).filter(Boolean);
  if (tokens.length >= 4) {
    const shortOrJunk = tokens.filter((t) => t.length <= 2 || /[?+%\\|=<>^~_]/.test(t)).length;
    if (shortOrJunk / tokens.length >= 0.6) return true;
  }
  return false;
}

function normalizeMisreadRupeeToken(rawToken, cleanText) {
  const s = String(rawToken || '').trim();
  // On Indian UPI receipts (super.money, Paytm, PhonePe, GPay), Tesseract 'eng' often reads bold '₹' as leading '7'
  // (e.g. ₹195 -> 7195). Genuine amounts >= 1,000 normally include a comma (7,195) or explicit ₹/Rs marker.
  const m = /^7(\d{2,4}(?:\.\d{1,2})?)$/.exec(s);
  if (!m) return s;
  const stripped = m[1];
  const strippedNum = parseFloat(stripped);
  if (!Number.isFinite(strippedNum) || strippedNum < 1) return s;

  // Strong proof 1: stripped amount appears verbatim somewhere else in the receipt
  const escaped = stripped.replace('.', '\\.');
  if (new RegExp(`(?<!\\d)${escaped}(?!\\d)`).test(cleanText)) {
    return stripped;
  }

  // Strong proof 2: 4-digit unformatted "7xxx" (e.g. 7195) on an Indian UPI/cashback screenshot
  const isUpiReceipt = /\b(upi|paid|payment|cashback|earned|debited|super\.money|phonepe|paytm|google\s*pay|gpay|bhim|cred|successful|completed)\b/i.test(cleanText);
  if (isUpiReceipt && /^7\d{3}(?:\.\d{1,2})?$/.test(s) && strippedNum >= 10) {
    return stripped;
  }
  return s;
}

function extractAmount(text) {
  const rawLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const lines = rawLines.filter((l) => !isLikelyStatusBarLine(l));
  const cleanText = lines.join('\n');
  const nonPaymentLineRe = /\b(cashback|earned|reward|rewards|saved|savings|discount|offer|offers|bonus|wallet\s*balance|available\s*balance|closing\s*balance|coins|supercoins|points|fee|convenience|gst|tax|kb\/s|mb\/s)\b/i;
  const paymentLines = lines.filter((l) => !nonPaymentLineRe.test(l));
  const paymentText = paymentLines.join('\n');

  // 1. Highest confidence: explicit currency marker (₹, Rs, Rs., INR, plus common OCR lookalikes ¥ £ €)
  // Ignore cashback/reward/balance/fee lines so e.g. "Earned ₹0.41 cashback" doesn't beat hero "7195" (₹195)
  const currencyMatches = [];
  const curRe = /(?:₹|rs\.?|inr|¥|£|€)\s*([\d,]+(?:\.\d{1,2})?)/gi;
  for (const m of paymentText.matchAll(curRe)) {
    const val = parseNumberToken(m[1]);
    if (val !== null) currencyMatches.push(val);
  }
  if (currencyMatches.length > 0) {
    // Most Indian receipts put the main paid total as the largest currency amount (avoid tiny ₹2 platform fee)
    return Math.max(...currencyMatches);
  }

  // 2. Context-based: amount near "Paid", "Sent", "Debited", "Total", "Amount"
  // Exclude date/time/recipient phrases like "Paid on 23 Dec", "Paid at 2:15 PM", "Paid to Shop 1"
  const ctxRe = /(?:paid(?!\s+(?:on|at|to|via|by|using|from)\b)|sent(?!\s+(?:on|at|to|via|by|using|from)\b)|debited(?!\s+(?:on|at|from)\b)|total|amount|bill\s*amount)[^0-9\n]{0,18}([\d,]+(?:\.\d{1,2})?)/gi;
  const ctxTrailingSkipRe = /^\s*(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?\b|[:\/\-]|%|[ap]\.?m\.?\b)/i;
  const ctxMatches = [];
  for (const m of paymentText.matchAll(ctxRe)) {
    const after = paymentText.slice(m.index + m[0].length, m.index + m[0].length + 14);
    if (ctxTrailingSkipRe.test(after)) continue;
    const rawNum = m[1].includes(',') ? m[1] : normalizeMisreadRupeeToken(m[1], cleanText);
    const val = parseNumberToken(rawNum);
    if (val !== null) ctxMatches.push(val);
  }
  if (ctxMatches.length > 0) return Math.max(...ctxMatches);

  // 3. Fallback: standalone amount line where Tesseract misread ₹ as F/R/T/Z/7/=/•/etc. or dropped ₹ completely
  const heroCandidates = [];
  for (const line of paymentLines.slice(0, 18)) {
    // Skip lines that look like dates, times, percentages, or phone numbers
    if (/\d{1,2}:\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b|%/i.test(line)) {
      continue;
    }
    const m = /^(?:[₹RsFfRrTtZz¥£€=•·*—–\-+]\s*)?([\d]{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d{1,7}(?:\.\d{1,2}))\s*$/.exec(line)
      || /^(?:[₹¥£€]|rs\.?|inr|[FfRrZz=—–\-])\s*([\d]{1,7})\s*$/i.exec(line)
      || /^([\d]{2,6})\s*$/.exec(line);
    if (m) {
      const normalized = m[1].includes(',') ? m[1] : normalizeMisreadRupeeToken(m[1], cleanText);
      const val = parseNumberToken(normalized);
      if (val === null) continue;
      // Skip likely years (1990..2040) unless decimal or comma is present
      const hasFormat = normalized.includes('.') || normalized.includes(',');
      if (val >= 1990 && val <= 2040 && !hasFormat) continue;
      heroCandidates.push({ val, hasFormat });
    }
  }
  if (heroCandidates.length > 0) {
    // Prefer largest candidate so small decimal noise (e.g. "68.67" / "0.41") never beats hero "195"
    return Math.max(...heroCandidates.map((c) => c.val));
  }

  // 4. Last fallback: explicit "amount" token with a misread single prefix on same line as checkmark garbage
  for (const line of lines.slice(0, 14)) {
    if (/\d{1,2}:\d{2}|\d{1,2}[\/\-]\d{1,2}|%|xx|xxxx|\*{2,}/i.test(line)) continue;
    const m = /(?:^|\s)[₹¥£€]\s*([\d,]+(?:\.\d{1,2})?)(?:\s|$)/.exec(line)
      || /\b(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?)\b/.exec(line);
    if (m) {
      const val = parseNumberToken(m[1]);
      if (val !== null) return val;
    }
  }
  return null;
}

const CODE_LIKE_RE = /^(?:[A-Z]{2,6}\d{3,}[A-Z0-9]*|\d{3,}[A-Z]+[A-Z0-9]*|(?=[A-Z0-9]*\d{2,})[A-Z0-9]{10,}|(?:TXN|UTR|REF|ORD|ORDER|ID|NO|PAY|INV|BILL)[A-Z0-9_-]*\d[A-Z0-9_-]*)$/i;
const UPI_ID_RE = /[a-z0-9._-]{2,}@[a-z]{2,}/i;
const BANK_NOISE_RE = /\b(hdfc|icici|sbi|state\s*bank|axis|kotak|pnb|canara|bob|bank\s*of|union\s*bank|indusind|yes\s*bank|idfc|federal\s*bank|rbl|paytm\s*payments|airtel\s*payments|jio\s*payments|savings?\s*a\/c|current\s*a\/c|a\/c|ac\s*no|ifsc|utr|rrn|txn|transaction|reference|ref\s*no|order\s*id|debited|credited|account|balance|masked|xxxx|google\s*pay|phonepe|paytm|bhim|cred|amazon\s*pay|super\.money|successfully|completed|powered\s*by|verified|merchant\s*id|paid\s*from|paid\s*via|paid\s*using|secure\s*payment|money\s*sent|sent\s*using|upi\s*id|upi\s*pin|upi\s*ref|check\s*balance|need\s*help|view\s*details|cashback|earned|reward|rewards|scratch|voucher|coupon|coins|supercoins|points|offer|offers|discount|congrat|congrats|congratulations|lucky|jackpot|refer|invite|promo|bonus|saved|you\s+have)\b/i;

function isCodeLikeToken(s) {
  const trimmed = String(s || '').trim();
  if (!trimmed) return true;
  const hasSpaces = /\s/.test(trimmed);
  if (!hasSpaces) {
    if (CODE_LIKE_RE.test(trimmed)) return true;
    const digits = (trimmed.match(/\d/g) || []).length;
    if (digits >= 3 && trimmed.length >= 6) return true;
    return false;
  }
  // Reject multi-token lines where every token contains digits (e.g. "1234 5678 9012" or "ORD123 456")
  const tokens = trimmed.split(/\s+/);
  if (tokens.length > 0 && tokens.every((t) => /\d/.test(t))) return true;
  return false;
}

function cleanMerchantName(raw) {
  let s = String(raw || '')
    .replace(/^[\\\/\-_•·*:,;'"~`]+/, '')
    .replace(/^(paid\s+to|sent\s+to|money\s+sent\s+to|transferred\s+to|payment\s+to|paid\s+at|recipient|receiver|beneficiary|payee|merchant|to)\s*[:\-]?\s*/i, '')
    .replace(/[|•·<>]+/g, ' ')
    // Strip trailing currency/amounts glued to the same line (e.g. "Zomato ₹349")
    .replace(/\s*(?:₹|rs\.?|inr|¥|£|€)\s*[\d,]+(?:\.\d{1,2})?.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Remove trailing UPI IDs if glued onto same line
  s = s.replace(/\s+[a-z0-9._-]+@[a-z0-9.-]+$/i, '').trim();
  if (s.length < 2) return '';
  if (/%/.test(s)) return ''; // reject promo/cashback/battery percentages
  if (NOISE_LINE_RE.test(s)) return '';
  if (isLikelyStatusBarLine(s)) return '';
  if (isCodeLikeToken(s)) return '';
  if (/^\d[\d\s\-()+%]+$/.test(s)) return ''; // phone number / percent only
  if (/^[a-z0-9._-]+@[a-z]+$/i.test(s)) {
    const local = s.split('@')[0].replace(/[._-]+/g, ' ').trim();
    // Don't turn phone-number UPI IDs (9876543210@ybl) into a fake name
    if (/^\d+$/.test(local.replace(/\s+/g, '')) || local.length < 2) return '';
    s = local;
  }
  if (BANK_NOISE_RE.test(s)) return '';
  // Reject strings that contain lots of non-letter symbols (e.g. OCR noise)
  const letters = (s.match(/[a-zA-Z]/g) || []).length;
  if (letters < 2 || letters / s.replace(/\s+/g, '').length < 0.55) return '';
  return sanitizeString(s, 60);
}

function extractPlace(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).filter((l) => !isLikelyStatusBarLine(l));

  // 1. Explicit "Paid to / Sent to / To / Recipient / Merchant" label (same line or next 1-2 lines)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(?:paid\s+to|sent\s+to|money\s+sent\s+to|transferred\s+to|payment\s+to|paid\s+at|recipient|receiver|beneficiary|payee|merchant|to)\b/i.test(line)) {
      const sameLine = cleanMerchantName(line);
      if (sameLine) return sameLine;
      for (let j = i + 1; j <= Math.min(i + 2, lines.length - 1); j++) {
        if (BANK_NOISE_RE.test(lines[j])) continue;
        const nextLine = cleanMerchantName(lines[j]);
        if (nextLine) return nextLine;
      }
    }
    const inlineTo = /(?:paid\s+to|sent\s+to|payment\s+to|paid\s+at|recipient\s*:|payee\s*:|merchant\s*:)\s*(.+)/i.exec(line);
    if (inlineTo) {
      const m = cleanMerchantName(inlineTo[1]);
      if (m) return m;
    }
  }

  // 2. UPI ID anchor: on almost all Indian UPI receipts (GPay/PhonePe/Paytm/super.money/BHIM),
  // the real person/merchant name sits directly ABOVE the UPI ID line (e.g. name@okicici / @ybl)
  for (let i = 0; i < lines.length; i++) {
    if (!UPI_ID_RE.test(lines[i])) continue;
    for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
      const prev = lines[j];
      if (NOISE_LINE_RE.test(prev) || BANK_NOISE_RE.test(prev)) continue;
      if (/^[\d₹¥£€rs.,\s]+$/i.test(prev)) continue;
      if (/^\d{1,2}[\/\-\s][a-z0-9]+[\/\-\s]\d{2,4}/i.test(prev)) continue;
      const cleanedPrev = cleanMerchantName(prev);
      if (cleanedPrev) return cleanedPrev;
    }
  }

  // 3. Fallback: first clean merchant/person-looking line (skip dates, amounts, codes, banking boilerplate)
  for (const line of lines.slice(0, 22)) {
    if (NOISE_LINE_RE.test(line)) continue;
    if (BANK_NOISE_RE.test(line)) continue;
    if (/^\d{1,2}[\/\-\s][a-z0-9]+[\/\-\s]\d{2,4}/i.test(line)) continue;
    if (/^[\d₹¥£€rs.,\s]+$/i.test(line)) continue;
    if (/\b\d{4}\s*\*{2,}|\*{4}/i.test(line)) continue;
    if (line.length >= 3 && line.length <= 42 && /[a-zA-Z]{2,}/.test(line)) {
      const cleaned = cleanMerchantName(line);
      if (cleaned) return cleaned;
    }
  }

  // 4. Last fallback: clean readable handle from a non-numeric UPI ID
  for (const line of lines) {
    const upi = UPI_ID_RE.exec(line);
    if (upi && !/^(paytmqr|q\d+|bharatpe)/i.test(upi[0])) {
      const cleaned = cleanMerchantName(upi[0]);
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

function parseTimeMatch(rawH, rawM, meridiem) {
  const normH = String(rawH || '').replace(/[oO]/g, '0').replace(/[lI]/g, '1');
  const normM = String(rawM || '').replace(/[oO]/g, '0').replace(/[lI]/g, '1');
  let h = Number(normH);
  const mi = Number(normM);
  if (!Number.isInteger(h) || !Number.isInteger(mi) || mi < 0 || mi > 59) return '';
  if (meridiem) {
    if (h < 1 || h > 12) return '';
    const isPm = meridiem.toLowerCase().startsWith('p');
    if (isPm && h !== 12) h += 12;
    if (!isPm && h === 12) h = 0;
  } else if (h < 0 || h > 23) {
    return '';
  }
  return sanitizeTime(`${pad2(h)}:${pad2(mi)}`);
}

function extractTime(text) {
  const rawLines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Mark phone status bar lines (including standalone clock on line 0/1 with no date/payment keyword)
  const dateLineRe = /(\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{4}-\d{2}-\d{2}|\btoday\b|\byesterday\b)/i;
  const timeCtxRe = /\b(time|paid\s+on|paid\s+at|completed\s+on|completed\s+at|sent\s+on|on\s+\d|date\s*&?\s*time|timestamp)\b/i;
  const time12Re = /(?:^|[^0-9])([0Oo]?[1-9]|1[0-2])[:.;,]([0-5Oo][0-9Oo])(?:[:.;][0-5]\d)?\s*([ap])\.?\s*([mn])\.?(?![a-zA-Z])/i;
  const time24Re = /(?:^|[^0-9])([01Oo]?[0-9]|2[0-3]):([0-5][0-9])(?::[0-5]\d)?(?![0-9])/;

  const bodyLines = rawLines.filter((l, idx) => {
    if (isLikelyStatusBarLine(l)) return false;
    // Drop top-of-screen phone clock even if Tesseract split 5G+/battery onto another line
    if (idx <= 1 && !dateLineRe.test(l) && !timeCtxRe.test(l) && /^\d{1,2}[:.]\d{2}\s*([ap]\.?m\.?)?$/i.test(l)) {
      return false;
    }
    return true;
  });

  const pickTimeFromLine = (line, allow24 = true) => {
    const m12 = time12Re.exec(line);
    if (m12) {
      const t = parseTimeMatch(m12[1], m12[2], m12[3]);
      if (t) return t;
    }
    if (allow24) {
      const m24 = time24Re.exec(line);
      if (m24) {
        const t = parseTimeMatch(m24[1], m24[2], '');
        if (t) return t;
      }
    }
    return '';
  };

  // 1. Highest confidence: payment time on the same line as date/month OR "Time / Paid on / Paid at"
  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    if (dateLineRe.test(line) || timeCtxRe.test(line)) {
      const same = pickTimeFromLine(line, true);
      if (same) return same;
      // Check immediately adjacent line (many apps wrap date on one line and time on the next)
      if (bodyLines[i + 1]) {
        const next = pickTimeFromLine(bodyLines[i + 1], true);
        if (next) return next;
      }
      if (i > 0 && bodyLines[i - 1] && !/^\d{1,2}[:.]\d{2}$/.test(bodyLines[i - 1])) {
        const prev = pickTimeFromLine(bodyLines[i - 1], false);
        if (prev) return prev;
      }
    }
  }

  // 2. Any explicit 12-hour time with AM/PM in the body (skip lines 0–1 to avoid phone clock)
  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    if (i === 0 && rawLines[0] === line && !dateLineRe.test(line) && !timeCtxRe.test(line)) continue;
    const t = pickTimeFromLine(line, false);
    if (t) return t;
  }

  // 3. Explicit 24-hour HH:MM time strictly inside body (skip top 2 lines to avoid phone clock)
  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const origIdx = rawLines.indexOf(line);
    if (origIdx <= 1 && !dateLineRe.test(line) && !timeCtxRe.test(line)) continue;
    // Skip decimal amounts like "195.00" or "0.21" matching dot separator
    const strict24 = /\b([01]?[0-9]|2[0-3]):([0-5][0-9])(?::[0-5]\d)?\b/.exec(line);
    if (strict24) {
      const t = parseTimeMatch(strict24[1], strict24[2], '');
      if (t) return t;
    }
  }

  // Never fake the upload time or phone clock as payment time
  return '';
}

function extractPaymentMode(text) {
  if (/\b(credit\s*card|debit\s*card|visa|mastercard|rupay|card\s+ending|pos)\b/i.test(text)) return 'Card';
  if (/\b(neft|imps|rtgs|net\s*banking|bank\s*transfer)\b/i.test(text)) return 'Bank';
  if (/\b(paytm\s*wallet|amazon\s*pay\s*balance|mobikwik|freecharge|wallet)\b/i.test(text)) return 'Wallet';
  return 'UPI';
}

function extractRefNote(text) {
  const re = /\b(?:utr|upi\s*(?:ref(?:erence)?|txn|transaction)?\s*(?:id|no\.?)?|ref(?:erence)?\s*(?:id|no\.?)?)\s*[:#\-]?\s*([A-Z0-9]{8,24})/gi;
  for (const m of text.matchAll(re)) {
    const token = m[1];
    if (!token || REF_SKIP_WORDS.test(token)) continue;
    // Real UTR / reference IDs must contain at least 4 digits
    const digitCount = (token.match(/\d/g) || []).length;
    if (digitCount < 4) continue;
    return sanitizeString(`Ref: ${token}`, 80);
  }
  return '';
}

function detectRupeeMisreadAsSeven(canvas, words) {
  if (!canvas || !Array.isArray(words) || words.length === 0) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  for (const w of words) {
    const raw = String(w?.text || '').trim();
    if (!/^7(\d{2,4}(?:\.\d{1,2})?)$/.test(raw) || raw.includes(',')) continue;
    const b = w.bbox;
    if (!b || b.x1 <= b.x0 || b.y1 <= b.y0) continue;
    const boxW = Math.round(b.x1 - b.x0);
    const boxH = Math.round(b.y1 - b.y0);
    if (boxH < 18 || boxW < 24) continue;

    // Inspect the leftmost character slice where the misread '₹' glyph lives
    const glyphW = Math.max(10, Math.round(boxW / raw.length * 1.15));
    const sx = Math.max(0, Math.floor(b.x0));
    const sy = Math.max(0, Math.floor(b.y0));
    const sw = Math.min(canvas.width - sx, glyphW);
    const sh = Math.min(canvas.height - sy, boxH);
    if (sw < 8 || sh < 16) continue;

    const data = ctx.getImageData(sx, sy, sw, sh).data;
    // A '₹' glyph has a horizontal MIDDLE bar across 28%–58% height; a digit '7' only has a thin diagonal stroke
    const yStart = Math.floor(sh * 0.28);
    const yEnd = Math.floor(sh * 0.58);
    let maxRowDark = 0;
    for (let y = yStart; y < yEnd; y++) {
      let dark = 0;
      for (let x = 0; x < sw; x++) {
        const idx = (y * sw + x) * 4;
        if (data[idx] < 150) dark++;
      }
      const ratio = dark / sw;
      if (ratio > maxRowDark) maxRowDark = ratio;
    }
    if (maxRowDark >= 0.48) {
      const stripped = parseNumberToken(raw.slice(1));
      if (stripped !== null) return stripped;
    }
  }
  return null;
}

async function preprocessImageForOcr(file) {
  if (typeof document === 'undefined') return { input: file, canvas: null };
  let objectUrl = '';
  try {
    const img = await new Promise((resolve, reject) => {
      objectUrl = URL.createObjectURL(file);
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl;
    });

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) return { input: file, canvas: null };

    // Upscale narrow screenshots and cap huge photos for crisp digits + fast OCR
    const scale = srcW < 1200 ? Math.min(2.2, 1400 / srcW) : srcW > 2000 ? 2000 / srcW : 1;
    const drawW = Math.round(srcW * scale);
    const drawH = Math.round(srcH * scale);
    const pad = 24;

    const canvas = document.createElement('canvas');
    canvas.width = drawW + pad * 2;
    canvas.height = drawH + pad * 2;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { input: file, canvas: null };

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, pad, pad, drawW, drawH);

    // Grayscale + auto-invert dark-mode screenshots + gentle contrast stretch
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < d.length; i += 16) {
      sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      count++;
    }
    const isDark = count > 0 && sum / count < 125;

    for (let i = 0; i < d.length; i += 4) {
      let lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (isDark) lum = 255 - lum;
      // Stronger mid-light contrast boost so small grey receipt timestamps pop cleanly for OCR
      lum = Math.max(0, Math.min(255, Math.round((lum - 165) * 1.48 + 165)));
      d[i] = lum;
      d[i + 1] = lum;
      d[i + 2] = lum;
    }
    ctx.putImageData(imgData, 0, 0);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return { input: blob || file, canvas };
  } catch {
    return { input: file, canvas: null };
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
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
  const time = extractTime(text);
  const payment = extractPaymentMode(text);
  const category = guessCategory(place, text, categories);
  return {
    amount,
    place,
    date,
    time,
    payment,
    note: '',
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

  onProgress({ label: 'Enhancing screenshot for scanning…', pct: 8 });
  const { input: prepared, canvas } = await preprocessImageForOcr(file);

  onProgress({ label: 'Loading scanner (first time only)…', pct: 14 });
  if (!cachedTesseract) {
    cachedTesseract = await import(TESSERACT_CDN);
  }
  const createWorker = cachedTesseract.createWorker || cachedTesseract.default?.createWorker;
  if (typeof createWorker !== 'function') {
    throw new Error('Could not initialize OCR scanner.');
  }

  let passOffset = 0;
  let passSpan = 72;
  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text') {
        const pct = Math.min(96, 22 + passOffset + Math.round((m.progress || 0) * passSpan));
        onProgress({ label: `Reading screenshot… ${Math.round((m.progress || 0) * 100)}%`, pct });
      } else if (m.status) {
        onProgress({ label: 'Preparing on-device OCR…', pct: 18 });
      }
    },
  });

  try {
    const result = await worker.recognize(prepared);
    const primaryText = result?.data?.text || '';
    let parsed = parsePaymentReceiptText(primaryText, categories);
    // Double-check leading '7' with pixel bar detection (catches bold ₹ misread as 7, e.g. ₹195 -> 7195)
    const pixelFixed = detectRupeeMisreadAsSeven(canvas, result?.data?.words);
    if (pixelFixed !== null) {
      parsed.amount = pixelFixed;
    }

    // Retry with sparse-text layout mode when hero bold amount, merchant, or payment time was missed
    if (parsed.amount === null || !parsed.place || !parsed.time) {
      passOffset = 52;
      passSpan = 20;
      onProgress({ label: 'Double-checking amount, merchant & time…', pct: 82 });
      try {
        await worker.setParameters({ tessedit_pageseg_mode: '11' });
        const retryResult = await worker.recognize(prepared);
        const retryText = retryResult?.data?.text || '';
        const retryParsed = parsePaymentReceiptText(retryText, categories);
        const retryPixelFixed = detectRupeeMisreadAsSeven(canvas, retryResult?.data?.words);
        if (retryPixelFixed !== null) {
          retryParsed.amount = retryPixelFixed;
        }
        if (parsed.amount === null && retryParsed.amount !== null) {
          parsed.amount = retryParsed.amount;
        }
        if (!parsed.place && retryParsed.place) {
          parsed.place = retryParsed.place;
        }
        if (!parsed.time && retryParsed.time) {
          parsed.time = retryParsed.time;
        }
        if (parsed.category === 'other' && retryParsed.category !== 'other') {
          parsed.category = retryParsed.category;
        }
        parsed.rawLength = Math.max(parsed.rawLength, retryParsed.rawLength);
      } catch {
        // Keep primary pass result if sparse fallback fails
      }
    }

    parsed.note = '';
    onProgress({ label: 'Extracting payment details…', pct: 98 });
    return parsed;
  } finally {
    await worker.terminate().catch(() => {});
  }
}
