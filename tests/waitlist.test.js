// Waitlist: the Pages Function (spec §8 S2–S5, §10, test 10), the build-time form, the browser module.
//
// The Function's handlers are imported and driven in-process with Node 22's global Request/Response
// and crypto.subtle, an in-memory fake KV with injectable failures, and a caches.default stub that is
// installed on globalThis per test and removed afterwards. Nothing is spawned.
//
// The join path's minimum response time is driven by an injected clock + sleep (context
// `__waitlistTiming`), so the suite stays fast while the floor is still asserted.

import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { FakeD1, installCache, fakeTiming, run, snap, sha } from './fn-fakes.js';
import { onRequestGet as onRequestR } from '../functions/join/[code].js';
import { verify } from '../functions/_lib/gate.js';
import { importSql } from '../tools/kv-to-d1.mjs';
import { writeSecret } from '../tools/new-secret.mjs';
import { refCode } from '../functions/_lib/waitlist-core.js';
import { onRequestPost, onRequestGet, insertJoin } from '../functions/api/waitlist.js';
import { SENT } from '../functions/api/signin/request.js';
import {
  waitlistForm, waitlistResultPage, waitlistResultMeta, WAITLIST_RESULT_KINDS, CONSENT_TEXT, WAITLIST_CAP, THANKS_MESSAGE,
} from '../site/lib/waitlist-form.js';
import {
  placesText, messageFor, placesUpdater, MEMBER, ON_LIST, isJoined, shareUrl, refFromHash, saneLink, saneMe,
} from '../site/assets/js/waitlist.js';
import { WAITLIST_PLACES } from '../site/lib/founding.js';
import { escHtml } from '../site/lib/esc.js';
import siteConfig from '../site/config.js';
import { welcomeEmail } from '../functions/_lib/mail.js';

// The private platform's name, built from char codes so the literal never appears in this repo.
const INTERNAL = String.fromCharCode(70, 111, 114, 101, 99, 97, 120, 116);
const ORIGIN = 'https://betgaffer.com';
const ENDPOINT = `${ORIGIN}/api/waitlist`;
const SECRET = 'k'.repeat(48);
const IP = '203.0.113.77';
const FLOOR_MS = 1000;
const HOST = 'betgaffer.com';
// The spec §3 thanks copy: one message for a new and an existing address (enumeration-safe).
const SUCCESS = { ok: true, message: SENT };
const MSG = {
  adult: 'Please confirm you are 18 or over.',
  email: 'Please enter a valid email address.',
  slow: 'Too many attempts — try again in an hour.',
  down: 'The waitlist is temporarily unavailable.',
};
const linkOf = async (email) => `${ORIGIN}/join/${await refCode(SECRET, email.trim().toLowerCase())}`;
const ch = (code) => String.fromCharCode(code);

// ─── fakes ──────────────────────────────────────────────────────────────────────────────────────





afterEach(() => {
  delete globalThis.caches;
  mock.timers.reset();
});

function env(d1 = new FakeD1(), extra = {}) {
  return { DB: d1, WAITLIST_SECRET: SECRET, WAITLIST_HOST: HOST, RESEND_API_KEY: 're_test', MAIL_FROM: 'BetGaffer <signin@betgaffer.com>', ...extra };
}



/**
 * A POST to the endpoint. `fields` overrides the default valid form; `headers` values of null drop
 * that header. JSON-accepting by default; `js: false` is the no-JS form post.
 */
function postReq({ fields = {}, body, headers = {}, js = true, ip = IP } = {}) {
  const h = new Headers();
  h.set('Accept', js ? 'application/json' : 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8');
  h.set('Origin', ORIGIN);
  if (ip !== null) h.set('CF-Connecting-IP', ip);
  for (const [k, v] of Object.entries(headers)) {
    if (v === null) h.delete(k); else h.set(k, v);
  }
  const b = body !== undefined
    ? body
    : new URLSearchParams({ email: 'ada@example.com', adult: 'yes', bg_ref: '', ...fields });
  return new Request(ENDPOINT, { method: 'POST', headers: h, body: b });
}

const post = (e, opts = {}) => run(onRequestPost, postReq(opts), e, opts);
const get = (e, opts = {}) => run(onRequestGet, new Request(ENDPOINT, { headers: { Accept: 'application/json' } }), e, opts);


function assertHardened(res, label = '') {
  assert.equal(res.headers.get('Cache-Control'), 'no-store', `Cache-Control ${label}`);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff', `nosniff ${label}`);
}

async function assertJson(res, status, message) {
  assert.equal(res.status, status);
  assertHardened(res, `(${status})`);
  assert.match(res.headers.get('Content-Type'), /^application\/json/);
  const j = await res.json();
  assert.equal(j.message, message);
  assert.equal(j.ok, status === 200);
  return j;
}

// ─── POST: joining is the code request (operator 12-21, "Join with a code") ─────────────────────

test('a join waits as a pending code: hashed key, address as typed (trimmed), nobody on the list yet, no cookie', async () => {
  const d1 = new FakeD1();
  const res = await post(env(d1), { fields: { email: '  Ada.Obi@Example.COM  ' } });
  assert.deepEqual(await assertJson(res, 200, SUCCESS.message), SUCCESS);
  assert.equal(res.headers.getSetCookie().length, 0, 'the founders-list cookies come with the verified code, never before');
  assert.equal(d1.count(), 0, 'not on the list until the code is entered');
  const c = d1.pending('ada.obi@example.com');
  assert.deepEqual([c.email_hash, c.pending_email, c.used_at], [sha('ada.obi@example.com'), 'Ada.Obi@Example.COM', null]);
  assert.match(c.code_hash, /^[0-9a-f]{64}$/);
});

test('JSON bodies are accepted as well as form posts', async () => {
  const d1 = new FakeD1();
  const res = await post(env(d1), {
    body: JSON.stringify({ email: 'json@example.com', adult: 'yes', bg_ref: '' }),
    headers: { 'Content-Type': 'application/json' },
  });
  await assertJson(res, 200, SUCCESS.message);
  assert.ok(d1.pending('json@example.com'));
});

// ─── test 10: enumeration ───────────────────────────────────────────────────────────────────────

test('ENUMERATION: a member and a new address get identical status, headers and body (JSON and no-JS 303)', async () => {
  const d1 = new FakeD1();
  d1.add('member@example.com');
  for (const js of [true, false]) {
    const member = await snap(await post(env(d1), { js, fields: { email: 'member@example.com' }, ip: js ? '192.0.2.1' : '192.0.2.2' }));
    const fresh = await snap(await post(env(d1), { js, fields: { email: 'fresh@example.com' }, ip: js ? '192.0.2.3' : '192.0.2.4' }));
    assert.deepEqual(fresh, member, `js=${js}`);
    if (js) assert.deepEqual(JSON.parse(member.body), SUCCESS, 'no link, no position, no count');
    else assert.ok(member.headers.some(([k, v]) => k === 'location' && v === '/waitlist/thanks/'));
  }
});

test('a storage failure is the same floored 503 for a member and a new address (JSON and no-JS)', async () => {
  const d1 = new FakeD1();
  d1.add('member@example.com');
  d1.failWrite = () => true;
  const a = await snap(await post(env(d1), { fields: { email: 'member@example.com' } }));
  const b = await snap(await post(env(d1), { fields: { email: 'new@example.com' } }));
  assert.deepEqual(a, b);
  assert.equal(a.status, 503);
  assert.deepEqual(JSON.parse(a.body), { ok: false, message: MSG.down });
  const c = await post(env(d1), { js: false, fields: { email: 'new@example.com' } });
  assert.equal(c.headers.get('Location'), '/waitlist/unavailable/');
});

test('honeypot (bg_ref): a filled field gets the normal success and stores nothing', async () => {
  const real = await snap(await post(env(new FakeD1()), { fields: { email: 'bot@example.com' } }));
  const d1 = new FakeD1();
  const bot = await snap(await post(env(d1), { fields: { email: 'bot@example.com', bg_ref: 'http://spam.example' } }));
  assert.deepEqual(bot, real);
  assert.equal(d1.writes(), 0);
  assert.equal(d1.count(), 0);
  const d12 = new FakeD1();
  const r = await post(env(d12), { js: false, fields: { bg_ref: 'x' } });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('Location'), '/waitlist/thanks/');
  assert.equal(d12.count(), 0);
});

// ─── I1: minimum response time ──────────────────────────────────────────────────────────────────

test('TIMING (I1): success and 503 outcomes on the join path all take at least 1000 ms', async () => {
  // D1 latency is modelled at 120 ms per op; a member and a new address now cost the same ops, and the floor
  // hides whatever is left (a send, a prune).
  const outcomes = {};
  const timed = async (label, setup, opts) => {
    const clock = fakeTiming();
    const d1 = new FakeD1();
    d1.clock = clock;
    d1.opCost = 120;
    setup(d1);
    const res = await post(env(d1), { ...opts, clock });
    outcomes[label] = { status: res.status, end: clock.now, slept: clock.slept };
  };
  await timed('new', () => {});
  await timed('existing', (d1) => d1.add('ada@example.com'));
  await timed('honeypot', () => {}, { fields: { bg_ref: 'x' } });
  await timed('put-503', (d1) => { d1.failWrite = () => true; });
  await timed('get-503', (d1) => { d1.failRead = () => true; });
  for (const [label, o] of Object.entries(outcomes)) {
    assert.ok([200, 503].includes(o.status), label);
    assert.equal(o.end, FLOOR_MS, `${label} ends at the floor (slept ${o.slept})`);
    assert.equal(o.slept.length, 1, `${label} slept once`);
  }
  assert.equal(outcomes.new.slept[0], outcomes.existing.slept[0], 'a member and a new address take the same time even before the floor');

  // unconfigured 503 is floored too; an outcome already past the floor does not sleep
  const c1 = fakeTiming();
  assert.equal((await post({}, { clock: c1 })).status, 503);
  assert.equal(c1.now, FLOOR_MS);
  const c2 = fakeTiming();
  const slow = new FakeD1();
  slow.clock = c2;
  slow.opCost = 500;
  assert.equal((await post(env(slow), { clock: c2 })).status, 200);
  assert.deepEqual(c2.slept, []);
});

test('TIMING (I1): the real default sleep is used when no clock is injected', async () => {
  const t0 = performance.now();
  const res = await onRequestPost({ request: postReq({ fields: { email: 'real-clock@example.com' } }), env: env() });
  assert.equal(res.status, 200);
  assert.ok(performance.now() - t0 >= FLOOR_MS - 20, `took ${performance.now() - t0} ms`);
});

// ─── validation ─────────────────────────────────────────────────────────────────────────────────

test('missing or wrong 18+ confirmation → 400, nothing stored', async () => {
  for (const adult of [undefined, '', 'no', 'YES ', 'on', 'true']) {
    const d1 = new FakeD1();
    const fields = { email: 'ada@example.com', bg_ref: '' };
    if (adult !== undefined) fields.adult = adult;
    const res = await post(env(d1), { body: new URLSearchParams(fields) });
    await assertJson(res, 400, MSG.adult);
    assert.equal(d1.codeCount(), 0, `adult=${JSON.stringify(adult)}`);
  }
});

test('malformed, formula-leading and non-ASCII addresses → 400, nothing stored (I3)', async () => {
  const bad = [
    '', '   ', 'ada', 'ada@', '@example.com', 'ada@example', 'ada@example.c', 'ada@@example.com',
    'a da@example.com', 'ada@exa mple.com', 'ada@example.com.', 'ada@.example.com', 'ada@example..com',
    'ada@-example.com', 'ada@example-.com', 'ada@example.c0m',
    '=HYPERLINK("x")@example.com', '=ada@example.com', '+ada@example.com', '-ada@example.com', '@ada@example.com',
    'ada,obi@example.com', 'ada@example,com', '"ada"@example.com', 'ada"@example.com', '<ada>@example.com',
    'ada@exa<mple.com', 'ada(x)@example.com', 'ada;x@example.com', 'ada\\x@example.com', 'ada:x@example.com',
    `ada${ch(0x202e)}moc@example.com`, `ada@example.com${ch(0x2028)}`, `ada${ch(0x2028)}x@example.com`,
    `ada@example.com${ch(0x2029)}`, `${ch(0xfeff)}ada@example.com`, `ada@example.com${ch(0xa0)}`,
    `ad${ch(0xe1)}@example.com`, `ada@ex${ch(0xe1)}mple.com`, `ada@${ch(0x0435)}xample.com`,
    `ada${ch(0)}@example.com`, `ada${ch(7)}x@example.com`, `ada${ch(0x7f)}@example.com`,
    `${'a'.repeat(243)}@example.com`, // 255 chars
  ];
  assert.equal(bad.at(-1).length, 255);
  for (const email of bad) {
    const d1 = new FakeD1();
    const res = await post(env(d1), { fields: { email } });
    await assertJson(res, 400, MSG.email);
    assert.equal(d1.codeCount(), 0, `stored ${JSON.stringify(email)}`);
  }
  // premise: valid shapes, including the 254-char boundary, are accepted
  for (const email of [`${'a'.repeat(242)}@example.com`, 'ada+wl@example.com.ng', "o'brien@mail.example.org",
    'a.b_c-d@sub-1.example.io', 'x=y@example.com']) {
    const d1 = new FakeD1();
    await assertJson(await post(env(d1), { fields: { email } }), 200, SUCCESS.message);
    assert.equal(d1.codeCount(), 1, email);
  }
});

test('a JSON body with non-string fields or a non-object body → 400, nothing stored', async () => {
  for (const body of ['{"email":["a@example.com"],"adult":"yes"}', '{"email":"a@example.com","adult":true}', '[]', 'null', '{bad']) {
    const d1 = new FakeD1();
    const res = await post(env(d1), { body, headers: { 'Content-Type': 'application/json' } });
    assert.equal(res.status, 400, body);
    assertHardened(res);
    assert.equal(d1.codeCount(), 0);
  }
});

test('a 3 KB body → 413 whether or not Content-Length declares it; 2048 bytes is accepted', async () => {
  const pad = (n) => {
    const base = new URLSearchParams({ email: 'ada@example.com', adult: 'yes', bg_ref: '', pad: '' }).toString();
    return base + 'x'.repeat(n - base.length);
  };
  const d1 = new FakeD1();
  let res = await post(env(d1), { body: pad(3072), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(res.status, 413);
  assertHardened(res);
  res = await post(env(d1), { body: pad(3072), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': '3072' } });
  assert.equal(res.status, 413);
  assert.equal(d1.codeCount(), 0);
  res = await post(env(d1), { body: pad(2048), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  await assertJson(res, 200, SUCCESS.message);
});

test('an unsupported content type → 415', async () => {
  const res = await post(env(), { body: 'email=ada@example.com&adult=yes', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(res.status, 415);
  assertHardened(res);
});

test('a cross-origin POST → 403; same-origin and absent Origin are accepted', async () => {
  for (const origin of ['https://evil.example', 'http://betgaffer.com', 'https://betgaffer.com.evil.example', 'null']) {
    const d1 = new FakeD1();
    const res = await post(env(d1), { headers: { Origin: origin } });
    assert.equal(res.status, 403, origin);
    assertHardened(res);
    assert.equal(d1.codeCount(), 0);
  }
  await assertJson(await post(env(), { headers: { Origin: null } }), 200, SUCCESS.message);
});

// ─── configuration and storage failures: never a fake success ───────────────────────────────────

test('missing KV binding, secret (or a short secret) or host → 503 on POST and GET', async () => {
  const MAIL = { RESEND_API_KEY: 're_test', MAIL_FROM: 'BetGaffer <signin@betgaffer.com>' };
  const cases = [
    { WAITLIST_SECRET: SECRET, WAITLIST_HOST: HOST },
    { DB: new FakeD1(), WAITLIST_HOST: HOST },
    { DB: new FakeD1(), WAITLIST_SECRET: 'too-short', WAITLIST_HOST: HOST },
    { DB: new FakeD1(), WAITLIST_SECRET: '', WAITLIST_HOST: HOST },
    { DB: new FakeD1(), WAITLIST_SECRET: SECRET },
    { DB: new FakeD1(), WAITLIST_SECRET: SECRET, WAITLIST_HOST: '' },
    {},
  ].map((e) => ({ ...MAIL, ...e }));
  // premise: the same env with the host present works
  await assertJson(await post({ DB: new FakeD1(), WAITLIST_SECRET: SECRET, WAITLIST_HOST: HOST, ...MAIL }), 200, SUCCESS.message);
  for (const e of cases) {
    await assertJson(await post(e), 503, MSG.down);
    await assertJson(await get(e), 503, MSG.down);
    const nojs = await post(e, { js: false });
    assert.equal(nojs.status, 303);
    assert.equal(nojs.headers.get('Location'), '/waitlist/unavailable/');
  }
});

test('HOST (I2): off the configured host (e.g. <project>.pages.dev) joins and places → 503, floored', async () => {
  const cache = installCache();
  for (const origin of ['https://betgaffer-site.pages.dev', 'https://abc123.betgaffer-site.pages.dev', 'https://www.betgaffer.com']) {
    const d1 = new FakeD1();
    const mk = (js) => {
      const h = { Accept: js ? 'application/json' : 'text/html', Origin: origin, 'CF-Connecting-IP': IP };
      return new Request(`${origin}/api/waitlist`, { method: 'POST', headers: h, body: new URLSearchParams({ email: 'ada@example.com', adult: 'yes', bg_ref: '' }) });
    };
    const clock = fakeTiming();
    const res = await run(onRequestPost, mk(true), env(d1), { clock });
    await assertJson(res, 503, MSG.down);
    assert.equal(clock.now, FLOOR_MS, `${origin}: the floor applies`);
    const nojs = await run(onRequestPost, mk(false), env(d1));
    assert.equal(nojs.status, 303);
    assert.equal(nojs.headers.get('Location'), '/waitlist/unavailable/');
    const g = await run(onRequestGet, new Request(`${origin}/api/waitlist`), env(d1));
    await assertJson(g, 503, MSG.down);
    assert.equal(d1.reads + d1.runs, 0, `${origin}: D1 untouched`);
  }
  assert.equal(cache.entries.size, 0, 'no rate-limit bucket, flag or places entry off-host');
  // the configured host is matched case-insensitively from the env value
  await assertJson(await post(env(new FakeD1(), { WAITLIST_HOST: ' BetGaffer.com ' })), 200, SUCCESS.message);
});

test('RACE: two simultaneous joins for the same NEW address both succeed identically; each gets a live code, nobody joins yet', async () => {
  const cache = installCache();
  const d1 = new FakeD1();
  const [a, b] = await Promise.all([
    post(env(d1), { fields: { email: 'twin@example.com' }, ip: '192.0.2.21' }),
    post(env(d1), { fields: { email: 'twin@example.com' }, ip: '192.0.2.22' }),
  ]);
  const sa = await snap(a);
  assert.equal(sa.status, 200);
  assert.deepEqual(await snap(b), sa);
  assert.equal(cache.flag(), undefined);
  assert.equal(d1.codeCount(), 2);
  assert.equal(d1.count(), 0);
  await assertJson(await post(env(d1), { fields: { email: 'after@example.com' }, ip: '192.0.2.23' }), 200, SUCCESS.message);
});

test('TIMING: an unexpected throw inside join is a floored 503, never an unhandled error', async () => {
  const throwing = {
    DB: new FakeD1(),
    WAITLIST_HOST: HOST,
    get WAITLIST_SECRET() { throw new Error('binding exploded'); },
  };
  const clock = fakeTiming();
  await assertJson(await post(throwing, { clock }), 503, MSG.down);
  assert.equal(clock.now, FLOOR_MS);
  const nojs = await post(throwing, { js: false });
  assert.equal(nojs.status, 303);
  assert.equal(nojs.headers.get('Location'), '/waitlist/unavailable/');
});

test('KV failures (the record read, the record write, the daily write limit) → 503, never success', async () => {
  const scenarios = [
    (d1) => { d1.failRead = () => true; },
    (d1) => { d1.failWrite = () => true; },
    (d1) => { d1.failWrite = () => true; d1.writeError = 'KV PUT failed: 500'; },
  ];
  for (const arm of scenarios) {
    const d1 = new FakeD1();
    arm(d1);
    await assertJson(await post(env(d1)), 503, MSG.down);
    const nojs = await post(env(d1), { js: false, fields: { email: 'other@example.com' } });
    assert.equal(nojs.status, 303);
    assert.equal(nojs.headers.get('Location'), '/waitlist/unavailable/');
  }
});

// ─── rate limit (Cache-API backstop) ────────────────────────────────────────────────────────────

const JOIN_LIMIT = 60; // D561 raise_60: carrier NAT puts many phones behind one IP

test('RATE LIMIT: the attempt after JOIN_LIMIT from one IP within the hour → 429; nothing IP-derived reaches KV', async () => {
  const cache = installCache();
  const d1 = new FakeD1();
  for (let i = 1; i <= JOIN_LIMIT; i += 1) {
    const res = await post(env(d1), { fields: { email: `user${i}@example.com` } });
    assert.equal(res.status, 200, `attempt ${i}`);
  }
  await assertJson(await post(env(d1), { fields: { email: 'over@example.com' } }), 429, MSG.slow);
  assert.ok(!d1.pending('over@example.com'), 'the limited attempt stored nothing');
  const nojs = await post(env(d1), { js: false, fields: { email: 'user22@example.com' } });
  assert.equal(nojs.status, 303);
  assert.equal(nojs.headers.get('Location'), '/waitlist/slow-down/');

  await assertJson(await post(env(d1), { ip: '198.51.100.9', fields: { email: 'other@example.com' } }), 200, SUCCESS.message);

  assert.equal(d1.codeCount(), JOIN_LIMIT + 1);
  for (const r of d1.all()) assert.ok(!JSON.stringify(r).includes(IP), `IP found in row ${r.id}`);
  assert.ok(cache.entries.size >= 1);
  for (const [k, e] of cache.entries) {
    assert.ok(!k.includes(IP) && !e.body.includes(IP), `raw IP in cache entry ${k}`);
    assert.ok(e.maxAge > 0 && e.maxAge <= 3600, `max-age ${e.maxAge}`);
  }
});

test('RATE LIMIT (I2): IPv6 addresses share a bucket per /56, whatever the notation', async () => {
  const cache = installCache();
  const d1 = new FakeD1();
  // rotate both the interface ID and the subnet byte (low byte of group 3) inside 2001:db8:1:200::/56
  for (let i = 1; i <= JOIN_LIMIT; i += 1) {
    const ip = `2001:db8:1:2${(i * 4).toString(16).padStart(2, '0')}::${i.toString(16)}`;
    assert.equal((await post(env(d1), { ip, fields: { email: `v6-${i}@example.com` } })).status, 200, ip);
  }
  assert.equal(cache.rateBuckets().length, 1, 'one bucket for the whole /56');
  for (const ip of ['2001:db8:1:2ff:ffff:ffff:ffff:ffff', '2001:0DB8:0001:0200:a:b:c:d', '2001:db8:1:200::', '2001:db8:1:2a0:0:0:0:1%eth0']) {
    assert.equal((await post(env(d1), { ip, fields: { email: 'rotated@example.com' } })).status, 429, ip);
  }
  // a different /56 is a different bucket: the high byte of group 3 or an earlier group differs
  assert.equal((await post(env(d1), { ip: '2001:db8:1:300::1', fields: { email: 'next56@example.com' } })).status, 200);
  assert.equal((await post(env(d1), { ip: '2001:db8::1', fields: { email: 'zero56@example.com' } })).status, 200);
  assert.equal(cache.rateBuckets().length, 3);
  // IPv4 buckets stay per address
  assert.equal((await post(env(d1), { ip: '192.0.2.1', fields: { email: 'v4a@example.com' } })).status, 200);
  assert.equal((await post(env(d1), { ip: '192.0.2.2', fields: { email: 'v4b@example.com' } })).status, 200);
  assert.equal(cache.rateBuckets().length, 5);
  for (const k of cache.entries.keys()) assert.ok(!/2001|db8|192\.0\.2/i.test(k), `raw address in cache key ${k}`);
});

test('RATE LIMIT: the window closes after an hour', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-07T10:00:00Z') });
  installCache();
  const d1 = new FakeD1();
  for (let i = 0; i < JOIN_LIMIT; i += 1) await post(env(d1), { fields: { email: `w${i}@example.com` } });
  assert.equal((await post(env(d1), { fields: { email: 'late@example.com' } })).status, 429);
  mock.timers.tick(59 * 60 * 1000);
  assert.equal((await post(env(d1), { fields: { email: 'late@example.com' } })).status, 429);
  mock.timers.tick(61 * 1000);
  assert.equal((await post(env(d1), { fields: { email: 'late@example.com' } })).status, 200);
});

test('RATE LIMIT: invalid attempts count too (a flood of junk is throttled)', async () => {
  installCache();
  const d1 = new FakeD1();
  for (let i = 0; i < JOIN_LIMIT; i += 1) assert.equal((await post(env(d1), { fields: { email: 'nope' } })).status, 400);
  assert.equal((await post(env(d1))).status, 429);
});

test('without caches.default (or with a failing cache) the backstop is skipped, not fatal', async () => {
  const d1 = new FakeD1();
  for (let i = 0; i < JOIN_LIMIT + 5; i += 1) {
    assert.equal((await post(env(d1), { fields: { email: `n${i}@example.com` } })).status, 200);
  }
  const cache = installCache();
  cache.fail = true;
  for (let i = 0; i < JOIN_LIMIT + 5; i += 1) {
    assert.equal((await post(env(d1), { fields: { email: `f${i}@example.com` } })).status, 200);
  }
  assert.equal(d1.codeCount(), 2 * (JOIN_LIMIT + 5));
});

test('cache writes go through waitUntil when it exists, and are awaited inline when it does not', async () => {
  installCache();
  const d1 = new FakeD1();
  const a = await post(env(d1), { fields: { email: 'wu1@example.com' } });
  assert.ok(a.pending >= 1, 'the rate-limit counter write was handed to waitUntil');
  const g = await get(env(d1));
  assert.ok(g.pending >= 1, 'the places cache write was handed to waitUntil');

  const cache = installCache();
  const b = await post(env(new FakeD1()), { fields: { email: 'wu2@example.com' }, waitUntil: false });
  assert.equal(b.status, 200);
  assert.equal(cache.rateBuckets().length, 1, 'written inline without waitUntil');
});

// ─── response shape ─────────────────────────────────────────────────────────────────────────────

test('no-JS path: every outcome is a 303 to its result page, hardened', async () => {
  installCache();
  const cases = [
    [{}, '/waitlist/thanks/'],
    [{ fields: { email: 'bad' } }, '/waitlist/invalid/'],
    [{ fields: { adult: '' } }, '/waitlist/invalid/'],
    [{ headers: { Origin: 'https://evil.example' } }, '/waitlist/invalid/'],
    [{ body: 'x'.repeat(3000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, '/waitlist/invalid/'],
    [{ body: 'hi', headers: { 'Content-Type': 'text/plain' } }, '/waitlist/invalid/'],
  ];
  for (const [opts, loc] of cases) {
    const res = await post(env(), { ...opts, js: false, ip: '192.0.2.1' });
    assert.equal(res.status, 303, loc);
    assert.equal(res.headers.get('Location'), loc);
    assertHardened(res, loc);
    assert.equal(await res.text(), '');
  }
});

test('the Function never logs an email address or an IP', async () => {
  const lines = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  for (const m of methods) mock.method(console, m, (...a) => { lines.push(a.map(String).join(' ')); });
  try {
    installCache();
    const d1 = new FakeD1();
    await post(env(d1), { fields: { email: 'secret.person@example.com' } });
    d1.failWrite = () => true;
    await post(env(d1), { fields: { email: 'secret.person2@example.com' } });
    d1.failRead = () => true;
    await get(env(d1));
    await post(env(d1), { fields: { email: 'bad' } });
  } finally {
    for (const m of methods) console[m].mock.restore();
  }
  for (const l of lines) {
    assert.ok(!/secret\.person/.test(l), `logged an email: ${l}`);
    assert.ok(!l.includes(IP), `logged an IP: ${l}`);
  }
});

// ─── GET: places left (one COUNT) ──────────────────────────────────────────────────────────────

test('GET places_left = max(0, 500 − number of rows), floored at 0, hardened; applications is the same count, uncapped', async () => {
  for (const [n, left] of [[0, 500], [1, 499], [123, 377], [499, 1], [500, 0], [731, 0]]) {
    const d1 = new FakeD1();
    d1.seed(n);
    const res = await get(env(d1));
    assert.equal(res.status, 200);
    assertHardened(res);
    assert.deepEqual(await res.json(), { places_left: left, cap: 500, applications: n }, `n=${n}`);
  }
});

test('GET applications is never capped at 500 (operator 2026-10-19)', async () => {
  const d1 = new FakeD1();
  d1.seed(731);
  assert.deepEqual(await (await get(env(d1))).json(), { places_left: 0, cap: 500, applications: 731 });
});

test('GET is cached for 600 s via the Cache API, and the client still sees no-store', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-07T10:00:00Z') });
  const cache = installCache();
  const d1 = new FakeD1();
  d1.seed(10);
  assert.deepEqual(await (await get(env(d1))).json(), { places_left: 490, cap: 500, applications: 10 });
  d1.seed(11);
  const lists = d1.placesQueries;
  mock.timers.tick(599 * 1000);
  const cached = await get(env(d1));
  assertHardened(cached);
  assert.deepEqual(await cached.json(), { places_left: 490, cap: 500, applications: 10 });
  assert.equal(d1.placesQueries, lists, 'served from cache without a KV list');
  assert.ok([...cache.entries.values()].some((e) => e.maxAge === 600));
  mock.timers.tick(2 * 1000);
  assert.deepEqual(await (await get(env(d1))).json(), { places_left: 489, cap: 500, applications: 11 });
});

test('GET: a KV list error → 503', async () => {
  const d1 = new FakeD1();
  d1.failRead = (q) => q === PLACES_SQL;
  await assertJson(await get(env(d1)), 503, MSG.down);
});

test('GET: a failed list is remembered for 60 s — 503 without re-listing, then a fresh count', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-07T10:00:00Z') });
  const cache = installCache();
  const d1 = new FakeD1();
  d1.seed(7);
  d1.failRead = (q) => q === PLACES_SQL;
  await assertJson(await get(env(d1)), 503, MSG.down);
  assert.equal(d1.placesQueries, 1);
  assert.ok([...cache.entries.values()].some((e) => e.maxAge === 60), 'the failure marker lives 60 s');
  d1.failRead = null;
  mock.timers.tick(59 * 1000);
  await assertJson(await get(env(d1)), 503, MSG.down);
  assert.equal(d1.placesQueries, 1, 'no re-list while the marker is live');
  mock.timers.tick(2 * 1000);
  assert.deepEqual(await (await get(env(d1))).json(), { places_left: 493, cap: 500, applications: 7 });
  assert.equal(d1.placesQueries, 2);
});

test('the waitlist cap has one value everywhere: founding.js, config, the form, the Function', async () => {
  assert.equal(WAITLIST_CAP, WAITLIST_PLACES);
  assert.equal(siteConfig.waitlist_places, WAITLIST_PLACES);
  assert.equal(siteConfig.founding_places, undefined, 'the old key is gone (renamed waitlist_places)');
  const res = await get(env());
  assert.equal((await res.json()).cap, WAITLIST_CAP);
  assert.match(waitlistForm(), new RegExp(`>${WAITLIST_CAP} waitlist places<`));
  const src = readFileSync(new URL('../functions/api/waitlist.js', import.meta.url), 'utf8');
  assert.match(src, /^const CAP = 500;\s+\/\/ = site\/config\.js waitlist_places = founding\.js WAITLIST_PLACES/m, 'the Function names its source');
});

test('the code-sent line is ONE message (request.js SENT = the script fallback); the no-JS thanks page sends people to /signin/', async () => {
  const res = await post(env());
  assert.equal(res.status, 200);
  assert.equal((await res.json()).message, SENT);
  assert.equal(messageFor(200, null), SENT);
  assert.equal(messageFor(204, { message: '' }), SENT);
  assert.equal(THANKS_MESSAGE, 'Check your email for a 6-digit code. To finish joining, enter the same email and the code on the sign-in page. It works for ten minutes.');
  const page = waitlistResultPage('thanks');
  assert.ok(page.includes(escHtml(THANKS_MESSAGE)) && page.includes('<a href="/signin/">Go to the sign-in page</a>'));
});

test('the Function is self-contained for workerd: no node: imports, no require', () => {
  const src = readFileSync(new URL('../functions/api/waitlist.js', import.meta.url), 'utf8');
  assert.ok(!/\bfrom\s+['"]node:/.test(src) && !/\bimport\s*\(\s*['"]node:/.test(src), 'node: import');
  assert.ok(!/\brequire\s*\(/.test(src), 'require()');
  assert.ok(!/\bprocess\./.test(src) && !/\bBuffer\b/.test(src), 'node globals');
  assert.ok(!/console\.\w+\([^)]*\b(email|ip)\b/i.test(src), 'a console call mentions email/ip');
  assert.ok(!/meta:count/.test(src), 'no counter key: places are counted from the records');
});

// ─── F136: queue position, personal link, referrals ─────────────────────────────────────────────

const codeOf = async (email) => (await linkOf(email)).split('/join/')[1];
let joinSeq = 0;
const join = (d1, email, { ref, ...extra } = {}, e = {}) => post(env(d1, e), { ...extra, ip: `192.0.2.${(joinSeq += 1) % 250 + 1}`, fields: { email, ...(ref ? { ref } : {}) } });

test('the API never returns a referred address: the answer carries only ok and message (Legal AA)', async () => {
  const d1 = new FakeD1();
  await join(d1, 'host@example.com');
  const code = await codeOf('host@example.com');
  const j = await (await join(d1, 'friend@example.com', { ref: code })).json();
  assert.deepEqual(Object.keys(j).sort(), ['message', 'ok']);
  const places = await (await get(env(d1))).text();
  assert.ok(!places.includes('friend@') && !places.includes('host@'));
  const src = readFileSync(new URL('../functions/api/waitlist.js', import.meta.url), 'utf8');
  assert.ok(!/SELECT[^;]*\bemail\b[^;]*FROM joins/i.test(src), 'no query reads an address back');
});

test('KV to D1 import: sign-up order becomes ids 1..n, ref codes match the Function, the next join is n+1', async () => {
  const records = [
    { email: 'third@example.com', ts: '2026-10-09T00:00:00.000Z' },
    { email: "O'Brien@Example.com", ts: '2026-10-07T00:00:00.000Z' },
    { email: 'second@example.com', ts: '2026-10-08T00:00:00.000Z' },
  ];
  const d1 = new FakeD1();
  d1.db.exec(await importSql(records, SECRET));
  assert.deepEqual(d1.all().map((r) => [r.id, r.email]), [[1, "O'Brien@Example.com"], [2, 'second@example.com'], [3, 'third@example.com']]);
  assert.equal(d1.row("o'brien@example.com").ref_code, await codeOf("O'Brien@Example.com"));
  await insertJoin(d1, { hash: sha('new@example.com'), email: 'new@example.com', code: await codeOf('new@example.com') });
  assert.equal(d1.row('new@example.com').id, 4, 'the next verified join takes the next id');
  await assert.rejects(importSql(records, 'short'), /WAITLIST_SECRET/);
});

// ─── GET /join/<code> ──────────────────────────────────────────────────────────────────────────────

const rGet = (code, { ip = IP, e = { WAITLIST_SECRET: SECRET } } = {}) => onRequestR({
  request: new Request(`${ORIGIN}/join/${code}`, { headers: { 'CF-Connecting-IP': ip } }),
  env: e,
  params: { code: [code] },
});

test('/join/<code>: 302 to /waitlist/#r=<code> for a well-formed code, to / for anything else; no-store', async () => {
  const ok = await rGet('0123456789');
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('Location'), '/waitlist/#r=0123456789');
  assert.equal(ok.headers.get('Cache-Control'), 'no-store');
  for (const bad of ['short', '0123456789a', 'ZZZZZZZZZZ', '..%2f..%2fx', '']) {
    const r = await rGet(bad);
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('Location'), '/', bad);
  }
});

test('/join/<code> fails closed without a usable secret (R-421)', async () => {
  for (const e of [{}, { WAITLIST_SECRET: 'short' }]) {
    const r = await rGet('0123456789', { e });
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('Location'), null);
  }
});

test('GET places is rate-limited in code too (R-421): the 301st read in the hour is 429', async () => {
  installCache();
  const d1 = new FakeD1();
  const read = () => run(onRequestGet, new Request(ENDPOINT, { headers: { Accept: 'application/json', 'CF-Connecting-IP': IP } }), env(d1));
  for (let i = 0; i < 300; i += 1) assert.equal((await read()).status, 200, `read ${i + 1}`);
  await assertJson(await read(), 429, MSG.slow);
});

test('/join/<code> is rate-limited per IP (R-421): the 121st request in the hour is 429; another IP is unaffected', async () => {
  installCache();
  for (let i = 0; i < 120; i += 1) assert.equal((await rGet('0123456789')).status, 302, `request ${i + 1}`);
  const over = await rGet('0123456789');
  assert.equal(over.status, 429);
  assert.equal(over.headers.get('Retry-After'), '3600');
  assert.equal((await rGet('0123456789', { ip: '198.51.100.9' })).status, 302);
});

// ─── the build-time form ────────────────────────────────────────────────────────────────────────

const visibleText = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

test('waitlistForm(): a no-JS POST form with email, required 18+ box, honeypot, consent, status, places', () => {
  const html = waitlistForm();
  assert.match(html, /<form\b[^>]*\bmethod="post"[^>]*\baction="\/api\/waitlist"/);
  const email = /<input\b[^>]*\bname="email"[^>]*>/.exec(html)?.[0];
  assert.ok(email, 'email input');
  for (const a of ['type="email"', 'autocomplete="email"', 'required', 'maxlength="254"']) assert.ok(email.includes(a), a);
  const emailId = /\bid="([^"]+)"/.exec(email)[1];
  assert.match(html, new RegExp(`<label\\b[^>]*for="${emailId}"`));

  const adult = /<input\b[^>]*\bname="adult"[^>]*>/.exec(html)?.[0];
  assert.ok(adult, '18+ box');
  for (const a of ['type="checkbox"', 'value="yes"', 'required']) assert.ok(adult.includes(a), a);
  const adultId = /\bid="([^"]+)"/.exec(adult)[1];
  assert.match(html, new RegExp(`<label\\b[^>]*for="${adultId}"[^>]*>I am 18 or over</label>`));

  assert.ok(!/name="website"/.test(html), 'the honeypot is not named "website" (autofill bait for real users)');
  const hp = /<input\b[^>]*\bname="bg_ref"[^>]*>/.exec(html)?.[0];
  assert.ok(hp, 'honeypot');
  for (const a of ['tabindex="-1"', 'autocomplete="off"']) assert.ok(hp.includes(a), a);
  assert.ok(!hp.includes('required'));
  const hpId = /\bid="([^"]+)"/.exec(hp)[1];
  assert.match(html, new RegExp(`<div class="vh"[^>]*>\\s*<label for="${hpId}">Leave this empty</label>\\s*${hp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*</div>`));

  // Plan A amendments, "Task 4 additions": the invite AND the account match are the purposes.
  // Operator 12-25: the panel carries the purpose line and the Terms and Privacy links only; the storage location and
  // the board cookie are stated in the privacy policy (site/content/privacy.js), never on the selling panel.
  assert.equal(CONSENT_TEXT, "We'll use this address only to send your invite and to match it to the account you open with it.");
  assert.match(html, /<p class="bg-wl__consent">[^<]*account you open with it\. <a href="\/terms\/">Terms<\/a> and <a href="\/privacy\/">Privacy policy<\/a>\.?<\/p>/);
  assert.ok(!html.includes('United States') && !html.includes('sets a cookie') && !html.includes('set a cookie'));
  assert.ok(html.includes(escHtml(CONSENT_TEXT)));
  assert.match(html, /<a href="\/privacy\/">[^<]+<\/a>/);
  assert.match(html, /<button\b[^>]*type="submit"[^>]*class="bg-btn bg-btn--primary"[^>]*>Join BetGaffer Founder Program<\/button>/);
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
  // The form's own places line asks the script for the long wording (the line has no tile label).
  assert.match(html, /<p class="bg-wl__places mono" data-waitlist-places="long">500 waitlist places<\/p>/);
});

test('waitlistForm({ places: false }) drops the places line (on /waitlist/ the tile is the one counter)', () => {
  const html = waitlistForm({ places: false });
  assert.doesNotMatch(html, /data-waitlist-places|bg-wl__places/);
  assert.equal(html, waitlistForm().replace(/<p class="bg-wl__places[^\n]*\n/, ''), 'nothing else changes');
  assert.match(waitlistForm({ places: true }), /data-waitlist-places/);
  for (const bad of [0, 'no', null]) assert.throws(() => waitlistForm({ places: bad }), TypeError, String(bad));
});

test('waitlistForm(): CSP-clean, no date or countdown, banned-word clean', () => {
  const pages = [waitlistForm(), ...WAITLIST_RESULT_KINDS.map((k) => waitlistResultPage(k))];
  const banned = new RegExp(`\\b(sure bet|sure game|banker|guaranteed|fixed match|fixed game|can't lose|cannot lose|jackpot|make money|double your money|free bet|bonus code|cash out|win more|win rate|profitable|roi|profit|yield|staking|bankroll|tipster|punter|gambler|${INTERNAL}|tokens?|we win|we won|countdown|launches on|days? left|hours? left)\\b`, 'i');
  for (const html of pages) {
    assert.ok(!/<script\b/i.test(html) && !/<style\b/i.test(html) && !/\sstyle=/i.test(html), 'CSP');
    const text = visibleText(html);
    assert.ok(!banned.test(text), `banned: ${banned.exec(text)?.[0]}`);
    assert.ok(!/\b20\d\d\b|\b\d{1,2}:\d{2}\b|\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/i.test(text), 'a date');
    assert.ok(!/%/.test(text), 'a percentage');
  }
});

test('waitlistForm(): id prefixes keep two forms on one page distinct; a bad prefix throws', () => {
  const a = waitlistForm({ idPrefix: 'wl-top' });
  const b = waitlistForm({ idPrefix: 'wl-foot' });
  const ids = (h) => [...h.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids(a).filter((x) => ids(b).includes(x)).length, 0);
  assert.throws(() => waitlistForm({ idPrefix: '"><img' }), TypeError);
});

test('waitlistResultPage(kind) renders each no-JS result page; unknown kinds throw', () => {
  assert.deepEqual([...WAITLIST_RESULT_KINDS], ['thanks', 'invalid', 'slow-down', 'unavailable']);
  const expect = {
    thanks: 'Check your email',
    invalid: 'Please enter a valid email address',
    'slow-down': 'Too many attempts',
    unavailable: 'temporarily unavailable',
  };
  for (const kind of WAITLIST_RESULT_KINDS) {
    const body = waitlistResultPage(kind);
    assert.ok(visibleText(body).includes(expect[kind]), kind);
    assert.match(body, /<h1\b/);
    const meta = waitlistResultMeta(kind);
    assert.ok(typeof meta.title === 'string' && meta.title && typeof meta.description === 'string' && meta.description);
    assert.equal(meta.noindex, true);
    assert.equal(meta.path, `/waitlist/${kind}/`);
  }
  assert.match(waitlistResultPage('invalid'), /action="\/api\/waitlist"/);
  for (const bad of ['', 'Thanks', '../x', undefined, 'toString', '__proto__']) {
    assert.throws(() => waitlistResultPage(bad), TypeError, String(bad));
    assert.throws(() => waitlistResultMeta(bad), TypeError, String(bad));
  }
});

test('waitlist.css: every class the form uses is styled; the live region is never display:none', () => {
  const css = readFileSync(new URL('../site/assets/css/waitlist.css', import.meta.url), 'utf8');
  const html = [waitlistForm(), ...WAITLIST_RESULT_KINDS.map((k) => waitlistResultPage(k))].join('\n');
  const classes = new Set([...html.matchAll(/\bclass="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
  const fromBase = new Set(['vh', 'bg-btn', 'bg-btn--primary', 'bg-btn--ghost', 't-lbl', 't-s', 't-b', 't-d2', 'mono']);
  for (const c of classes) {
    if (fromBase.has(c)) continue;
    assert.ok(css.includes(`.${c}`), `.${c} is not styled`);
  }
  assert.ok(!/@import|expression\(|url\(\s*['"]?https?:/i.test(css));
  // A role=status region removed from the accessibility tree while empty may not announce its
  // first message in some screen readers.
  for (const rule of css.matchAll(/([^{}]*\.bg-wl__status[^{}]*)\{([^}]*)\}/g)) {
    assert.ok(!/display\s*:\s*none|visibility\s*:\s*hidden/i.test(rule[2]), `hides the live region: ${rule[1].trim()}`);
  }
});

// ─── the browser module ─────────────────────────────────────────────────────────────────────────

test('placesText: the tile reads "n of 500 left" / "All 500 taken"; the form line names the waitlist; null for nonsense', () => {
  assert.equal(placesText({ places_left: 377, cap: 500 }), '377 of 500 left');
  assert.equal(placesText({ places_left: 1, cap: 500 }), '1 of 500 left');
  assert.equal(placesText({ places_left: 500, cap: 500 }), '500 of 500 left');
  assert.equal(placesText({ places_left: 0, cap: 500 }), 'All 500 taken');
  assert.equal(placesText({ places_left: 377, cap: 500 }, { long: true }), '377 of 500 waitlist places left');
  assert.equal(placesText({ places_left: 0, cap: 500 }, { long: true }), 'All 500 waitlist places are taken');
  for (const bad of [null, {}, { places_left: -1, cap: 500 }, { places_left: 501, cap: 500 }, { places_left: 2.5, cap: 500 },
    { places_left: '3', cap: 500 }, { places_left: 3, cap: 0 }, { places_left: 3 }, 'x']) {
    assert.equal(placesText(bad), null, JSON.stringify(bad));
    assert.equal(placesText(bad, { long: true }), null, JSON.stringify(bad));
  }
});

test('placesUpdater: fills every counter, shows the "taken" line at 0, and never rises again after 0', () => {
  const el = (attrs = {}) => ({ attrs, hidden: true, textContent: '', getAttribute(n) { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; } });
  const tile = el({ 'data-waitlist-places': '' });
  const line = el({ 'data-waitlist-places': 'long' });
  const full = el({ 'data-waitlist-full': '' });
  const doc = { querySelectorAll: (s) => ({ '[data-waitlist-places]': [tile, line], '[data-waitlist-full]': [full] })[s] ?? [] };
  const update = placesUpdater(doc);
  update({ places_left: 3, cap: 500 });
  assert.deepEqual([tile.textContent, line.textContent, full.hidden], ['3 of 500 left', '3 of 500 waitlist places left', true]);
  update({ places_left: 0, cap: 500 });
  assert.deepEqual([tile.textContent, line.textContent, full.hidden], ['All 500 taken', 'All 500 waitlist places are taken', false]);
  update({ places_left: 12, cap: 500 }); // a stale cache answer after "full": ignored
  assert.deepEqual([tile.textContent, full.hidden], ['All 500 taken', false]);
  update(null);
  assert.equal(tile.textContent, 'All 500 taken');
});

test('placesUpdater: the applications tile un-hides on a real count, uncapped, independent of places_left', () => {
  const el = (attrs = {}) => ({ attrs, hidden: true, textContent: '', getAttribute(n) { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; } });
  const apps = el({ 'data-waitlist-applications': '' });
  const doc = { querySelectorAll: (s) => ({ '[data-waitlist-places]': [], '[data-waitlist-full]': [], '[data-waitlist-applications]': [apps] })[s] ?? [] };
  const update = placesUpdater(doc);
  update({ places_left: 500, cap: 500 }); // no `applications` field at all: left hidden, not a guess
  assert.deepEqual([apps.textContent, apps.hidden], ['', true]);
  update({ places_left: 500, cap: 500, applications: 0 });
  assert.deepEqual([apps.textContent, apps.hidden], ['0 applications', false]); // un-hidden even at zero: it's a real count
  update({ places_left: 0, cap: 500, applications: 1 });
  assert.deepEqual([apps.textContent, apps.hidden], ['1 application', false]);
  update({ places_left: 0, cap: 500, applications: 1247 });
  assert.deepEqual([apps.textContent, apps.hidden], ['1,247 applications', false], 'uncapped, thousands-separated, past the 500 "all taken" state');
  update({ places_left: 0, cap: 500, applications: -1 }); // not sane: last good value stays
  assert.equal(apps.textContent, '1,247 applications');
});

test('messageFor: the server message when it is a sane string, else a status fallback', () => {
  assert.equal(messageFor(200, SUCCESS), SUCCESS.message);
  assert.equal(messageFor(400, { ok: false, message: MSG.email }), MSG.email);
  assert.equal(messageFor(429, null), MSG.slow);
  assert.equal(messageFor(503, { message: 42 }), MSG.down);
  assert.equal(messageFor(500, { message: 'x'.repeat(1000) }), MSG.down);
  assert.equal(messageFor(400, null), 'Please check your email address and the 18+ box, then try again.');
  assert.equal(messageFor(200, { ok: true }), SUCCESS.message);
});

test('the signed-in panel carries Legal\'s exact lines (D681, cleared 12-21; share labels from F136 set AA)', () => {
  // The panel says what the welcome email's "What happens next" says, word for word (operator 12-22: the operator's own wording)
  assert.equal(MEMBER.rule(500, 30, 14), "As Founding Member #14 on the waitlist, your place is reserved until 11:59pm Lagos time on the 30th day after launch.\nWhen we launch, your place becomes yours when you subscribe, using the email you joined with and a verified phone number.");
  assert.match(MEMBER.rule(500, 30, 612), /^Founder places go to our first 500 paid members, and the first 500 on the list are reserved\.\n[\s\S]*not claimed by 11:59 pm Lagos time on the 30th day after launch goes to/, 'above 500: never a reserved-place promise; the launch-based deadline (Legal 12-22)');
  for (const n of [14, 500, 501, 612]) assert.ok(welcomeEmail({ place: n, link: 'https://betgaffer.com/join/0123456789' }).text.includes(`Your place: #${n}\n\nWhat happens next\n\n${n <= 500 ? '' : `You're #${n} on the list.\n`}${MEMBER.rule(500, 30, n)}\n\n`), `the email and the panel agree at ${n}`);
  assert.equal(MEMBER.share, 'Share your link: friends who join with it move you up, up to 20.');
  assert.deepEqual([MEMBER.friends(0), MEMBER.friends(1), MEMBER.friends(12)], ['0 friends joined with your link', '1 friend joined with your link', '12 friends joined with your link']);
  assert.deepEqual([MEMBER.label, MEMBER.whatsapp, MEMBER.x, MEMBER.copy, MEMBER.shared, MEMBER.signOut, MEMBER.everywhere],
    ['Your link', 'Share on WhatsApp', 'Share on X', 'Copy link', 'Shared. Your place updates when a friend joins.', 'Sign out', 'Sign out on every device']);
  const link = 'https://betgaffer.com/join/0123456789';
  const wa = decodeURIComponent(shareUrl('whatsapp', link).split('text=')[1]);
  assert.equal(wa, `I've joined the BetGaffer Founder Program waitlist. BetGaffer is a sport prediction platform with Gaffer, an AI assistant that reads your ticket before you stake. Join with my link and I move up: ${link} (18+)`);
  const x = decodeURIComponent(shareUrl('x', link).split('text=')[1]);
  assert.equal(x, `On the @BetGaffer Founder Program waitlist: recommended picks graded in public, and Gaffer reads your ticket before you stake. Join with my link and I move up: ${link} 18+`);
  assert.ok(shareUrl('whatsapp', link).startsWith('https://wa.me/?text='));
  assert.ok(shareUrl('x', link).startsWith('https://twitter.com/intent/tweet?text='));
});

test('refFromHash / saneLink / saneMe: only a well-formed code, this site\'s own /join/ link and whole numbers get through', () => {
  assert.equal(refFromHash('#r=0123456789'), '0123456789');
  for (const bad of ['', '#', '#r=', '#r=XYZ', '#r=0123456789a', '#x=0123456789', '#r=<script>']) assert.equal(refFromHash(bad), '', bad);
  const origin = 'https://betgaffer.com';
  const link = `${origin}/join/0123456789`;
  assert.equal(saneLink(link, origin), link);
  for (const bad of ['https://evil.example/join/0123456789', `${origin}/join/short`, `${origin}/x/0123456789`, `${origin}/r/0123456789`, `${link}/extra`, 7, null]) {
    assert.equal(saneLink(bad, origin), '', String(bad));
  }
  assert.deepEqual(saneMe({ place: 3, link, referrals: 2 }, origin), { place: 3, link, referrals: 2 });
  for (const bad of [null, { place: 0, link, referrals: 0 }, { place: '3', link, referrals: 0 }, { place: 3, link, referrals: -1 }, { place: 3, link: 'https://evil.example/join/0123456789', referrals: 0 }]) {
    assert.equal(saneMe(bad, origin), null, JSON.stringify(bad));
  }
});

test('the browser module never parses server data as HTML and touches no DOM on import', () => {
  const src = readFileSync(new URL('../site/assets/js/waitlist.js', import.meta.url), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(src));
  assert.match(src, /textContent/);
  assert.match(src, /\bAccept['"]?\s*:\s*['"]application\/json['"]/);
  assert.ok(!/^\s*import\b/m.test(src), 'self-contained: it is served alone, without site/lib');
});

test('the /waitlist/ queue line and thanks styles ship (F136)', async () => {
  const { QUEUE_LINE } = await import('../site/content/waitlist.js');
  assert.equal(QUEUE_LINE, 'Join the waitlist, and move up as friends join with your link.');
  const css = readFileSync(new URL('../site/assets/css/waitlist.css', import.meta.url), 'utf8');
  for (const c of ['.bg-wl-thanks{', '.bg-wl-thanks__actions{']) assert.ok(css.includes(c), c);
});

test('new-secret: 64 characters in a file outside the repo, never overwritten, refused inside the repo', () => {
  const dir = mkdtempSync(pathJoin(tmpdir(), 'bgs-secret-'));
  const REPO = pathJoin(dir, 'repo');
  const file = pathJoin(dir, 'betgaffer-secrets', 'waitlist_secret.txt');
  assert.equal(writeSecret(file, REPO), 64);
  assert.match(readFileSync(file, 'utf8'), /^[A-Za-z0-9_-]{64}$/);
  assert.throws(() => writeSecret(file, REPO), /EEXIST/);
  for (const inside of [REPO, pathJoin(REPO, 'tools', 'secret.txt')]) assert.throws(() => writeSecret(inside, REPO), /outside the repo/);
  const keyFile = pathJoin(dir, 'betgaffer-secrets', 'streaks_key.txt');
  assert.equal(writeSecret(keyFile, REPO, { key: true }), 44, '--key: STREAKS_KEY');
  assert.equal(Buffer.from(readFileSync(keyFile, 'utf8'), 'base64').length, 32, 'base64 of 32 bytes, what decryptGated imports');
});

test('placesUpdater: a counter that ships hidden (the /streaks pages) stays hidden on a bad answer and shows only a real count', () => {
  const el = (attrs = {}) => ({ attrs, hidden: true, textContent: '', getAttribute(n) { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; } });
  const line = el({ 'data-waitlist-places': 'long' });
  const doc = { querySelectorAll: (s) => ({ '[data-waitlist-places]': [line] })[s] ?? [] };
  const update = placesUpdater(doc);
  update(null);
  update({ places_left: 501, cap: 500 });
  assert.deepEqual([line.textContent, line.hidden], ['', true], 'never a guessed or flat 500');
  update({ places_left: 479, cap: 500 });
  assert.deepEqual([line.textContent, line.hidden], ['479 of 500 waitlist places left', false]);
});
