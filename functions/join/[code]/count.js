// Cloudflare Pages Function: GET /join/<code>/count -> {"referrals": n}, the number of friends who joined with a link.
// Count only: no names, no rank, no addresses. The code is a public identifier (it is shared), never an auth key
// (R-247), so nothing here is more than what the link's owner would tell a friend. An unknown or malformed code
// answers 404 after the same floor as a known one, so timing does not tell them apart. Rate-limited per IP (R-421).

import { overLimit } from '../../_lib/waitlist-core.js';

const CODE_RE = /^[0-9a-f]{10}$/;
const COUNT_LIMIT = 120;          // per hour per bucket
const FLOOR_MS = 250;

const REAL_TIMING = Object.freeze({
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
});

const reply = (status, payload) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

async function lookup(context) {
  const { env, params } = context;
  const secret = env && typeof env.WAITLIST_SECRET === 'string' ? env.WAITLIST_SECRET : '';
  if (secret.length < 32 || !env.DB || typeof env.DB.prepare !== 'function') return reply(503, { ok: false });
  if (await overLimit(context, secret, 'rc', COUNT_LIMIT)) return reply(429, { ok: false });
  const code = Array.isArray(params.code) ? params.code[0] : params.code;
  const row = CODE_RE.test(code || '')
    ? await env.DB.prepare('SELECT referrals FROM joins WHERE ref_code = ?').bind(code).first()
    : null;
  return row ? reply(200, { referrals: row.referrals }) : reply(404, { ok: false });
}

export async function onRequestGet(context) {
  const timing = context.__waitlistTiming || REAL_TIMING;
  const t0 = timing.now();
  let res;
  try {
    res = await lookup(context);
  } catch {
    console.error('waitlist: storage error on count');
    res = reply(503, { ok: false });
  }
  if (res.status === 200 || res.status === 404) {
    const wait = FLOOR_MS - (timing.now() - t0);
    if (wait > 0) await timing.sleep(wait);
  }
  return res;
}
