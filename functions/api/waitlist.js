// Cloudflare Pages Function: POST /api/waitlist (join), GET /api/waitlist (places left).
// Spec §8 S2–S5, §10; plan S14 and Task 7; F136 (operator R-525): D1 store, queue position, referral link.
//
// Runs in workerd: Web APIs only (fetch types, crypto.subtle, Cache API, D1). No node: imports; the
// only imports are the shared helpers in ../_lib (bundled by Pages).
//
// Bindings (Pages project → Settings → Functions):
//   DB               D1 database, one table (d1/0001_joins.sql): joins(id, email_hash UNIQUE, email, ts,
//                    ref_code UNIQUE, referred_by, referrals). The id is the sign-up order.
//   WAITLIST_SECRET  secret, ≥ 32 characters: the HMAC key for the per-IP rate-limit bucket and the
//                    referral code (first 10 hex of HMAC(secret, lower-cased address)).
//   WAITLIST_HOST    the one hostname the waitlist answers on (e.g. "betgaffer.com"). Any other
//                    host — <project>.pages.dev, preview aliases, www — gets 503: those bypass the
//                    WAF rule and the Cache API, so every protection below would be off there.
//   REFERRAL_CAP     optional, default 20: referrals above it stop counting toward the rank.
//   SHOW_POSITION    optional, "1" to put the queue position in the JSON answer (operator decision D31;
//                    default off, so the answer carries the link only).
//
// Rank: referrals (capped) descending, then sign-up order. A new address costs one insert, plus one
// update when its valid ref names a member; an existing one costs none. The places line is one COUNT,
// cached 600 s per data centre. The per-IP limit is a Cache-API backstop to the WAF rule
// (docs/DEPLOY.md), keyed on HMAC(secret, IPv4 address or IPv6 /56) — nothing IP-derived reaches D1.
//
// Enumeration (spec S3, relaxed by F136): a new and an existing address get the same answer SHAPE and
// the same text; the link is derived from the address, so an address owner gets their own link either
// way. When a write fails a Cache-API "store-down" flag makes every join in that data centre answer 503
// before any record is read. Success and 503 joins are padded to a 1,000 ms minimum.
//
// Privacy: this file never logs an email address or an IP.

import {
  cacheStore, cacheKey, cacheWrite, cacheRead, sha256Hex, refCode, overLimit,
} from '../_lib/waitlist-core.js';

const CAP = 500;                  // = site/config.js waitlist_places = founding.js WAITLIST_PLACES (asserted by tests/waitlist.test.js)
const MAX_BODY = 2048;
const RATE_LIMIT = 60;            // attempts per bucket per window (D561: carrier NAT puts many phones behind one IP)
const PLACES_RATE_LIMIT = 300;    // places reads per bucket per hour: a page view is one GET, and the answer is cached
const PLACES_CACHE_S = 600;
const DOWN_S = 60;                // flag lifetime after a write error that is not the daily limit
const DEFAULT_REFERRAL_CAP = 20;
const MIN_SECRET = 32;
const JOIN_FLOOR_MS = 1000;
const PLACES_FAIL_S = 60;         // a failed count is answered 503 from cache for this long
const REF_RE = /^[0-9a-f]{10}$/;

const MESSAGES = Object.freeze({
  // Must equal THANKS_MESSAGE in site/lib/waitlist-form.js (this file cannot import site code;
  // tests/waitlist.test.js asserts equality). One text for every success: it never reveals position.
  ok: "You're on the founding waitlist. We'll email your invite when it's ready — if you're among the first 500, you'll have 30 days from that email to claim your place.",
  adult: 'Please confirm you are 18 or over.',
  email: 'Please enter a valid email address.',
  unreadable: 'That request could not be read. Please try again.',
  tooLarge: 'That request was too large.',
  type: 'That request was in a format the waitlist does not accept.',
  origin: 'That request did not come from this site.',
  slow: 'Too many attempts — try again in an hour.',
  down: 'The waitlist is temporarily unavailable.',
});

// No-JS outcome pages (built by the site; Task 6 renders /waitlist/<kind>/).
const RESULT_PAGE = Object.freeze({
  200: '/waitlist/thanks/',
  400: '/waitlist/invalid/',
  403: '/waitlist/invalid/',
  413: '/waitlist/invalid/',
  415: '/waitlist/invalid/',
  429: '/waitlist/slow-down/',
  503: '/waitlist/unavailable/',
});

// ASCII only (review I3): no quotes, commas, angle brackets, bidi or line-separator characters.
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

const BASE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
});

// Real time source. Tests inject a fake one as context.__waitlistTiming (Pages never sets it).
const REAL_TIMING = Object.freeze({
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
});

// ─── responses ──────────────────────────────────────────────────────────────────────────────────

function wantsJson(request) {
  return /application\/json/i.test(request.headers.get('Accept') || '');
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/** The one response builder for POST: JSON for the script, a 303 to a result page for no-JS. */
function outcome(request, { status, message, ...share }) {
  if (wantsJson(request)) return json(status, { ok: status === 200, message, ...share });
  return new Response(null, { status: 303, headers: { ...BASE_HEADERS, Location: RESULT_PAGE[status] } });
}

const result = (status, message) => ({ status, message });

// ─── helpers ────────────────────────────────────────────────────────────────────────────────────

function configured(env) {
  return Boolean(env && env.DB
    && typeof env.DB.prepare === 'function'
    && typeof env.WAITLIST_SECRET === 'string' && env.WAITLIST_SECRET.length >= MIN_SECRET
    && typeof env.WAITLIST_HOST === 'string' && env.WAITLIST_HOST.trim() !== '');
}

/** True only on the configured custom domain (never <project>.pages.dev, a preview, or www). */
function onHost(request, env) {
  return new URL(request.url).hostname === env.WAITLIST_HOST.trim().toLowerCase();
}



class BodyTooLarge extends Error {}

function declaredTooLarge(request) {
  const declared = (request.headers.get('Content-Length') || '').trim();
  return /^\d+$/.test(declared) && Number(declared) > MAX_BODY;
}

/**
 * Read at most MAX_BODY bytes; throws BodyTooLarge beyond it without buffering the rest. The
 * declared Content-Length is advisory only (it may be absent or lie): the stream count decides.
 */
async function readCapped(request) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY) {
      try { await reader.cancel(); } catch { /* already closed */ }
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes); // invalid UTF-8 throws TypeError
}

/** → { email, adult, honeypot } of strings-or-undefined, or null when the body cannot be read. */
function parseFields(kind, text) {
  let field;
  if (kind === 'form') {
    const p = new URLSearchParams(text);
    field = (k) => (p.has(k) ? p.get(k) : undefined);
  } else {
    let data;
    try { data = JSON.parse(text); } catch { return null; }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
    field = (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : undefined);
  }
  return { email: field('email'), adult: field('adult'), honeypot: field('bg_ref'), ref: field('ref') };
}

function bodyKind(request) {
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (type === 'application/x-www-form-urlencoded') return 'form';
  if (type === 'application/json') return 'json';
  return null;
}

/** The trimmed address as typed, or null when it is not acceptable. */
function checkEmail(raw) {
  if (typeof raw !== 'string') return null;
  // ASCII whitespace only (as browsers sanitise type=email). String.prototype.trim would also strip
  // U+2028/U+2029, NBSP and BOM, silently accepting an address that arrived with them.
  const email = raw.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '');
  if (email === '' || email.length > 254) return null;
  if ('=+-@'.includes(email[0])) return null;          // spreadsheet formula injection
  return EMAIL_RE.test(email) ? email : null;
}

/** Seconds the store-down flag should live: to the next 00:00 UTC for the daily limit, else 60. */
function downSeconds(err) {
  const message = err && typeof err.message === 'string' ? err.message : String(err);
  if (!/limit/i.test(message)) return DOWN_S;
  const nowS = Math.floor(Date.now() / 1000);
  return Math.max(1, 86400 - (nowS % 86400));
}

const referralCap = (env) => {
  const raw = String(env.REFERRAL_CAP ?? '').trim();
  const n = Number(raw);
  return raw !== '' && Number.isInteger(n) && n >= 0 ? n : DEFAULT_REFERRAL_CAP;
};

/** 1 + the members ranked above row `id`: more capped referrals, or equal and signed up earlier. */
async function positionOf(db, id, referrals, cap) {
  const mine = Math.min(referrals, cap);
  const row = await db.prepare(
    'SELECT COUNT(*) AS n FROM joins WHERE MIN(referrals, ?) > ? OR (MIN(referrals, ?) = ? AND id < ?)',
  ).bind(cap, mine, cap, mine, id).first();
  return 1 + (row ? row.n : 0);
}

const linkFor = (env, code) => ({ link: `https://${env.WAITLIST_HOST.trim().toLowerCase()}/join/${code}` });

/**
 * The JSON a successful join adds to the message: the personal link always, and the position only for a
 * brand-new join with the flag on. An existing address never gets its rank back from POST, so a stranger
 * typing someone else's address cannot read where they stand.
 */
async function shareFields(env, db, code, row, isNew) {
  const out = linkFor(env, code);
  if (isNew && env.SHOW_POSITION === '1') out.position = await positionOf(db, row.id, row.referrals, referralCap(env));
  return out;
}

// ─── join ───────────────────────────────────────────────────────────────────────────────────────

async function join(context) {
  const { request, env } = context;
  if (!configured(env)) return result(503, MESSAGES.down);
  if (!onHost(request, env)) return result(503, MESSAGES.down);

  // Cheap header checks first; the body is only read for a same-origin request of an accepted type.
  if (declaredTooLarge(request)) return result(413, MESSAGES.tooLarge);
  const kind = bodyKind(request);
  if (!kind) return result(415, MESSAGES.type);
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== new URL(request.url).origin) return result(403, MESSAGES.origin);

  let text;
  try {
    text = await readCapped(request);
  } catch (err) {
    if (err instanceof BodyTooLarge) return result(413, MESSAGES.tooLarge);
    return result(400, MESSAGES.unreadable); // invalid UTF-8, a broken stream
  }
  const fields = parseFields(kind, text);
  if (!fields) return result(400, MESSAGES.unreadable);

  // Every readable same-origin attempt counts, valid or not.
  if (await overLimit(context, env.WAITLIST_SECRET, 'rl', RATE_LIMIT)) return result(429, MESSAGES.slow);

  // Honeypot: indistinguishable from a real success, and nothing is stored.
  if (fields.honeypot !== undefined && fields.honeypot !== '') {
    const lower = typeof fields.email === 'string' ? fields.email.trim().toLowerCase() : '';
    return { ...result(200, MESSAGES.ok), ...linkFor(env, await refCode(env.WAITLIST_SECRET, lower)) };
  }

  if (fields.adult !== 'yes') return result(400, MESSAGES.adult);
  const email = checkEmail(fields.email);
  if (!email) return result(400, MESSAGES.email);

  // While a write has recently failed, every join is refused BEFORE any record is read: otherwise
  // an existing address (read only) would succeed while a new one (needs a write) would fail.
  const cache = cacheStore();
  const downKey = cacheKey(request, 'store-down');
  if (cache && (await cacheRead(cache, downKey))) return result(503, MESSAGES.down);

  const db = env.DB;
  const lower = email.toLowerCase();
  let code;
  let row;
  try {
    const hash = await sha256Hex(lower);
    code = await refCode(env.WAITLIST_SECRET, lower);
    row = await db.prepare('SELECT id, referrals FROM joins WHERE email_hash = ?').bind(hash).first();
    const isNew = row === null;
    if (isNew) {
      // A ref that names no member (or is malformed, or is this address) is ignored, never an error.
      const ref = typeof fields.ref === 'string' && REF_RE.test(fields.ref) && fields.ref !== code ? fields.ref : null;
      const referrer = ref ? await db.prepare('SELECT 1 AS ok FROM joins WHERE ref_code = ?').bind(ref).first() : null;
      // INSERT OR IGNORE: two racing joins for one new address leave one row; only the winner counts a referral.
      const insert = db.prepare(
        'INSERT OR IGNORE INTO joins (email_hash, email, ts, ref_code, referred_by) VALUES (?, ?, ?, ?, ?)',
      ).bind(hash, email, new Date().toISOString(), code, referrer ? ref : null);
      // One transaction: the referrer's count moves only if this insert added a row (changes() = 1).
      if (referrer) await db.batch([insert, db.prepare('UPDATE joins SET referrals = referrals + 1 WHERE ref_code = ? AND changes() = 1').bind(ref)]);
      else await insert.run();
      row = await db.prepare('SELECT id, referrals FROM joins WHERE email_hash = ?').bind(hash).first();
    }
    if (row === null) throw new Error('row missing after insert');
    return { ...result(200, MESSAGES.ok), ...(await shareFields(env, db, code, row, isNew)) };
  } catch (err) {
    console.error('waitlist: storage error on join'); // fixed text: no address, no IP, no key
    if (cache) await cacheWrite(context, cache, downKey, '{"down":true}', downSeconds(err));
    return result(503, MESSAGES.down);
  }
}

export async function onRequestPost(context) {
  const timing = context.__waitlistTiming || REAL_TIMING;
  const t0 = timing.now();
  let r;
  try {
    r = await join(context);
  } catch {
    console.error('waitlist: unexpected error on join');
    r = result(503, MESSAGES.down); // still floored below
  }
  if (r.status === 200 || r.status === 503) {
    const wait = JOIN_FLOOR_MS - (timing.now() - t0);
    if (wait > 0) await timing.sleep(wait);
  }
  return outcome(context.request, r);
}

// ─── places ─────────────────────────────────────────────────────────────────────────────────────

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!configured(env) || !onHost(request, env)) return json(503, { ok: false, message: MESSAGES.down });

  if (await overLimit(context, env.WAITLIST_SECRET, 'rp', PLACES_RATE_LIMIT)) return json(429, { ok: false, message: MESSAGES.slow });

  const cache = cacheStore();
  const key = cacheKey(request, 'places');
  if (cache) {
    const v = await cacheRead(cache, key);
    if (v && v.down === true) return json(503, { ok: false, message: MESSAGES.down }); // recent count failure
    if (v && Number.isInteger(v.places_left) && v.places_left >= 0 && v.places_left <= CAP && v.cap === CAP
      && Number.isInteger(v.applications) && v.applications >= 0) {
      return json(200, { places_left: v.places_left, cap: CAP, applications: v.applications });
    }
  }

  let count;
  try {
    count = (await env.DB.prepare('SELECT COUNT(*) AS n FROM joins').first()).n;
  } catch {
    console.error('waitlist: storage count error on places');
    // Remember the failure briefly so a burst of page views does not re-query.
    if (cache) await cacheWrite(context, cache, key, '{"down":true}', PLACES_FAIL_S);
    return json(503, { ok: false, message: MESSAGES.down });
  }
  // `applications` is the SAME count, uncapped -- never derived from places_left, so a future
  // rounding or cap change can't silently desync the two (operator 2026-10-19).
  const payload = { places_left: Math.max(0, CAP - count), cap: CAP, applications: count };
  if (cache) await cacheWrite(context, cache, key, JSON.stringify(payload), PLACES_CACHE_S);
  return json(200, payload);
}
