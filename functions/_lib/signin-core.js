// Email-code sign-in helpers (operator D681; 6c Security). workerd Web APIs only.
import { hex, hmacHex, sha256Hex } from './waitlist-core.js';

export const CODE_S = 600;               // a code works for 10 minutes
export const MAX_ATTEMPTS = 5;           // then it is dead
export const SESSION_S = 30 * 86400;     // 30 days, sliding
export const RENEW_S = 3600;             // a session's expiry moves at most once an hour (one write)
const COOKIE = 'bg_sess';
const ATTRS = 'HttpOnly; Secure; SameSite=Lax; Path=/';

/** 6 digits from a CSPRNG; values at or above 4,294,000,000 are redrawn so every code is equally likely. */
export function newCode() {
  const b = new Uint32Array(1);
  do crypto.getRandomValues(b); while (b[0] >= 4294000000);
  return String(b[0] % 1000000).padStart(6, '0');
}

export const codeHash = (secret, emailHash, code) => hmacHex(secret, `code:${emailHash}:${code}`);

/** Constant-time equality of two hex strings (no early exit on the first difference). */
export function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** 32 random bytes, base64url: the session token, which only the visitor's cookie ever holds. */
export function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const tokenHash = (token) => sha256Hex(token);
export const sessionCookie = (token, maxAge) => `${COOKIE}=${token}; ${ATTRS}; Max-Age=${maxAge}`;
export const clearCookie = () => `${COOKIE}=; ${ATTRS}; Max-Age=0`;

/** The bg_sess token from a Cookie header, or null. */
export function sessionToken(request) {
  const m = /(?:^|;\s*)bg_sess=([A-Za-z0-9_-]{43})(?:;|$)/.exec(request.headers.get('Cookie') || '');
  return m ? m[1] : null;
}

/** CSRF (with SameSite=Lax): a POST must come from this origin, or carry no Origin at all. */
export function sameOrigin(request) {
  const o = request.headers.get('Origin');
  return o === null || o === new URL(request.url).origin;
}

/** 1 + the members ranked above: more capped referrals, or as many and signed up earlier (the invite order). */
export async function placeOf(db, id, referrals, cap = 20) {
  const mine = Math.min(referrals, cap);
  const row = await db.prepare(
    'SELECT COUNT(*) AS n FROM joins WHERE MIN(referrals, ?) > ? OR (MIN(referrals, ?) = ? AND id < ?)',
  ).bind(cap, mine, cap, mine, id).first();
  return 1 + (row ? row.n : 0);
}


/** The live session for a request's bg_sess token (not revoked, not expired), or null. */
export async function liveSession(db, request, now) {
  const token = sessionToken(request);
  if (!token) return null;
  const id = await tokenHash(token);
  const row = await db.prepare('SELECT id_hash, join_id, last_seen_at FROM sessions WHERE id_hash = ? AND revoked_at IS NULL AND expires_at > ?')
    .bind(id, now).first();
  return row ? { ...row, token } : null;
}
