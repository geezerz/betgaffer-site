// Cloudflare Pages Function: GET /api/gate?b=<board> -> {rows} for a visitor on the list for BetGaffer Founder Program.
//
// The teams ranked above the free cards live in streaks/gated.json (the build copies streaks/v2/gated.json there) as AES-256-GCM ciphertext (public, like the
// rest of the repo); this opens it with STREAKS_KEY for a request carrying a valid bg_fl cookie, which
// functions/api/waitlist.js sets on a join. Bindings: ASSETS (Pages), WAITLIST_SECRET and WAITLIST_HOST
// (shared with the waitlist), STREAKS_KEY (secret: base64 of 32 random bytes).
// Boards: { markets: { '<slug>': rows, '10-10-club': rows }, series: { '<slug>/<series>': rows } }, each row a v2 row, in board order.
// Every answer is private, no-store, noindex; the pages treat any failure as "stay locked".
// Privacy: nothing about the visitor or the key is logged.

import { decryptGated, verify } from '../_lib/gate.js';
import { overLimit } from '../_lib/waitlist-core.js';

const RATE_LIMIT = 120; // per bucket per window; a board is one request per page view
const MIN_SECRET = 32;
const BOARD_RE = /^[a-z0-9-]{1,40}(?:\/[a-z0-9-]{1,40})?$/;
const HEADERS = Object.freeze({
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
  'X-Robots-Tag': 'noindex',
  'X-Content-Type-Options': 'nosniff',
});

const reply = (status, payload) => new Response(JSON.stringify(payload), { status, headers: HEADERS });

function cookieValue(header, name) {
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  if (!env || typeof env.WAITLIST_SECRET !== 'string' || env.WAITLIST_SECRET.length < MIN_SECRET
    || typeof env.WAITLIST_HOST !== 'string' || url.hostname !== env.WAITLIST_HOST.trim().toLowerCase()) {
    return reply(503, { error: 'unavailable' });
  }
  if (await overLimit(context, env.WAITLIST_SECRET, 'gate', RATE_LIMIT)) return reply(429, { error: 'slow down' });
  if (!(await verify(env.WAITLIST_SECRET, cookieValue(request.headers.get('Cookie') || '', 'bg_fl'), Math.floor(Date.now() / 1000)))) {
    return reply(403, { error: 'forbidden' });
  }
  const board = url.searchParams.get('b');
  if (board === null || !BOARD_RE.test(board)) return reply(404, { error: 'not found' });

  let gated;
  try {
    const res = await env.ASSETS.fetch(new URL('/streaks/gated.json', request.url));
    if (!res.ok) return reply(503, { error: 'unavailable' });
    gated = await decryptGated(env.STREAKS_KEY, await res.json());
  } catch {
    console.error('gate: could not open the gated boards'); // fixed text: no key, no cookie, no data
    return reply(503, { error: 'unavailable' });
  }
  const group = board.includes('/') ? gated?.series : gated?.markets;
  const rows = group && Object.hasOwn(group, board) ? group[board] : null;
  // forward-only (D500): a row whose match has kicked off is never sent, even before the next publish drops it
  return Array.isArray(rows) ? reply(200, { rows: rows.filter((r) => Date.parse(r?.ko) > Date.now()) }) : reply(404, { error: 'not found' });
}
