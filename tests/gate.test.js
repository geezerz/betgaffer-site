// The founders-list gate: the signed cookie (functions/_lib/gate.js) and GET /api/gate. Driven in-process
// with Node's Request/Response/crypto.subtle, an ASSETS stub and a caches.default stub. The AES key is
// generated here, per run: no key is ever committed.
import { test, describe, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { sign, verify, gateCookies, decryptGated, rateIdentity } from '../functions/_lib/gate.js';
import { onRequestGet } from '../functions/api/gate.js';
import { encryptGated as encrypt } from './site-fixtures.js';

const SECRET = 's'.repeat(40);
const NOW = 1_800_000_000;
const DAY = 86400;
const ORIGIN = 'https://betgaffer.com';
const b64 = (u8) => Buffer.from(u8).toString('base64');
const ROW = (team) => ({ team, crest: null, market: 'Over 1.5 goals', last: 'WWWW', hits: 4, n: 4, run: 4, home: team, away: 'Zed', ko: '2099-01-01T15:00:00Z', prob: 80 });
const PLAIN = { markets: { 'over-1-5-goals': [ROW('Gamma'), ROW('Delta')] }, series: { '10-10-club/sun-20-dec': [ROW('Sigma')] } };

describe('sign / verify', () => {
  const flip = (s) => s.slice(0, -1) + (s.endsWith('0') ? '1' : '0');
  test('table', async () => {
    const good = await sign(SECRET, NOW + DAY);
    const cases = [
      ['valid', good, SECRET, true],
      ['valid at the 181-day ceiling', await sign(SECRET, NOW + 181 * DAY), SECRET, true],
      ['expired', await sign(SECRET, NOW - 1), SECRET, false],
      ['expiring exactly now', await sign(SECRET, NOW), SECRET, false],
      ['too far ahead', await sign(SECRET, NOW + 181 * DAY + 1), SECRET, false],
      ['tampered mac', flip(good), SECRET, false],
      ['tampered expiry', good.replace(/^\d+/, String(NOW + 2 * DAY)), SECRET, false],
      ['wrong secret', good, 'x'.repeat(40), false],
      ['empty', '', SECRET, false],
      ['no dot', String(NOW + DAY), SECRET, false],
      ['short mac', `${NOW + DAY}.abcd`, SECRET, false],
      ['upper-case hex', good.toUpperCase(), SECRET, false],
      ['non-numeric expiry', good.replace(/^\d+/, 'abc'), SECRET, false],
      ['null', null, SECRET, false],
      ['a number', NOW + DAY, SECRET, false],
    ];
    for (const [name, value, secret, want] of cases) assert.equal(await verify(secret, value, NOW), want, name);
  });

  test('gateCookies: a verifiable HttpOnly bg_fl and a script-readable bg_fl_h=1', async () => {
    const [fl, flh] = await gateCookies(SECRET, NOW);
    for (const c of [fl, flh]) for (const a of ['Secure', 'SameSite=Lax', 'Path=/', `Max-Age=${180 * DAY}`]) assert.ok(c.includes(a), `${c}: ${a}`);
    assert.ok(fl.startsWith('bg_fl=') && fl.includes('HttpOnly'));
    assert.ok(flh.startsWith('bg_fl_h=1;') && !flh.includes('HttpOnly'));
    assert.equal(await verify(SECRET, /^bg_fl=([^;]+)/.exec(fl)[1], NOW), true);
  });
});

describe('decryptGated', () => {
  const key = webcrypto.getRandomValues(new Uint8Array(32));
  test('round trip, and failures throw', async () => {
    const g = await encrypt(key, PLAIN);
    assert.deepEqual(await decryptGated(b64(key), g), PLAIN);
    await assert.rejects(decryptGated(b64(webcrypto.getRandomValues(new Uint8Array(32))), g), 'wrong key');
    await assert.rejects(decryptGated(b64(key.slice(0, 16)), g), 'short key');
    await assert.rejects(decryptGated(undefined, g), 'no key');
    const ct = Buffer.from(g.ct, 'base64');
    ct[0] ^= 1;
    await assert.rejects(decryptGated(b64(key), { ...g, ct: ct.toString('base64') }), 'tampered ciphertext');
  });
});

test('rateIdentity: IPv4 as-is, IPv6 reduced to its /56', () => {
  assert.equal(rateIdentity('203.0.113.7'), 'v4:203.0.113.7');
  assert.equal(rateIdentity('2001:db8:1:2ff::1'), rateIdentity('2001:db8:1:2aa::9'));
  assert.notEqual(rateIdentity('2001:db8:1:2ff::1'), rateIdentity('2001:db8:1:3ff::1'));
});

describe('GET /api/gate', () => {
  const key = webcrypto.getRandomValues(new Uint8Array(32));
  let gated;
  let fetched = [];
  const cache = () => {
    const m = new Map();
    return {
      match: async (r) => { const e = m.get(r.url); return e ? new Response(e) : undefined; },
      put: async (r, res) => { m.set(r.url, await res.text()); },
    };
  };
  afterEach(() => { delete globalThis.caches; mock.restoreAll(); fetched = []; });

  const env = (over = {}) => ({
    WAITLIST_SECRET: SECRET,
    WAITLIST_HOST: 'betgaffer.com',
    STREAKS_KEY: b64(key),
    ASSETS: { fetch: async (u) => { fetched.push(String(u)); return new Response(JSON.stringify(gated)); } },
    ...over,
  });
  const call = async (b, { cookie, e = env(), host = 'betgaffer.com', ip } = {}) => {
    const headers = {};
    if (cookie !== undefined) headers.Cookie = cookie;
    if (ip) headers['CF-Connecting-IP'] = ip;
    const q = b === undefined ? '' : `?b=${encodeURIComponent(b)}`;
    return onRequestGet({ request: new Request(`https://${host}/api/gate${q}`, { headers }), env: e });
  };
  const fl = async (secret = SECRET) => `x=1; bg_fl=${await sign(secret, Math.floor(Date.now() / 1000) + DAY)}; bg_fl_h=1`;
  const noLeak = (res) => {
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(res.headers.get('Vary'), 'Cookie');
    assert.equal(res.headers.get('X-Robots-Tag'), 'noindex');
    assert.match(res.headers.get('Content-Type'), /^application\/json/);
  };

  test('200 with the rows of a market and of a dated series board; every answer carries the private headers', async () => {
    gated = await encrypt(key, PLAIN);
    const cookie = await fl();
    for (const [b, rows] of [['over-1-5-goals', PLAIN.markets['over-1-5-goals']], ['10-10-club/sun-20-dec', PLAIN.series['10-10-club/sun-20-dec']]]) {
      const res = await call(b, { cookie });
      assert.equal(res.status, 200, b);
      assert.deepEqual(await res.json(), { rows });
      noLeak(res);
    }
    assert.deepEqual(fetched, Array(2).fill(`${ORIGIN}/streaks/gated.json`));
  });

  test('a gated row past its kickoff is never sent (forward-only)', async () => {
    const past = { ...PLAIN.markets['over-1-5-goals'][0], team: 'Kicked Off FC', ko: '2020-01-01T00:00:00Z' };
    gated = await encrypt(key, { ...PLAIN, markets: { ...PLAIN.markets, 'over-1-5-goals': [past, ...PLAIN.markets['over-1-5-goals']] } });
    const { rows } = await (await call('over-1-5-goals', { cookie: await fl() })).json();
    assert.deepEqual(rows, PLAIN.markets['over-1-5-goals']);
  });

  test('refusals: status table (cookie checked before the board id)', async () => {
    gated = await encrypt(key, PLAIN);
    const good = await fl();
    const cases = [
      ['no cookie', 'over-1-5-goals', {}, 403],
      ['cookie signed with another secret', 'over-1-5-goals', { cookie: await fl('z'.repeat(40)) }, 403],
      ['expired cookie', 'over-1-5-goals', { cookie: `bg_fl=${await sign(SECRET, 5)}` }, 403],
      ['bad cookie before a bad board', '../x', {}, 403],
      ['no board', undefined, { cookie: good }, 404],
      ['upper case', 'Over-1-5-goals', { cookie: good }, 404],
      ['dot segments', '../gated', { cookie: good }, 404],
      ['three segments', 'a/b/c', { cookie: good }, 404],
      ['41 characters', 'a'.repeat(41), { cookie: good }, 404],
      ['unknown market', 'btts', { cookie: good }, 404],
      ['a market id under the series group', 'over-1-5-goals/sun-20-dec', { cookie: good }, 404],
      ['a series id has no market', '10-10-club', { cookie: good }, 404],
      ['prototype name', 'constructor', { cookie: good }, 404],
      ['wrong host', 'over-1-5-goals', { cookie: good, host: 'betgaffer-site.pages.dev' }, 503],
      ['no secret configured', 'over-1-5-goals', { cookie: good, e: env({ WAITLIST_SECRET: undefined }) }, 503],
      ['no STREAKS_KEY', 'over-1-5-goals', { cookie: good, e: env({ STREAKS_KEY: undefined }) }, 503],
      ['a 16-byte STREAKS_KEY', 'over-1-5-goals', { cookie: good, e: env({ STREAKS_KEY: b64(key.slice(0, 16)) }) }, 503],
      ['the wrong key', 'over-1-5-goals', { cookie: good, e: env({ STREAKS_KEY: b64(webcrypto.getRandomValues(new Uint8Array(32))) }) }, 503],
      ['gated.json missing', 'over-1-5-goals', { cookie: good, e: env({ ASSETS: { fetch: async () => new Response('', { status: 404 }) } }) }, 503],
      ['gated.json not JSON', 'over-1-5-goals', { cookie: good, e: env({ ASSETS: { fetch: async () => new Response('<html>') } }) }, 503],
    ];
    const log = mock.method(console, 'error', () => {});
    for (const [name, b, o, status] of cases) {
      const res = await call(b, o);
      assert.equal(res.status, status, name);
      noLeak(res);
      assert.deepEqual(Object.keys(await res.json()), ['error'], name);
    }
    assert.ok(log.mock.calls.length > 0, 'premise: the 503s logged');
    for (const c of log.mock.calls) assert.ok(![b64(key), SECRET].some((secret) => c.arguments.join(' ').includes(secret)), 'logs nothing sensitive');
  });

  test('a malformed board id or a bad cookie never costs a fetch of gated.json', async () => {
    gated = await encrypt(key, PLAIN);
    for (const b of ['Over-1-5-goals', '../gated', 'a/b/c', 'a'.repeat(41), '', 'x/']) assert.equal((await call(b, { cookie: await fl() })).status, 404, b);
    assert.equal((await call('over-1-5-goals')).status, 403);
    assert.deepEqual(fetched, []);
  });

  test('429 after 120 requests from one /56, counted before the cookie check; another network is unaffected', async () => {
    gated = await encrypt(key, PLAIN);
    globalThis.caches = { default: cache() };
    for (let i = 0; i < 120; i++) assert.equal((await call('x', { ip: '2001:db8:1:2ff::1' })).status, 403);
    const over = await call('x', { ip: '2001:db8:1:2aa::9' });
    assert.equal(over.status, 429);
    noLeak(over);
    assert.equal((await call('x', { ip: '203.0.113.9' })).status, 403);
  });
});
