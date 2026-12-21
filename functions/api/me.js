// GET /api/me: the signed-in member's place in line, personal referral link and referral count (operator D681).
// Signed out (no, forged, expired or revoked session): 401 with nothing personal. The session's 30-day expiry
// slides, renewed at most once an hour so a busy reader costs one write an hour, not one per page.
import { overLimit } from '../_lib/waitlist-core.js';
import { liveSession, placeOf, sessionCookie, clearCookie, sessionToken, RENEW_S, SESSION_S } from '../_lib/signin-core.js';
import { configured, onHost, MESSAGES } from './waitlist.js';

const IP_LIMIT = 600;             // a page view is one call, and only on a device that joined
const HEADERS = Object.freeze({
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
});

const reply = (status, payload, cookies = []) => {
  const res = new Response(JSON.stringify(payload), { status, headers: HEADERS });
  for (const c of cookies) res.headers.append('Set-Cookie', c);
  return res;
};

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!configured(env) || !onHost(request, env)) return reply(503, { ok: false, message: MESSAGES.down });
  if (await overLimit(context, env.WAITLIST_SECRET, 'me', IP_LIMIT)) return reply(429, { ok: false, message: MESSAGES.slow });
  const db = env.DB;
  const now = Math.floor(Date.now() / 1000);
  try {
    const s = await liveSession(db, request, now);
    if (!s) return reply(401, { signed_in: false }, sessionToken(request) ? [clearCookie()] : []);
    const m = await db.prepare('SELECT id, ref_code, referrals FROM joins WHERE id = ?').bind(s.join_id).first();
    if (!m) return reply(401, { signed_in: false }, [clearCookie()]);
    const cookies = [];
    if (now - s.last_seen_at >= RENEW_S) {
      await db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?').bind(now, now + SESSION_S, s.id_hash).run();
      cookies.push(sessionCookie(s.token, SESSION_S));
    }
    return reply(200, {
      place: await placeOf(db, m.id, m.referrals),
      link: `${new URL(request.url).origin}/join/${m.ref_code}`, // the page checks the link is its own origin
      referrals: m.referrals,
    }, cookies);
  } catch {
    console.error('signin: storage error on me');
    return reply(503, { ok: false, message: MESSAGES.down });
  }
}
