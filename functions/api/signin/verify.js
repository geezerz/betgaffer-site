// POST /api/signin/verify {email, code}: the newest live code for the address signs it in (operator D681; 6c
// Security). A pending address joins here, never earlier. Every failure (unknown address, no code, expired, dead,
// wrong, malformed) is the same answer on the same 1,000 ms floor, so nothing tells a member from a stranger. A code
// dies after 5 wrong tries. The session token lives only in the visitor's cookie; D1 keeps its sha256.
import { overLimit, refCode, sha256Hex, unsubToken } from '../../_lib/waitlist-core.js';
import { gateCookies } from '../../_lib/gate.js';
import {
  codeHash, sameHex, newToken, tokenHash, sessionCookie, placeOf, MAX_ATTEMPTS, SESSION_S,
} from '../../_lib/signin-core.js';
import { prune } from './request.js';
import { sendWelcome } from '../../_lib/mail.js';
import {
  readFields, configured, onHost, checkEmail, insertJoin, json, MESSAGES, JOIN_FLOOR_MS, REAL_TIMING,
} from '../waitlist.js';

export const WRONG = "That code didn't work. Check it, or ask for a new one.";
const IP_LIMIT = 30;              // tries per IP per hour, on top of 5 per code
const CODE_RE = /^\d{6}$/;

const out = (status, message, cookies = []) => ({ status, message, cookies });

async function handle(context) {
  const { request, env } = context;
  if (!configured(env) || !onHost(request, env)) return out(503, MESSAGES.down);
  const read = await readFields(request);
  if (read.error) return read.error;
  const { fields } = read;
  if (await overLimit(context, env.WAITLIST_SECRET, 'sv', IP_LIMIT)) return out(429, MESSAGES.slow);
  const email = checkEmail(fields.email);
  const code = typeof fields.code === 'string' ? fields.code.trim() : '';
  if (!email || !CODE_RE.test(code)) return out(400, WRONG);

  const db = env.DB;
  const now = Math.floor(Date.now() / 1000);
  const lower = email.toLowerCase();
  const hash = await sha256Hex(lower);
  try {
    // Reserve the attempt BEFORE comparing: one atomic write per guess against every live code of the address, so
    // parallel guesses can never exceed MAX_ATTEMPTS per code. No live code left to reserve on → the same answer.
    const live = `email_hash = ? AND used_at IS NULL AND code_hash IS NOT NULL AND expires_at > ? AND attempts < ${MAX_ATTEMPTS}`;
    const reserved = await db.prepare(`UPDATE signin_codes SET attempts = attempts + 1 WHERE ${live}`).bind(hash, now).run();
    if (reserved.meta.changes < 1) return out(400, WRONG);
    const want = await codeHash(env.WAITLIST_SECRET, hash, code);
    const rows = await db.prepare(
      `SELECT id, code_hash, pending_email, pending_ref FROM signin_codes
        WHERE email_hash = ? AND used_at IS NULL AND code_hash IS NOT NULL AND expires_at > ? AND attempts <= ${MAX_ATTEMPTS}`,
    ).bind(hash, now).all();
    const row = (rows.results ?? []).find((r) => sameHex(want, r.code_hash));
    if (!row) return out(400, WRONG);
    // Spend the code first: of two racing correct tries only one changes the row, and only that one signs in.
    const spent = await db.prepare(
      'UPDATE signin_codes SET used_at = ?, code_hash = NULL, pending_email = NULL, pending_ref = NULL WHERE id = ? AND used_at IS NULL',
    ).bind(now, row.id).run();
    if (spent.meta.changes !== 1) return out(400, WRONG);
    // Signed in: every other live code of the address retires, and the housekeeping runs here (never on a guess).
    await db.prepare('UPDATE signin_codes SET code_hash = NULL, pending_email = NULL, pending_ref = NULL WHERE email_hash = ? AND used_at IS NULL')
      .bind(hash).run();
    await prune(db, now);
    const joined = row.pending_email
      && await insertJoin(db, { hash, email: row.pending_email, code: await refCode(env.WAITLIST_SECRET, lower), ref: row.pending_ref });
    const member = await db.prepare('SELECT id, email, ref_code, referrals FROM joins WHERE email_hash = ?').bind(hash).first();
    if (!member) return out(400, WRONG);
    if (joined) {
      // The congratulatory email, once, to the address that just proved it reads its mail; the answer never waits on it.
      // A row made in this request can't be unsubscribed yet, so the welcome needs no unsubscribed_at check.
      const site = `https://${env.WAITLIST_HOST.trim().toLowerCase()}`;
      const welcome = (async () => (context.__welcome || sendWelcome)(env, member.email, {
        place: await placeOf(db, member.id, member.referrals),
        link: `${site}/join/${member.ref_code}`,
        unsub: `${site}/unsubscribe?t=${await unsubToken(env.WAITLIST_SECRET, member.ref_code, hash)}`,
      }))().catch(() => console.error('signin: welcome email failed'));
      if (typeof context.waitUntil === 'function') context.waitUntil(welcome); else await welcome;
    }
    const token = newToken();
    await db.prepare('INSERT INTO sessions (id_hash, join_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .bind(await tokenHash(token), member.id, now, now, now + SESSION_S).run();
    const fl = await gateCookies(env.WAITLIST_SECRET, Math.floor(now / 86400) * 86400);
    return out(200, null, [sessionCookie(token, SESSION_S), ...fl]);
  } catch {
    console.error('signin: storage error on verify');
    return out(503, MESSAGES.down);
  }
}

export async function onRequestPost(context) {
  const timing = context.__waitlistTiming || REAL_TIMING;
  const t0 = timing.now();
  let r;
  try {
    r = await handle(context);
  } catch {
    console.error('signin: unexpected error on verify');
    r = out(503, MESSAGES.down);
  }
  if (r.status === 200 || r.status === 400 || r.status === 503) {
    const wait = JOIN_FLOOR_MS - (timing.now() - t0);
    if (wait > 0) await timing.sleep(wait);
  }
  const res = json(r.status, r.status === 200 ? { ok: true } : { ok: false, message: r.message });
  for (const c of r.cookies ?? []) res.headers.append('Set-Cookie', c);
  return res;
}
