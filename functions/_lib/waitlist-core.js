// Shared by the waitlist Functions (POST/GET /api/waitlist, GET /join/[code]). Workerd only: Web APIs, no node: imports.
// Not a route (no onRequest* export). The per-IP limit is a Cache-API backstop to the WAF rule (docs/DEPLOY.md).

export function cacheStore() {
  try {
    const c = globalThis.caches;
    return c && c.default && typeof c.default.match === 'function' && typeof c.default.put === 'function'
      ? c.default : null;
  } catch {
    return null;
  }
}

export const cacheKey = (request, path) => new Request(`${new URL(request.url).origin}/__waitlist/${path}`, { method: 'GET' });

/** A cache write that never fails the request: handed to waitUntil when present, else awaited. */
export async function cacheWrite(context, cache, key, body, maxAge) {
  const write = (async () => {
    try {
      await cache.put(key, new Response(body, {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${maxAge}` },
      }));
    } catch { /* the cache is a backstop / optimisation */ }
  })();
  if (typeof context.waitUntil === 'function') context.waitUntil(write);
  else await write;
}

export async function cacheRead(cache, key) {
  try {
    const hit = await cache.match(key);
    return hit ? await hit.json() : null;
  } catch {
    return null;
  }
}

export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
}

/**
 * The rate-limit identity: an IPv4 address as-is, an IPv6 address reduced to its /56 (one
 * subscriber typically holds a /56 or larger, so rotating the low 72 bits must not buy fresh buckets).
 * Unparseable input is used verbatim — it is only ever hashed.
 */
export function rateIdentity(ip) {
  let s = ip.trim().toLowerCase();
  if (!s.includes(':')) return `v4:${s}`;
  s = s.replace(/%.*$/, '');                             // zone id
  const v4tail = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4tail) {                                          // dotted IPv4 tail → two hex groups
    const o = v4tail.slice(2).map(Number);
    if (o.some((n) => n > 255)) return `raw:${s}`;
    s = `${v4tail[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return `raw:${s}`;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups;
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return `raw:${s}`;
    groups = [...head, ...Array(missing).fill('0'), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return `raw:${s}`;
  const n = groups.map((g) => parseInt(g, 16));
  if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) {   // IPv4-mapped: per IPv4 address
    return `v4:${n[6] >> 8}.${n[6] & 255}.${n[7] >> 8}.${n[7] & 255}`;
  }
  // /56: groups 0-2 and the high byte of group 3 (ISPs commonly delegate a /56 per subscriber).
  return `v6:${n.slice(0, 3).map((x) => x.toString(16)).join(':')}:${(n[3] & 0xff00).toString(16)}::/56`;
}


export const RATE_WINDOW_S = 3600;

/**
 * Per-IP backstop. Returns true when this attempt is over `limit` for `scope` in the hour. Skipped
 * (false) when the Cache API or the client IP is unavailable, or when the cache throws: a backstop
 * must never take the page down.
 */
export async function overLimit(context, secret, scope, limit) {
  const { request } = context;
  const cache = cacheStore();
  const ip = request.headers.get('CF-Connecting-IP');
  if (!cache || !ip) return false;
  try {
    const bucket = await hmacHex(secret, `${scope}:${rateIdentity(ip)}`);
    const key = cacheKey(request, `${scope}/${bucket}`);
    const now = Math.floor(Date.now() / 1000);
    let start = now;
    let count = 0;
    const v = await cacheRead(cache, key);
    if (v && Number.isInteger(v.start) && Number.isInteger(v.count)
      && v.start <= now && now - v.start < RATE_WINDOW_S && v.count >= 0) {
      ({ start, count } = v);
    }
    count += 1;
    if (count > limit) return true;
    const remaining = Math.max(1, start + RATE_WINDOW_S - now);
    await cacheWrite(context, cache, key, JSON.stringify({ start, count }), remaining);
    return false;
  } catch {
    return false;
  }
}

/** The "Stop these emails" token: the public ref code (the row to look up) + a 128-bit HMAC tag over the address hash. */
export async function unsubToken(secret, refCode, emailHash) {
  return refCode + (await hmacHex(secret, `unsub:${emailHash}`)).slice(0, 32);
}

/** The referral code: the first 10 hex of HMAC(secret, lower-cased address). Never stored in the clear elsewhere. */
export async function refCode(secret, emailLower) {
  return (await hmacHex(secret, `ref:${emailLower}`)).slice(0, 10);
}
