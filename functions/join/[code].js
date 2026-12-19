// Cloudflare Pages Function: GET /join/<code> -> 302 to /waitlist/#r=<code>, where the waitlist form picks the code up (the form lives only on /waitlist/;
// the fragment never reaches a server and keeps "?" out of page URLs, R-177).
// No storage read: a malformed or unknown code lands on the plain home page, so the route reveals
// nothing about which codes exist. Rate-limited per IP like every route (R-421).

import { overLimit } from '../_lib/waitlist-core.js';

const CODE_RE = /^[0-9a-f]{10}$/;
const CLICK_LIMIT = 120;          // per hour per bucket: a shared link may be opened by many on one carrier IP

const redirect = (to) => new Response(null, {
  status: 302,
  headers: { Location: to, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

export async function onRequestGet(context) {
  const { request, env, params } = context;
  const secret = env && typeof env.WAITLIST_SECRET === 'string' ? env.WAITLIST_SECRET : '';
  // Fail closed: without the secret the limiter cannot key its buckets, so the route is off (R-421).
  if (secret.length < 32) return new Response('Unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
  if (await overLimit(context, secret, 'rr', CLICK_LIMIT)) {
    return new Response('Too many requests', { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': '3600' } });
  }
  const code = Array.isArray(params.code) ? params.code[0] : params.code;
  return redirect(CODE_RE.test(code || '') ? `/waitlist/#r=${code}` : '/');
}
