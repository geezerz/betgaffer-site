// Shared fakes for the Pages Function tests: D1 (a real node:sqlite behind the D1 API slice the Functions use, every
// d1/*.sql applied in order), caches.default, a fake clock, and a Pages-like runner.
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const ORIGIN = 'https://betgaffer.com';
export const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const PLACES_SQL = 'SELECT COUNT(*) AS n FROM joins';
const D1_DIR = new URL('../d1/', import.meta.url);
const SCHEMA = readdirSync(D1_DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, D1_DIR), 'utf8')).join('\n');

// A real SQLite (node:sqlite) behind the slice of the D1 API the Function uses: prepare().bind().first()/run().
// Failures are injected per statement; `clock`/`opCost` model D1 latency.
export class FakeD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(SCHEMA);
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
        all: async () => {
          this.reads += 1; tick();
          if (this.failRead && this.failRead(sql)) throw new Error('D1_ERROR: read failed');
          return { results: this.db.prepare(sql).all(...args) };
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
  codeCount() { return this.db.prepare('SELECT COUNT(*) AS n FROM signin_codes').get().n; }
  /** The newest code row for an address (a join request waits here until its code is entered), or null. */
  pending(email) { return this.db.prepare('SELECT * FROM signin_codes WHERE email_hash = ? ORDER BY id DESC').get(sha(email.trim().toLowerCase())) ?? null; }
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
export class FakeCache {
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

export function installCache() {
  const cache = new FakeCache();
  globalThis.caches = { default: cache };
  return cache;
}

/** A fake clock whose sleep advances it instantly; `slept` records every floor wait. */
export function fakeTiming() {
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
export async function run(handler, request, e, { clock = fakeTiming(), waitUntil = true, ctx = {} } = {}) {
  const pending = [];
  const context = {
    request, env: e, params: {}, data: {}, next() { throw new Error('no next'); },
    __waitlistTiming: clock.timing,
    __mail: async () => {}, // never a real send from a test
    __welcome: async () => {},
    ...ctx, // test seams, e.g. a capturing __mail
  };
  if (waitUntil) context.waitUntil = (p) => { pending.push(p); };
  const res = await handler(context);
  await Promise.all(pending);
  res.pending = pending.length;
  return res;
}

export async function snap(res) {
  return { status: res.status, headers: [...res.headers].sort(), body: await res.text() };
}
