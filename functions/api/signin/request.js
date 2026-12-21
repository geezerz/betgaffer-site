// POST /api/signin/request {email, adult, ref?}: emails a 6-digit sign-in code (operator D681; 6c Security).
// Every outcome that is not a refusal of the request itself (member, new address, over the per-address limit, a
// failed send) is the same answer, floored to 1,000 ms, and sets no cookie: an address joins only when its code is
// verified (functions/api/signin/verify.js), so a stranger's address is never put on the list. JS-only (the page
// says so in <noscript>). Privacy: no address, code or IP is ever logged.
import { overLimit, sha256Hex } from '../../_lib/waitlist-core.js';
import { newCode, codeHash, CODE_S, SESSION_S } from '../../_lib/signin-core.js';
import { mailConfigured, sendCode } from '../../_lib/mail.js';
import {
  readFields, configured, onHost, checkEmail, json, MESSAGES, JOIN_FLOOR_MS, REAL_TIMING,
} from '../waitlist.js';

export const SENT = 'Check your email for a 6-digit code. It works for ten minutes. Asked more than once? Use the newest code.';
const IP_LIMIT = 60;              // code requests (joins and sign-ins) per IP per hour (D561 raise_60; the WAF rule is the primary limit)
const PER_15_MIN = 3;
const PER_DAY = 10;
const REF_RE = /^[0-9a-f]{10}$/;
const PRUNE = 50;                 // rows per request, so a backlog never makes one request slow

const out = (status, message) => ({ status, message });

/**
 * Erases expired pending data and codes at once, drops every code row a day after it was made, and drops a session
 * 30 days after it expired or was revoked. Bounded per request, so a backlog never makes one request slow.
 */
export async function prune(db, now) {
  await db.batch([
    db.prepare(`UPDATE signin_codes SET pending_email = NULL, pending_ref = NULL, code_hash = NULL WHERE id IN (
      SELECT id FROM signin_codes WHERE expires_at <= ? AND (pending_email IS NOT NULL OR code_hash IS NOT NULL) LIMIT ${PRUNE})`).bind(now),
    db.prepare(`DELETE FROM signin_codes WHERE id IN (SELECT id FROM signin_codes WHERE created_at <= ? LIMIT ${PRUNE})`).bind(now - 86400),
    db.prepare(`DELETE FROM sessions WHERE id_hash IN (SELECT id_hash FROM sessions WHERE COALESCE(revoked_at, expires_at) <= ? LIMIT ${PRUNE})`).bind(now - SESSION_S),
  ]);
}

/** The shared step behind every join and sign-in: emails a code; the answer is { status, message }. */
export async function requestCode(context) {
  const { request, env } = context;
  if (!configured(env) || !onHost(request, env) || !mailConfigured(env)) return out(503, MESSAGES.down);
  const read = await readFields(request);
  if (read.error) return read.error;
  const { fields } = read;
  if (await overLimit(context, env.WAITLIST_SECRET, 'rl', IP_LIMIT)) return out(429, MESSAGES.slow);
  if (fields.honeypot !== undefined && fields.honeypot !== '') return out(200, SENT);
  if (fields.adult !== 'yes') return out(400, MESSAGES.adult);
  const email = checkEmail(fields.email);
  if (!email) return out(400, MESSAGES.email);

  const db = env.DB;
  const now = Math.floor(Date.now() / 1000);
  const hash = await sha256Hex(email.toLowerCase());
  try {
    const seen = await db.prepare(
      'SELECT COALESCE(SUM(created_at > ?), 0) AS q, COUNT(*) AS d FROM signin_codes WHERE email_hash = ? AND created_at > ?',
    ).bind(now - 900, hash, now - 86400).first();
    if (seen.q >= PER_15_MIN || seen.d >= PER_DAY) return out(200, SENT);
    const member = await db.prepare('SELECT 1 AS ok FROM joins WHERE email_hash = ?').bind(hash).first();
    const ref = !member && typeof fields.ref === 'string' && REF_RE.test(fields.ref) ? fields.ref : null;
    const code = newCode();
    // Earlier live codes stay valid (a stranger asking again must never lock the owner out); verify retires them all.
    await db.prepare('INSERT INTO signin_codes (email_hash, pending_email, pending_ref, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(hash, member ? null : email, ref, await codeHash(env.WAITLIST_SECRET, hash, code), now, now + CODE_S).run();
    await prune(db, now);   // housekeeping only once a code is really sent
    const send = (context.__mail || sendCode)(env, email, code).catch(() => console.error('signin: code email failed'));
    if (typeof context.waitUntil === 'function') context.waitUntil(send); else await send;
    return out(200, SENT);
  } catch {
    console.error('signin: storage error on request');
    return out(503, MESSAGES.down);
  }
}

export async function onRequestPost(context) {
  const timing = context.__waitlistTiming || REAL_TIMING;
  const t0 = timing.now();
  let r;
  try {
    r = await requestCode(context);
  } catch {
    console.error('signin: unexpected error on request');
    r = out(503, MESSAGES.down);
  }
  if (r.status === 200 || r.status === 503) {
    const wait = JOIN_FLOOR_MS - (timing.now() - t0);
    if (wait > 0) await timing.sleep(wait);
  }
  return json(r.status, { ok: r.status === 200, message: r.message });
}
