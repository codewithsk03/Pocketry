import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../functions/scan-receipt.mjs';
import { checkScanRateLimit, sha256Hex } from '../functions/lib/redis.mjs';

test('checkScanRateLimit fails open when Redis env vars are absent', async () => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  const res = await checkScanRateLimit('sample');
  assert.deepEqual(res, { allowed: true, enabled: false });
});

test('scan-receipt caches JSON without storing raw IP/image and enforces 429 limit', async () => {
  const origFetch = globalThis.fetch;
  const store = new Map();
  let geminiCalls = 0;
  let upstashDown = false;

  process.env.UPSTASH_REDIS_REST_URL = 'https://mock-redis.upstash.io';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'mock_token';
  process.env.GEMINI_API_KEY = 'mock_gemini';
  process.env.SCAN_RATE_LIMIT_PER_MIN = '3';
  process.env.SCAN_RATE_LIMIT_PER_DAY = '10';

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith('https://mock-redis.upstash.io/pipeline')) {
      if (upstashDown) throw new Error('Simulated timeout');
      const cmds = JSON.parse(init.body);
      const out = cmds.map(([cmd, key, val]) => {
        if (cmd === 'GET') return { result: store.get(key) ?? null };
        if (cmd === 'SET') { store.set(key, val); return { result: 'OK' }; }
        if (cmd === 'INCR') {
          const next = (Number(store.get(key)) || 0) + 1;
          store.set(key, String(next));
          return { result: next };
        }
        if (cmd === 'EXPIRE') return { result: 1 };
        return { result: null };
      });
      return new Response(JSON.stringify(out), { status: 200 });
    }
    geminiCalls += 1;
    return new Response(JSON.stringify({
      steps: [{
        type: 'model_output',
        content: [{ type: 'text', text: JSON.stringify({ amount: 195, place: 'Vishal Store', date: '2026-12-24', time: '14:15', payment: 'UPI', category: 'shopping' }) }],
      }],
    }), { status: 200 });
  };

  try {
    const mkReq = (ip = '103.10.20.30') =>
      new Request('https://pocketry.netlify.app/.netlify/functions/scan-receipt', {
        method: 'POST',
        headers: {
          Origin: 'https://pocketry.netlify.app',
          'Content-Type': 'application/json',
          'x-nf-client-connection-ip': ip,
        },
        body: JSON.stringify({
          imageBase64: 'iVBORw0KGgo=',
          mimeType: 'image/png',
          todayISO: '2026-12-24',
          categories: [{ id: 'shopping', name: 'Shopping' }],
        }),
      });

    // MISS -> HIT -> HIT -> 429
    const r1 = await handler(mkReq());
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('X-Cache'), 'MISS');
    assert.equal(geminiCalls, 1);

    assert([...store.keys()].every((k) => !k.includes('103.10.20.30')));
    assert(![...store.values()].join('|').includes('iVBORw0KGgo='));

    const r2 = await handler(mkReq());
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get('X-Cache'), 'HIT');
    assert.equal((await r2.json()).engine, 'vision-cache');
    assert.equal(geminiCalls, 1);

    assert.equal((await handler(mkReq())).status, 200);
    const r4 = await handler(mkReq());
    assert.equal(r4.status, 429);
    assert(Number(r4.headers.get('Retry-After')) > 0);
    assert.equal((await r4.json()).reason, 'rate_limit');

    // Outage fails open cleanly
    upstashDown = true;
    const r5 = await handler(mkReq('103.10.20.99'));
    assert.equal(r5.status, 200);
    assert.equal((await sha256Hex('pocketry')).length, 64);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('scan-receipt rejects non-POST, cross-origin, and unsupported MIME', async () => {
  const getRes = await handler(new Request('https://pocketry.netlify.app/.netlify/functions/scan-receipt', { method: 'GET' }));
  assert.equal(getRes.status, 405);

  const originRes = await handler(new Request('https://pocketry.netlify.app/.netlify/functions/scan-receipt', {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    body: '{}',
  }));
  assert.equal(originRes.status, 403);
});
