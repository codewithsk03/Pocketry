// Zero-dependency Upstash Redis REST client for Netlify Serverless Functions.
// Fail-open by design: if UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not set
// (or Upstash times out), callers proceed safely without breaking receipt scanning.

const REDIS_TIMEOUT_MS = 2500;

function getRedisCreds() {
  const url = (globalThis.process?.env?.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const token = (globalThis.process?.env?.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token || !url.startsWith('https://')) return null;
  return { url, token };
}

export function isRedisConfigured() {
  return Boolean(getRedisCreds());
}

async function redisFetch(path, body = null) {
  const creds = getRedisCreds();
  if (!creds) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REDIS_TIMEOUT_MS);
  try {
    const res = await fetch(`${creds.url}${path}`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function getClientIp(req) {
  const nfIp = (req.headers.get('x-nf-client-connection-ip') || '').trim();
  if (nfIp) return nfIp;
  const xff = (req.headers.get('x-forwarded-for') || '').trim();
  if (xff) return xff.split(',')[0].trim();
  return 'unknown';
}

export async function redisGetJson(key) {
  const data = await redisFetch('/pipeline', [['GET', key]]);
  const raw = data?.[0]?.result;
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function redisSetJson(key, value, ttlSeconds = 86400) {
  const ttl = Math.max(10, Math.min(604800, Math.round(Number(ttlSeconds) || 86400)));
  const serialized = JSON.stringify(value);
  await redisFetch('/pipeline', [['SET', key, serialized, 'EX', ttl]]);
}

/**
 * Fixed-window distributed rate limiter using atomic INCR + EXPIRE in a single pipeline.
 * Client IP is SHA-256 hashed so no raw PII is stored in Redis.
 */
export async function checkScanRateLimit(clientKeyHash, { perMinute = 8, perDay = 30 } = {}) {
  if (!isRedisConfigured()) {
    return { allowed: true, enabled: false };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const minBucket = Math.floor(nowSec / 60);
  const dayBucket = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

  const minKey = `rl:min:${clientKeyHash}:${minBucket}`;
  const dayKey = `rl:day:${clientKeyHash}:${dayBucket}`;

  const res = await redisFetch('/pipeline', [
    ['INCR', minKey],
    ['EXPIRE', minKey, 120],
    ['INCR', dayKey],
    ['EXPIRE', dayKey, 90000],
  ]);

  if (!Array.isArray(res) || res.length < 4) {
    // Fail open on transient Redis error
    return { allowed: true, enabled: false };
  }

  const minCount = Number(res[0]?.result) || 0;
  const dayCount = Number(res[2]?.result) || 0;

  if (minCount > perMinute) {
    return {
      allowed: false,
      enabled: true,
      scope: 'minute',
      retryAfterSec: 60 - (nowSec % 60),
      remainingDay: Math.max(0, perDay - dayCount),
    };
  }
  if (dayCount > perDay) {
    return {
      allowed: false,
      enabled: true,
      scope: 'day',
      retryAfterSec: 3600,
      remainingDay: 0,
    };
  }
  return {
    allowed: true,
    enabled: true,
    remainingDay: Math.max(0, perDay - dayCount),
  };
}
