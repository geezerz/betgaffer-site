// Email-code sign-in (operator D681 #1323; 6c Security): the core helpers, then each Function driven in-process
// against a real SQLite D1 fake, a fake mailer and a fake clock.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeD1, installCache, fakeTiming, run, snap, sha, ORIGIN } from './fn-fakes.js';
import {
  newCode, codeHash, sameHex, newToken, tokenHash, sessionCookie, clearCookie, sameOrigin, placeOf, SESSION_S,
} from '../functions/_lib/signin-core.js';

const SECRET = 'k'.repeat(48);
afterEach(() => { delete globalThis.caches; });

// ─── schema ─────────────────────────────────────────────────────────────────────────────────────

test('migration 0002: one row per code and per session, both keyed by hashes only', () => {
  const d1 = new FakeD1();
  const cols = (t) => d1.db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.deepEqual(cols('signin_codes'), ['id', 'email_hash', 'pending_email', 'pending_ref', 'code_hash', 'created_at', 'expires_at', 'attempts', 'used_at']);
  assert.deepEqual(cols('sessions'), ['id_hash', 'join_id', 'created_at', 'last_seen_at', 'expires_at', 'revoked_at']);
});

// ─── core ───────────────────────────────────────────────────────────────────────────────────────

test('newCode: 6 digits, zero-padded, every leading digit drawn (rejection sampling, no modulo bias)', () => {
  const firsts = new Map();
  for (let i = 0; i < 10000; i++) {
    const c = newCode();
    assert.match(c, /^\d{6}$/);
    firsts.set(c[0], (firsts.get(c[0]) ?? 0) + 1);
  }
  assert.equal(firsts.size, 10);
  for (const n of firsts.values()) assert.ok(n < 1500, `a leading digit drawn ${n} times in 10,000`);
});

test('codeHash binds the code to the address and the secret; sameHex is exact and length-safe', async () => {
  const h = await codeHash(SECRET, 'e1', '123456');
  assert.match(h, /^[0-9a-f]{64}$/);
  for (const other of [await codeHash(SECRET, 'e2', '123456'), await codeHash(SECRET, 'e1', '123457'), await codeHash('j'.repeat(48), 'e1', '123456')]) {
    assert.notEqual(other, h);
  }
  for (const [a, b, want] of [[h, h, true], [h, `${h.slice(0, -1)}0`, h.endsWith('0')], [h, h.slice(1), false], [h, null, false], ['', '', true]]) {
    assert.equal(sameHex(a, b), want, `${a} ${b}`);
  }
});

test('session token: 32 random bytes as base64url; only its sha256 is stored; cookie attributes', async () => {
  const t = newToken();
  assert.match(t, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newToken(), t);
  assert.equal(await tokenHash(t), sha(t));
  assert.equal(SESSION_S, 30 * 86400);
  assert.equal(sessionCookie(t, SESSION_S), `bg_sess=${t}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`);
  assert.equal(clearCookie(), 'bg_sess=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
});

test('sameOrigin: a same-origin or absent Origin passes, any other fails (CSRF, with SameSite)', () => {
  const req = (origin) => new Request(`${ORIGIN}/api/signin/request`, { method: 'POST', headers: origin ? { Origin: origin } : {} });
  for (const [o, want] of [[ORIGIN, true], [null, true], ['https://evil.example', false], ['https://betgaffer.com.evil.example', false], ['null', false]]) {
    assert.equal(sameOrigin(req(o)), want, String(o));
  }
});

test('placeOf: capped referrals first, then sign-up order (the f136 rank)', async () => {
  const d1 = new FakeD1();
  const id = (e) => d1.row(e).id;
  d1.add('a@example.com'); d1.add('b@example.com', { referrals: 1 }); d1.add('c@example.com', { referrals: 30 }); d1.add('d@example.com', { referrals: 20 });
  const place = async (e, cap) => placeOf(d1, id(e), d1.row(e).referrals, cap);
  assert.equal(await place('c@example.com'), 1);
  assert.equal(await place('d@example.com'), 2, 'capped at 20 like c, and c signed up first');
  assert.equal(await place('b@example.com'), 3);
  assert.equal(await place('a@example.com'), 4);
  assert.equal(await place('d@example.com', 50), 2);
  assert.equal(await place('a@example.com', 0), 1, 'a cap of 0 counts no referral: pure sign-up order');
});
