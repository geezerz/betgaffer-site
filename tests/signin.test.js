// Email-code sign-in (operator D681 #1323; 6c Security): the core helpers, then each Function driven in-process
// against a real SQLite D1 fake, a fake mailer and a fake clock.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeD1, installCache, fakeTiming, run, snap, sha, ORIGIN } from './fn-fakes.js';
import {
  newCode, codeHash, sameHex, newToken, tokenHash, sessionCookie, clearCookie, placeOf, SESSION_S,
} from '../functions/_lib/signin-core.js';
import { onRequestPost as requestCode, SENT } from '../functions/api/signin/request.js';
import { onRequestPost as verifyCode, WRONG } from '../functions/api/signin/verify.js';
import { onRequestGet as getMe } from '../functions/api/me.js';
import { onRequestPost as postSignout } from '../functions/api/signout.js';
import { welcomeEmail, codeEmail } from '../functions/_lib/mail.js';
import { unsubToken } from '../functions/_lib/waitlist-core.js';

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

// ─── POST /api/signin/request ───────────────────────────────────────────────────────────────────

const HOST = 'betgaffer.com';
const IP = '203.0.113.9';
const env = (d1 = new FakeD1(), extra = {}) => ({ DB: d1, WAITLIST_SECRET: SECRET, WAITLIST_HOST: HOST, RESEND_API_KEY: 're_test', MAIL_FROM: 'BetGaffer <signin@betgaffer.com>', ...extra });
const mailer = () => {
  const sent = [];
  const fn = async (e, to, code) => { sent.push({ to, code }); };
  return { sent, fn };
};
const form = (path, fields, { origin = ORIGIN, ip = IP, cookie } = {}) => new Request(`${ORIGIN}${path}`, {
  method: 'POST',
  headers: { Accept: 'application/json', 'CF-Connecting-IP': ip, ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}) },
  body: new URLSearchParams(fields),
});
const ask = (e, email, { mail = mailer(), clock = fakeTiming(), fields = {}, ...opts } = {}) =>
  run(requestCode, form('/api/signin/request', { email, adult: 'yes', bg_ref: '', ...fields }, opts), e, { clock, ctx: { __mail: mail.fn } });
const codes = (d1) => d1.db.prepare('SELECT * FROM signin_codes ORDER BY id').all();

test('request: a member, a new address and an over-the-limit address all get the same bytes; nothing tells them apart', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('member@example.com');
  const mail = mailer();
  const a = await snap(await ask(env(d1), 'member@example.com', { mail }));
  const b = await snap(await ask(env(d1), 'stranger@example.com', { mail, ip: '203.0.113.10' }));
  for (let i = 0; i < 3; i++) await ask(env(d1), 'busy@example.com', { mail, ip: `203.0.113.${20 + i}` });
  const c = await snap(await ask(env(d1), 'busy@example.com', { mail, ip: '203.0.113.30' }));
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
  assert.equal(a.status, 200);
  assert.deepEqual(JSON.parse(a.body), { ok: true, message: SENT });
  assert.ok(!a.headers.some(([k]) => k === 'set-cookie'), 'a request sets no cookie: nobody is on the list until a code is verified');
});

test('request: a new address is NOT a join until its code is verified; it waits as a pending code with its ref', async () => {
  installCache();
  const d1 = new FakeD1();
  const host = d1.add('host@example.com');
  await ask(env(d1), 'New@Example.com', { fields: { ref: host } });
  assert.equal(d1.count(), 1, 'no joins row for the new address');
  const [c] = codes(d1);
  assert.equal(c.email_hash, sha('new@example.com'));
  assert.equal(c.pending_email, 'New@Example.com');
  assert.equal(c.pending_ref, host);
  assert.equal(d1.row('host@example.com').referrals, 0, 'no referral credit before the code is verified');
});

test('request: the mail carries a fresh 6-digit code; D1 keeps only its HMAC; an earlier live code stays valid', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('member@example.com');
  const mail = mailer();
  await ask(env(d1), 'member@example.com', { mail });
  await ask(env(d1), 'member@example.com', { mail, ip: '203.0.113.11' });
  assert.equal(mail.sent.length, 2);
  for (const m of mail.sent) { assert.equal(m.to, 'member@example.com'); assert.match(m.code, /^\d{6}$/); }
  const rows = codes(d1);
  assert.equal(rows[0].code_hash, await codeHash(SECRET, sha('member@example.com'), mail.sent[0].code), 'the earlier code is still live');
  assert.equal(rows[0].used_at, null);
  assert.equal(rows[1].code_hash, await codeHash(SECRET, sha('member@example.com'), mail.sent[1].code));
  assert.equal(rows[1].pending_email, null, 'a member needs no pending address');
  assert.equal(rows[1].expires_at - rows[1].created_at, 600);
  assert.ok(!JSON.stringify(codes(d1)).includes(`"${mail.sent[1].code}"`), 'the code itself is never stored');
});

test('request: per address 3 codes in 15 minutes and 10 a day, then nothing is sent (same answer)', async () => {
  installCache();
  const d1 = new FakeD1();
  const mail = mailer();
  for (let i = 0; i < 5; i++) await ask(env(d1), 'flood@example.com', { mail, ip: `198.51.100.${i + 1}` });
  assert.equal(mail.sent.length, 3);
  const old = Math.floor(Date.now() / 1000) - 1000;
  d1.db.prepare('UPDATE signin_codes SET created_at = ?, expires_at = ?').run(old, old + 600);   // 16+ minutes ago
  for (let i = 0; i < 9; i++) {
    d1.db.prepare('UPDATE signin_codes SET created_at = ?, expires_at = ? WHERE created_at > ?').run(old, old + 600, old);
    await ask(env(d1), 'flood@example.com', { mail, ip: `198.51.100.${i + 20}` });
  }
  assert.equal(mail.sent.length, 10, '10 a day in all');
});

test('request: a failed send answers the same and logs fixed text only', async () => {
  installCache();
  const logs = [];
  const orig = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  try {
    const failing = { fn: async () => { throw new Error('resend 500 for secret.person@example.com'); } };
    const r = await snap(await ask(env(), 'secret.person@example.com', { mail: failing }));
    assert.deepEqual(JSON.parse(r.body), { ok: true, message: SENT });
  } finally { console.error = orig; }
  assert.ok(logs.length > 0 && logs.every((l) => !/secret\.person|resend 500/.test(l)), logs.join('|'));
});

test('request: refusals — another origin 403, no 18+ 400, bad address 400, unconfigured 503, the 61st from one IP in an hour 429', async () => {
  installCache();
  const d1 = new FakeD1();
  assert.equal((await ask(env(d1), 'a@example.com', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await run(requestCode, form('/api/signin/request', { email: 'a@example.com' }), env(d1), { ctx: { __mail: mailer().fn } })).status, 400);
  assert.equal((await ask(env(d1), 'not-an-address')).status, 400);
  for (const missing of ['RESEND_API_KEY', 'MAIL_FROM', 'WAITLIST_SECRET']) assert.equal((await ask(env(d1, { [missing]: '' }), 'a@example.com')).status, 503, missing);
  installCache();
  const statuses = [];
  for (let i = 0; i < 61; i++) statuses.push((await ask(env(d1), `p${i}@example.com`, { ip: '192.0.2.200' })).status);
  assert.deepEqual([statuses.slice(0, 60).every((s) => s === 200), statuses[60]], [true, 429], '60 an hour (D561), joins and sign-ins together');
});

test('request: success is floored to 1,000 ms', async () => {
  installCache();
  const clock = fakeTiming();
  await ask(env(), 'a@example.com', { clock });
  assert.ok(clock.now >= 1000);
});

test('request: pruning — expired pending data is erased at once, every code row is gone within a day', async () => {
  installCache();
  const d1 = new FakeD1();
  const now = Math.floor(Date.now() / 1000);
  const ins = d1.db.prepare('INSERT INTO signin_codes (email_hash, pending_email, pending_ref, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)');
  ins.run('h1', 'old@example.com', null, 'x', now - 700, now - 100);     // expired 100 s ago
  ins.run('h2', null, null, 'y', now - 90000, now - 89400);              // over a day old
  ins.run('h3', 'live@example.com', null, 'z', now - 60, now + 540);     // still live
  await ask(env(d1), 'someone@example.com');
  const byHash = Object.fromEntries(codes(d1).map((r) => [r.email_hash, r]));
  assert.deepEqual([byHash.h1.pending_email, byHash.h1.code_hash], [null, null]);
  assert.equal(byHash.h2, undefined);
  assert.deepEqual([byHash.h3.pending_email, byHash.h3.code_hash], ['live@example.com', 'z']);
});

// ─── POST /api/signin/verify ────────────────────────────────────────────────────────────────────

const verify = (e, email, code, opts = {}) => run(verifyCode, form('/api/signin/verify', { email, code }, opts), e, { clock: fakeTiming() });
/** A code requested through the real Function; returns it as the mail carried it. */
async function codeFor(e, email, fields = {}) {
  const mail = mailer();
  await ask(e, email, { mail, fields, ip: `203.0.113.${100 + (codeFor.n = (codeFor.n ?? 0) + 1) % 100}` });
  return mail.sent.at(-1).code;
}
const cookiesOf = (res) => res.headers.getSetCookie();
const sessions = (d1) => d1.db.prepare('SELECT * FROM sessions').all();

test('verify: the right code signs a member in once: bg_sess (30 days) + the bg_fl pair; only the token hash is stored', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('member@example.com');
  const code = await codeFor(env(d1), 'member@example.com');
  const res = await verify(env(d1), 'Member@Example.com', code);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const set = cookiesOf(res);
  const sess = set.find((c) => c.startsWith('bg_sess='));
  assert.match(sess, /^bg_sess=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/);
  assert.ok(set.some((c) => c.startsWith('bg_fl=')) && set.some((c) => c.startsWith('bg_fl_h=1')));
  const token = sess.slice(8, 51);
  const [s] = sessions(d1);
  assert.equal(s.id_hash, sha(token));
  assert.equal(s.join_id, d1.row('member@example.com').id);
  assert.equal(s.expires_at - s.last_seen_at, 30 * 86400);
  assert.ok(!JSON.stringify(sessions(d1)).includes(token), 'the token itself is never stored');
  assert.equal((await verify(env(d1), 'member@example.com', code)).status, 400, 'single use');
});

test('verify: a pending address joins only now, with its referral credited once', async () => {
  installCache();
  const d1 = new FakeD1();
  const host = d1.add('host@example.com');
  const code = await codeFor(env(d1), 'friend@example.com', { ref: host });
  assert.equal(d1.has('friend@example.com'), false);
  assert.equal((await verify(env(d1), 'friend@example.com', code)).status, 200);
  assert.equal(d1.has('friend@example.com'), true);
  assert.equal(d1.row('friend@example.com').referred_by, host);
  assert.equal(d1.row('host@example.com').referrals, 1);
  const [c] = codes(d1);
  assert.deepEqual([c.pending_email, c.pending_ref, c.code_hash], [null, null, null], 'the pending data is erased on use');
});

test('verify: 5 wrong tries kill the code (even the right one fails after); expired fails; signing in with one live code retires the rest', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('m@example.com');
  const code = await codeFor(env(d1), 'm@example.com');
  const wrong = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await verify(env(d1), 'm@example.com', wrong)).status, 400);
  assert.equal((await verify(env(d1), 'm@example.com', code)).status, 400, 'dead after 5');
  const c2 = await codeFor(env(d1), 'm@example.com');
  d1.db.prepare('UPDATE signin_codes SET expires_at = ? WHERE code_hash IS NOT NULL').run(Math.floor(Date.now() / 1000) - 1);
  assert.equal((await verify(env(d1), 'm@example.com', c2)).status, 400, 'expired');
  d1.db.prepare('UPDATE signin_codes SET created_at = created_at - 1000').run();   // out of the 3-per-15-minutes window
  const c3 = await codeFor(env(d1), 'm@example.com');
  const c4 = await codeFor(env(d1), 'm@example.com');
  assert.equal((await verify(env(d1), 'm@example.com', c3)).status, 200, 'an earlier live code still signs in');
  if (c3 !== c4) assert.equal((await verify(env(d1), 'm@example.com', c4)).status, 400, 'and the later one is retired by it');
});

test('verify: an unknown address, no code, a wrong code and a malformed code get the same bytes', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('m@example.com');
  await codeFor(env(d1), 'm@example.com');
  const a = await snap(await verify(env(d1), 'nobody@example.com', '123456'));
  for (const [email, code] of [['m@example.com', '999999'], ['m@example.com', '12ab56'], ['m@example.com', '']]) {
    assert.deepEqual(await snap(await verify(env(d1), email, code)), a, `${email} ${code}`);
  }
  assert.equal(a.status, 400);
  assert.deepEqual(JSON.parse(a.body), { ok: false, message: WRONG });
});

test('verify: refusals — another origin 403, the 31st from one IP in an hour 429', async () => {
  installCache();
  const d1 = new FakeD1();
  assert.equal((await verify(env(d1), 'm@example.com', '123456', { origin: 'https://evil.example' })).status, 403);
  const statuses = [];
  for (let i = 0; i < 31; i++) statuses.push((await verify(env(d1), 'm@example.com', '123456', { ip: '192.0.2.201' })).status);
  assert.deepEqual([statuses.slice(0, 30).every((s) => s === 400), statuses[30]], [true, 429]);
});

// ─── GET /api/me, POST /api/signout ─────────────────────────────────────────────────────────────

const me = (e, cookie, { ip = IP } = {}) => run(getMe, new Request(`${ORIGIN}/api/me`, {
  headers: { Accept: 'application/json', 'CF-Connecting-IP': ip, ...(cookie ? { Cookie: cookie } : {}) },
}), e);
const signOut = (e, cookie, fields = {}, opts = {}) => run(postSignout, form('/api/signout', fields, { ...opts, cookie }), e);
/** Signs `email` in through the real Functions; returns the Cookie header value for bg_sess. */
async function signIn(e, email) {
  const code = await codeFor(e, email);
  const res = await verify(e, email, code);
  return cookiesOf(res).find((c) => c.startsWith('bg_sess=')).split(';')[0];
}

test('me: signed in → place, personal link and referral count, private and never cached', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('a@example.com');
  const host = d1.add('b@example.com', { referrals: 3 });
  const cookie = await signIn(env(d1), 'b@example.com');
  const res = await me(env(d1), cookie);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await res.json(), { place: 1, link: `${ORIGIN}/join/${host}`, referrals: 3 });
});

test('me: no session, a forged token, an expired or a revoked session → 401 with nothing personal', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('a@example.com');
  const cookie = await signIn(env(d1), 'a@example.com');
  const forged = `bg_sess=${'A'.repeat(43)}`;
  for (const c of [null, forged, 'bg_sess=short']) {
    const r = await me(env(d1), c);
    assert.equal(r.status, 401, String(c));
    assert.deepEqual(await r.json(), { signed_in: false });
  }
  d1.db.prepare('UPDATE sessions SET expires_at = ?').run(Math.floor(Date.now() / 1000));
  assert.equal((await me(env(d1), cookie)).status, 401, 'expired');
  d1.db.prepare('UPDATE sessions SET expires_at = ?, revoked_at = ?').run(Math.floor(Date.now() / 1000) + 1000, 1);
  const r = await me(env(d1), cookie);
  assert.equal(r.status, 401, 'revoked');
  assert.ok(r.headers.getSetCookie().includes(clearCookie()), 'a dead token is cleared');
});

test('me: 30-day sliding expiry — renewed (one write, cookie re-set) only after an hour of activity', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('a@example.com');
  const cookie = await signIn(env(d1), 'a@example.com');
  const before = sessions(d1)[0];
  const r1 = await me(env(d1), cookie);
  assert.equal(r1.headers.getSetCookie().length, 0, 'within the hour: no write, no cookie');
  assert.deepEqual(sessions(d1)[0], before);
  const hourAgo = before.last_seen_at - 3600;
  d1.db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ?').run(hourAgo, hourAgo + 30 * 86400);
  const r2 = await me(env(d1), cookie);
  const after = sessions(d1)[0];
  assert.ok(after.last_seen_at >= before.last_seen_at && after.expires_at === after.last_seen_at + 30 * 86400);
  assert.match(r2.headers.getSetCookie()[0], /^bg_sess=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/);
});

test('signout ends this session; "everywhere" ends every session of the member; bg_fl stays (still on the list)', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('a@example.com');
  const one = await signIn(env(d1), 'a@example.com');
  d1.db.prepare('UPDATE signin_codes SET created_at = created_at - 1000').run();
  const two = await signIn(env(d1), 'a@example.com');
  const r = await signOut(env(d1), one);
  assert.equal(r.status, 200);
  assert.deepEqual(r.headers.getSetCookie(), [clearCookie()]);
  assert.equal((await me(env(d1), one)).status, 401);
  assert.equal((await me(env(d1), two)).status, 200, 'the other device stays signed in');
  await signOut(env(d1), two, { everywhere: 'yes' });
  assert.equal((await me(env(d1), two)).status, 401);
  assert.equal(sessions(d1).filter((s) => s.revoked_at === null).length, 0);
  assert.equal((await signOut(env(d1), two, {}, { origin: 'https://evil.example' })).status, 403, 'CSRF: another origin');
});

test('me and signout are rate-limited per IP (R-421)', async () => {
  installCache();
  const d1 = new FakeD1();
  let last;
  for (let i = 0; i < 601; i++) last = await me(env(d1), null, { ip: '192.0.2.250' });
  assert.equal(last.status, 429);
  for (let i = 0; i < 61; i++) last = await signOut(env(d1), null, {}, { ip: '192.0.2.251' });
  assert.equal(last.status, 429);
});

// ─── review findings (12-21) ────────────────────────────────────────────────────────────────────

test('verify: parallel wrong guesses cannot get past 5 per code (the attempt is reserved before the compare)', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('m@example.com');
  const code = await codeFor(env(d1), 'm@example.com');
  const wrong = code === '000000' ? '000001' : '000000';
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => verify(env(d1), 'm@example.com', wrong, { ip: `198.18.0.${i + 1}` })));
  assert.ok(results.every((r) => r.status === 400));
  assert.equal((await verify(env(d1), 'm@example.com', code)).status, 400, 'the code died after 5 tries, parallel or not');
  assert.ok(codes(d1).every((c) => c.attempts <= 5));
});

test('request: a new request never cancels a code already sent (nobody can lock an owner out by asking again)', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('m@example.com');
  const mine = await codeFor(env(d1), 'm@example.com');
  await codeFor(env(d1), 'm@example.com');   // someone else asks for the same address
  assert.equal((await verify(env(d1), 'm@example.com', mine)).status, 200, 'the owner\'s code still works');
  assert.ok(codes(d1).every((c) => c.code_hash === null), 'signing in retires every other live code');
});

test('verify: a wrong guess costs one write (housekeeping stays off the guessing path)', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('m@example.com');
  const code = await codeFor(env(d1), 'm@example.com');
  const before = d1.writes();
  await verify(env(d1), 'm@example.com', code === '000000' ? '000001' : '000000');
  assert.equal(d1.writes() - before, 1);
});

test('verify: a referral counts once, only for a real member\'s code; a malformed, unknown or own ref is ignored', async () => {
  installCache();
  const d1 = new FakeD1();
  const host = d1.add('host@example.com');
  for (const [who, ref] of [['a@example.com', 'xyz'], ['b@example.com', 'f'.repeat(10)], ['c@example.com', host]]) {
    assert.equal((await verify(env(d1), who, await codeFor(env(d1), who, { ref }))).status, 200, who);
  }
  assert.deepEqual(['a@example.com', 'b@example.com', 'c@example.com'].map((e) => d1.row(e).referred_by), [null, null, host]);
  assert.equal(d1.row('host@example.com').referrals, 1);
  await verify(env(d1), 'c@example.com', await codeFor(env(d1), 'c@example.com', { ref: host }));   // signs in again
  assert.equal(d1.row('host@example.com').referrals, 1, 'a member signing in again never counts twice');
});

// ─── the congratulatory email ───────────────────────────────────────────────────────────────────

test('welcome: sent once, when a code completes a NEW join, with the place and the personal link; never on a member\'s sign-in', async () => {
  installCache();
  const d1 = new FakeD1();
  d1.add('a@example.com');
  const sent = [];
  const welcome = async (e, to, data) => { sent.push({ to, ...data }); };
  const v = (email, code) => run(verifyCode, form('/api/signin/verify', { email, code }), env(d1), { clock: fakeTiming(), ctx: { __welcome: welcome } });
  assert.equal((await v('New@Example.com', await codeFor(env(d1), 'New@Example.com'))).status, 200);
  assert.deepEqual(sent, [{ to: 'New@Example.com', place: 2, link: `${ORIGIN}/join/${d1.row('new@example.com').ref_code}`,
    unsub: `${ORIGIN}/unsubscribe?t=${await unsubToken(SECRET, d1.row('new@example.com').ref_code, sha('new@example.com'))}` }]);
  assert.equal((await v('a@example.com', await codeFor(env(d1), 'a@example.com'))).status, 200);
  assert.equal((await v('New@Example.com', await codeFor(env(d1), 'New@Example.com'))).status, 200);
  assert.equal(sent.length, 1, 'signing in again sends nothing');
});

test('welcome: a failed send still signs in and logs fixed text only', async () => {
  installCache();
  const d1 = new FakeD1();
  const logs = [];
  const orig = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  try {
    const r = await run(verifyCode, form('/api/signin/verify', { email: 'x@example.com', code: await codeFor(env(d1), 'x@example.com') }), env(d1),
      { clock: fakeTiming(), ctx: { __welcome: async () => { throw new Error('resend 500 for x@example.com'); } } });
    assert.equal(r.status, 200);
  } finally { console.error = orig; }
  assert.deepEqual(logs, ['signin: welcome email failed']);
});

test('welcome and code emails: plain text + HTML twin, the place, the rule, the perks and the link; one static image, no tracking, escaped', () => {
  const link = 'https://betgaffer.com/join/0123456789';
  const w = welcomeEmail({ place: 7, link });
  assert.equal(w.subject, 'Welcome to BetGaffer Founder Program (FP) 💚');
  for (const part of [w.text, `${w.html.replace(/<[^>]+>/g, '')} ${w.html}`.replace(/&#39;/g, "'")]) {
    for (const want of ['Welcome to BetGaffer Founder Program (FP) 🎉', "You're one of the very first people to believe in BetGaffer", '#7',
      // operator 12-22: "What happens next" in the operator's own words, with the place; D691: the first 500 PAID members; the place is reserved for 30 days from the launch invite (Subscription Terms "Places", founding.confirm_days)
      "As Founding Member #7 on the waitlist, your place is reserved until 11:59pm Lagos time on the 30th day after launch.", "When we launch, your place becomes yours when you subscribe, using the email you joined with and a verified phone number.", // D719 a
      // operator 12-22: the full-details line carries both the Subscription Terms and the BetGaffer Founder Program terms
      'Subscription Terms', 'Founder Program terms', 'betgaffer.com/terms/',
      // D695 (#1372): the four founder lines, no wider than the terms
      "🚀 You're invited to try new features before everyone else and review them while they're built. We read every review.",
      '🗳️ Founder polls: from time to time we ask you to vote on choices about BetGaffer, and your vote carries extra weight.',
      '🎟️ When we hold BetGaffer events, you get extra access, such as early booking or members-only sessions.',
      "💬 You can join the Founders' WhatsApp community with our team, for your feedback and our news.",
      "On the Elite plan, a BetGaffer Founder pack comes to you once, after your place is active and the refund window on that payment has closed. We tell you what's in it and confirm your delivery address before we send it.",
      '30% off your subscription payments while you stay subscribed', '25% more plan Credits on any paid plan', '20% extra on every Credit top-up', 'A one-off welcome gift of 50 (Amateur), 150 (Pro) or 600 (Elite) Credits, once the refund window on the payment that gives you your place has closed',
      'betgaffer.com/terms/#founding', link, 'betgaffer.com/signin/', 'The BetGaffer team 💚', "We're not a bookmaker"]) {
      assert.ok(part.includes(want), want);
    }
    // D691 items 5-7: gone from both twins
    assert.ok(!part.includes('founders price'), '#1405: the founders-price sentence is gone');
    assert.doesNotMatch(part, /When it starts depends|same increase in how many|Bonus Credits|waiting list|waitlist place|No\. 7|help shape/i);
  }
  assert.ok(welcomeEmail({ place: 501, link }).text.includes('the first 500 on the list are reserved'), 'past 500: invited too, a place only if one comes free');
  assert.deepEqual([...w.html.matchAll(/<img [^>]*src="([^"]*)"/g)].map((m) => m[1]), ['https://betgaffer.com/assets/img/founders-welcome-v2.gif'], 'one image, one static URL for everyone');
  assert.equal(welcomeEmail({ place: 300, link: 'https://betgaffer.com/join/9999999999' }).html.match(/<img[^>]*>/)[0], w.html.match(/<img[^>]*>/)[0], 'the image tag never varies by person');
  assert.doesNotMatch(w.html, /<script|track|utm_|\.gif\?/i);
  assert.match(w.html, /data-fp-tag[^>]*>#7</, '#1369: the place is a gold HTML tag on the banner, never a per-person image');
  assert.doesNotMatch(w.text, /72 hours|24 hours/, 'only the benefits the Pricing page shows (Legal 12-21)');
  assert.ok(!welcomeEmail({ place: 1, link: 'https://betgaffer.com/join/<b>' }).html.includes('<b>'), 'escaped');
  const c = codeEmail('012345');
  assert.equal(c.subject, 'Your BetGaffer sign-in code');
  assert.ok(c.text.includes('012345') && c.html.includes('012345') && c.text.includes('It works once, for ten minutes.'));
  assert.doesNotMatch(c.html, /<img|<script/i);
});
