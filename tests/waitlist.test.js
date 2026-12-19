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
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { onRequestGet as onRequestR } from '../functions/join/[code].js';
import { onRequestGet as onRequestCount } from '../functions/join/[code]/count.js';
import { importSql } from '../tools/kv-to-d1.mjs';
import { writeSecret } from '../tools/new-secret.mjs';
import { refCode } from '../functions/_lib/waitlist-core.js';
import { onRequestPost, onRequestGet } from '../functions/api/waitlist.js';
import {
  waitlistForm, waitlistResultPage, waitlistResultMeta, WAITLIST_RESULT_KINDS, CONSENT_TEXT, WAITLIST_CAP, THANKS_MESSAGE,
} from '../site/lib/waitlist-form.js';
import {
  placesText, messageFor, placesUpdater, THANKS, friendsLine, positionTitle, shareUrl, refFromHash, saneLink, thanksView,
} from '../site/assets/js/waitlist.js';
import { WAITLIST_PLACES } from '../site/lib/founding.js';
import { escHtml } from '../site/lib/esc.js';
import siteConfig from '../site/config.js';

// The private platform's name, built from char codes so the literal never appears in this repo.
const INTERNAL = String.fromCharCode(70, 111, 114, 101, 99, 97, 120, 116);
const ORIGIN = 'https://betgaffer.com';
const ENDPOINT = `${ORIGIN}/api/waitlist`;
const SECRET = 'k'.repeat(48);
const IP = '203.0.113.77';
const FLOOR_MS = 1000;
const HOST = 'betgaffer.com';
// The spec §3 thanks copy: one message for a new and an existing address (enumeration-safe).
const SUCCESS = { ok: true, message: THANKS_MESSAGE };
const MSG = {
  adult: 'Please confirm you are 18 or over.',
  email: 'Please enter a valid email address.',
  slow: 'Too many attempts — try again in an hour.',
  down: 'The waitlist is temporarily unavailable.',
};
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const linkOf = async (email) => `${ORIGIN}/join/${await refCode(SECRET, email.trim().toLowerCase())}`;
const ch = (code) => String.fromCharCode(code);

// ─── fakes ──────────────────────────────────────────────────────────────────────────────────────

const PLACES_SQL = 'SELECT COUNT(*) AS n FROM joins';

// A real SQLite (node:sqlite) behind the slice of the D1 API the Function uses: prepare().bind().first()/run().
// Failures are injected per statement; `clock`/`opCost` model D1 latency.
class FakeD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(readFileSync(new URL('../d1/0001_joins.sql', import.meta.url), 'utf8'));
    this.reads = 0;
    this.placesQueries = 0;
    this.holdLookups = 0;   // the first n address look-ups wait for each other, so racing joins both see "absent"
    this.waiting = [];
    this.runs = 0;
    this.failRead = null;   // (sql) => boolean
    this.failWrite = null;  // (sql) => boolean
    this.writeError = 'D1_ERROR: D1 write limit exceeded for the day.';
    this.clock = null;
    this.opCost = 0;
  }

  prepare(sql) {
    const tick = () => { if (this.clock) this.clock.now += this.opCost; };
    return {
      bind: (...args) => ({
        sql,
        args,
        first: async () => {
          this.reads += 1; tick();
          if (sql === PLACES_SQL) this.placesQueries += 1;
          if (this.holdLookups > 0 && sql.includes('WHERE email_hash')) {
            const row = this.db.prepare(sql).get(...args) ?? null;
            await new Promise((resolve) => {
              this.waiting.push(resolve);
              if (this.waiting.length >= this.holdLookups) { this.holdLookups = 0; this.waiting.splice(0).forEach((r) => r()); }
            });
            return row;
          }
          if (this.failRead && this.failRead(sql)) throw new Error('D1_ERROR: read failed');
          return this.db.prepare(sql).get(...args) ?? null;
        },
        run: async () => {
          this.runs += 1; tick();
          if (this.failWrite && this.failWrite(sql)) throw new Error(this.writeError);
          return { meta: { changes: Number(this.db.prepare(sql).run(...args).changes) } };
        },
      }),
      first: async () => this.prepare(sql).bind().first(),
    };
  }

  /** D1 batch: the statements run in one transaction; any failure rolls all back. One write op. */
  async batch(stmts) {
    this.runs += 1;
    if (this.clock) this.clock.now += this.opCost;
    this.db.exec('BEGIN');
    try {
      const out = stmts.map((st) => {
        if (this.failWrite && this.failWrite(st.sql)) throw new Error(this.writeError);
        return { meta: { changes: Number(this.db.prepare(st.sql).run(...st.args).changes) } };
      });
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  count() { return this.db.prepare('SELECT COUNT(*) AS n FROM joins').get().n; }
  row(email) { return this.db.prepare('SELECT * FROM joins WHERE email_hash = ?').get(sha(email.trim().toLowerCase())) ?? null; }
  has(email) { return this.row(email) !== null; }
  all() { return this.db.prepare('SELECT * FROM joins ORDER BY id').all(); }
  add(email, { ts = '2026-10-07T00:00:00.000Z', referrals = 0 } = {}) {
    const code = sha(`code:${email}`).slice(0, 10);
    this.db.prepare('INSERT OR IGNORE INTO joins (email_hash, email, ts, ref_code, referrals) VALUES (?, ?, ?, ?, ?)')
      .run(sha(email.toLowerCase()), email, ts, code, referrals);
    return code;
  }
  seed(n) { for (let i = 0; i < n; i += 1) this.add(`seed${i}@example.com`); }
  writes() { return this.runs; }
}


// A caches.default stand-in honouring Cache-Control max-age against Date.now().
class FakeCache {
  constructor() {
    this.entries = new Map();
    this.fail = false;
  }

  static key(req) {
    const r = typeof req === 'string' ? new Request(req) : req;
    if (r.method !== 'GET') throw new TypeError('Cache API keys must be GET requests');
    const u = new URL(r.url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new TypeError('Cache API keys must be http(s)');
    return u.href;
  }

  async match(req) {
    if (this.fail) throw new Error('cache unavailable');
    const k = FakeCache.key(req);
    const e = this.entries.get(k);
    if (!e) return undefined;
    if (Date.now() >= e.expires) { this.entries.delete(k); return undefined; }
    return new Response(e.body, { status: e.status, headers: e.headers });
  }

  async put(req, res) {
    if (this.fail) throw new Error('cache unavailable');
    const cc = res.headers.get('Cache-Control') || '';
    if (/no-store/i.test(cc)) throw new TypeError('refusing to cache a no-store response');
    const m = /max-age=(\d+)/i.exec(cc);
    if (!m) throw new TypeError('test stub requires max-age');
    const body = await res.text();
    this.entries.set(FakeCache.key(req), {
      body, status: res.status, headers: [...res.headers], expires: Date.now() + Number(m[1]) * 1000, maxAge: Number(m[1]),
    });
  }

  rateBuckets() { return [...this.entries.keys()].filter((k) => k.includes('/__waitlist/rl/')); }
  flag() { return this.entries.get(`${ORIGIN}/__waitlist/store-down`); }
}

function installCache() {
  const cache = new FakeCache();
  globalThis.caches = { default: cache };
  return cache;
}
afterEach(() => {
  delete globalThis.caches;
  mock.timers.reset();
});

function env(d1 = new FakeD1(), extra = {}) {
  return { DB: d1, WAITLIST_SECRET: SECRET, WAITLIST_HOST: HOST, ...extra };
}

/** A fake clock whose sleep advances it instantly; `slept` records every floor wait. */
function fakeTiming() {
  const clock = { now: 0, slept: [] };
  clock.timing = {
    now: () => clock.now,
    sleep: async (ms) => { clock.slept.push(ms); clock.now += ms; },
  };
  return clock;
}

/**
 * Run a handler with a Pages-like context. waitUntil promises are collected and awaited before the
 * response is handed back, so the next request sees every deferred cache write.
 */
async function run(handler, request, e, { clock = fakeTiming(), waitUntil = true } = {}) {
  const pending = [];
  const context = {
    request, env: e, params: {}, data: {}, next() { throw new Error('no next'); },
    __waitlistTiming: clock.timing,
  };
  if (waitUntil) context.waitUntil = (p) => { pending.push(p); };
  const res = await handler(context);
  await Promise.all(pending);
  res.pending = pending.length;
  return res;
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

async function snap(res) {
  return { status: res.status, headers: [...res.headers].sort(), body: await res.text() };
}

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

// ─── POST: success and storage ──────────────────────────────────────────────────────────────────

test('a new address is stored as one row: hashed key, address as typed, sign-up order, a derived ref_code', async () => {
  const d1 = new FakeD1();
  const before = Date.now();
  const res = await post(env(d1));
  const j = await assertJson(res, 200, SUCCESS.message);
  assert.deepEqual(j, { ...SUCCESS, link: await linkOf('ada@example.com') });

  const rows = d1.all();
  assert.equal(rows.length, 1);
  assert.equal(d1.writes(), 1, 'exactly one write per new sign-up');
  const r = rows[0];
  assert.deepEqual([r.id, r.email_hash, r.email, r.referred_by, r.referrals], [1, sha('ada@example.com'), 'ada@example.com', null, 0]);
  assert.equal(r.ref_code, (await linkOf('ada@example.com')).split('/join/')[1]);
  assert.match(r.ref_code, /^[0-9a-f]{10}$/);
  assert.match(r.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
  assert.ok(Date.parse(r.ts) >= before - 1000 && Date.parse(r.ts) <= Date.now() + 1000);
});

test('the key is the sha256 of the fully lower-cased address; the address is stored as typed (trimmed)', async () => {
  const d1 = new FakeD1();
  await post(env(d1), { fields: { email: '  Ada.Obi@Example.COM  ' } });
  assert.equal(d1.row('ada.obi@example.com').email, 'Ada.Obi@Example.COM');

  // A@x.com then a@x.com: one row, and the second is treated as existing (no write)
  const d12 = new FakeD1();
  await post(env(d12), { fields: { email: 'A@x.com' } });
  const writes = d12.writes();
  await post(env(d12), { fields: { email: 'a@x.com' } });
  assert.equal(d12.writes(), writes);
  assert.equal(d12.count(), 1);
  assert.equal(d12.row('a@x.com').email, 'A@x.com');
});

test('JSON bodies are accepted as well as form posts', async () => {
  const d1 = new FakeD1();
  const res = await post(env(d1), {
    body: JSON.stringify({ email: 'json@example.com', adult: 'yes', bg_ref: '' }),
    headers: { 'Content-Type': 'application/json' },
  });
  await assertJson(res, 200, SUCCESS.message);
  assert.ok(d1.has('json@example.com'));
});

// ─── test 10: enumeration ───────────────────────────────────────────────────────────────────────

test('ENUMERATION: a new and an existing address get identical status, headers and body (JSON)', async () => {
  const d1 = new FakeD1();
  const first = await snap(await post(env(d1)));
  const putsAfterFirst = d1.writes();
  const second = await snap(await post(env(d1)));
  assert.deepEqual(second, first);
  assert.equal(first.status, 200);
  assert.deepEqual(JSON.parse(first.body), { ...SUCCESS, link: await linkOf('ada@example.com') });
  assert.equal(d1.writes(), putsAfterFirst, 'an existing address writes nothing');
});

test('ENUMERATION: a new and an existing address get identical 303s on the no-JS path', async () => {
  const d1 = new FakeD1();
  const first = await snap(await post(env(d1), { js: false }));
  const second = await snap(await post(env(d1), { js: false }));
  assert.deepEqual(second, first);
  assert.equal(first.status, 303);
  assert.ok(first.headers.some(([k, v]) => k === 'location' && v === '/waitlist/thanks/'));
});

test('ENUMERATION (C1): once a KV write fails, new and existing addresses get identical 503s', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-07T21:30:00Z') });
  const cache = installCache();
  const d1 = new FakeD1();
  await post(env(d1), { fields: { email: 'existing@example.com' }, ip: '192.0.2.10' });
  assert.ok(d1.has('existing@example.com'));

  d1.failWrite = () => true; // the daily write limit is exhausted
  const fresh = await snap(await post(env(d1), { fields: { email: 'new1@example.com' }, ip: '192.0.2.11' }));
  assert.equal(fresh.status, 503);
  assert.deepEqual(JSON.parse(fresh.body), { ok: false, message: MSG.down });

  const gets = d1.count('get');
  const existing = await snap(await post(env(d1), { fields: { email: 'existing@example.com' }, ip: '192.0.2.12' }));
  const fresh2 = await snap(await post(env(d1), { fields: { email: 'new2@example.com' }, ip: '192.0.2.13' }));
  assert.deepEqual(existing, fresh);
  assert.deepEqual(fresh2, fresh);
  assert.equal(d1.count('get'), gets, 'the store-down flag is checked BEFORE the record is read');

  // a limit error holds the flag until the next 00:00 UTC (2h30m away)
  assert.equal(cache.flag().maxAge, 2.5 * 3600);
  // no-JS: identical 303s too
  const a = await snap(await post(env(d1), { js: false, fields: { email: 'existing@example.com' }, ip: '192.0.2.14' }));
  const b = await snap(await post(env(d1), { js: false, fields: { email: 'new3@example.com' }, ip: '192.0.2.15' }));
  assert.deepEqual(a, b);
  assert.equal(a.status, 303);
  assert.ok(a.headers.some(([k, v]) => k === 'location' && v === '/waitlist/unavailable/'));
});

test('C1: a non-limit write error holds the store-down flag for 60 s, then joins resume', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-07T10:00:00Z') });
  const cache = installCache();
  const d1 = new FakeD1();
  d1.add('existing@example.com');
  d1.writeError = 'D1_ERROR: 500 Internal Server Error';
  d1.failWrite = () => true;
  assert.equal((await post(env(d1), { fields: { email: 'new@example.com' } })).status, 503);
  assert.equal(cache.flag().maxAge, 60);
  assert.equal((await post(env(d1), { fields: { email: 'existing@example.com' } })).status, 503);
  d1.failWrite = null;
  mock.timers.tick(61 * 1000);
  assert.equal((await post(env(d1), { fields: { email: 'existing@example.com' } })).status, 200);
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
  // D1 latency is modelled at 120 ms per op: an existing address costs one read, a new one two reads
  // and a write. Without the floor the two would differ by 120 ms.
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
  assert.equal(outcomes.new.slept[0], FLOOR_MS - 360);
  assert.equal(outcomes.existing.slept[0], FLOOR_MS - 120);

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
    assert.equal(d1.count(), 0, `adult=${JSON.stringify(adult)}`);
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
    assert.equal(d1.count(), 0, `stored ${JSON.stringify(email)}`);
  }
  // premise: valid shapes, including the 254-char boundary, are accepted
  for (const email of [`${'a'.repeat(242)}@example.com`, 'ada+wl@example.com.ng', "o'brien@mail.example.org",
    'a.b_c-d@sub-1.example.io', 'x=y@example.com']) {
    const d1 = new FakeD1();
    await assertJson(await post(env(d1), { fields: { email } }), 200, SUCCESS.message);
    assert.equal(d1.count(), 1, email);
  }
});

test('a JSON body with non-string fields or a non-object body → 400, nothing stored', async () => {
  for (const body of ['{"email":["a@example.com"],"adult":"yes"}', '{"email":"a@example.com","adult":true}', '[]', 'null', '{bad']) {
    const d1 = new FakeD1();
    const res = await post(env(d1), { body, headers: { 'Content-Type': 'application/json' } });
    assert.equal(res.status, 400, body);
    assertHardened(res);
    assert.equal(d1.count(), 0);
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
  assert.equal(d1.count(), 0);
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
    assert.equal(d1.count(), 0);
  }
  await assertJson(await post(env(), { headers: { Origin: null } }), 200, SUCCESS.message);
});

// ─── configuration and storage failures: never a fake success ───────────────────────────────────

test('missing KV binding, secret (or a short secret) or host → 503 on POST and GET', async () => {
  const cases = [
    { WAITLIST_SECRET: SECRET, WAITLIST_HOST: HOST },
    { DB: new FakeD1(), WAITLIST_HOST: HOST },
    { DB: new FakeD1(), WAITLIST_SECRET: 'too-short', WAITLIST_HOST: HOST },
    { DB: new FakeD1(), WAITLIST_SECRET: '', WAITLIST_HOST: HOST },
    { DB: new FakeD1(), WAITLIST_SECRET: SECRET },
    { DB: new FakeD1(), WAITLIST_SECRET: SECRET, WAITLIST_HOST: '' },
    {},
  ];
  // premise: the same env with the host present works
  await assertJson(await post({ DB: new FakeD1(), WAITLIST_SECRET: SECRET, WAITLIST_HOST: HOST }), 200, SUCCESS.message);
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

test('RACE: two simultaneous joins for the same NEW address both succeed identically, one row, no outage flag', async () => {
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
  assert.equal(d1.count(), 1);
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
  assert.ok(!d1.has('over@example.com'), 'the limited attempt stored nothing');
  const nojs = await post(env(d1), { js: false, fields: { email: 'user22@example.com' } });
  assert.equal(nojs.status, 303);
  assert.equal(nojs.headers.get('Location'), '/waitlist/slow-down/');

  await assertJson(await post(env(d1), { ip: '198.51.100.9', fields: { email: 'other@example.com' } }), 200, SUCCESS.message);

  assert.equal(d1.count(), JOIN_LIMIT + 1);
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
  assert.equal(d1.count(), 2 * (JOIN_LIMIT + 5));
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

test('the thanks copy is ONE message: the Function\'s MESSAGES.ok, THANKS_MESSAGE and the script\'s fallback', async () => {
  assert.equal(THANKS_MESSAGE, "You're on the founding waitlist. We'll email your invite when it's ready — if you're among "
    + "the first 500, you'll have 30 days from that email to claim your place.");
  // The Function's success response (it cannot import site code, so this is the only link).
  const res = await post(env());
  assert.equal(res.status, 200);
  assert.equal((await res.json()).message, THANKS_MESSAGE);
  // The browser module's fallback when a 2xx carries no usable message.
  assert.equal(messageFor(200, null), THANKS_MESSAGE);
  assert.equal(messageFor(204, { message: '' }), THANKS_MESSAGE);
  // And the no-JS thanks page.
  assert.ok(waitlistResultPage('thanks').includes(escHtml(THANKS_MESSAGE)));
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
const SHOW = { SHOW_POSITION: '1' };
// The rank read straight from the table (the Function never reveals it for an existing address).
const positionOfEmail = async (d1, email, e = SHOW) => {
  const raw = Number(e.REFERRAL_CAP);
  const cap = String(e.REFERRAL_CAP ?? '').trim() !== '' && Number.isInteger(raw) && raw >= 0 ? raw : 20;
  const me = d1.row(email);
  const above = d1.all().filter((r) => Math.min(r.referrals, cap) > Math.min(me.referrals, cap)
    || (Math.min(r.referrals, cap) === Math.min(me.referrals, cap) && r.id < me.id));
  return above.length + 1;
};

test('position: three joins are 1, 2, 3, shown only when SHOW_POSITION is on; the link is always there', async () => {
  const d1 = new FakeD1();
  for (const [i, who] of ['a@example.com', 'b@example.com', 'c@example.com'].entries()) {
    const j = await (await join(d1, who, {}, SHOW)).json();
    assert.equal(j.position, i + 1);
    assert.equal(j.link, await linkOf(who));
  }
  const off = await (await join(d1, 'z@example.com')).json();
  assert.ok(!('position' in off), 'flag off: no position in the answer');
  assert.equal(off.link, await linkOf('z@example.com'));
});

test("a join with a member's ref lifts that member above an earlier joiner with no referrals", async () => {
  const d1 = new FakeD1();
  await join(d1, 'first@example.com');
  await join(d1, 'second@example.com');
  assert.equal(await positionOfEmail(d1, 'second@example.com'), 2);
  await join(d1, 'friend@example.com', { ref: await codeOf('second@example.com') });
  assert.equal(await positionOfEmail(d1, 'second@example.com'), 1);
  assert.equal(await positionOfEmail(d1, 'first@example.com'), 2, 'only the referrer moves; the friend takes their own place');
  assert.equal(await positionOfEmail(d1, 'friend@example.com'), 3);
  assert.equal(d1.row('friend@example.com').referred_by, await codeOf('second@example.com'));
});

test('ties keep sign-up order: equal referrals, the earlier id ranks first', async () => {
  const d1 = new FakeD1();
  await join(d1, 'a@example.com');
  await join(d1, 'b@example.com');
  await join(d1, 'x@example.com', { ref: await codeOf('b@example.com') });
  await join(d1, 'y@example.com', { ref: await codeOf('a@example.com') });
  assert.equal(await positionOfEmail(d1, 'a@example.com'), 1);
  assert.equal(await positionOfEmail(d1, 'b@example.com'), 2);
});

test('the cap: referrals above REFERRAL_CAP stop moving the referrer (the count still grows)', async () => {
  const d1 = new FakeD1();
  const e = { SHOW_POSITION: '1', REFERRAL_CAP: '2' };
  await join(d1, 'a@example.com', {}, e);
  await join(d1, 'b@example.com', {}, e);
  await join(d1, 'c@example.com', {}, e);
  for (let i = 0; i < 2; i += 1) await join(d1, `f${i}@example.com`, { ref: await codeOf('b@example.com') }, e);
  assert.equal(await positionOfEmail(d1, 'b@example.com', e), 1);
  // c has 5 referrals, b has 2: both count as 2, so b (earlier) stays above c
  for (let i = 0; i < 5; i += 1) await join(d1, `g${i}@example.com`, { ref: await codeOf('c@example.com') }, e);
  assert.equal(d1.row('c@example.com').referrals, 5);
  assert.equal(await positionOfEmail(d1, 'b@example.com', e), 1);
  assert.equal(await positionOfEmail(d1, 'c@example.com', e), 2);
});

test('an existing address gets its link but never its position back (no rank oracle); rejoining counts no second referral', async () => {
  const d1 = new FakeD1();
  await join(d1, 'host@example.com');
  const code = await codeOf('host@example.com');
  const first = await (await join(d1, 'friend@example.com', { ref: code }, SHOW)).json();
  const again = await (await join(d1, 'friend@example.com', { ref: code }, SHOW)).json();
  assert.equal(first.position, 2);
  assert.ok(!('position' in again), 'POST never returns the rank of an existing address');
  assert.equal(again.link, first.link);
  assert.deepEqual({ ...again, position: undefined }, { ...first, position: undefined });
  assert.equal(d1.row('host@example.com').referrals, 1);
  assert.equal(d1.count(), 2);
});

test('a bad ref (malformed, unknown, or your own code) is ignored: a normal success, no referral, no referred_by', async () => {
  const d1 = new FakeD1();
  await join(d1, 'host@example.com');
  for (const [i, ref] of ['nope', 'ZZZZZZZZZZ', 'ffffffffff', '../etc/passwd', await codeOf('self4@example.com')].entries()) {
    await assertJson(await join(d1, `self${i}@example.com`, { ref }), 200, SUCCESS.message);
    assert.equal(d1.row(`self${i}@example.com`).referred_by, null, ref);
  }
  assert.equal(d1.row('host@example.com').referrals, 0);
});

test('the ref also works from a JSON body; a no-JS post is unchanged (303)', async () => {
  const d1 = new FakeD1();
  await join(d1, 'host@example.com');
  const res = await post(env(d1), {
    body: JSON.stringify({ email: 'j@example.com', adult: 'yes', bg_ref: '', ref: await codeOf('host@example.com') }),
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(res.status, 200);
  assert.equal(d1.row('host@example.com').referrals, 1);
  const nojs = await join(d1, 'n@example.com', { js: false });
  assert.equal(nojs.status, 303);
  assert.equal(nojs.headers.get('Location'), '/waitlist/thanks/');
});

test('REFERRAL_CAP is read as a whole number, else the default of 20', async () => {
  const d1 = new FakeD1();
  await join(d1, 'host@example.com');
  await join(d1, 'late@example.com');
  for (let i = 0; i < 21; i += 1) await join(d1, `f${i}@example.com`, { ref: await codeOf('late@example.com') });
  // late has 21 (counts 20) and the earlier host has 0: late is first at the default cap, however the setting is mangled
  for (const cap of [undefined, 'abc', '-3', '1.5', '']) {
    assert.equal(await positionOfEmail(d1, 'late@example.com', { SHOW_POSITION: '1', REFERRAL_CAP: cap }), 1, String(cap));
  }
  assert.equal(await positionOfEmail(d1, 'late@example.com', { SHOW_POSITION: '1', REFERRAL_CAP: '0' }), 2, 'a cap of 0 counts none');
});

test('referral is atomic: a failing count update rolls the insert back; a racing duplicate counts once', async () => {
  const d1 = new FakeD1();
  await join(d1, 'host@example.com');
  const code = await codeOf('host@example.com');
  d1.failWrite = (q) => q.startsWith('UPDATE joins SET referrals');
  assert.equal((await join(d1, 'friend@example.com', { ref: code })).status, 503);
  assert.ok(!d1.has('friend@example.com'), 'no row without its count');
  assert.equal(d1.row('host@example.com').referrals, 0);
  d1.failWrite = null;
  d1.holdLookups = 2;
  await Promise.all([join(d1, 'twin@example.com', { ref: code }), join(d1, 'twin@example.com', { ref: code })]);
  assert.equal(d1.row('host@example.com').referrals, 1);
});

test('the API never returns a referred address: the answer carries only message, link and position (Legal AA)', async () => {
  const d1 = new FakeD1();
  await join(d1, 'host@example.com');
  const code = await codeOf('host@example.com');
  const j = await (await join(d1, 'friend@example.com', { ref: code }, SHOW)).json();
  assert.deepEqual(Object.keys(j).sort(), ['link', 'message', 'ok', 'position']);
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
  assert.equal(await positionOfEmail(d1, 'third@example.com'), 3);
  await join(d1, 'new@example.com');
  assert.equal(d1.row('new@example.com').id, 4);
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

// ─── GET /join/<code>/count ────────────────────────────────────────────────────────────────────────

const cGet = (code, { ip = IP, e, clock = fakeTiming() } = {}) => onRequestCount({
  request: new Request(`${ORIGIN}/join/${code}/count`, { headers: { 'CF-Connecting-IP': ip } }),
  env: e,
  params: { code: [code] },
  __waitlistTiming: clock.timing,
}).then((res) => Object.assign(res, { clock }));

test('/join/<code>/count: a known code returns the referral count and nothing else; unknown or malformed is 404 after the same floor', async () => {
  const d1 = new FakeD1();
  await join(d1, 'host@example.com');
  const code = await codeOf('host@example.com');
  for (let i = 0; i < 3; i += 1) await join(d1, `f${i}@example.com`, { ref: code });
  const known = await cGet(code, { e: env(d1) });
  assert.equal(known.status, 200);
  assert.equal(known.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await known.json(), { referrals: 3 });
  const unknown = await cGet('ffffffffff', { e: env(d1) });
  const junk = await cGet('../etc/passwd', { e: env(d1) });
  assert.equal(unknown.status, 404);
  assert.equal(junk.status, 404);
  assert.deepEqual(await unknown.json(), { ok: false });
  assert.equal(unknown.clock.now, 250, 'floored');
  assert.equal(known.clock.now, 250, 'a known code takes the same floor');
  assert.equal(junk.clock.now, 250);
});

test('/join/<code>/count is rate-limited per IP (R-421) and fails closed without the secret or the database', async () => {
  installCache();
  const d1 = new FakeD1();
  for (let i = 0; i < 120; i += 1) assert.equal((await cGet('ffffffffff', { e: env(d1) })).status, 404, `request ${i + 1}`);
  assert.equal((await cGet('ffffffffff', { e: env(d1) })).status, 429);
  assert.equal((await cGet('ffffffffff', { e: env(d1), ip: '198.51.100.9' })).status, 404);
  for (const e of [{}, { DB: d1 }, { DB: d1, WAITLIST_SECRET: 'short' }, { WAITLIST_SECRET: SECRET }]) {
    assert.equal((await cGet('ffffffffff', { e })).status, 503);
  }
});

test('the count line: singular and plural, whole numbers only', () => {
  assert.equal(friendsLine(0), '0 friends joined with your link');
  assert.equal(friendsLine(1), '1 friend joined with your link');
  assert.equal(friendsLine(12), '12 friends joined with your link');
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
  assert.equal(CONSENT_TEXT, "We'll use this address only to send your invite and to match it to the account you open "
    + 'with it. It is stored by Cloudflare in the United States, where data protection law may protect it less than '
    + 'Nigerian law does.');
  // NDPA s.43 informed consent: the transfer risk is stated next to the field, followed by the policy link
  assert.match(html, /<p class="bg-wl__consent">[^<]*Nigerian law does\. <a href="\/privacy\/">[^<]+<\/a>\.?<\/p>/);
  assert.ok(html.includes(escHtml(CONSENT_TEXT)));
  assert.match(html, /<a href="\/privacy\/">[^<]+<\/a>/);
  assert.match(html, /<button\b[^>]*type="submit"[^>]*class="bg-btn bg-btn--primary"[^>]*>Join the founding waitlist<\/button>/);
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
    thanks: "You're on the list",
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

test('the thanks screen carries Legal set AA\'s exact lines (F136)', () => {
  assert.deepEqual({ ...THANKS }, {
    title: "You're on the founding waitlist.",
    body: 'The first 500 at invite time can claim a founding place by subscribing. Friends who join with your link move you up the queue, up to a limit. Ties keep sign-up order.',
    label: 'Your link',
    whatsapp: 'Share on WhatsApp',
    x: 'Share on X',
    copy: 'Copy link',
    shared: 'Shared. Your place updates when a friend joins.',
  });
  assert.equal(positionTitle(14), "You're number 14 on the founding waitlist.");
  const link = 'https://betgaffer.com/join/0123456789';
  const wa = decodeURIComponent(shareUrl('whatsapp', link).split('text=')[1]);
  assert.equal(wa, `I'm on the BetGaffer founding waitlist, a sport prediction platform with Gaffer, an AI assistant that reads your ticket before you stake. Join with my link and I move up: ${link} (18+)`);
  const x = decodeURIComponent(shareUrl('x', link).split('text=')[1]);
  assert.equal(x, `On the founding waitlist for @BetGaffer: recommended picks graded in public, and Gaffer reads your ticket before you stake. Join with my link and I move up: ${link} 18+`);
  assert.ok(shareUrl('whatsapp', link).startsWith('https://wa.me/?text='));
  assert.ok(shareUrl('x', link).startsWith('https://twitter.com/intent/tweet?text='));
});

test('thanks copy never promises: no date, countdown, Credits figure, "guaranteed" or "win"', () => {
  const all = [...Object.values(THANKS), positionTitle(1), shareUrl('whatsapp', 'l'), shareUrl('x', 'l')].map((t) => decodeURIComponent(t)).join(' ');
  assert.ok(!/guarantee|countdown|\bwin\b|credits|soon|\b20\d\d\b/i.test(all), all);
});

test('refFromHash / saneLink / thanksView: only a well-formed code and this site\'s own /join/ link get through', () => {
  assert.equal(refFromHash('#r=0123456789'), '0123456789');
  for (const bad of ['', '#', '#r=', '#r=XYZ', '#r=0123456789a', '#x=0123456789', '#r=<script>']) assert.equal(refFromHash(bad), '', bad);
  const origin = 'https://betgaffer.com';
  assert.equal(saneLink(`${origin}/join/0123456789`, origin), `${origin}/join/0123456789`);
  for (const bad of ['https://evil.example/join/0123456789', `${origin}/join/short`, `${origin}/x/0123456789`, `${origin}/r/0123456789`, `${origin}/join/0123456789/extra`, 7, null]) {
    assert.equal(saneLink(bad, origin), '', String(bad));
  }
  assert.deepEqual(thanksView({ link: `${origin}/join/0123456789` }, origin), { title: THANKS.title, link: `${origin}/join/0123456789` });
  assert.equal(thanksView({ link: `${origin}/join/0123456789`, position: 5 }, origin).title, positionTitle(5));
  assert.equal(thanksView({ link: `${origin}/join/0123456789`, position: '5' }, origin).title, THANKS.title, 'position must be a number');
  assert.equal(thanksView({ message: 'x' }, origin), null, 'no link: the plain thanks message stands');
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
});
