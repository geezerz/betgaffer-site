// S533 #1405 (Legal): "Stop these emails" on the welcome email, RFC 8058 one-click, the D1 flag.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeD1, installCache, run, ORIGIN } from './fn-fakes.js';
import { onRequestGet, onRequestPost, IP_LIMIT } from '../functions/unsubscribe.js';
import { unsubToken } from '../functions/_lib/waitlist-core.js';
import { welcomeEmail, sendWelcome } from '../functions/_lib/mail.js';
import { HEADERS } from '../site/build.mjs';

const SECRET = 'k'.repeat(48);
const PAGES = { '/email/stop/': 'STOP', '/email/stopped/': 'STOPPED', '/email/bad-link/': 'BAD', '/waitlist/slow-down/': 'SLOW', '/waitlist/unavailable/': 'DOWN' };
const ASSETS = { fetch: async (u) => { const p = new URL(u).pathname; return p in PAGES ? new Response(PAGES[p]) : new Response('nf', { status: 404 }); } };
const env = (d1, extra = {}) => ({ DB: d1, WAITLIST_SECRET: SECRET, WAITLIST_HOST: 'betgaffer.com', ASSETS, ...extra });
// A mail provider's one-click POST carries no Origin; the page's button carries this site's.
const req = (method, t, { origin, ip = '203.0.113.9', host = ORIGIN } = {}) => new Request(`${host}/unsubscribe${t === undefined ? '' : `?t=${t}`}`, {
  method,
  headers: { 'CF-Connecting-IP': ip, ...(origin ? { Origin: origin } : {}), ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
  body: method === 'POST' ? 'List-Unsubscribe=One-Click' : undefined,
});
const get = (d1, t, o) => run(onRequestGet, req('GET', t, o), env(d1));
const post = (d1, t, o) => run(onRequestPost, req('POST', t, o), env(d1));
const tokenOf = (d1, email) => { const r = d1.row(email); return unsubToken(SECRET, r.ref_code, r.email_hash); };
const seeded = () => { const d1 = new FakeD1(); d1.add('a@example.com', { referrals: 3 }); d1.add('b@example.com'); return d1; };

afterEach(() => { delete globalThis.caches; });

test('migration 0003: joins gains unsubscribed_at, NULL for every row until the person asks', () => {
  const d1 = seeded();
  assert.ok(d1.db.prepare('PRAGMA table_info(joins)').all().some((c) => c.name === 'unsubscribed_at'));
  assert.equal(d1.row('a@example.com').unsubscribed_at, null);
});

test('token: the public ref code + a 128-bit HMAC tag; per address, per secret, never the address', async () => {
  const d1 = seeded();
  const t = await tokenOf(d1, 'a@example.com');
  assert.match(t, /^[0-9a-f]{42}$/);
  assert.ok(t.startsWith(d1.row('a@example.com').ref_code));
  assert.notEqual((await tokenOf(d1, 'b@example.com')).slice(10), t.slice(10));
  const r = d1.row('a@example.com');
  assert.notEqual(await unsubToken('j'.repeat(48), r.ref_code, r.email_hash), t);
  assert.doesNotMatch(t, /example/);
});

test('GET asks first: a link scanner opening the URL changes nothing; private, uncached, unindexed, no referrer', async () => {
  installCache();
  const d1 = seeded();
  const r = await get(d1, await tokenOf(d1, 'a@example.com'));
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'STOP');
  assert.equal(d1.row('a@example.com').unsubscribed_at, null);
  for (const [h, v] of [['Cache-Control', 'no-store'], ['X-Robots-Tag', 'noindex'], ['Referrer-Policy', 'no-referrer'], ['Content-Type', 'text/html; charset=utf-8']]) {
    assert.equal(r.headers.get(h), v, h);
  }
  assert.equal(r.headers.get('Content-Security-Policy'), /Content-Security-Policy: (.*)/.exec(HEADERS)[1], "the site's CSP, JSON-LD hash included");
});

test('one-click POST (RFC 8058, no Origin) flags the address; a replay and the page button are no-ops; the place stays', async () => {
  installCache();
  const d1 = seeded();
  const t = await tokenOf(d1, 'a@example.com');
  const before = { ...d1.row('a@example.com') };
  const r = await post(d1, t);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'STOPPED');
  const at = d1.row('a@example.com').unsubscribed_at;
  assert.ok(Number.isInteger(at) && at > 0);
  for (const again of [await post(d1, t), await post(d1, t, { origin: ORIGIN })]) {
    assert.equal(again.status, 200);
    assert.equal(await again.text(), 'STOPPED');
  }
  assert.deepEqual({ ...d1.row('a@example.com') }, { ...before, unsubscribed_at: at }, 'only the flag changes, once: id, referrals and ref code stay');
  assert.equal(d1.row('b@example.com').unsubscribed_at, null, 'nobody else');
  assert.equal(await (await get(d1, t)).text(), 'STOPPED', 'already unsubscribed: GET says so, with no button');
});

test('a bad token is refused on GET and POST and flags nobody', async () => {
  installCache();
  const d1 = seeded();
  const a = await tokenOf(d1, 'a@example.com');
  const b = await tokenOf(d1, 'b@example.com');
  const r = d1.row('a@example.com');
  const flip = (s) => s.slice(0, -1) + (s.endsWith('0') ? '1' : '0');
  for (const t of [undefined, '', 'abc', a.slice(0, -1), `${a}0`, a.toUpperCase(), flip(a), a.slice(0, 10) + b.slice(10),
    await unsubToken('j'.repeat(48), r.ref_code, r.email_hash), `ffffffffff${a.slice(10)}`, encodeURIComponent("' OR 1=1 --")]) {
    for (const call of [get, post]) {
      const res = await call(d1, t);
      assert.equal(res.status, 400, `${call.name} ${t}`);
      assert.equal(await res.text(), 'BAD');
    }
  }
  assert.ok(d1.all().every((row) => row.unsubscribed_at === null));
});

test('CSRF: a POST from another origin is refused, even with a good token', async () => {
  installCache();
  const d1 = seeded();
  const r = await post(d1, await tokenOf(d1, 'a@example.com'), { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  assert.equal(d1.row('a@example.com').unsubscribed_at, null);
});

test('rate-limited per IP (R-421), GET and POST alike; off-host or unconfigured is unavailable', async () => {
  installCache();
  const d1 = seeded();
  const t = await tokenOf(d1, 'a@example.com');
  for (let i = 0; i < IP_LIMIT; i++) assert.equal((await get(d1, t)).status, 200);
  const slow = await post(d1, t);
  assert.equal(slow.status, 429);
  assert.equal(await slow.text(), 'SLOW');
  assert.equal(d1.row('a@example.com').unsubscribed_at, null);
  assert.equal((await get(d1, t, { ip: '203.0.113.10' })).status, 200, 'another IP has its own bucket');
  assert.equal((await get(d1, t, { host: 'https://betgaffer-site.pages.dev' })).status, 503);
  const bare = await run(onRequestPost, req('POST', t), { ASSETS });
  assert.equal(bare.status, 503);
  assert.equal(await bare.text(), 'DOWN');
});

test('a storage failure is unavailable, never a false "done"', async () => {
  installCache();
  const d1 = seeded();
  const t = await tokenOf(d1, 'a@example.com');
  d1.failWrite = () => true;
  assert.equal((await post(d1, t)).status, 503);
});

test('welcome email: a visible "Stop these emails" link in both twins, and the one-click headers on the send', async () => {
  const unsub = 'https://betgaffer.com/unsubscribe?t=0123456789abcdef0123456789abcdef0123456789';
  const w = welcomeEmail({ place: 7, link: 'https://betgaffer.com/join/0123456789', unsub });
  assert.ok(w.text.includes(`Stop these emails: ${unsub}`));
  assert.match(w.html, new RegExp(`<a href="${unsub.replace(/[?.]/g, '\\$&')}"[^>]*>Stop these emails</a>`));
  let body;
  await sendWelcome({ RESEND_API_KEY: 're_test', MAIL_FROM: 'BetGaffer <signin@betgaffer.com>' }, 'a@example.com',
    { place: 7, link: 'https://betgaffer.com/join/0123456789', unsub },
    async (url, init) => { body = JSON.parse(init.body); return new Response('{}'); });
  assert.deepEqual(body.headers, {
    'List-Unsubscribe': `<${unsub}>`, // Legal: https one-click only, no hand-handled mailto
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  });
});
