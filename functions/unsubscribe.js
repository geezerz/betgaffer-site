// /unsubscribe?t=<token>: "Stop these emails" from the welcome email (S533 #1405, Legal). GET only asks, so a link
// scanner opening the URL changes nothing; POST acts: the mail app's RFC 8058 one-click (no Origin) or the page's
// button (this origin). The token is the capability (unsubToken), so no sign-in; a foreign Origin is refused all
// the same. Idempotent. The place on the list stays, and the launch invite still goes (d1/0003_unsubscribe.sql).
import { overLimit, unsubToken } from './_lib/waitlist-core.js';
import { sameHex } from './_lib/signin-core.js';
import { configured, onHost } from './api/waitlist.js';

export const IP_LIMIT = 600;      // a mail provider's one-click POSTs for many people can share one IP
const TOKEN_RE = /^([0-9a-f]{10})[0-9a-f]{32}$/;
const HEADERS = Object.freeze({
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer', // the token is in the URL
  'X-Content-Type-Options': 'nosniff',
  // _headers never reaches a Function's response: the site's own CSP, pinned equal to site/build.mjs HEADERS by a test.
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'sha256-TKgytA7vsDgW/p1jLKzPFybXPQz/MaURlOgpmGke+rs=' https://static.cloudflareinsights.com; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
});

/** One of the site's built pages (site/lib/email-pages.js) with this status; plain text if the asset can't be read. */
async function page(context, path, status) {
  let body = 'Something went wrong. Please try again later.';
  try {
    const r = await context.env.ASSETS.fetch(new URL(path, context.request.url));
    if (r.ok) body = await r.text();
  } catch { /* the fallback line */ }
  return new Response(body, { status, headers: HEADERS });
}

/** The joins row a well-formed, correctly signed token names, or null. */
async function member(db, secret, t) {
  const m = TOKEN_RE.exec(t || '');
  if (!m) return null;
  const row = await db.prepare('SELECT id, email_hash, unsubscribed_at FROM joins WHERE ref_code = ?').bind(m[1]).first();
  return row && sameHex(await unsubToken(secret, m[1], row.email_hash), t) ? row : null;
}

async function handle(context, act) {
  const { request, env } = context;
  if (!configured(env) || !onHost(request, env)) return page(context, '/waitlist/unavailable/', 503);
  if (await overLimit(context, env.WAITLIST_SECRET, 'un', IP_LIMIT)) return page(context, '/waitlist/slow-down/', 429);
  const origin = request.headers.get('Origin');
  if (act && origin !== null && origin !== new URL(request.url).origin) return page(context, '/email/bad-link/', 403);
  try {
    const row = await member(env.DB, env.WAITLIST_SECRET, new URL(request.url).searchParams.get('t'));
    if (!row) return page(context, '/email/bad-link/', 400);
    if (row.unsubscribed_at === null && act) {
      await env.DB.prepare('UPDATE joins SET unsubscribed_at = ? WHERE id = ? AND unsubscribed_at IS NULL')
        .bind(Math.floor(Date.now() / 1000), row.id).run();
    }
    return page(context, row.unsubscribed_at === null && !act ? '/email/stop/' : '/email/stopped/', 200);
  } catch {
    console.error('unsubscribe: storage error');
    return page(context, '/waitlist/unavailable/', 503);
  }
}

export const onRequestGet = (context) => handle(context, false);
export const onRequestPost = (context) => handle(context, true);
