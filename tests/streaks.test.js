// The /streaks pages: board.json -> hub, market pages, dated 10/10 club pages, sitemap, llms.txt,
// _redirects, CSP; and the browser module (streaks.js) driven on a fake DOM built from the real pages.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { build, HEADERS, GATED_LD_CSP_HASH, JSON_LD_CSP_HASH } from '../site/build.mjs';
import { GATED_LD } from '../site/lib/streaks.js';
import { checkRow, NO_CHANCE } from '../site/lib/streak-row.js';
import { PAGE_VARIANTS, VARIANTS, pathHash } from '../site/lib/founding.js';
import { claimViolations, cspViolations, find, findAll, parse, textOf } from './html-scan.js';
import { fakeDocument, serialize } from './fake-dom.js';
import {
  REPO_ROOT, testConfig, workspace, copyArtifact, readJson, writeJson, snapshot, htmlFiles, encryptGated,
} from './site-fixtures.js';

const FIX = join(REPO_ROOT, 'tests/fixtures/streaks');
const BOARD = JSON.parse(await readFile(join(FIX, 'board.json'), 'utf8'));
const PLAIN = JSON.parse(await readFile(join(FIX, 'gated.plain.json'), 'utf8'));
const KEY = webcrypto.getRandomValues(new Uint8Array(32)); // per run, never committed
const NOW = Date.parse('2026-10-07T22:30:00Z');
const quiet = () => {};
const run = (ws) => build({ root: ws.root, out: ws.out, config: testConfig(), now: NOW, warn: quiet });
const read = (ws, rel) => readFile(join(ws.out, rel), 'utf8');

/** A workspace with the fixture artifact and streaks/ (board, an encrypted gated.json, one crest); `mutate(board, dir)` edits first. */
async function site(mutate = () => {}, { gated = true } = {}) {
  const ws = await workspace();
  await copyArtifact(ws.root);
  const dir = join(ws.root, 'streaks');
  await mkdir(join(dir, 'crests'), { recursive: true });
  const board = structuredClone(BOARD);
  await mutate(board, dir);
  await writeJson(join(dir, 'board.json'), board);
  if (gated) await writeJson(join(dir, 'gated.json'), await encryptGated(KEY, PLAIN));
  await writeFile(join(dir, 'crests/559.b5373677.webp'), 'webp-bytes');
  await writeFile(join(dir, 'crests/notes.txt'), 'not a crest');
  return { ws, result: await run(ws) };
}

const MARKETS = ['over-1-5-goals', 'both-teams-to-score', 'clean-sheet'];
const LIVE_DAY = 'streaks/10-10-club/sun-20-dec/';
const FINISHED_DAYS = ['sat-19-dec', 'thu-17-dec', 'fri-18-dec', 'sun-13-dec'].map((d) => `streaks/10-10-club/${d}/`);
const GATED_NAMES = ['Northgate Rovers', 'Westbury Town', 'Harbour City', 'Eastfield', 'Southmoor', 'Lakeside'];
const gatedPages = ['streaks/over-1-5-goals/', LIVE_DAY]; // the pages with rows behind the lock
const ldTexts = (html) => [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => m[1]);
const strip = (html) => html.replace(/<[^>]+>/g, ' ');

describe('build of the fixture board', () => {
  let ws;
  let result;
  before(async () => { ({ ws, result } = await site()); });
  after(() => ws.cleanup());
  const pageOf = (rel) => read(ws, `${rel}index.html`);

  test('the routes: hub, every market, the live day, finished days inside the 14-day window; none beyond it', () => {
    const want = ['/streaks/', ...MARKETS.map((m) => `/streaks/${m}/`), `/${LIVE_DAY}`, ...FINISHED_DAYS.map((d) => `/${d}`)];
    assert.deepEqual(result.routes.filter((r) => r.startsWith('/streaks/')).sort(), want.sort());
    for (const r of want) assert.ok(existsSync(join(ws.out, r.slice(1), 'index.html')), r);
    for (const old of ['sun-29-nov', 'sun-22-nov']) assert.ok(!existsSync(join(ws.out, 'streaks/10-10-club', old)), old);
  });

  test('every streak page previews with the site banner, never a crest (D560 og_default, D519)', async () => {
    for (const r of result.routes.filter((r) => r.startsWith('/streaks/'))) {
      const html = await pageOf(r.slice(1));
      assert.match(html, /<meta property="og:image" content="[^"]*\/assets\/img\/og-default\.jpg"/, r);
      assert.doesNotMatch(html, /<meta (?:property|name)="(?:og|twitter):image" content="[^"]*crests/, r);
    }
  });

  test('dated pages are noindex, with no canonical, and are in neither the sitemap, llms.txt nor robots.txt', async () => {
    const sitemap = await read(ws, 'sitemap.xml');
    const llms = await read(ws, 'llms.txt');
    const robots = await read(ws, 'robots.txt');
    for (const rel of [LIVE_DAY, ...FINISHED_DAYS]) {
      const html = await pageOf(rel);
      assert.match(html, /<meta name="robots" content="noindex">/, rel);
      assert.doesNotMatch(html, /rel="canonical"/, rel);
      assert.ok(!sitemap.includes(`/${rel}`) && !llms.includes(`/${rel}`), rel);
    }
    assert.ok(!sitemap.includes('10-10-club') && !llms.includes('10-10-club') && !robots.includes('streaks'));
  });

  test('the hub and the market pages with rows are indexed (canonical, sitemap lastmod = saved_at); an empty board is noindex and off the sitemap, as on the app', async () => {
    const sitemap = await read(ws, 'sitemap.xml');
    for (const rel of ['streaks/', 'streaks/over-1-5-goals/', 'streaks/both-teams-to-score/']) {
      const html = await pageOf(rel);
      assert.match(html, new RegExp(`<link rel="canonical" href="https://betgaffer.com/${rel}">`), rel);
      assert.ok(sitemap.includes(`<url><loc>https://betgaffer.com/${rel}</loc><lastmod>2026-12-20T10:12:00Z</lastmod></url>`), rel);
    }
    const empty = await pageOf('streaks/clean-sheet/');
    assert.match(empty, /<meta name="robots" content="noindex/);
    assert.ok(!sitemap.includes('/streaks/clean-sheet/'));
    assert.equal((sitemap.match(/<lastmod>/g) ?? []).length, 3, 'no other page carries a lastmod');
    // Cut-over parity (D558): the app's titles and hub H1 for the same paths.
    assert.match(await pageOf('streaks/'), /<title>Football streaks today: teams on a run, by market \| BetGaffer<\/title>[\s\S]*<h1 class="t-d1">Teams on a run, by market<\/h1>/);
    assert.match(await pageOf('streaks/over-1-5-goals/'), /<title>Over 1\.5 goals streaks today: teams on a run \| BetGaffer<\/title>/);
    const llms = await read(ws, 'llms.txt');
    for (const rel of ['streaks/', ...MARKETS.map((m) => `streaks/${m}/`)]) assert.ok(llms.includes(`(https://betgaffer.com/${rel})`), rel);
    // The links themselves carry digits (a market's name and slug); the descriptions carry none.
    assert.doesNotMatch(llms.replace(/\[[^\]]*\]\([^)]*\)/g, ''), /\d/);
  });

  test('every streak page ends its body with the 18+ line, is claim- and CSP-clean, and loads its scripts once', async () => {
    for (const rel of ['streaks/', ...MARKETS.map((m) => `streaks/${m}/`), LIVE_DAY, ...FINISHED_DAYS]) {
      const html = await pageOf(rel);
      assert.match(html, /<p class="sk-age">18\+ · We are not a bookmaker\. We take no bets\.<\/p>\n<\/main>/, rel);
      assert.deepEqual(claimViolations(html), [], rel);
      assert.deepEqual(cspViolations(html), [], rel);
      const text = strip(html.slice(html.indexOf('<main')));
      for (const banned of [/past results/i, /no guarantee/i, /nothing is certain/i, /misses included/i, /\bsafe\b/i, /\bsure\b/i, /\bprice/i]) assert.doesNotMatch(text, banned, `${rel}: ${banned}`);
      const srcs = findAll(parse(html), (n) => n.tag === 'script' && n.attrs.src !== undefined).map((n) => n.attrs.src);
      assert.equal(srcs.filter((s) => s === '/assets/js/waitlist.js').length, 1, rel);
      assert.equal(srcs.filter((s) => s === '/assets/js/streaks.js').length, FINISHED_DAYS.includes(rel) ? 0 : 1, rel);
    }
  });

  test('rows: crest or initials, Lagos kickoff, last-N dots with h/n, run only when above 0, our chance in a streak-prob figure', async () => {
    const html = await pageOf('streaks/over-1-5-goals/');
    const rows = findAll(parse(html), (n) => n.tag === 'li' && n.attrs.class === 'sk');
    assert.equal(rows.length, 3);
    const [bayern, , inter] = rows.map((r) => ({ t: textOf(r) }));
    assert.match(html, /<img class="sk__crest" src="\/assets\/crests\/559\.b5373677\.webp" alt="" width="36" height="36" loading="lazy">/);
    assert.match(html, /<span class="sk__init" aria-hidden="true">PSV<\/span>/, 'a crest that is not in streaks/crests falls back to initials');
    assert.match(inter.t, /Inter/);
    assert.match(html, /<span class="sk__chance" data-figure="streak-prob"><b>91%<\/b> <span>our chance<\/span><\/span>/);
    assert.match(bayern.t, /Next: Bayern München v Atalanta · Sun 20 Dec, 16:00 Lagos/);
    assert.match(html, /<time datetime="2026-12-20T15:00:00Z">Sun 20 Dec, 16:00<\/time> Lagos/);
    assert.match(html, /aria-label="Last 10 graded: 10 of 10"/);
    assert.match(html, /<i class="l"><\/i><\/span><span class="sk__frac">9\/10<\/span>/, 'the one miss is a ring dot');
    assert.match(bayern.t, /14 in a row/);
    assert.doesNotMatch(inter.t, /in a row/);
    assert.doesNotMatch(html, /Northgate Rovers|Westbury Town/);
  });

  test('no gated.json (DROP 1): the lock card counts the rest and offers the founders list, but never promises the board opens', async () => {
    const { ws } = await site(() => {}, { gated: false });
    for (const rel of gatedPages) {
      const html = await read(ws, `${rel}index.html`);
      assert.match(html, /class="sk-lock__n">.*\d+ more teams? on /, rel);
      assert.match(html, /<h2 id="lk-[^"]+">Join the founders list<\/h2>/, rel);
      assert.match(html, /<form class="bg-wl" method="post" action="\/api\/waitlist" data-waitlist>/, rel);
      assert.doesNotMatch(html, /board opens|see the full board/, rel);
    }
    await assert.rejects(read(ws, 'streaks/gated.json'));
  });

  test('a market page: explainer, free rows, lock card with the founders form; the hub: free rows and links; empty and all-free variants', async () => {
    const over = await pageOf('streaks/over-1-5-goals/');
    assert.match(over, /<h1 class="t-d1">Over 1\.5 goals: teams on a run<\/h1>/);
    assert.match(over, /How to read this board/);
    assert.match(over, /2 more teams on today&#39;s Over 1\.5 goals board/);
    assert.match(over, /Join the founders list to see the full board/);
    assert.match(over, /Already on the list\? Enter the same email and the board opens\./);
    assert.match(over, /<form class="bg-wl" method="post" action="\/api\/waitlist" data-waitlist>/);
    assert.ok(over.indexOf('How to read') < over.indexOf('class="sk-list"') && over.indexOf('class="sk-list"') < over.indexOf('sk-lock'));
    const btts = await pageOf('streaks/both-teams-to-score/'); // total = free rows: nothing to unlock
    assert.doesNotMatch(btts, /sk-lock|more team/);
    assert.match(btts, /Be one of our first 500 members/);
    const empty = await pageOf('streaks/clean-sheet/');
    assert.match(empty, /How to read this board/);
    assert.match(empty, /Today&#39;s board goes up this morning\.|Today's board goes up this morning\./);
    assert.match(empty, /Be one of our first 500 members/);
    assert.doesNotMatch(empty, /class="sk"/);
    const hub = await pageOf('streaks/');
    assert.match(hub, /href="\/streaks\/10-10-club\/sun-20-dec\/"/);
    assert.doesNotMatch(hub, /sat-19-dec|thu-17-dec|fri-18-dec/, 'finished days are not linked');
    assert.match(hub, /<a class="sk-more" href="\/streaks\/over-1-5-goals\/">See the full board →<\/a>/);
    assert.doesNotMatch(hub, /clean-sheet\/">See/, 'a market with no rows has no section');
  });

  test('a live day page: rows + lock + a hidden finished block; finished pages: no rows, the finished copy, a button back and the founders form', async () => {
    const live = await pageOf(LIVE_DAY);
    assert.match(live, /<h1 class="t-d1">Sunday 20 December<\/h1>/);
    assert.match(live, /1 more team on Sunday&#39;s 10\/10 club/);
    assert.match(live, /Over 1\.5 goals · Next:|Team over 0\.5 goals · Next:/, 'a series row names its market');
    assert.match(live, /<div data-finished hidden>/);
    assert.equal((live.match(/<form /g) ?? []).length, 2, 'the lock form and the hidden finished form');
    assert.equal(new Set([...live.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])).size, [...live.matchAll(/ id="([^"]+)"/g)].length, 'no duplicate ids');
    for (const rel of FINISHED_DAYS) {
      const html = await pageOf(rel);
      assert.match(html, /<h1 class="t-d1">This board has finished<\/h1>/, rel);
      assert.match(html, /Every match on \w+day&#39;s board has kicked off\. Today&#39;s board is up now\./, rel);
      assert.match(html, /<a class="bg-btn bg-btn--primary" href="\/streaks\/">See today's board<\/a>/, rel);
      assert.match(html, /data-waitlist/, rel);
      assert.doesNotMatch(html, /class="sk"|data-ko|data-rows|sk-lock/, `${rel}: no rows, no results`);
    }
    assert.match(await pageOf(FINISHED_DAYS[0]), /Every match on Saturday&#39;s board/, 'by kickoff: every free row is at or before generated_at');
    assert.match(await pageOf(FINISHED_DAYS[1]), /Every match on Thursday&#39;s board/, 'by history: its rows are still ahead');
  });

  test('_redirects: a 301 to /streaks/ for each history day past the window (with and without the slash), and only those', async () => {
    assert.equal(await read(ws, '_redirects'), [
      '/streaks/10-10-club/sun-29-nov/ /streaks/ 301', '/streaks/10-10-club/sun-29-nov /streaks/ 301',
      '/streaks/10-10-club/sun-22-nov/ /streaks/ 301', '/streaks/10-10-club/sun-22-nov /streaks/ 301', '',
    ].join('\n'));
  });

  test('gated rows never ship as text: no gated team name anywhere in dist but inside gated.json, which is the ciphertext copied unchanged', async () => {
    const names = [...new Set(Object.values(PLAIN.markets).concat(Object.values(PLAIN.series)).flat().flatMap((r) => [r.team, r.home, r.away]))];
    assert.ok(GATED_NAMES.every((n) => names.includes(n)), 'premise: the fixture names');
    const files = Object.keys(await snapshot(ws.out));
    assert.ok(files.includes('streaks/gated.json'));
    for (const f of files.filter((x) => x !== 'streaks/gated.json')) {
      const text = (await readFile(join(ws.out, f))).toString('latin1');
      for (const n of names) assert.ok(!text.includes(n), `${f} names ${n}`);
    }
    assert.deepEqual(await readFile(join(ws.out, 'streaks/gated.json')), await readFile(join(ws.root, 'streaks/gated.json')));
    assert.doesNotMatch(await read(ws, 'streaks/gated.json'), /Northgate Rovers/);
  });

  test('crests are copied to /assets/crests/ (the stray file is not); nothing but the real crest ships', async () => {
    assert.deepEqual(await readFile(join(ws.out, 'assets/crests/559.b5373677.webp')), Buffer.from('webp-bytes'));
    assert.ok(!existsSync(join(ws.out, 'assets/crests/notes.txt')));
  });

  test('JSON-LD: the pages with gated rows carry the paywall data (the hub, finished and fully free pages do not), and every page script is allowed by the CSP', async () => {
    for (const rel of gatedPages) {
      const lds = ldTexts(await pageOf(rel)).map((t) => JSON.parse(t));
      assert.equal(lds.length, 2, rel);
      assert.deepEqual(lds[1], JSON.parse(JSON.stringify(GATED_LD)), rel);
      assert.deepEqual(lds[1].hasPart, { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.sk-gated' });
      assert.match(await pageOf(rel), /class="sk-lock sk-gated"/, `${rel}: the selector names a real element`);
    }
    for (const rel of ['streaks/', 'streaks/both-teams-to-score/', 'streaks/clean-sheet/', ...FINISHED_DAYS]) assert.equal(ldTexts(await pageOf(rel)).length, 1, rel);
    const csp = (await read(ws, '_headers')).split('\n').find((l) => l.includes('Content-Security-Policy'));
    for (const { rel, html } of await htmlFiles(ws.out)) {
      for (const t of ldTexts(html)) {
        assert.ok(csp.includes(`'sha256-${createHash('sha256').update(t, 'utf8').digest('base64')}'`), `${rel}: its JSON-LD hash is in script-src`);
      }
    }
    assert.ok(csp.includes(JSON_LD_CSP_HASH) && csp.includes(GATED_LD_CSP_HASH));
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  });

  test('the founding card: /streaks/ has its PAGE_VARIANTS entry, every sub-page its path hash', async () => {
    const variantOf = async (rel) => Number(find(parse(await pageOf(rel)), (n) => n.attrs['data-banner'] !== undefined).attrs['data-variant']);
    assert.equal(await variantOf('streaks/'), PAGE_VARIANTS['/streaks/']);
    for (const rel of [...MARKETS.map((m) => `streaks/${m}/`), LIVE_DAY, ...FINISHED_DAYS]) assert.equal(await variantOf(rel), pathHash(`/${rel}`) % VARIANTS.length, rel);
  });

  test('the topbar gains Streaks between Blog and Founding (operator 12-21, gold), current on every streak page', async () => {
    for (const rel of ['index.html', 'our-record/index.html', 'streaks/index.html', 'streaks/over-1-5-goals/index.html']) {
      const nav = (await read(ws, rel)).match(/<nav class="bg-topbar__nav"[\s\S]*?<\/nav>/)[0];
      const hrefs = [...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(hrefs.slice(-2), ['/streaks/', '/waitlist/'], rel);
      assert.match(nav, /<a href="\/streaks\/" class="bg-topbar__streaks"( aria-current="page")?>Streaks<\/a>/, rel);
      assert.equal(/class="bg-topbar__streaks" aria-current="page"/.test(nav), rel.startsWith('streaks/'), rel);
    }
  });
});

const b2slug = (i) => BOARD.markets[i].slug;

describe('variants of the board', () => {
  const cases = [
    ['more than five markets: the list goes in a modal (details), never inline', (b) => {
      for (const i of [1, 2, 3, 4]) b.markets.push({ slug: `m-${i}`, label: `Market ${i}`, total: 0, rows: [] });
    }, async (ws) => {
      const hub = await read(ws, 'streaks/index.html');
      assert.match(hub, /<details class="sk-mkts"><summary class="bg-btn bg-btn--ghost">All 7 markets<\/summary>/);
      assert.equal((hub.match(/<details/g) ?? []).length, 1);
      assert.match(hub, /<nav class="sk-sheet" aria-label="All markets"><ul>/, 'an anchored panel of links, not a dialog');
      assert.doesNotMatch(hub, /role="dialog"/);
    }],
    ['more than 12 markets with rows: the hub shows the 12 with the highest chance on view; the modal still links every market page', (b) => {
      for (let i = 1; i <= 12; i++) b.markets.push({ slug: `m-${i}`, label: `Market ${i}`, total: 1, rows: [{ ...structuredClone(b.markets[0].rows[0]), prob: 98 - i }] });
    }, async (ws) => {
      const hub = await read(ws, 'streaks/index.html');
      const bars = [...hub.matchAll(/<div class="sk-bar"><h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
      assert.equal(bars.length, 12);
      assert.deepEqual(bars.slice(0, 3), ['Market 1', 'Market 2', 'Market 3'], 'highest chance first, whatever the order in board.json');
      assert.match(hub, /All 15 markets/);
      for (let i = 1; i <= 12; i++) assert.match(hub, new RegExp(`<li><a href="/streaks/m-${i}/">`), `m-${i} keeps an internal link`);
      assert.ok(existsSync(join(ws.out, 'streaks/m-12/index.html')), 'a market past the cap keeps its page');
    }],
    ['the last kickoff of the board at exactly generated_at finishes the day', (b) => {
      b.series[0].rows.forEach((r) => { r.ko = '2026-12-20T10:00:00Z'; });
      b.series[0].last_ko = '2026-12-20T10:00:00Z';
    }, async (ws) => {
      const html = await read(ws, `${LIVE_DAY}index.html`);
      assert.match(html, /This board has finished/);
      assert.doesNotMatch(html, /data-live|data-finished|data-ko/, 'the finished page, not the live one with its hidden block');
    }],
    ['one second later stays live', (b) => {
      b.series[0].rows.forEach((r) => { r.ko = '2026-12-20T10:00:01Z'; });
      b.series[0].last_ko = '2026-12-20T10:00:01Z';
    }, async (ws) => assert.match(await read(ws, `${LIVE_DAY}index.html`), /<div data-finished hidden>/)],
    ['every free row kicked off but a locked row is still to play: live, with the lock', (b) => {
      b.series[0].rows.forEach((r) => { r.ko = '2026-12-20T10:00:00Z'; });
    }, async (ws) => {
      const html = await read(ws, `${LIVE_DAY}index.html`);
      assert.match(html, /<div data-finished hidden>/);
      assert.match(html, /Join the founders list to see the full board/);
    }],
    ['a day with no free rows is live and says the board goes up this morning', (b) => {
      b.series[0].rows = [];
      b.series[0].total = 0;
    }, async (ws) => {
      const html = await read(ws, `${LIVE_DAY}index.html`);
      assert.match(html, /goes up this morning/);
      assert.doesNotMatch(html, /sk-lock/);
    }],
    ['D679: a team-own row (prob null) shows the app no-chance line and no chance figure', (b) => {
      b.markets[0].rows[0].prob = null;
    }, async (ws) => {
      const li = (await read(ws, 'streaks/over-1-5-goals/index.html')).split('<li class="sk" ')[1];
      assert.ok(li.includes(`<span class="sk__chance sk__chance--none">${NO_CHANCE.replaceAll("'", '&#39;')}</span>`), li);
      assert.doesNotMatch(li.split('</li>')[0], /streak-prob|our chance/);
    }],
    ['a chance-less board never takes a best-chance slot on the hub', (b) => {
      for (let i = 1; i <= 12; i++) b.markets.push({ slug: `m-${i}`, label: `Market ${i}`, total: 1, rows: [{ ...structuredClone(b.markets[0].rows[0]), prob: 60 }] });
      b.markets.push({ slug: 'own-goals', label: 'Own goals', total: 1, rows: [{ ...structuredClone(b.markets[0].rows[0]), prob: null }] });
    }, async (ws) => {
      const bars = [...(await read(ws, 'streaks/index.html')).matchAll(/<div class="sk-bar"><h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
      assert.equal(bars.length, 12);
      assert.ok(!bars.includes('Own goals'), bars.join());
    }],
    ['GEO: the feed dated sentence shows on the hub, a market page and the club day, escaped; none when absent', (b) => {
      b.geo = 'As of Sunday 20 December 2026, 6 teams <b>came in</b>.';
      b.markets[0].geo = 'As of Sunday 20 December 2026, 3 teams came in for Over 1.5 Goals.';
      b.series[0].geo = 'As of Sunday 20 December 2026, 3 teams came in for the same market in every one of their last 10 graded matches.';
    }, async (ws) => {
      assert.match(await read(ws, 'streaks/index.html'), /<p class="sk-geo">As of Sunday 20 December 2026, 6 teams &lt;b&gt;came in&lt;\/b&gt;\.<\/p>/);
      assert.match(await read(ws, 'streaks/over-1-5-goals/index.html'), /<p class="sk-geo">As of Sunday 20 December 2026, 3 teams came in for Over 1\.5 Goals\.<\/p>/);
      assert.match(await read(ws, `${LIVE_DAY}index.html`), /<p class="sk-geo">As of Sunday 20 December 2026, 3 teams came in for the same market/);
      assert.doesNotMatch(await read(ws, 'streaks/both-teams-to-score/index.html'), /sk-geo/);
    }],
    ['a saved board with no row left says it has finished; an unsaved empty one still goes up this morning', (b) => {
      Object.assign(b.markets[1], { total: 0, rows: [], saved: true });
      Object.assign(b.markets[2], { total: 0, rows: [], saved: false });
    }, async (ws) => {
      const done = await read(ws, `streaks/${b2slug(1)}/index.html`);
      assert.match(done, /<p class="sk-empty">This board has finished\.<\/p>/);
      assert.match(await read(ws, `streaks/${b2slug(2)}/index.html`), /<p class="sk-empty">Today's board goes up this morning\.<\/p>/);
    }],
    ['no history: no _redirects file', (b) => { b.history = []; }, async (ws) => assert.ok(!existsSync(join(ws.out, '_redirects')))],
    ['a history day outside the window that is also a series day keeps its page and gets no redirect', (b) => {
      b.series.push({ series: '10-10-club', day: 'sun-29-nov', date: '2026-11-29', total: 1, last_ko: b.series[0].last_ko, rows: [b.series[0].rows[0]] });
    }, async (ws) => {
      assert.ok(existsSync(join(ws.out, 'streaks/10-10-club/sun-29-nov/index.html')));
      assert.doesNotMatch(await read(ws, '_redirects'), /sun-29-nov/);
    }],
  ];
  for (const [name, mutate, check] of cases) {
    test(name, async () => {
      const { ws } = await site(mutate);
      try { await check(ws); } finally { await ws.cleanup(); }
    });
  }
});

describe('no board.json', () => {
  test('no streak pages, no sitemap/llms/_redirects entries, and the CSP is the unchanged base', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      await mkdir(join(ws.root, 'streaks/crests'), { recursive: true }); // data around, but no board
      await writeFile(join(ws.root, 'streaks/crests/559.b5373677.webp'), 'x');
      const r = await run(ws);
      assert.deepEqual(r.routes.filter((x) => x.startsWith('/streaks')), []);
      assert.ok(!existsSync(join(ws.out, 'streaks')) && !existsSync(join(ws.out, '_redirects')) && !existsSync(join(ws.out, 'assets/crests')));
      assert.doesNotMatch(await read(ws, 'sitemap.xml') + await read(ws, 'llms.txt') + await read(ws, 'index.html'), /streaks/, 'and no topbar link to a page that does not exist');
      assert.equal(await read(ws, '_headers'), HEADERS);
      assert.ok(!HEADERS.includes(GATED_LD_CSP_HASH));
    } finally { await ws.cleanup(); }
  });
});

describe('a bad file fails the build loudly', () => {
  const row = () => structuredClone(BOARD.markets[0].rows[0]);
  const cases = [
    ['v is not 1', (b) => { b.v = 2; }, /streaks\/board\.json: v must be 1/],
    ['generated_at is not an instant', (b) => { b.generated_at = '2026-12-20'; }, /generated_at/],
    ['a market slug with a capital', (b) => { b.markets[0].slug = 'Over'; }, /markets\[0\]\.slug/],
    ['a 41-character slug', (b) => { b.markets[0].slug = 'a'.repeat(41); }, /markets\[0\]\.slug/],
    ['a duplicate market', (b) => { b.markets[1].slug = b.markets[0].slug; }, /appears twice/],
    ['a market named like the series', (b) => { b.markets[2].slug = '10-10-club'; }, /is also a series/],
    ['an unknown series', (b) => { b.series[0].series = 'nine-nine'; }, /not a known series/],
    ['a bad series date', (b) => { b.series[0].date = '2026-02-30'; }, /series\[0\]\.date/],
    ['a bad history date', (b) => { b.history[0].date = 'soon'; }, /history\[0\]\.date/],
    ['total below the free rows', (b) => { b.markets[0].total = 2; }, /total/],
    ['last with another letter', (b) => { b.markets[0].rows[0].last = 'WWX'; }, /rows\[0\]\.last/],
    ['last of 31 (wider than mig 889 cells VARCHAR(30))', (b) => { b.markets[0].rows[0].last = 'W'.repeat(31); }, /rows\[0\]\.last/],
    ['n not the length of last', (b) => { b.markets[0].rows[0].n = 9; }, /rows\[0\]\.n/],
    ['hits not the W count', (b) => { b.markets[0].rows[0].hits = 3; }, /rows\[0\]\.hits/],
    ['prob 0', (b) => { b.markets[0].rows[0].prob = 0; }, /rows\[0\]\.prob/],
    ['prob 100', (b) => { b.markets[0].rows[0].prob = 100; }, /rows\[0\]\.prob/],
    ['prob a string', (b) => { b.markets[0].rows[0].prob = '91'; }, /rows\[0\]\.prob/],
    ['prob a fraction', (b) => { b.markets[0].rows[0].prob = 90.5; }, /rows\[0\]\.prob/],
    ['ko not an instant', (b) => { b.markets[0].rows[0].ko = 'tomorrow'; }, /rows\[0\]\.ko/],
    ['a crest that is not <id>.<hash>', (b) => { b.markets[0].rows[0].crest = '../x.webp'; }, /rows\[0\]\.crest/],
    ['an empty team', (b) => { b.markets[0].rows[0].team = ' '; }, /rows\[0\]\.team/],
    ['a row that is not an object', (b) => { b.markets[0].rows[0] = null; }, /rows\[0\] must be an object/],
    ['markets not an array', (b) => { b.markets = {}; }, /markets must be an array/],
    ['a series row with a bad run', (b) => { b.series[0].rows[0] = { ...row(), run: -1 }; }, /series\[0\]\.rows\[0\]\.run/],
    ['geo a number', (b) => { b.geo = 7; }, /board\.geo/],
    ['a market geo of 401 characters', (b) => { b.markets[0].geo = 'a'.repeat(401); }, /markets\[0\]\.geo/],
    ['a blank series geo', (b) => { b.series[0].geo = ' '; }, /series\[0\]\.geo/],
    ['saved a string', (b) => { b.markets[0].saved = 'yes'; }, /markets\[0\]\.saved/],
  ];
  test('a Last-30 row passes: mig 889 cells is VARCHAR(30) so Last-N can grow', () => {
    const r = { ...row(), last: 'W'.repeat(30), n: 30, hits: 30 };
    assert.equal(checkRow(r, 'r'), r);
  });
  for (const [name, mutate, message] of cases) {
    test(name, async () => {
      await assert.rejects(site(mutate), message);
    });
  }

  for (const [name, text] of [['gated.json is not JSON', 'nope'], ['gated.json has a short iv', '{"v":1,"iv":"AAAA","ct":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}'], ['gated.json is the wrong version', '{"v":2,"iv":"AAAAAAAAAAAAAAAA","ct":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}']]) {
    test(name, async () => {
      const ws = await workspace();
      try {
        await copyArtifact(ws.root);
        await mkdir(join(ws.root, 'streaks'));
        await cp(join(FIX, 'board.json'), join(ws.root, 'streaks/board.json'));
        await writeFile(join(ws.root, 'streaks/gated.json'), text);
        await assert.rejects(run(ws), /streaks\/gated\.json/);
      } finally { await ws.cleanup(); }
    });
  }
});

// ------------------------------------------------------------------ the browser module

describe('streaks.js on the real pages', () => {
  let ws;
  let rowEl;
  let init;
  const html = {};
  before(async () => {
    ({ ws } = await site());
    ({ rowEl, init } = await import(pathToFileURL(join(ws.out, 'assets/js/streaks.js')).href)); // the built module: its ./lib/ imports exist there
    for (const rel of ['streaks/over-1-5-goals/', LIVE_DAY, 'streaks/']) html[rel] = await read(ws, `${rel}index.html`);
  });
  after(() => ws.cleanup());

  const T_AFTER_FIRST = Date.parse('2026-12-20T16:00:00Z'); // the 15:00Z kickoffs are past
  const T_AFTER_ALL = Date.parse('2026-12-22T00:00:00Z');
  const roundTrip = async (rel, { cookie = 'bg_fl_h=1', fetchFn, now = T_AFTER_FIRST, clock = { t: now } } = {}) => {
    const doc = fakeDocument(html[rel]);
    doc.cookie = cookie;
    doc.visibilityState = 'visible';
    const handlers = [];
    doc.addEventListener = (t, fn) => handlers.push([t, fn]);
    const calls = [];
    const wrapped = fetchFn && (async (...a) => { calls.push(a); return fetchFn(...a); });
    await init({ doc, fetchFn: wrapped, now: () => clock.t });
    return { doc, calls, handlers, clock };
  };
  const ok = (rows) => async () => ({ ok: true, json: async () => ({ rows }) });
  const koCount = (doc) => doc.querySelectorAll('[data-ko]').length;

  test('the All markets panel opens below its button, or above it when the viewport has more room there', async () => {
    const { placePanel } = await import(pathToFileURL(join(ws.out, 'assets/js/streaks.js')).href);
    const panel = (open, top, bottom, h) => {
      const attrs = new Set(['data-up']);
      return { open, attrs, querySelector: () => ({ offsetHeight: h }), getBoundingClientRect: () => ({ top, bottom }),
        setAttribute: (k) => attrs.add(k), removeAttribute: (k) => attrs.delete(k) };
    };
    for (const [what, p, up] of [
      ['room below', panel(true, 100, 140, 300), false],
      ['no room below, more above', panel(true, 600, 640, 300), true],
      ['no room either side, more below', panel(true, 200, 240, 900), false],
      ['closed', panel(false, 600, 640, 300), false],
    ]) {
      placePanel(p, 800);
      assert.equal(p.attrs.has('data-up'), up, what);
    }
  });

  test('rows whose kickoff has passed are removed on load, the rest stay, and without the cookie nothing is fetched', async () => {
    const { doc, calls } = await roundTrip('streaks/over-1-5-goals/', { cookie: '', fetchFn: ok([]) });
    assert.equal(koCount(doc), 2, 'Bayern (15:00Z) left; PSV and Inter stay');
    assert.deepEqual(calls, []);
    for (const c of ['bg_fl=1', 'xbg_fl_h=1', 'bg_fl_h=0', 'bg_fl_h=1x']) {
      assert.equal((await roundTrip('streaks/over-1-5-goals/', { cookie: c, fetchFn: ok([]) })).calls.length, 0, c);
    }
  });

  test('with bg_fl_h=1: one fetch of /api/gate?b=<board> with credentials; the rows open, the lock hides, the note shows', async () => {
    const rows = PLAIN.markets['over-1-5-goals'];
    const { doc, calls } = await roundTrip('streaks/over-1-5-goals/', { cookie: 'a=1; bg_fl_h=1; b=2', fetchFn: ok(rows) });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '/api/gate?b=over-1-5-goals');
    assert.equal(calls[0][1].credentials, 'same-origin');
    assert.equal(koCount(doc), 3, 'PSV, Inter and the 17:30Z Northgate Rovers; Westbury Town (15:00Z) is past and filtered out');
    assert.equal(doc.querySelector('[data-lock]').hidden, true);
    assert.match(doc.querySelector('.sk-open').textContent, /^You're on the founders list, so the full board is open on this device\.$/);
    assert.match(serialize(doc.querySelector('[data-rows]')), /Northgate Rovers/);
  });

  test('a day page asks for 10-10-club/<day>', async () => {
    const { calls } = await roundTrip(LIVE_DAY, { fetchFn: ok(PLAIN.series['10-10-club/sun-20-dec']) });
    assert.equal(calls[0][0], '/api/gate?b=10-10-club%2Fsun-20-dec');
  });

  test('any failure leaves the lock card: a rejected fetch, a 403, bad JSON, a bad row, a non-list', async () => {
    const badRow = { ...PLAIN.markets['over-1-5-goals'][0], prob: 100 };
    const fails = [
      async () => { throw new Error('offline'); },
      async () => ({ ok: false, json: async () => ({}) }),
      async () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } }),
      ok([badRow]),
      async () => ({ ok: true, json: async () => ({ rows: 'x' }) }),
      async () => ({ ok: true, json: async () => null }),
    ];
    for (const [i, fetchFn] of fails.entries()) {
      const { doc, calls } = await roundTrip('streaks/over-1-5-goals/', { fetchFn });
      assert.equal(calls.length, 1, `case ${i}`);
      assert.ok(!doc.querySelector('[data-lock]').hidden, `case ${i}: lock stays`);
      assert.equal(doc.querySelector('.sk-open'), null, `case ${i}`);
      assert.equal(koCount(doc), 2, `case ${i}: no row was added`);
    }
  });

  test('visibilitychange sweeps again but never fetches twice', async () => {
    const { doc, calls, handlers, clock } = await roundTrip('streaks/over-1-5-goals/', { fetchFn: ok([]) });
    const [, onVisible] = handlers.find(([t]) => t === 'visibilitychange');
    assert.equal(calls.length, 1);
    assert.equal(koCount(doc), 2);
    clock.t = Date.parse('2026-12-21T10:00:00Z'); // PSV's kickoff passed while the tab sat in the background
    await onVisible();
    assert.equal(koCount(doc), 1);
    doc.visibilityState = 'hidden';
    await onVisible();
    assert.equal(calls.length, 1);
  });

  test('a day page whose last row has kicked off swaps to the finished block, hides the live part and fetches nothing', async () => {
    const { doc, calls } = await roundTrip(LIVE_DAY, { now: T_AFTER_ALL, fetchFn: ok([]) });
    assert.equal(doc.querySelector('[data-finished]').hidden, false);
    assert.equal(doc.querySelector('[data-live]').hidden, true);
    assert.deepEqual(calls, []);
    const part = await roundTrip(LIVE_DAY, { now: T_AFTER_FIRST, fetchFn: ok([]) });
    assert.equal(part.doc.querySelector('[data-finished]').hidden, true, 'rows remain: still live');
    const late = `${LIVE_DAY}#late`; // a locked row plays after every free one
    html[late] = html[LIVE_DAY].replace('data-last-ko="2026-12-20T19:45:00Z"', 'data-last-ko="2026-12-21T12:00:00Z"');
    assert.notEqual(html[late], html[LIVE_DAY]);
    const locked = await roundTrip(late, { now: Date.parse('2026-12-20T20:00:00Z'), fetchFn: ok([]) });
    assert.equal(koCount(locked.doc), 0, 'every free row is gone');
    assert.equal(locked.doc.querySelector('[data-finished]').hidden, true, 'a locked row is still to play: still live');
  });

  test('a join on this page (bg:joined) opens the board without a reload, once', async () => {
    const { doc, calls, handlers } = await roundTrip('streaks/over-1-5-goals/', { cookie: '', fetchFn: ok([]) });
    assert.equal(calls.length, 0, 'no cookie yet: no request');
    doc.cookie = 'bg_fl_h=1';
    const [, onJoined] = handlers.find(([t]) => t === 'bg:joined');
    await onJoined();
    assert.equal(calls.length, 1);
  });

  test('rows are built with textContent: markup in a name stays text', async () => {
    const evil = { ...PLAIN.markets['over-1-5-goals'][0], team: '<img src=x onerror=alert(1)>', home: '<b>h</b>', ko: '2026-12-21T20:00:00Z' };
    const { doc } = await roundTrip('streaks/over-1-5-goals/', { fetchFn: ok([evil]) });
    const out = serialize(doc.querySelector('[data-rows]'));
    assert.ok(out.includes('&lt;img src=x onerror=alert(1)&gt;') && !out.includes('<img src=x'));
    assert.ok(!out.includes('<b>h</b>'));
  });

  test('a chance-less row (D679) built in the browser matches the build, and the gate may open one', async () => {
    const flat = (n) => serialize(n).replace(/>\s+</g, '><');
    const { ws: w2 } = await site((b) => { b.markets[0].rows[0].prob = null; });
    try {
      const doc = fakeDocument(await read(w2, 'streaks/over-1-5-goals/index.html'));
      const r = { ...BOARD.markets[0].rows[0], prob: null };
      const built = doc.querySelectorAll('li[class="sk"]').find((li) => serialize(li).includes(`<span class="sk__team">${r.team}</span>`));
      assert.ok(built && serialize(built).includes('sk__chance--none'), 'premise: the build rendered the no-chance line');
      assert.equal(flat(rowEl(doc, r, false)), flat(built));
    } finally { await w2.cleanup(); }
    const own = { ...PLAIN.markets['over-1-5-goals'][0], prob: null, ko: '2026-12-21T20:00:00Z' };
    const { doc } = await roundTrip('streaks/over-1-5-goals/', { fetchFn: ok([own]) });
    assert.ok(serialize(doc.querySelector('[data-rows]')).includes('sk__chance--none'));
  });

  test('a row built in the browser has the same structure as the one the build renders (crest present, or none)', async () => {
    const flat = (n) => serialize(n).replace(/>\s+</g, '><');
    const pairs = [
      ['streaks/over-1-5-goals/', BOARD.markets[0].rows[0], false], // a crest in streaks/crests
      ['streaks/', BOARD.markets[1].rows[1], false], // no crest: initials
      [LIVE_DAY, BOARD.series[0].rows[2], true], // a series row names its market
    ];
    for (const [rel, r, withMarket] of pairs) {
      const doc = fakeDocument(html[rel]);
      const built = doc.querySelectorAll('li[class="sk"]').find((li) => serialize(li).includes(`<span class="sk__team">${r.team}</span>`));
      assert.ok(built, `premise: ${rel} lists ${r.team}`);
      assert.equal(flat(rowEl(doc, r, withMarket)), flat(built), `${rel} ${r.team}`);
    }
  });
});
