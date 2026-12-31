// The site build (plan Task 6; spec test 9 and the CSP / atomicity / no-data requirements).
// Every test calls the exported build() — no process is ever spawned.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir, rm, access, rename, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { build, HEADERS, JSON_LD_CSP_HASH, CSS_ORDER, ISOMORPHIC_LIB, chooseDays, parseCli, loadConfig } from '../site/build.mjs';
import {
  JSON_LD_CONTENT, OG_DAY, OG_DEFAULT, OG_DIMENSIONS, OG_FEATURES, OG_HOME, OG_RECORD,
} from '../site/lib/layout.js';
import realConfig from '../site/config.js';
import { fmtDayLong } from '../site/lib/time.js';
import { nodeSha256 } from '../site/lib/data.js';
import { PAGE_VARIANTS, VARIANTS, pathHash } from '../site/lib/founding.js';
import * as privacy from '../site/content/privacy.js';
import * as terms from '../site/content/terms.js';
import * as refunds from '../site/content/refunds.js';
import * as method from '../site/content/method.js';
import { parse, find, findAll, textOf, visibleText, cspViolations } from './html-scan.js';
import { findBanned } from '../site/lib/claims.js';
import {
  REPO_ROOT, testConfig, workspace, copyArtifact, addArchive, readJson, writeJson, snapshot, htmlFiles, rehash, sitemaps, deadLinks,
} from './site-fixtures.js';

const NOW = Date.parse('2026-10-07T22:30:00Z'); // 23:30 WAT on the fixture's today
const quiet = () => {};
const run = (ws, o = {}) => build({ root: ws.root, out: ws.out, config: testConfig(), now: NOW, warn: quiet, ...o });
const read = (ws, rel) => readFile(join(ws.out, rel), 'utf8');
const D07 = JSON.parse(readFileSync(join(REPO_ROOT, 'tests/fixtures/artifact/days/2026-10-07.json'), 'utf8'));
const D08 = JSON.parse(readFileSync(join(REPO_ROOT, 'tests/fixtures/artifact/days/2026-10-08.json'), 'utf8'));
const INDEX = JSON.parse(readFileSync(join(REPO_ROOT, 'tests/fixtures/artifact/index.json'), 'utf8'));
const mainOf = (html) => find(parse(html), (n) => n.tag === 'main');
const exists = async (p) => { try { await access(p); return true; } catch { return false; } };

const PAGE_ROUTES = [
  'index.html', 'our-record/index.html', 'features/index.html', 'privacy/index.html', 'terms/index.html',
  'refunds/index.html', 'methodology/index.html', 'signin/index.html', 'waitlist/index.html', 'waitlist/thanks/index.html', 'waitlist/invalid/index.html',
  'waitlist/slow-down/index.html', 'waitlist/unavailable/index.html', '404.html',
  'email/stop/index.html', 'email/stopped/index.html', 'email/bad-link/index.html',
  'day/2026-10-07/index.html', 'day/2026-10-08/index.html',
];

// ------------------------------------------------------------------ the fixture artifact build

describe('build of the fixture artifact', () => {
  let ws;
  let result;
  before(async () => {
    ws = await workspace();
    await copyArtifact(ws.root);
    result = await run(ws);
  });
  after(() => ws.cleanup());

  test('every route file exists, and build() reports the routes it wrote', async () => {
    for (const r of PAGE_ROUTES) assert.ok(await exists(join(ws.out, r)), `${r} exists`);
    assert.deepEqual([...result.routes].sort(), [
      '/', '/404.html', '/day/2026-10-07/', '/day/2026-10-08/', '/email/bad-link/', '/email/stop/', '/email/stopped/', '/features/', '/methodology/', '/our-record/', '/privacy/',
      '/refunds/', '/signin/', '/terms/', '/waitlist/', '/waitlist/invalid/', '/waitlist/slow-down/', '/waitlist/thanks/', '/waitlist/unavailable/',
    ]);
  });

  test('data, assets and the isomorphic lib modules are copied byte for byte', async () => {
    for (const rel of ['index.json', 'days/2026-10-07.json', 'days/2026-10-08.json']) {
      assert.deepEqual(await readFile(join(ws.out, rel)), await readFile(join(ws.root, rel)), rel);
    }
    for (const f of ['inter-latin.woff2', 'jetbrains-mono-latin.woff2', 'OFL-inter.txt', 'OFL-jetbrains.txt']) {
      assert.deepEqual(await readFile(join(ws.out, 'assets/fonts', f)), await readFile(join(REPO_ROOT, 'site/assets/fonts', f)), f);
    }
    for (const f of ['favicon.svg', 'mark.svg', 'apple-touch-icon.png']) {
      assert.deepEqual(await readFile(join(ws.out, 'assets/img', f)), await readFile(join(REPO_ROOT, 'site/assets/img', f)), f);
    }
    for (const f of ['day.js', 'stale.js', 'waitlist.js', 'predictions.js', 'balloon.js', 'banner.js', 'nav.js', 'early.js']) {
      assert.deepEqual(await readFile(join(ws.out, 'assets/js', f)), await readFile(join(REPO_ROOT, 'site/assets/js', f)), f);
    }
    assert.deepEqual([...ISOMORPHIC_LIB].sort(), ['balloon-model.js', 'esc.js', 'fixtures.js', 'founding.js', 'hash.js', 'num.js', 'ring.js', 'search.js', 'streak-card.js', 'time.js']);
    for (const f of ISOMORPHIC_LIB) {
      assert.deepEqual(await readFile(join(ws.out, 'assets/js/lib', f)), await readFile(join(REPO_ROOT, 'site/lib', f)), f);
    }
    assert.deepEqual((await readdir(join(ws.out, 'assets/js/lib'))).sort(), [...ISOMORPHIC_LIB].sort(), 'nothing build-only is shipped');
  });

  test('every browser module imports only files the build ships (relative ./lib/ or sibling paths)', async () => {
    const shipped = new Set(Object.keys(await snapshot(join(ws.out, 'assets/js'))));
    assert.ok(shipped.has('day.js') && shipped.has('lib/fixtures.js') && shipped.has('predictions.js') && shipped.has('lib/search.js') && shipped.has('balloon.js') && shipped.has('lib/balloon-model.js'), 'premise: modules are shipped');
    for (const rel of shipped) {
      const src = await readFile(join(ws.out, 'assets/js', rel), 'utf8');
      const specs = [...src.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/gm), ...src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
      for (const s of specs) {
        assert.match(s, /^\.\.?\//, `${rel} imports ${s}: only relative specifiers resolve in the browser`);
        const target = new URL(s, `https://x/assets/js/${rel}`).pathname.replace('/assets/js/', '');
        assert.ok(shipped.has(target), `${rel} imports ${s}, which the build does not ship`);
      }
      assert.doesNotMatch(src, /from\s*['"]node:/, `${rel} imports a node: module`);
    }
  });

  test('site.css concatenates the stylesheets in the fixed order', async () => {
    assert.deepEqual([...CSS_ORDER], ['base.css', 'fixtures.css', 'predictions.css', 'balloon.css', 'record.css', 'content.css', 'waitlist.css', 'founding.css', 'blog.css', 'streaks.css']);
    const css = await read(ws, 'assets/css/site.css');
    let at = -1;
    for (const f of CSS_ORDER) {
      const part = await readFile(join(REPO_ROOT, 'site/assets/css', f), 'utf8');
      const i = css.indexOf(part);
      assert.ok(i > at, `${f} appears whole and after the previous file`);
      at = i;
    }
  });

  test('_headers is exactly the plan\'s, with a referrer policy the waitlist Origin check survives', async () => {
    const h = await read(ws, '_headers');
    assert.equal(h, HEADERS);
    assert.equal(HEADERS, [
      '/*',
      `  Content-Security-Policy: default-src 'self'; script-src 'self' ${JSON_LD_CSP_HASH} https://static.cloudflareinsights.com; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`,
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: strict-origin-when-cross-origin',
      '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
      '  Strict-Transport-Security: max-age=31536000',
      '/days/*',
      '  Cache-Control: public, max-age=300',
      '/index.json',
      '  Cache-Control: public, max-age=120',
      '/assets/fonts/*',
      '  Cache-Control: public, max-age=31536000, immutable',
      '/assets/crests/*',
      '  Cache-Control: public, max-age=31536000, immutable',
      'https://:project.pages.dev/*',
      '  X-Robots-Tag: noindex',
      '',
    ].join('\n'));
    assert.doesNotMatch(h, /no-referrer(?!-when)/, 'never no-referrer: the Function rejects a POST whose Origin is withheld');
    assert.doesNotMatch(h, /interest-cohort/);
    assert.doesNotMatch(h, /unsafe-inline|unsafe-eval/);
  });

  test('CSP: no inline script, no <style>, no style=, no handler, no javascript: URL in any HTML file', async () => {
    const files = await htmlFiles(ws.out);
    assert.equal(files.length, PAGE_ROUTES.length);
    for (const { rel, html } of files) {
      assert.deepEqual(cspViolations(html), [], rel);
      const doc = parse(html);
      const head = find(doc, (n) => n.tag === 'head');
      for (const s of findAll(doc, (n) => n.tag === 'script')) {
        // The one inline script (JSON-LD, CSP-pinned by content hash) carries no src and isn't a
        // module; covered on its own by the dedicated JSON-LD test below.
        if (s.attrs.type === 'application/ld+json') continue;
        // Modules only — except the founding card's first-paint guard: classic, synchronous, in <head>.
        if (s.attrs.src === '/assets/js/early.js') {
          assert.equal(s.attrs.type, undefined, `${rel}: early.js is a classic script`);
          assert.ok(find(head, (n) => n === s), `${rel}: early.js is in <head>`);
          assert.equal(s.attrs.async ?? s.attrs.defer, undefined, `${rel}: early.js runs before first paint`);
        } else {
          assert.equal(s.attrs.type, 'module', `${rel}: scripts are modules`);
        }
        assert.match(s.attrs.src, /^\/assets\/js\/[a-z-]+\.js$/, `${rel}: same-site script`);
        assert.ok(existsSync(join(ws.out, s.attrs.src)), `${rel}: ${s.attrs.src} is shipped`);
      }
    }
  });

  test('every page with a waitlist form loads /assets/js/waitlist.js as a module; no other page does', async () => {
    let withForm = 0;
    for (const { rel, html } of await htmlFiles(ws.out)) {
      const doc = parse(html);
      const hasForm = find(doc, (n) => n.tag === 'form' && n.attrs['data-waitlist'] !== undefined) !== null;
      const signin = find(doc, (n) => n.attrs['data-signin'] !== undefined) !== null; // /signin/: the same script drives it
      const hasScript = find(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/waitlist.js' && n.attrs.type === 'module') !== null;
      assert.equal(hasScript, hasForm || signin, rel);
      if (hasForm) withForm++;
    }
    assert.equal(withForm, 2, 'premise: /waitlist/ and /waitlist/invalid/ carry the form, and nothing else does');
  });

  test('every page with the predictions toolbar slot loads /assets/js/predictions.js as a module; no other page does', async () => {
    let withSlot = 0;
    for (const { rel, html } of await htmlFiles(ws.out)) {
      const doc = parse(html);
      const hasSlot = find(doc, (n) => n.attrs['data-day-tools'] !== undefined) !== null;
      const hasScript = find(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/predictions.js' && n.attrs.type === 'module') !== null;
      assert.equal(hasScript, hasSlot, rel);
      if (hasSlot) withSlot++;
    }
    assert.equal(withSlot, 3, 'premise: / and the two full day pages carry the slot');
  });

  /** Elements carrying the class `bg-fd-card` among others (class is a whitespace-separated list). */
  const fdCards = (doc) => findAll(doc, (n) => (n.attrs.class ?? '').split(/\s+/).includes('bg-fd-card'));

  test('premise: the card count sees bg-fd-card in a multi-class list, and only as a whole class', () => {
    const doc = parse('<div class="x bg-fd-card other"></div><div class="bg-fd-card	late"></div><div class="bg-fd-card__body"></div><div class="nobg-fd-card"></div>');
    assert.equal(fdCards(doc).length, 2);
  });

  test('the founding card (spec §16.5): none on /waitlist/ or its result pages, exactly one on every other page; no slim banner', async () => {
    let without = 0;
    let withOne = 0;
    for (const { rel, html } of await htmlFiles(ws.out)) {
      const doc = parse(html);
      const banners = findAll(doc, (n) => n.attrs['data-banner'] !== undefined).length;
      const bannerJs = find(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/banner.js') !== null;
      const earlyJs = findAll(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/early.js').length;
      assert.equal(earlyJs, banners, `${rel}: early.js (the first-paint guard) exactly where the card is`);
      const cards = fdCards(doc).length;
      assert.equal(cards, banners, `${rel}: every [data-banner] is the founding card, and the card is nowhere else`);
      assert.doesNotMatch(html, /bg-banner/, `${rel}: the slim banner is gone`);
      if (rel.startsWith('waitlist/') || rel.startsWith('email/') || rel === 'signin/index.html') { // /waitlist/, its four result pages, /signin/ and the three /email/ pages (#1405: already on the list)
        assert.equal(banners, 0, `${rel}: no banner`);
        assert.equal(bannerJs, false, `${rel}: no banner.js`);
        without++;
      } else {
        assert.equal(banners, 1, `${rel}: exactly one banner`);
        assert.equal(bannerJs, true, `${rel}: banner.js`);
        withOne++;
      }
    }
    assert.equal(without, 9, 'premise: /waitlist/, its four result pages, /signin/ and the /email/ pages were scanned');
    assert.equal(withOne, PAGE_ROUTES.length - 9, 'premise: every other page was scanned');
  });

  test('static card variant: every fixed page with the card is in PAGE_VARIANTS (and only those), each a different variant; / is variant 1', async () => {
    const fixed = new Map();
    const dated = /^\/day\/\d{4}-\d{2}-\d{2}\/$/;
    let datedPages = 0;
    for (const { rel, html } of await htmlFiles(ws.out)) {
      const slot = find(parse(html), (n) => n.attrs['data-banner'] !== undefined);
      if (!slot) continue;
      const path = rel === 'index.html' ? '/' : rel.endsWith('/index.html') ? `/${rel.slice(0, -'index.html'.length)}` : `/${rel}`;
      const v = Number(slot.attrs['data-variant']);
      if (dated.test(path)) {
        assert.equal(v, pathHash(path) % VARIANTS.length, `${path}: a dated page keeps its path hash`);
        datedPages++;
      } else if (path === '/methodology/') {
        // The ninth fixed page: only eight variants exist, so it takes its path hash, as a dated page does.
        assert.equal(v, pathHash(path) % VARIANTS.length, `${path}: keeps its path hash`);
      } else {
        fixed.set(path, v);
      }
    }
    assert.ok(datedPages >= 2, 'premise: day pages were built');
    // The map's keys are exactly the built fixed pages: a new page needs its own variant, a removed one leaves no stale key.
    // /streaks/ is built only from streaks/board.json (tests/streaks.test.js covers its variant)
    assert.deepEqual([...fixed.keys()].sort(), Object.keys(PAGE_VARIANTS).filter((p) => p !== '/streaks/').sort());
    for (const [path, v] of fixed) assert.equal(v, PAGE_VARIANTS[path], path);
    assert.equal(new Set(fixed.values()).size, fixed.size, `all different: ${JSON.stringify([...fixed])}`);
    assert.equal(fixed.get('/'), 0, 'the home page carries variant 1');
  });

  test('every page loads nav.js once (the ☰ menu, spec §16.3): banner.js first where the banner is, then nav.js, then page scripts', async () => {
    let pages = 0;
    let waitlistPages = 0;
    for (const { rel, html } of await htmlFiles(ws.out)) {
      const doc = parse(html);
      const srcs = findAll(doc, (n) => n.tag === 'script' && n.attrs.type === 'module').map((s) => s.attrs.src);
      const hasBanner = find(doc, (n) => n.attrs['data-banner'] !== undefined) !== null;
      const head = hasBanner ? ['/assets/js/banner.js', '/assets/js/nav.js'] : ['/assets/js/nav.js'];
      assert.deepEqual(srcs.slice(0, head.length), head, `${rel}: ${srcs.join(', ')}`);
      assert.equal(srcs.filter((s) => s === '/assets/js/nav.js').length, 1, `${rel}: once`);
      assert.equal(srcs.filter((s) => s === '/assets/js/banner.js').length, hasBanner ? 1 : 0, rel);
      // The menu markup and the no-JS restore ride along on every page.
      assert.ok(find(doc, (n) => n.tag === 'button' && n.attrs.class === 'bg-burger' && n.attrs['aria-controls'] === 'bg-nav-panel'), `${rel}: ☰`);
      assert.ok(find(doc, (n) => n.attrs.id === 'bg-nav-panel'), `${rel}: panel`);
      assert.match(html, /<noscript><link rel="stylesheet" href="\/assets\/css\/nojs\.css"><\/noscript>/, rel);
      if (rel.startsWith('waitlist/')) {
        assert.equal(srcs[0], '/assets/js/nav.js', `${rel}: no banner, nav.js first`);
        waitlistPages++;
      }
      pages++;
    }
    assert.equal(pages, PAGE_ROUTES.length, 'premise: every page scanned');
    assert.equal(waitlistPages, 5, 'premise: /waitlist/ and its four result pages included');
  });

  test('nojs.css ships as its own file, byte for byte, and is never part of site.css', async () => {
    const src = await readFile(join(REPO_ROOT, 'site/assets/css/nojs.css'));
    assert.deepEqual(await readFile(join(ws.out, 'assets/css/nojs.css')), src);
    assert.ok(!CSS_ORDER.includes('nojs.css'), 'not concatenated: with JS on it would undo the menu');
    const site = await read(ws, 'assets/css/site.css');
    assert.ok(!site.includes(src.toString('utf8').trim()), 'its rules are not in site.css');
    assert.doesNotMatch(site, /site\/assets\/css\/nojs\.css/);
    assert.deepEqual((await readdir(join(ws.out, 'assets/css'))).sort(), ['nojs.css', 'site.css'], 'nothing else is shipped as CSS');
  });

  test('Our Record\'s description names no status (spec §7: the record prints none)', async () => {
    const meta = find(parse(await read(ws, 'our-record/index.html')), (n) => n.tag === 'meta' && n.attrs.name === 'description');
    const content = meta.attrs.content;
    // SEO 2026-10-19: no longer a fixed literal -- it states the real 30-day "X of Y" figure
    // (the exact sentence record.js's own rec-hero__cap already shows in the page body) when one
    // exists, falling back to the generic sentence when nothing is settled yet. Either way it
    // must never name a status word (spec §7's actual rule, not the string that used to stand in
    // for it).
    assert.doesNotMatch(content, /\b(live|provisional|settling|in progress)\b/i, 'must name no status');
    assert.match(content, /^(Every graded BetGaffer card pick: each figure with its count and its period\.|Our recommended BetGaffer picks were right [\d,]+ times out of [\d,]+ in the last 30 days: every graded pick, with its count and its period\.)$/);
  });

  test('home page <title> names the day actually showing, not a static string every day (SEO 2026-10-19)', async () => {
    const title = find(parse(await read(ws, 'index.html')), (n) => n.tag === 'title').children[0].text;
    assert.match(title, /^Football predictions for /, 'must be the date-specific form when a card is showing');
    assert.doesNotMatch(title, /^Football predictions$/, 'the old static form, same on every build');
  });

  test('every page links the apple-touch-icon and prints the RC number once', async () => {
    for (const { rel, html } of await htmlFiles(ws.out)) {
      assert.match(html, /<link rel="apple-touch-icon" href="\/assets\/img\/apple-touch-icon.png">/, rel);
      assert.doesNotMatch(html, /RC RC/, rel);
    }
    assert.match(await read(ws, 'index.html'), /RC 1234567/);
  });

  // ---- test 9: the no-JS render is complete in the static HTML

  /**
   * Test 9, row by row: each fixture's own <li data-fx> carries its teams, and a picked row its
   * label and its probability (">99%" for a stated 100); a row without a pick has no probability.
   */
  function assertRows(html, day) {
    const doc = parse(html);
    const rows = findAll(doc, (n) => n.tag === 'li' && n.attrs['data-fx'] !== undefined);
    assert.equal(rows.length, day.fixtures.length, 'one row per fixture');
    let picked = 0;
    for (const f of day.fixtures) {
      const li = rows.filter((r) => r.attrs['data-fx'] === String(f.fx));
      assert.equal(li.length, 1, `fx ${f.fx}: exactly one row`);
      const t = textOf(li[0]);
      assert.ok(t.includes(f.home), `fx ${f.fx}: home ${f.home} in its own row`);
      assert.ok(t.includes(f.away), `fx ${f.fx}: away ${f.away} in its own row`);
      const prob = findAll(li[0], (n) => n.attrs['data-figure'] === 'pick-prob');
      if (f.pick) {
        picked++;
        assert.ok(t.includes(f.pick.label ?? f.pick.market), `fx ${f.fx}: label`);
        if (Number.isInteger(f.pick.pct)) {
          assert.equal(prob.length, 1, `fx ${f.fx}: one probability`);
          assert.ok(textOf(prob[0]).includes(f.pick.pct === 100 ? '>99%' : `${f.pick.pct}%`), `fx ${f.fx}: ${f.pick.pct}% in ${textOf(prob[0])}`);
        }
      } else {
        assert.equal(prob.length, 0, `fx ${f.fx}: no pick, no probability`);
      }
    }
    return picked;
  }

  test('no-JS (test 9): every home-day row carries its teams, pick label and probability', async () => {
    const html = await read(ws, 'index.html');
    assert.ok(assertRows(html, D07) > 0, 'premise: the home day has picks');
    assert.ok(visibleText(html).includes(fmtDayLong('2026-10-07')));
  });

  test('no-JS (test 9): the tomorrow page is fully rendered too, row by row', async () => {
    assert.ok(assertRows(await read(ws, 'day/2026-10-08/index.html'), D08) > 100, 'premise: tomorrow has picks');
  });

  test('premise: the row check fails when a row loses its probability or a team', () => {
    const html = readFileSync(join(ws.out, 'index.html'), 'utf8');
    const f = D07.fixtures.find((x) => x.pick && Number.isInteger(x.pick.pct));
    const noProb = html.replace(new RegExp(`(data-fx="${f.fx}"[\\s\\S]*?)data-figure="pick-prob"`), '$1data-x="gone"');
    assert.notEqual(noProb, html);
    assert.throws(() => assertRows(noProb, D07), /one probability/);
    const moved = { ...D07, fixtures: D07.fixtures.map((x) => (x.fx === f.fx ? { ...x, home: D07.fixtures.find((y) => y.fx !== f.fx).home } : x)) };
    assert.throws(() => assertRows(html, moved), /home .* in its own row/);
  });

  test('no-JS: the record page carries the 30-day fraction, its period and every month', async () => {
    const text = visibleText(await read(ws, 'our-record/index.html'));
    assert.match(text, /10,268 of 12,154/);
    assert.match(text, /84\.5%/);
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    assert.ok(INDEX.record.months.length > 0);
    for (const m of INDEX.record.months) {
      const [y, mo] = m.period.split('-').map(Number);
      assert.ok(text.includes(`${months[mo - 1]} ${y}`), m.period);
    }
  });

  test('no-JS: the legal pages carry every section heading; features carries its ladder, pricing and founding link', async () => {
    for (const [rel, mod] of [['privacy/index.html', privacy], ['terms/index.html', terms], ['refunds/index.html', refunds]]) {
      const text = visibleText(await read(ws, rel));
      assert.ok(mod.SECTION_TITLES.length > 3, `premise: ${rel} has sections`);
      for (const t of mod.SECTION_TITLES) assert.ok(text.includes(t), `${rel}: ${t}`);
      assert.ok(text.includes('Example Media Ltd'), `${rel}: operator`);
    }
    // Plan A Task 6 (spec §8): the features page has no form; it links to /waitlist/ instead.
    const fHtml = await read(ws, 'features/index.html');
    const f = visibleText(fHtml);
    for (const t of ['What BetGaffer will do', 'Predictions', 'Ask Gaffer', "What's coming", 'Pricing',
      'Join BetGaffer Founder Program']) assert.ok(f.includes(t), t);
    assert.match(fHtml, /<a class="bg-btn bg-btn--primary" href="\/waitlist\/">Join BetGaffer Founder Program<\/a>/);
    assert.doesNotMatch(fHtml, /<form/i);
  });

  test('home <main> carries generated-at, the shown day, tomorrow, the view and the staleness window', async () => {
    const m = mainOf(await read(ws, 'index.html'));
    assert.equal(m.attrs['data-generated-at'], INDEX.generated_at);
    assert.equal(m.attrs['data-day'], '2026-10-07');
    assert.equal(m.attrs['data-tomorrow'], '2026-10-08');
    assert.equal(m.attrs['data-view'], 'home');
    assert.equal(m.attrs['data-stale-after-hours'], '6');
    const d = mainOf(await read(ws, 'day/2026-10-08/index.html'));
    assert.equal(d.attrs['data-view'], 'day');
    assert.equal(d.attrs['data-day'], '2026-10-08');
  });

  test('home and day pages load stale.js and carry the empty hidden banner region and the day pills', async () => {
    for (const rel of ['index.html', 'day/2026-10-07/index.html', 'day/2026-10-08/index.html']) {
      const html = await read(ws, rel);
      const doc = parse(html);
      assert.ok(find(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/stale.js'), `${rel} stale.js`);
      const region = find(doc, (n) => n.attrs.class === 'stale');
      assert.ok(region && region.attrs.hidden !== undefined && textOf(region) === '', `${rel} empty hidden banner`);
      const strip = find(doc, (n) => n.tag === 'nav' && /\bday-pills\b/.test(n.attrs.class ?? ''));
      assert.ok(strip, `${rel} pills`);
      const hrefs = findAll(strip, (n) => n.tag === 'a').map((a) => a.attrs.href);
      assert.deepEqual(hrefs, ['/day/2026-10-07/', '/day/2026-10-08/'], `${rel} pill links`);
    }
    const day7 = parse(await read(ws, 'day/2026-10-07/index.html'));
    const cur = findAll(day7, (n) => n.tag === 'a' && n.attrs['aria-current'] === 'page' && /\bday-pill\b/.test(n.attrs.class ?? ''));
    assert.deepEqual(cur.map((a) => a.attrs.href), ['/day/2026-10-07/']);
  });

  test('the home page links tomorrow\'s published card', async () => {
    const doc = parse(await read(ws, 'index.html'));
    assert.ok(find(doc, (n) => n.tag === 'a' && n.attrs.href === '/day/2026-10-08/' && /home-next/.test(n.parent.attrs.class ?? '')));
  });

  test('waitlist result pages and the 404 are noindex; the content pages are not', async () => {
    for (const k of ['thanks', 'invalid', 'slow-down', 'unavailable']) {
      const html = await read(ws, `waitlist/${k}/index.html`);
      assert.match(html, /<meta name="robots" content="noindex">/, k);
    }
    assert.match(await read(ws, '404.html'), /<meta name="robots" content="noindex">/);
    assert.match(await read(ws, '404.html'), /Page not found/);
    for (const rel of ['index.html', 'our-record/index.html', 'features/index.html', 'privacy/index.html']) {
      assert.doesNotMatch(await read(ws, rel), /name="robots"/, rel);
    }
  });

  test('#1405: the /unsubscribe pages: the stop form posts back to its own URL (the token is never in the page); the place and the launch invite stay', async () => {
    const stop = await read(ws, 'email/stop/index.html');
    assert.ok(stop.includes('<form method="post"><button type="submit" class="bg-btn bg-btn--primary">Stop these emails</button></form>'));
    for (const rel of ['email/stop/index.html', 'email/stopped/index.html']) {
      const html = await read(ws, rel);
      for (const want of ['You keep your place on the list.', 'You&#39;ll still get one email when we launch, with your invite.']) assert.ok(html.includes(want), `${rel}: ${want}`);
    }
    assert.doesNotMatch(await read(ws, 'email/stopped/index.html'), /<form/);
    assert.ok((await read(ws, 'email/bad-link/index.html')).includes('support@betgaffer.com'));
  });

  test('every page carries the site JSON-LD first, byte-identical; any further block is valid JSON with "<" escaped', async () => {
    for (const { rel, html } of await htmlFiles(ws.out)) {
      const scripts = findAll(parse(html), (n) => n.tag === 'script' && n.attrs.type === 'application/ld+json');
      assert.ok(scripts.length >= 1, rel);
      for (const extra of scripts.slice(1)) {
        const text = extra.children[0]?.text ?? '';
        assert.doesNotThrow(() => JSON.parse(text), rel);
        assert.ok(!text.includes('<'), `${rel}: "<" is escaped in JSON-LD`);
      }
      // script is a RAW element (html-scan.js): its text sits as a raw, undecoded child, not
      // reachable through textOf (which hides script/style content -- it answers "visible text").
      assert.equal(scripts[0].children[0]?.text, JSON_LD_CONTENT, rel);
    }
  });

  test('sitemap.xml indexes core and results; every indexable page is in exactly one, sorted; robots.txt points at the index', async () => {
    const xml = await read(ws, 'sitemap.xml');
    assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<sitemapindex xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n/);
    const { index, child } = await sitemaps(ws.out);
    assert.deepEqual(Object.keys(index), ['sitemap-core.xml', 'sitemap-results.xml'], 'no streaks and no blog here');
    // today's day page names / as canonical, so it is not listed
    assert.deepEqual(Object.keys(child['sitemap-results.xml']), ['/day/2026-10-08/']);
    assert.deepEqual(Object.keys(child['sitemap-core.xml']), ['/', '/features/', '/methodology/', '/our-record/', '/our-record/graded-picks.csv', '/privacy/', '/refunds/', '/terms/', '/waitlist/']);
    const selfCanonical = (await htmlFiles(ws.out)).map(({ rel, html }) => [`/${rel.replace(/index\.html$/, '')}`, html])
      .filter(([p, html]) => html.includes(`<link rel="canonical" href="https://betgaffer.com${p}">`)).map(([p]) => p);
    assert.deepEqual(Object.values(child).flatMap((c) => Object.keys(c)).sort(), [...selfCanonical, '/our-record/graded-picks.csv'].sort());
  });

  test('lastmod: the data\'s or the page\'s own date, none where there is none; a child\'s is its newest', async () => {
    const { index, child } = await sitemaps(ws.out);
    const latest = [D07.grades_as_of, D08.grades_as_of].sort().at(-1);
    assert.deepEqual(child['sitemap-results.xml'], { '/day/2026-10-08/': D08.grades_as_of });
    assert.deepEqual(child['sitemap-core.xml'], {
      '/': INDEX.generated_at, '/features/': null, '/methodology/': [method.CHECKED, latest].sort().at(-1),
      '/our-record/': latest, '/our-record/graded-picks.csv': latest,
      '/privacy/': privacy.LAST_UPDATED, '/refunds/': refunds.LAST_UPDATED, '/terms/': terms.LAST_UPDATED, '/waitlist/': null,
    });
    for (const [name, lm] of Object.entries(index)) assert.equal(lm, Object.values(child[name]).filter(Boolean).sort().at(-1), name);
  });

  test('a published day joins sitemap-results on the next build, newest first, with its grading time', async () => {
    const w = await workspace();
    try {
      await copyArtifact(w.root);
      await run(w);
      await addArchive(w.root);
      await run(w);
      const results = (await sitemaps(w.out)).child['sitemap-results.xml'];
      assert.deepEqual(Object.keys(results), ['/day/2026-10-08/', '/day/2026-10-06/', '/day/2026-10-05/']);
      assert.equal(results['/day/2026-10-05/'], '2026-10-06T03:00:00Z', 'a compacted day');
    } finally { await w.cleanup(); }
  });

  test('every internal link leads to a page this build makes', async () => {
    assert.deepEqual(await deadLinks(ws.out), []);
  });

  test('robots.txt names the one index; training crawlers are blocked', async () => {
    const robots = await read(ws, 'robots.txt');
    assert.match(robots, /^User-agent: \*\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nAllow: \/\n/);
    assert.match(robots, /\nSitemap: https:\/\/betgaffer\.com\/sitemap\.xml\n$/);
    // Training-only crawlers sit in the one Disallow group; answer engines and Google-Extended (Gemini
    // grounding, operator 2026-11-10) must never land in it.
    const blocked = robots.split('\n\n')[1];
    for (const bot of ['GPTBot', 'ClaudeBot', 'CCBot', 'Bytespider']) assert.match(blocked, new RegExp(`^User-agent: ${bot}$`, 'm'), bot);
    for (const bot of ['Google-Extended', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Claude-SearchBot', 'Googlebot', 'Bingbot']) {
      assert.doesNotMatch(robots, new RegExp(`User-agent: ${bot}\\b`), bot);
    }
    assert.match(blocked, /\nDisallow: \/$/);
  });

  test('llms.txt names the indexable pages and carries no figure', async () => {
    const llms = await read(ws, 'llms.txt');
    assert.match(llms, /^# BetGaffer\n\n> .*not a bookmaker/);
    assert.match(llms, /\(https:\/\/betgaffer\.com\/our-record\/\)/);
    assert.doesNotMatch(llms, /\d/, 'a figure would travel without its period');
    assert.deepEqual(findBanned(llms), []);
  });

  test('each page family carries its own og:image, true to the real file\'s pixel size, mirrored in twitter:image', async () => {
    const meta = (html, k, v) => find(parse(html), (n) => n.tag === 'meta' && n.attrs[k] === v)?.attrs.content;
    const cases = [
      ['index.html', OG_HOME], ['day/2026-10-07/index.html', OG_DAY], ['our-record/index.html', OG_RECORD],
      ['features/index.html', OG_FEATURES], ['privacy/index.html', OG_DEFAULT], ['terms/index.html', OG_DEFAULT],
      ['refunds/index.html', OG_DEFAULT],
    ];
    for (const [rel, img] of cases) {
      const html = await read(ws, rel);
      const { width, height } = OG_DIMENSIONS[img];
      assert.equal(meta(html, 'property', 'og:image'), `https://betgaffer.com${img}`, rel);
      assert.equal(meta(html, 'property', 'og:image:width'), String(width), rel);
      assert.equal(meta(html, 'property', 'og:image:height'), String(height), rel);
      assert.ok(meta(html, 'property', 'og:image:alt'), rel);
      assert.equal(meta(html, 'name', 'twitter:card'), 'summary_large_image', rel);
      assert.equal(meta(html, 'name', 'twitter:image'), `https://betgaffer.com${img}`, rel);
      assert.ok(existsSync(join(REPO_ROOT, 'site', img)), `${img} ships`);
    }
  });

  test('/day/<today>/ names / as its canonical URL (same card); other days name themselves', async () => {
    const canon = (html) => find(parse(html), (n) => n.tag === 'link' && n.attrs.rel === 'canonical')?.attrs.href;
    const ogUrl = (html) => find(parse(html), (n) => n.tag === 'meta' && n.attrs.property === 'og:url')?.attrs.content;
    const today = await read(ws, 'day/2026-10-07/index.html');
    assert.equal(canon(today), 'https://betgaffer.com/');
    assert.equal(ogUrl(today), 'https://betgaffer.com/');
    assert.equal(canon(await read(ws, 'day/2026-10-08/index.html')), 'https://betgaffer.com/day/2026-10-08/');
    assert.equal(canon(await read(ws, 'index.html')), 'https://betgaffer.com/');
  });

  test('the output carries the build marker, and no lock is left behind', async () => {
    assert.match(await read(ws, '.betgaffer-build'), /site\/build\.mjs/);
    assert.equal(await exists(`${ws.out}.lock`), false);
  });

  test('rebuilding swaps the whole directory: a stray file in the old dist is gone, no .tmp/.old remains', async () => {
    await writeFile(join(ws.out, 'stray.txt'), 'old');
    await run(ws);
    assert.equal(await exists(join(ws.out, 'stray.txt')), false);
    assert.equal(await exists(`${ws.out}.tmp`), false);
    assert.equal(await exists(`${ws.out}.old`), false);
  });
});

// ------------------------------------------------------------------ atomicity and refusals

describe('a refused build leaves dist exactly as it was', () => {
  let ws;
  let before0;
  before(async () => {
    ws = await workspace();
    await copyArtifact(ws.root);
    await run(ws);
    before0 = await snapshot(ws.out);
  });
  after(() => ws.cleanup());

  const untouched = async () => {
    assert.deepEqual(await snapshot(ws.out), before0, 'dist unchanged');
    assert.equal(await exists(`${ws.out}.tmp`), false, 'no dist.tmp left behind');
    assert.equal(await exists(`${ws.out}.old`), false, 'no dist.old left behind');
  };
  const withRoot = async (mutate, fn) => {
    const w = await workspace();
    try {
      await copyArtifact(w.root);
      await mutate(w.root);
      await fn(w.root);
    } finally {
      await w.cleanup();
    }
  };

  test('a tampered day file (pick changed, hash not) -> throws picks_hash mismatch', async () => {
    await withRoot(async (root) => {
      const p = join(root, 'days/2026-10-08.json');
      const d = await readJson(p);
      const f = d.fixtures.find((x) => x.pick);
      f.pick.label = `${f.pick.label} (edited)`;
      await writeJson(p, d);
    }, async (root) => {
      await assert.rejects(build({ root, out: ws.out, config: testConfig(), now: NOW, warn: quiet }), /picks_hash mismatch 2026-10-08/);
    });
    await untouched();
  });

  test('a listed day with no file -> throws', async () => {
    await withRoot((root) => rm(join(root, 'days/2026-10-07.json')), async (root) => {
      await assert.rejects(build({ root, out: ws.out, config: testConfig(), now: NOW, warn: quiet }), /listed in index\.json but the file is missing/);
    });
    await untouched();
  });

  test('schema 2 -> throws unsupported schema', async () => {
    await withRoot(async (root) => {
      const i = await readJson(join(root, 'index.json'));
      i.schema = 2;
      await writeJson(join(root, 'index.json'), i);
    }, async (root) => {
      await assert.rejects(build({ root, out: ws.out, config: testConfig(), now: NOW, warn: quiet }), /unsupported schema/);
    });
    await untouched();
  });

  test('a day whose accuracy disagrees with its rows (accuracy is outside picks_hash) -> throws', async () => {
    await withRoot(async (root) => {
      const acc = { won: 1, lost: 0, pushes: 0, graded: 1, pct: 100 };
      const p = join(root, 'days/2026-10-07.json');
      const d = await readJson(p);
      d.accuracy = acc;
      await writeJson(p, d);
      const i = await readJson(join(root, 'index.json'));
      i.days.find((x) => x.day === '2026-10-07').accuracy = acc;
      await writeJson(join(root, 'index.json'), i);
    }, async (root) => {
      await assert.rejects(build({ root, out: ws.out, config: testConfig(), now: NOW, warn: quiet }), /does not match its rows/);
    });
    await untouched();
  });

  test('a missing operator field -> throws naming every missing field', async () => {
    const cfg = testConfig();
    cfg.operator = { ...cfg.operator, legal_name: null, address: '  ' };
    await assert.rejects(build({ root: ws.root, out: ws.out, config: cfg, now: NOW, warn: quiet }),
      (e) => /legal_name/.test(e.message) && /address/.test(e.message) && !/contact_email/.test(e.message));
    await untouched();
  });

  test('the real site/config.js with its operator identity blanked -> throws naming legal_name, address and contact_email', async () => {
    const blanked = { ...realConfig, operator: { ...realConfig.operator, legal_name: null, address: null, contact_email: null } };
    await assert.rejects(build({ root: ws.root, out: ws.out, config: blanked, now: NOW, warn: quiet }),
      (e) => ['legal_name', 'address', 'contact_email'].every((k) => e.message.includes(k)));
    await untouched();
  });

  test('a failure after rendering into dist.tmp (before the swap) removes dist.tmp and keeps dist', async () => {
    let sawTmp = false;
    await assert.rejects(run(ws, {
      beforeSwap: async (tmp) => {
        sawTmp = existsSync(join(tmp, 'index.html'));
        throw new Error('injected failure before swap');
      },
    }), /injected failure before swap/);
    assert.ok(sawTmp, 'premise: the new site was fully written to dist.tmp');
    await untouched();
  });

  test('a missing config -> throws', async () => {
    await assert.rejects(build({ root: ws.root, out: ws.out, now: NOW, warn: quiet }), /config/);
    await untouched();
  });

  test('an out directory that is, or contains, the source -> throws before touching anything', async () => {
    await assert.rejects(build({ root: ws.root, out: ws.root, config: testConfig(), now: NOW, warn: quiet }), /out/);
    await assert.rejects(build({ root: ws.root, out: ws.dir, config: testConfig(), now: NOW, warn: quiet }), /out/);
    await assert.rejects(build({ root: ws.root, out: join(REPO_ROOT, 'site'), config: testConfig(), now: NOW, warn: quiet }), /out/);
    assert.ok(existsSync(join(ws.root, 'index.json')));
    await untouched();
  });

  test('the operator error names the config file actually in use', async () => {
    const cfg = testConfig();
    cfg.operator = { ...cfg.operator, contact_email: null };
    await assert.rejects(build({ root: ws.root, out: ws.out, config: cfg, configPath: 'ops/live-config.js', now: NOW, warn: quiet }),
      (e) => e.message.startsWith('ops/live-config.js:') && !e.message.includes('site/config.js') && /contact_email/.test(e.message));
    await untouched();
  });

  test('a crashed earlier swap (dist gone, dist.old holding the last good site) is recovered, not deleted', async () => {
    const w = await workspace();
    try {
      await copyArtifact(w.root);
      await build({ root: w.root, out: w.out, config: testConfig(), now: NOW, warn: quiet });
      const good = await snapshot(w.out);
      await rename(w.out, `${w.out}.old`);
      // The next build fails on bad input: the last good site must be back in place.
      const i = await readJson(join(w.root, 'index.json'));
      i.schema = 2;
      await writeJson(join(w.root, 'index.json'), i);
      await assert.rejects(build({ root: w.root, out: w.out, config: testConfig(), now: NOW, warn: quiet }), /unsupported schema/);
      assert.deepEqual(await snapshot(w.out), good);
      assert.equal(await exists(`${w.out}.old`), false);
    } finally {
      await w.cleanup();
    }
  });
});

// ------------------------------------------------------------------ the build only replaces its own output

describe('the build only replaces or deletes its own output', () => {
  const MARKER = '.betgaffer-build';

  /** A workspace with the artifact; `setup(ws)` plants something at or beside the out path. */
  async function refused(setup, re) {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      await setup(ws);
      const before1 = await snapshot(ws.dir);
      await assert.rejects(run(ws), re);
      assert.deepEqual(await snapshot(ws.dir), before1, 'nothing anywhere in the workspace was touched');
    } finally {
      await ws.cleanup();
    }
  }

  test('an --out that is a file (say README.md) is refused and left byte-identical', async () => {
    await refused(async (ws) => {
      ws.out = join(ws.dir, 'README.md');
      await writeFile(ws.out, '# BetGaffer\n\nThe public receipts.\n');
    }, /README\.md.*not a directory/);
  });

  test('a non-empty folder that is not a build output is refused', async () => {
    await refused(async (ws) => {
      ws.out = join(ws.dir, 'notes');
      await mkdir(ws.out);
      await writeFile(join(ws.out, 'ideas.txt'), 'keep me');
    }, /not a build output/);
  });

  test('a home-like folder is refused (nested files, no marker)', async () => {
    await refused(async (ws) => {
      ws.out = join(ws.dir, 'home');
      await mkdir(join(ws.out, 'Documents'), { recursive: true });
      await mkdir(join(ws.out, 'Desktop'));
      await writeFile(join(ws.out, 'Documents', 'cv.docx'), 'cv');
    }, /not a build output/);
  });

  test('a foreign <out>.old is never restored into <out> or deleted', async () => {
    await refused(async (ws) => {
      await mkdir(`${ws.out}.old`);
      await writeFile(join(`${ws.out}.old`, 'precious.txt'), 'keep me');
    }, /dist\.old.*not a build output/);
  });

  test('a file at <out>.tmp, or a foreign folder there, is refused', async () => {
    await refused((ws) => writeFile(`${ws.out}.tmp`, 'not ours'), /dist\.tmp.*not a directory/);
    await refused(async (ws) => {
      await mkdir(`${ws.out}.tmp`);
      await writeFile(join(`${ws.out}.tmp`, 'x.txt'), 'not ours');
    }, /dist\.tmp.*not a build output/);
  });

  test('premise: the same paths are accepted once they are empty or carry the marker', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      await mkdir(ws.out);
      await run(ws); // empty folder: accepted
      await writeFile(join(ws.out, 'extra.txt'), 'x');
      await run(ws); // our own output (marker present): replaced
      assert.equal(await exists(join(ws.out, 'extra.txt')), false);
      assert.ok(await exists(join(ws.out, MARKER)));
      await rm(join(ws.out, MARKER));
      await assert.rejects(run(ws), /not a build output/, 'removing the marker makes it foreign');
    } finally {
      await ws.cleanup();
    }
  });

  test('a lock held by a live build is refused; a stale lock (dead pid) is taken over and released', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      await writeFile(`${ws.out}.lock`, `${process.pid}\n`);
      await assert.rejects(run(ws), /another build \(pid \d+\) is writing/);
      assert.equal(await exists(ws.out), false);
      assert.equal(await readFile(`${ws.out}.lock`, 'utf8'), `${process.pid}\n`, 'a live lock is left alone');
      await writeFile(`${ws.out}.lock`, '2147483646\n'); // no such process
      await run(ws);
      assert.ok(await exists(join(ws.out, 'index.html')));
      assert.equal(await exists(`${ws.out}.lock`), false);
    } finally {
      await ws.cleanup();
    }
  });

  test('two builds started together: one builds, the other is refused, and the output is whole', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      const results = await Promise.allSettled([run(ws), run(ws)]);
      // Both start in the same tick, so both reach the lock before either finishes: exactly one wins.
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one build ran');
      const refusedOne = results.find((r) => r.status === 'rejected');
      assert.match(refusedOne.reason.message, /another build/);
      assert.ok(await exists(join(ws.out, 'index.html')));
      assert.equal(await exists(`${ws.out}.tmp`), false);
      assert.equal(await exists(`${ws.out}.lock`), false);
    } finally {
      await ws.cleanup();
    }
  });

  test('a failed build releases its lock', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      await assert.rejects(run(ws, { config: { ...testConfig(), operator: {} } }), /legal_name/);
      assert.equal(await exists(`${ws.out}.lock`), false);
    } finally {
      await ws.cleanup();
    }
  });
});

// ------------------------------------------------------------------ archive stubs

describe('archive: every listed day gets a page; older days are stubs', () => {
  let ws;
  before(async () => {
    ws = await workspace();
    await copyArtifact(ws.root);
    await addArchive(ws.root);
    await run(ws);
  });
  after(() => ws.cleanup());

  test('a full older day is a stub: summary ring, plain receipt code, #day-root with its source, hash and neighbours, noscript note', async () => {
    const html = await read(ws, 'day/2026-10-06/index.html');
    const doc = parse(html);
    const root = find(doc, (n) => n.attrs.id === 'day-root');
    assert.ok(root);
    assert.equal(root.attrs['data-src'], '/days/2026-10-06.json');
    assert.equal(root.attrs['data-day'], '2026-10-06');
    assert.match(root.attrs['data-hash'], /^sha256:[0-9a-f]{64}$/);
    assert.equal('data-repo' in root.attrs, false, 'the stub no longer names the repository');
    assert.equal(root.attrs['data-prev'], '2026-10-05');
    assert.equal(root.attrs['data-next'], '2026-10-07');
    const ring = find(root, (n) => n.attrs['data-figure'] === 'ring');
    assert.match(textOf(ring), /2 of 3 landed/);
    const receipt = find(root, (n) => /\bday-receipt\b/.test(n.attrs.class ?? ''));
    assert.equal(textOf(receipt).replace(/\s+/g, ' ').trim(), `receipt ${root.attrs['data-hash'].slice(7, 19)}`);
    assert.equal(find(receipt, (n) => n.tag === 'a'), null, 'the receipt code is plain text');
    // The card's own note, in <main> (the <head> also carries the no-JS stylesheet's <noscript>).
    const ns = find(mainOf(html), (n) => n.tag === 'noscript');
    assert.ok(ns);
    assert.equal(textOf(ns).trim(), "Turn on JavaScript to load this day's card.");
    assert.equal(find(ns, (n) => n.tag === 'a'), null, 'the noscript note links nowhere');
    assert.ok(find(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/day.js'));
    // A stub carries no fixture rows: they come from the fetched file.
    assert.equal(findAll(doc, (n) => n.attrs.class === 'fx').length, 0);
    assert.ok(html.length < 20000, `stub is small (${html.length} bytes)`);
  });

  test('a compacted day is a summary only, saying its full card is no longer kept, with no link and no fetch', async () => {
    const doc = parse(await read(ws, 'day/2026-10-05/index.html'));
    const root = find(doc, (n) => n.attrs.id === 'day-root');
    assert.ok(root);
    assert.equal(root.attrs['data-src'], undefined, 'nothing to fetch');
    const note = find(root, (n) => /\bday-stub__note\b/.test(n.attrs.class ?? ''));
    assert.equal(textOf(note).trim(), "This day's full card is no longer kept on the site.");
    // The only link left in the stub is the ring note's Our Record link.
    assert.deepEqual(findAll(root, (n) => n.tag === 'a').map((a) => a.attrs.href), ['/our-record/']);
    assert.match(textOf(root), /receipt a{12}/);
    assert.match(textOf(root), /30 of 36 landed/);
    assert.equal(find(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/day.js'), null);
  });

  test('the pills are anchored on today: every archive page shows the same window (spec §17.1)', async () => {
    for (const d of ['2026-10-05', '2026-10-06']) {
      const doc = parse(await read(ws, `day/${d}/index.html`));
      const strip = find(doc, (n) => n.tag === 'nav' && /\bday-pills\b/.test(n.attrs.class ?? ''));
      assert.deepEqual(findAll(strip, (n) => n.tag === 'a').map((a) => a.attrs.href),
        ['/day/2026-10-05/', '/day/2026-10-06/', '/day/2026-10-07/', '/day/2026-10-08/'], d);
    }
  });

  test('only listed day files are copied, under their listed names', async () => {
    assert.deepEqual((await readdir(join(ws.out, 'days'))).sort(), ['2026-10-05.min.json', '2026-10-06.json', '2026-10-07.json', '2026-10-08.json']);
  });
});

// ------------------------------------------------------------------ the floating ring (Task B4)

describe('the floating ring: its figures on <main> and its script', () => {
  let ws;
  let readFigures;
  before(async () => {
    ws = await workspace();
    await copyArtifact(ws.root);
    await addArchive(ws.root); // listed: 10-05 (compacted), 10-06 (stub), 10-07 (home), 10-08 (tomorrow)
    await run(ws);
    ({ readFigures } = await import(pathToFileURL(join(ws.out, 'assets/js/lib/balloon-model.js')).href));
  });
  after(() => ws.cleanup());

  const ringAttrs = (m) => Object.fromEntries(Object.entries(m.attrs).filter(([k]) => /^data-(ring|yday)-/.test(k)));
  const ring = (won, lost, pushes, pct, date, p = 'ring') => ({
    [`data-${p}-won`]: String(won), [`data-${p}-lost`]: String(lost), [`data-${p}-pushes`]: String(pushes),
    [`data-${p}-graded`]: String(won + lost), ...(pct === null ? {} : { [`data-${p}-pct`]: String(pct) }), [`data-${p}-date`]: date,
  });

  test('home and the full home day: today from the day file, yesterday from the index entry for the day before', async () => {
    const want = { ...ring(0, 0, 0, null, '2026-10-07'), ...ring(2, 1, 1, 66.67, '2026-10-06', 'yday') };
    assert.deepEqual(ringAttrs(mainOf(await read(ws, 'index.html'))), want);
    assert.deepEqual(ringAttrs(mainOf(await read(ws, 'day/2026-10-07/index.html'))), want);
  });

  test('tomorrow\'s page: yesterday is today, with nothing graded (no pct attribute)', async () => {
    assert.deepEqual(ringAttrs(mainOf(await read(ws, 'day/2026-10-08/index.html'))),
      { ...ring(0, 0, 0, null, '2026-10-08'), ...ring(0, 0, 0, null, '2026-10-07', 'yday') });
  });

  test('stub pages carry the figures too: a fetching stub, and a compacted one whose day before is not listed', async () => {
    assert.deepEqual(ringAttrs(mainOf(await read(ws, 'day/2026-10-06/index.html'))),
      { ...ring(2, 1, 1, 66.67, '2026-10-06'), ...ring(30, 6, 2, 83.33, '2026-10-05', 'yday') });
    assert.deepEqual(ringAttrs(mainOf(await read(ws, 'day/2026-10-05/index.html'))), ring(30, 6, 2, 83.33, '2026-10-05'),
      'no yesterday: 2026-10-04 is not listed');
  });

  test('every page with the figures loads /assets/js/balloon.js as a module, and the browser reads them as valid', async () => {
    let withRing = 0;
    for (const { rel, html } of await htmlFiles(ws.out)) {
      const doc = parse(html);
      const main = find(doc, (n) => n.tag === 'main');
      const has = main !== null && main.attrs['data-ring-graded'] !== undefined;
      const scripts = findAll(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/balloon.js');
      assert.equal(scripts.length, has ? 1 : 0, rel);
      if (!has) continue;
      withRing++;
      assert.equal(scripts[0].attrs.type, 'module');
      const figures = readFigures((name) => main.attrs[`data-${name}`] ?? null);
      assert.notEqual(figures, null, `${rel}: the built figures pass the browser's validation`);
    }
    assert.equal(withRing, 5, 'premise: / and the four day pages (full, stub and compacted)');
  });

  test('spec §16.7: every page whose day header has (or day.js will render) a static ring loads balloon.js', async () => {
    // With scripting on, balloon.css hides `.day-head .ring` from the first paint and only balloon.js
    // shows it again (html.ring-static). A page with that ring and without balloon.js would lose it.
    let pages = 0;
    for (const { rel, html } of await htmlFiles(ws.out)) {
      const doc = parse(html);
      const heads = findAll(doc, (n) => /\bday-head\b/.test(n.attrs.class ?? ''));
      const staticRing = heads.some((h) => find(h, (n) => /\bring\b/.test(n.attrs.class ?? '')) !== null);
      const dayJs = find(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/day.js') !== null;
      if (!staticRing && !dayJs) continue;
      pages++;
      assert.ok(find(doc, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/balloon.js'), `${rel}: balloon.js`);
    }
    assert.equal(pages, 5, 'premise: / and the four day pages carry a day-header ring');
  });

  test('a gap: when the day before is not listed there is no yesterday, even though an earlier day is', async () => {
    const gap = await workspace();
    try {
      await copyArtifact(gap.root);
      await addArchive(gap.root);
      const index = await readJson(join(gap.root, 'index.json'));
      index.days = index.days.filter((d) => d.day !== '2026-10-06');
      await writeJson(join(gap.root, 'index.json'), index);
      await rm(join(gap.root, 'days', '2026-10-06.json'));
      await run(gap);
      for (const rel of ['index.html', 'day/2026-10-07/index.html']) {
        assert.deepEqual(ringAttrs(mainOf(await read(gap, rel))), ring(0, 0, 0, null, '2026-10-07'), rel);
      }
      assert.ok(await exists(join(gap.out, 'day/2026-10-05/index.html')), 'premise: an earlier day is listed');
    } finally {
      await gap.cleanup();
    }
  });

  test('no JS: the built pages never carry has-balloon or ring-static, so the day header keeps its static ring', async () => {
    // Without scripting the `(scripting: enabled)` hide never applies (spec §16.7): the ring shows as before.
    for (const rel of ['index.html', 'day/2026-10-06/index.html', 'day/2026-10-07/index.html']) {
      const doc = parse(await read(ws, rel));
      const html = find(doc, (n) => n.tag === 'html');
      assert.doesNotMatch(html.attrs.class ?? '', /has-balloon|ring-static/, rel);
      const head = find(doc, (n) => /\bday-head\b/.test(n.attrs.class ?? ''));
      assert.ok(head && find(head, (n) => n.attrs['data-figure'] === 'ring'), `${rel}: the static ring is in the day header`);
    }
  });

  test('no index.json: no figures and no ring script', async () => {
    const empty = await workspace();
    try {
      await run(empty);
      const html = await read(empty, 'index.html');
      assert.deepEqual(ringAttrs(mainOf(html)), {});
      assert.equal(find(parse(html), (n) => n.tag === 'script' && n.attrs.src === '/assets/js/balloon.js'), null);
    } finally {
      await empty.cleanup();
    }
  });
});

describe('the archive loader (built day.js) verifies the receipt before rendering', () => {
  let ws;
  let dayjs;
  let edge;
  before(async () => {
    ws = await workspace();
    await copyArtifact(ws.root);
    await addArchive(ws.root);
    await run(ws);
    dayjs = await import(pathToFileURL(join(ws.out, 'assets/js/day.js')).href);
    edge = await readJson(join(ws.out, 'days/2026-10-06.json'));
  });
  after(() => ws.cleanup());

  const respond = (body, status = 200) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => (typeof body === 'string' ? JSON.parse(body) : body) });
  const stub = (o = {}) => ({ src: '/days/2026-10-06.json', day: '2026-10-06', hash: edge.picks_hash, prev: '2026-10-05', next: '2026-10-07', ...o });

  test('the WebCrypto digest matches node:crypto', async () => {
    assert.equal(await dayjs.webSha256hex('BetGaffer ★'), nodeSha256('BetGaffer ★'));
  });

  test('a good file renders the full card with the shared renderer', async () => {
    const html = await dayjs.loadDay({ ...stub(), fetchImpl: respond(edge) });
    assert.match(html, /data-fx="900001"/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/, 'hostile strings arrive escaped');
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /href="\/day\/2026-10-05\/"/);
    // BRAND (2026-10-12): an archived day's stamp reads "Card published", as on every other card.
    assert.match(html, /<p class="day-receipt mono">Card published 5 Oct 2026, 23:15 WAT · grades as of /);
    assert.doesNotMatch(html, /Picks frozen/);
  });

  test('an archived day gets the same phase rule (spec §17.2): data-phase per status, no Pending chip before kickoff', async () => {
    const html = await dayjs.loadDay({ ...stub(), fetchImpl: respond(edge) });
    const PHASE = { live: ['1H', 'HT', '2H', 'ET', 'BT', 'P', 'LIVE', 'INT'], done: ['FT', 'AET', 'PEN', 'AWD', 'WO'], off: ['PST', 'CANC', 'ABD', 'SUSP'] };
    const want = (s) => Object.keys(PHASE).find((p) => PHASE[p].includes(s)) ?? 'pre';
    const seen = new Set();
    let quiet = 0;
    for (const f of edge.fixtures) {
      const li = new RegExp(`<li class="fx"[^>]*data-fx="${f.fx}"[^>]*>[\\s\\S]*?</li>`).exec(html)[0];
      const phase = /data-phase="([^"]*)"/.exec(/^<li[^>]*>/.exec(li)[0])?.[1] ?? null;
      if (f.withdrawn === true) { assert.equal(phase, null, `fx ${f.fx}`); continue; }
      assert.equal(phase, want(f.status), `fx ${f.fx} ${f.status}`);
      seen.add(phase);
      if (f.grade === 'pending' && (phase === 'pre' || phase === 'off')) {
        quiet++;
        assert.doesNotMatch(li, /fx__grade/, `fx ${f.fx}: no grade chip before kickoff`);
        assert.match(li, /data-figure="pick-prob"|probability not recorded/, `fx ${f.fx}: the pick still shows`);
      }
    }
    for (const p of ['pre', 'live', 'done', 'off']) assert.ok(seen.has(p), `premise: the archived day has a ${p} row`);
    assert.ok(quiet > 0, 'premise: a pending pick before kickoff');
  });

  test('the day file is fetched same-origin with cache: no-cache (a republished grade is never served stale)', async () => {
    const calls = [];
    await dayjs.loadDay({ ...stub(), fetchImpl: async (url, opts) => { calls.push([url, opts]); return respond(edge)(); } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '/days/2026-10-06.json');
    assert.equal(calls[0][1].cache, 'no-cache');
    assert.equal(calls[0][1].credentials, 'same-origin');
  });

  test('no WebCrypto (e.g. an insecure context) is a render failure, never "failed its receipt check"', async () => {
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond(edge), sha256hex: (t) => dayjs.webSha256hex(t, null) }),
      (e) => e.kind === 'render' && /WebCrypto/.test(e.message));
    await assert.rejects(dayjs.webSha256hex('x', { digest: async () => { throw new Error('denied'); } }), (e) => e.kind === 'render');
  });

  test('a tampered file fails its receipt check', async () => {
    const bad = structuredClone(edge);
    bad.fixtures.find((f) => f.pick).pick.pct = 99;
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond(bad) }), (e) => e.kind === 'receipt');
  });

  test('a file whose own hash differs from the stub\'s (index) hash fails its receipt check', async () => {
    await assert.rejects(dayjs.loadDay({ ...stub({ hash: `sha256:${'0'.repeat(64)}` }), fetchImpl: respond(edge) }), (e) => e.kind === 'receipt');
  });

  test('a fetch failure, an HTTP error and unparsable JSON are load failures', async () => {
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: async () => { throw new TypeError('offline'); } }), (e) => e.kind === 'fetch');
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond(edge, 404) }), (e) => e.kind === 'fetch');
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond('{nope') }), (e) => e.kind === 'fetch');
  });

  test('a verified file the renderer refuses (accuracy disagrees with rows) is a render failure', async () => {
    const bad = structuredClone(edge);
    bad.accuracy = { won: 3, lost: 0, pushes: 1, graded: 3, pct: 100 };
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond(bad) }), (e) => e.kind === 'render');
  });

  test('plan R3b: a built card judges the ungradable note on index.generated_at, not the day\'s grades_as_of', async () => {
    const w2 = await workspace();
    try {
      await copyArtifact(w2.root);
      const index = await readJson(join(w2.root, 'index.json'));
      const file = join(w2.root, 'days', `${index.today}.json`);
      const day = await readJson(file);
      // A pending pick, finished, kicked off 50 h before generated_at (status, ko and grade are outside the receipt).
      const f = day.fixtures.find((x) => x.pick !== null && x.grade === 'pending' && x.withdrawn === false);
      const ko = new Date(Date.parse(index.generated_at) - 50 * 3600e3).toISOString().replace('.000Z', 'Z');
      Object.assign(f, { status: 'FT', ko });
      day.grades_as_of = ko; // frozen at kickoff: by grades_as_of the pick is 0 h old
      await writeJson(file, day);
      await run(w2);
      for (const page of ['index.html', `day/${index.today}/index.html`]) {
        const html = await readFile(join(w2.out, page), 'utf8');
        const li = new RegExp(`<li class="fx"[^>]*data-fx="${f.fx}"[^>]*>[\\s\\S]*?</li>`).exec(html)[0];
        assert.match(li, /we can&#39;t get the statistics to settle this automatically/, page);
      }
    } finally {
      await w2.cleanup();
    }
  });

  test('plan R3b: an archived day renders its card states (outside the receipt); an unknown state or reason is a render failure', async () => {
    const withStates = (patch) => {
      const f = structuredClone(edge);
      for (const [fx, p] of Object.entries(patch)) Object.assign(f.fixtures.find((x) => x.fx === Number(fx)), p);
      return f;
    };
    const good = withStates({ 900025: { state: 'coming' }, 900007: { state: 'withdrawn', withdrawn_reason: 'admin_market_unavailable' } });
    const html = await dayjs.loadDay({ ...stub(), fetchImpl: respond(good) });
    const li = (fx) => new RegExp(`<li class="fx"[^>]*data-fx="${fx}"[^>]*>[\\s\\S]*?</li>`).exec(html)[0];
    assert.match(li(900025), /data-state="coming"/);
    assert.match(li(900025), /<p class="fx__msg">Pending<\/p>/);
    assert.match(li(900007), /Withdrawn — market not available/);
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond(withStates({ 900025: { state: 'soon' } })) }), (e) => e.kind === 'render');
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond(withStates({ 900007: { state: 'withdrawn', withdrawn_reason: 'oops' } })) }), (e) => e.kind === 'render');
  });

  test('a wrong-day, compacted or newer-schema file is refused', async () => {
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond({ ...edge, lagos_day: '2026-10-04' }) }), (e) => e.kind === 'render');
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond({ ...edge, compacted: true }) }), (e) => e.kind === 'render');
    await assert.rejects(dayjs.loadDay({ ...stub(), fetchImpl: respond({ ...edge, schema: 2 }) }), (e) => e.kind === 'render');
  });

  test('readStub accepts only a same-site day path and a well-formed stub', () => {
    const el = (ds) => ({ dataset: ds });
    const ok = { src: '/days/2026-10-06.json', day: '2026-10-06', hash: edge.picks_hash, prev: '2026-10-05', next: '' };
    assert.deepEqual(dayjs.readStub(el(ok)), { src: '/days/2026-10-06.json', day: '2026-10-06', hash: edge.picks_hash, prev: '2026-10-05', next: null });
    for (const src of ['https://evil.example/days/2026-10-06.json', '//evil.example/x.json', '/days/2026-10-07.json', '/days/../index.json']) {
      assert.throws(() => dayjs.readStub(el({ ...ok, src })), src);
    }
    assert.throws(() => dayjs.readStub(el({ ...ok, hash: 'sha256:xyz' })));
    // A stub built before spec §10 still carries data-repo; it is ignored, never required or read.
    assert.deepEqual(dayjs.readStub(el({ ...ok, repo: 'a/b?c' })), dayjs.readStub(el(ok)));
  });

  test('the user-facing messages are the spec\'s, and none points to a repository', () => {
    assert.equal(dayjs.MESSAGES.fetch, "We couldn't load this day's card. Please try again later.");
    assert.equal(dayjs.MESSAGES.receipt, 'This card failed its receipt check, so it is not shown.');
    assert.equal(dayjs.MESSAGES.render, "This card couldn't be displayed.");
    for (const m of Object.values(dayjs.MESSAGES)) assert.doesNotMatch(m, /reposit|history|github|raw file/i, m);
  });
});

// ------------------------------------------------------------------ staleness (built stale.js)

describe('staleNotice (built stale.js) at the Lagos-midnight boundaries', () => {
  let ws;
  let staleNotice;
  before(async () => {
    ws = await workspace();
    await copyArtifact(ws.root);
    await run(ws);
    ({ staleNotice } = await import(pathToFileURL(join(ws.out, 'assets/js/stale.js')).href));
  });
  after(() => ws.cleanup());

  const GEN = '2026-10-07T22:15:00Z';
  const base = { generatedAt: GEN, day: '2026-10-07', tomorrow: '2026-10-08', staleAfterHours: 6 };
  const at = (iso, o = {}) => staleNotice({ ...base, nowMs: Date.parse(iso), ...o });
  const kinds = (n) => n.map((x) => x.kind);

  test('23:59:59 WAT on the shown day: nothing to say', () => {
    assert.deepEqual(at('2026-10-07T22:59:59Z'), []);
  });

  test('00:00:00 WAT the next day, tomorrow published: "today\'s card is here" with its link', () => {
    const n = at('2026-10-07T23:00:00Z');
    assert.deepEqual(kinds(n), ['tomorrow']);
    assert.equal(n[0].text, `It's ${fmtDayLong('2026-10-08')} in Lagos — today's card is here:`);
    assert.equal(n[0].href, '/day/2026-10-08/');
    assert.equal(n[0].linkText, fmtDayLong('2026-10-08'));
  });

  test('00:00:00 WAT the next day, no tomorrow: the card is for an earlier day', () => {
    const n = at('2026-10-07T23:00:00Z', { tomorrow: null });
    assert.deepEqual(kinds(n), ['old']);
    assert.equal(n[0].text, `This is the card for ${fmtDayLong('2026-10-07')}. Today's card has not been published yet.`);
    assert.equal(n[0].href, undefined);
  });

  test('two days later with tomorrow published: still "not published yet" (tomorrow is not today)', () => {
    assert.deepEqual(kinds(at('2026-10-08T23:00:00Z', { generatedAt: '2026-10-08T22:00:00Z' })), ['old']);
  });

  test('a day page (no day passed) never gets the date notice', () => {
    assert.deepEqual(at('2026-10-08T23:00:00Z', { day: null, generatedAt: '2026-10-08T22:00:00Z' }), []);
  });

  test('overdue: exactly 6 h old is fine; 6 h and 1 s is overdue, a quiet refresh prompt (operator 2026-10-20: no timestamp, no "late")', () => {
    assert.deepEqual(at('2026-10-08T04:15:00Z', { day: null }), []);
    const n = at('2026-10-08T04:15:01Z', { day: null });
    assert.deepEqual(kinds(n), ['overdue']);
    assert.equal(n[0].text, 'This page may be a little behind — refresh for the latest. Predictions update every 2 hours.');
    assert.doesNotMatch(n[0].text, /\blate\b/i);
    assert.doesNotMatch(n[0].text, /\d{4}|WAT/, 'no timestamp: not useful to a visitor');
  });

  test('overdue and past midnight together give both notices, overdue first', () => {
    assert.deepEqual(kinds(at('2026-10-08T05:00:00Z')), ['overdue', 'tomorrow']);
  });

  test('a tab open TAB_OPEN_HOURS is overdue even when generatedAt is fresh; one notice, not two', () => {
    const fresh = { generatedAt: '2026-10-07T22:50:00Z', day: null }; // 10 minutes old at nowMs
    assert.deepEqual(at('2026-10-07T23:00:00Z', { ...fresh, openedAtMs: Date.parse('2026-10-07T20:00:01Z') }), []);
    const n = at('2026-10-07T23:00:00Z', { ...fresh, openedAtMs: Date.parse('2026-10-07T20:00:00Z') });
    assert.deepEqual(kinds(n), ['overdue']);
    assert.equal(n.length, 1, 'generatedAt also being fine never doubles the notice');
  });

  test('a configured window is honoured; a missing or nonsense one falls back to 6 h', () => {
    assert.deepEqual(kinds(at('2026-10-07T23:15:01Z', { day: null, staleAfterHours: 1 })), ['overdue']);
    assert.deepEqual(at('2026-10-07T23:15:01Z', { day: null, staleAfterHours: NaN }), []);
    assert.deepEqual(at('2026-10-07T23:15:01Z', { day: null, staleAfterHours: 0 }), []);
  });

  test('a generated_at in the future (clock skew) or malformed is never overdue', () => {
    assert.deepEqual(at('2026-10-07T20:00:00Z', { day: null, generatedAt: '2026-10-08T22:00:00Z' }), []);
    assert.deepEqual(at('2026-10-09T20:00:00Z', { day: null, generatedAt: 'yesterday' }), []);
  });
});

// ------------------------------------------------------------------ day choice, no-data and fallbacks

describe('choosing the home day', () => {
  const idx = (o) => ({ today: '2026-10-07', newest_day: '2026-10-08', days: [{ day: '2026-10-08', compacted: false }, { day: '2026-10-07', compacted: false }], ...o });

  test('today listed: home is today, tomorrow is the next calendar day when listed', () => {
    assert.deepEqual(chooseDays(idx()), { today: '2026-10-07', home: '2026-10-07', tomorrow: '2026-10-08', missingToday: false });
  });
  test('today not listed: the newest non-compacted day before it, flagged', () => {
    const c = chooseDays(idx({ today: '2026-10-09' }));
    assert.equal(c.home, '2026-10-08');
    assert.equal(c.missingToday, true);
    assert.equal(c.tomorrow, null);
  });
  test('compacted days are never the home day', () => {
    const c = chooseDays(idx({ today: '2026-10-09', days: [{ day: '2026-10-08', compacted: true }, { day: '2026-10-07', compacted: false }] }));
    assert.equal(c.home, '2026-10-07');
  });
  test('a newest day two days ahead is not "tomorrow"', () => {
    assert.equal(chooseDays(idx({ today: '2026-10-06', days: [{ day: '2026-10-08', compacted: false }] })).tomorrow, null);
  });
  test('no listed day at or before today: no home day', () => {
    assert.deepEqual(chooseDays(idx({ days: [{ day: '2026-10-08', compacted: false }] })), { today: '2026-10-07', home: null, tomorrow: '2026-10-08', missingToday: true });
  });
  test('no index: nothing', () => {
    assert.deepEqual(chooseDays(null), { today: null, home: null, tomorrow: null, missingToday: false });
  });
});

describe('no-data mode and fallback homes', () => {
  test('no index.json (before the first publish): the site still builds, with explicit empty states', async () => {
    const ws = await workspace();
    try {
      const r = await run(ws);
      assert.deepEqual([...r.routes].filter((p) => p.startsWith('/day/')), []);
      const home = visibleText(await read(ws, 'index.html'));
      assert.match(home, /The first card publishes the evening before match day/);
      assert.match(visibleText(await read(ws, 'our-record/index.html')), /No record yet/);
      for (const r2 of ['privacy/index.html', 'terms/index.html', 'refunds/index.html', 'features/index.html', '404.html']) {
        assert.ok(await exists(join(ws.out, r2)), r2);
      }
      assert.equal(await exists(join(ws.out, 'index.json')), false);
      assert.equal(await exists(join(ws.out, 'days')), false);
      const m = mainOf(await read(ws, 'index.html'));
      assert.equal(m.attrs['data-generated-at'], undefined);
      assert.equal(m.attrs['data-day'], undefined);
      for (const { rel, html } of await htmlFiles(ws.out)) assert.deepEqual(cspViolations(html), [], rel);
    } finally {
      await ws.cleanup();
    }
  });

  test('today not published: home shows the latest earlier card with a notice', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      const i = await readJson(join(ws.root, 'index.json'));
      i.today = '2026-10-09';
      await writeJson(join(ws.root, 'index.json'), i);
      await run(ws);
      const html = await read(ws, 'index.html');
      const text = visibleText(html);
      assert.ok(text.includes(`No card was published for ${fmtDayLong('2026-10-09')}.`), text.slice(0, 400));
      assert.equal(mainOf(html).attrs['data-day'], '2026-10-08');
      assert.ok(text.includes(D08.fixtures[0].home));
      assert.doesNotMatch(text, /Today's published picks/, 'the shown day is not labelled today');
    } finally {
      await ws.cleanup();
    }
  });

  test('only tomorrow listed: home renders the no-card state plus the tomorrow link', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      await rm(join(ws.root, 'days/2026-10-07.json'));
      const i = await readJson(join(ws.root, 'index.json'));
      i.days = i.days.filter((d) => d.day === '2026-10-08');
      await writeJson(join(ws.root, 'index.json'), i);
      await run(ws);
      const html = await read(ws, 'index.html');
      const text = visibleText(html);
      assert.ok(text.includes(`No card has been published for ${fmtDayLong('2026-10-07')} yet.`), text.slice(0, 400));
      assert.ok(find(parse(html), (n) => n.tag === 'a' && n.attrs.href === '/day/2026-10-08/'));
      assert.equal(mainOf(html).attrs['data-day'], undefined);
      assert.equal(mainOf(html).attrs['data-tomorrow'], '2026-10-08');
    } finally {
      await ws.cleanup();
    }
  });

  test('a home day with zero fixtures says so', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      const p = join(ws.root, 'days/2026-10-07.json');
      const d = await readJson(p);
      d.fixtures = [];
      d.counts = { ...d.counts, fixtures: 0, priced: 0, recommended: 0 };
      d.pick_source = { ...d.pick_source, ledger_match_n: 0, ledger_match_matched: 0, ledger_match_served_n: 0, ledger_match_unserved: 0, ledger_match_rate: null };
      await writeJson(p, d);
      await rehash(ws.root, '2026-10-07');
      const i = await readJson(join(ws.root, 'index.json'));
      i.days.find((x) => x.day === '2026-10-07').fixtures = 0;
      await writeJson(join(ws.root, 'index.json'), i);
      await run(ws);
      assert.ok(visibleText(await read(ws, 'index.html')).includes(`No fixtures were scheduled in the competitions we cover on ${fmtDayLong('2026-10-07')}.`));
    } finally {
      await ws.cleanup();
    }
  });
});

// ------------------------------------------------------------------ CLI helpers (never spawned)

describe('CLI', () => {
  test('parseCli reads --root, --out and --config (both spellings) and rejects unknown flags', () => {
    assert.deepEqual(parseCli(['--root', 'r', '--out=o', '--config', 'c.js']), { root: 'r', out: 'o', config: 'c.js' });
    assert.deepEqual(parseCli([]), { root: undefined, out: undefined, config: undefined });
    assert.throws(() => parseCli(['--nope']));
    assert.throws(() => parseCli(['stray']));
  });

  test('loadConfig loads a module\'s default export and refuses one without it', async () => {
    const ws = await workspace();
    try {
      const good = join(ws.dir, 'cfg.js');
      await writeFile(good, `export default ${JSON.stringify(testConfig())};\n`);
      assert.equal((await loadConfig(good)).operator.legal_name, 'Example Media Ltd');
      const bad = join(ws.dir, 'nodefault.js');
      await writeFile(bad, 'export const x = 1;\n');
      await assert.rejects(loadConfig(bad), /default export/);
      await assert.rejects(loadConfig(join(ws.dir, 'missing.js')), /config/);
    } finally {
      await ws.cleanup();
    }
  });
});

// ------------------------------------------------------------------ Plan E1: no "late" a visitor can see

describe('no "late" wording in anything the build ships (Plan E1, operator order 2026-10-09)', () => {
  // Two builds between them render every card shape: the fixture artifact plus its archive (a rule-1
  // home day with late rows, the edge day as an archive stub) and a rule-2 home day. Every shipped
  // text file is scanned (HTML, CSS, JS, _headers, licences...) except the copied publisher data
  // (index.json, days/*.json), which the publisher and the one-off strip clean (Plan E2/E3).
  // Binary files (fonts and images) are NOT scanned.
  const BANNED = [/\blate\b/i, /too late/i, /first listed/i, /first seen/i, /10 minutes/i];
  const BINARY = /\.(woff2|png|jpe?g|gif|webp|ico)$/i;
  const DATA = (rel) => rel === 'index.json' || rel.startsWith('days/');
  const wss = [];
  before(async () => {
    const a = await workspace();
    await copyArtifact(a.root);
    await addArchive(a.root);
    await run(a);
    const b = await workspace();
    await copyArtifact(b.root);
    const r2 = await readJson(join(REPO_ROOT, 'tests/fixtures/rule2-day.json'));
    await writeJson(join(b.root, 'days/2026-10-08.json'), r2);
    const i = await readJson(join(b.root, 'index.json'));
    i.today = '2026-10-08';
    Object.assign(i.days.find((d) => d.day === '2026-10-08'), { picks_hash: r2.picks_hash, fixtures: r2.fixtures.length, accuracy: r2.accuracy });
    await writeJson(join(b.root, 'index.json'), i);
    await run(b);
    wss.push(a, b);
  });
  after(() => Promise.all(wss.map((w) => w.cleanup())));

  test('premise: the builds render a rule-1 day with late rows and a rule-2 day', async () => {
    const [a, b] = wss;
    const d07 = await readJson(join(a.out, 'days/2026-10-07.json'));
    assert.ok(d07.fixtures.some((f) => f.late === true && f.pick === null), 'premise: a late, pick-less row is published data');
    assert.match(await read(a, 'day/2026-10-07/index.html'), /data-state="nopick"/);
    assert.match(visibleText(await read(b, 'index.html')), /the platform's card pick/);
  });

  // Legal 11-10 withdrew D15's "every pick is made before kickoff" (unproven for ~19% of graded rows).
  // This site may LIST a pick after kickoff (recorded with its listing time, counted with its real
  // grade), and no page says a pick was made / frozen / published / listed / committed before kickoff,
  // nor that a row shows its listing time, until Legal clears the T-30 line.
  test('Legal 11-10: no built page claims a pick came before kickoff', async () => {
    const hits = [];
    let pages = 0;
    for (const w of wss) {
      for (const { rel, html } of await htmlFiles(w.out)) {
        pages++;
        const t = visibleText(html);
        for (const re of [/frozen before/gi, /committed before/gi, /before its matches kick off/gi, /shows? its listing time/gi, /picks frozen/gi, /before (its |their )?kick-?off/gi]) {
          for (const x of t.matchAll(re)) {
            hits.push(`${rel}: ${JSON.stringify(t.slice(Math.max(0, x.index - 50), x.index + 40))}`);
          }
        }
        // The receipt sentence before it depends on the receipt run at build time (receiptFooter, tests/blog.test.js).
        const footText = html.slice(html.indexOf("<footer"), html.indexOf("</footer>")).replace(/<[^>]*>/g, " ");
        assert.ok(!/after kick-?off|listing time|data file/i.test(footText), `${rel}: the footer says nothing about picks listed after kickoff (R-263)`);
        assert.ok(t.includes('For adults aged 18 and over. Betting carries risk. Only bet what you can afford to lose, and play responsibly.'), `${rel}: the 18+ and responsible-play line (Legal 12 Nov)`);
      }
    }
    assert.ok(pages >= 28, `premise: every page of both builds was read (${pages})`);
    assert.deepEqual(hits, []);
  });

  test('no whole-word "late", "too late", "first listed", "first seen" or "10 minutes" in any shipped file', async () => {
    const hits = [];
    let scanned = 0;
    for (const w of wss) {
      for (const rel of Object.keys(await snapshot(w.out)).sort()) {
        if (DATA(rel) || BINARY.test(rel)) continue;
        const src = await readFile(join(w.out, rel), 'utf8');
        scanned++;
        for (const re of BANNED) {
          const m = new RegExp(re.source, 'gi');
          for (const x of src.matchAll(m)) hits.push(`${rel}: ${JSON.stringify(src.slice(Math.max(0, x.index - 40), x.index + 40))}`);
        }
      }
    }
    assert.ok(scanned >= 40, `premise: the whole site was scanned (${scanned} files)`);
    assert.deepEqual(hits, []);
  });
});
