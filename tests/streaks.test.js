// The /streaks pages: streaks/v2 -> hub, club, 11 curated markets with their splits, finished days, sitemap, llms.txt, _redirects, CSP;
// the browser module (streaks.js) driven on a fake DOM built from the real pages; and the proof that no other page changed.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { build, HEADERS, JSON_LD_CSP_HASH } from '../site/build.mjs';
import { GATED_LD, hookLine } from '../site/lib/streaks.js';
import { checkRow, cardHtml, moveChip, NO_CHANCE } from '../site/lib/streak-card.js';
import { PAGE_VARIANTS, VARIANTS, pathHash } from '../site/lib/founding.js';
import { claimViolations, cspViolations, find, findAll, parse, textOf } from './html-scan.js';
import { fakeDocument, fire, serialize } from './fake-dom.js';
import { REPO_ROOT, testConfig, workspace, copyArtifact, readJson, writeJson, snapshot, htmlFiles, encryptGated, sitemaps, deadLinks } from './site-fixtures.js';

const FIX = join(REPO_ROOT, 'tests/fixtures/streaks-v2');
const PLAIN = await readJson(join(FIX, 'gated.plain.json'));
const MAIN = await readJson(join(REPO_ROOT, 'tests/fixtures/main-non-streaks.json'));
const KEY = webcrypto.getRandomValues(new Uint8Array(32)); // per run, never committed
const NOW = Date.parse('2026-10-07T22:30:00Z'); // the artifact fixture's clock; the streak pages carry the feed's own day
const quiet = () => {};
const run = (ws) => build({ root: ws.root, out: ws.out, config: testConfig(), now: NOW, warn: quiet });
const read = (ws, rel) => readFile(join(ws.out, rel), 'utf8');

/** A workspace with the fixture artifact and streaks/v2 (an encrypted gated.json over the fixture's plain one); `mutate(dir)` edits the v2 files first. */
async function site(mutate = async () => {}, { gated = true } = {}) {
  const ws = await workspace();
  await copyArtifact(ws.root);
  const dir = join(ws.root, 'streaks/v2');
  await cp(FIX, dir, { recursive: true });
  await rm(join(dir, 'gated.plain.json'));
  if (gated) await writeJson(join(dir, 'gated.json'), await encryptGated(KEY, PLAIN));
  await mutate(dir);
  return { ws, result: await run(ws) };
}
const edit = async (file, fn) => { const o = await readJson(file); await fn(o); await writeJson(file, o); };

const MARKETS = ['team-over-1-5-goals', 'over-2-5-goals', 'both-teams-to-score', 'team-win', 'team-or-draw', 'team-over-0-5-goals', 'team-scores-1st-half', 'team-scores-2nd-half', 'over-0-5-goals-ht', 'team-clean-sheet', 'over-8-5-corners'];
const SERIES = ['last-10', 'last-5', 'last-10-home', 'last-10-away', 'last-5-home', 'last-5-away'];
const SPLITS = ['last-5', 'last-10-home', 'last-10-away', 'last-5-home', 'last-5-away'];
const PAST = ['over-2-5-goals/2026-12-20', 'over-2-5-goals/2026-12-19', 'team-win/2026-12-20'];
const ROUTES = ['/streaks/', '/streaks/10-10-club/', ...MARKETS.flatMap((m) => [`/streaks/${m}/`, ...SPLITS.map((s) => `/streaks/${m}/${s}/`)]), ...PAST.map((p) => `/streaks/${p}/`)].sort();
const ldTexts = (html) => [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => m[1]);
const cards = (html) => findAll(parse(html), (n) => n.tag === 'li' && n.attrs.class === 'bg-fx');
const cls = (n, c) => (n.attrs.class ?? '').split(' ').includes(c);
const text = (html) => textOf(find(parse(html), (n) => n.tag === 'main'));
const frameOf = (html) => find(parse(html), (n) => n.attrs['data-lock'] !== undefined);

describe('hookLine: the words under the lock heading (operator 12-21, Legal-cleared)', () => {
  const T = { by_hits: [[10, 2], [9, 3], [8, 2]] };
  for (const [name, locked, n, scope, want] of [
    ['team, perfect top', T, 10, 'team', '2 teams on 10 of 10, 5 teams on 9+ of 10.'],
    ['match, perfect top', T, 10, 'match', "2 teams' matches on 10 of 10, 5 teams' matches on 9+ of 10."],
    ['team, top below perfect', { by_hits: [[9, 3], [8, 2]] }, 10, 'team', '3 teams on 9+ of 10.'],
    ['match, top below perfect', { by_hits: [[9, 3], [8, 2]] }, 10, 'match', "3 teams' matches on 9+ of 10."],
    ['team, singular first part', { by_hits: [[10, 1], [9, 1]] }, 10, 'team', '1 team on 10 of 10, 2 teams on 9+ of 10.'],
    ['match, singular first part', { by_hits: [[10, 1], [9, 1]] }, 10, 'match', "1 team's matches on 10 of 10, 2 teams' matches on 9+ of 10."],
    ['team, singular, top below perfect', { by_hits: [[9, 1]] }, 10, 'team', '1 team on 9+ of 10.'],
    ['match, singular, top below perfect', { by_hits: [[9, 1]] }, 10, 'match', "1 team's matches on 9+ of 10."],
    ['perfect group alone: nothing near it', { by_hits: [[10, 3], [7, 2]] }, 10, 'team', '3 teams on 10 of 10.'],
    ['a five-match window', { by_hits: [[5, 1], [4, 2]] }, 5, 'team', '1 team on 5 of 5, 3 teams on 4+ of 5.'],
    ['the n-1 bucket joins the near count with the perfect one', { by_hits: [[10, 1], [9, 2], [8, 4]] }, 10, 'team', '1 team on 10 of 10, 3 teams on 9+ of 10.'],
  ]) test(name, () => assert.equal(hookLine(locked, n, scope), want));
});

describe('build of the fixture feed', () => {
  let ws;
  let result;
  before(async () => { ({ ws, result } = await site()); });
  after(() => ws.cleanup());
  const pageOf = (path) => read(ws, `${path.slice(1)}index.html`);

  test('the routes: the hub, the club, 11 markets with 5 splits each, and the finished days; nothing else', () => {
    assert.deepEqual(result.routes.filter((p) => p.startsWith('/streaks')).sort(), ROUTES);
  });

  test('robots: the hub and a market with teams are indexed with a canonical; the club, splits, finished days are noindex (an empty market stays indexed)', async () => {
    for (const p of ROUTES) {
      const html = await pageOf(p);
      const indexed = p === '/streaks/' || MARKETS.some((m) => p === `/streaks/${m}/`);
      assert.equal(/<meta name="robots" content="noindex">/.test(html), !indexed, p);
      assert.equal(html.includes(`<link rel="canonical" href="https://betgaffer.com${p}">`), indexed, p);
    }
  });

  test('sitemap-streaks lists the hub and all 11 markets (lastmod = generated_at); llms.txt names the same; no split, day, club or retired slug', async () => {
    const { index, child } = await sitemaps(ws.out);
    const at = '2026-12-21T09:05:00Z';
    assert.equal(index['sitemap-streaks.xml'], at);
    assert.deepEqual(child['sitemap-streaks.xml'], Object.fromEntries(['/streaks/', ...MARKETS.map((m) => `/streaks/${m}/`)].sort().map((p) => [p, at])));
    const sm = Object.values(child).flatMap((c) => Object.keys(c)).join('\n');
    const llms = await read(ws, 'llms.txt');
    assert.deepEqual([...llms.matchAll(/\]\(https:\/\/betgaffer\.com(\/streaks\/[^)]*)\)/g)].map((m) => m[1]), ['/streaks/', ...MARKETS.map((m) => `/streaks/${m}/`)]);
    assert.doesNotMatch(sm + llms, /streaks\/over-1-5-goals|10-10-club|last-5|streaks\/[a-z0-9-]+\/2026/);
  });

  test('no link leads to a missing page: the day row links only the days this build makes', async () => {
    assert.deepEqual(await deadLinks(ws.out), []);
    const row = find(parse(await pageOf('/streaks/over-2-5-goals/')), (n) => n.attrs['data-datepicker'] !== undefined);
    const tomorrow = find(row, (n) => n.attrs['data-date'] === '2026-12-22');
    assert.deepEqual([tomorrow.attrs.href, tomorrow.attrs['aria-disabled']], [undefined, 'true']);
  });

  test('_redirects: every retired slug (both slash forms), the old club day pages, and each history day', async () => {
    assert.equal(await read(ws, '_redirects'), [
      '/streaks/over-1-5-goals/ /streaks/ 301', '/streaks/over-1-5-goals /streaks/ 301', '/streaks/ht-opponent/ /streaks/ 301', '/streaks/ht-opponent /streaks/ 301',
      '/streaks/team-over-2-5-goals/ /streaks/ 301', '/streaks/team-over-2-5-goals /streaks/ 301', '/streaks/over-3-5-goals/ /streaks/ 301', '/streaks/over-3-5-goals /streaks/ 301',
      '/streaks/10-10-club/:day /streaks/10-10-club/ 301', '/streaks/10-10-club/:day/ /streaks/10-10-club/ 301',
      '/streaks/over-2-5-goals/2026-11-20/ /streaks/ 301', '/streaks/over-2-5-goals/2026-11-20 /streaks/ 301', '/streaks/team-win/2026-11-18/ /streaks/ 301', '/streaks/team-win/2026-11-18 /streaks/ 301', '',
    ].join('\n'));
    assert.ok(!ROUTES.includes('/streaks/over-1-5-goals/'), 'a retired market has no page, only the rule');
  });

  test('titles, descriptions and h1s are the app\'s, word for word', async () => {
    const meta = async (p) => { const h = await pageOf(p); return [h.match(/<title>(.*?)<\/title>/)[1], h.match(/<meta name="description" content="(.*?)">/)[1], textOf(find(parse(h), (n) => n.tag === 'h1'))]; };
    assert.deepEqual(await meta('/streaks/'), ['Football streaks today: teams on a run, by market | BetGaffer', 'Every football market with teams on a run today: how many of their last 10 graded matches they came in, and our chance for their next game.', 'Teams on a run, by market']);
    assert.deepEqual(await meta('/streaks/10-10-club/'), ['10/10 club: teams that came in every time | BetGaffer', 'Teams that came in for the same market in all of their last 10 graded matches, with our chance for their next game.', '10/10 club: teams on a perfect run']);
    assert.deepEqual(await meta('/streaks/over-2-5-goals/'), ['Over 2.5 Goals streaks today: teams on a run | BetGaffer', 'Teams on a run for Over 2.5 Goals: how many of their last 10 graded matches they came in, and our chance for their next game.', 'Over 2.5 Goals: teams whose matches are on a run']);
    assert.deepEqual(await meta('/streaks/over-2-5-goals/last-5-home/'), ['Over 2.5 Goals streaks today, last 5 home matches: teams on a run | BetGaffer', 'Teams on a run for Over 2.5 Goals: how many of their last 10 graded matches they came in, and our chance for their next game.', 'Over 2.5 Goals: teams whose matches are on a run']);
    assert.deepEqual(await meta('/streaks/over-2-5-goals/2026-12-20/'), ['Over 2.5 Goals streaks, 20 December 2026: teams on a run | BetGaffer', 'Teams on a run for Over 2.5 Goals: how many of their last 10 graded matches they came in, and our chance for their next game.', 'Over 2.5 Goals: teams whose matches are on a run']);
    assert.equal((await meta('/streaks/team-win/'))[2], 'Team wins: teams on a run', 'a team-scope market keeps its heading');
    assert.match((await meta('/streaks/team-clean-sheet/'))[1], /with their record only\.$/);
  });

  test('GEO: the feed\'s sentence sits under the hero, unchanged; no sentence, no paragraph', async () => {
    assert.match(await pageOf('/streaks/'), /<p class="sk-geo">As of Monday 21 December 2026, 24 teams across 11 markets came in for the same market in at least 8 of their last 10 graded matches and play again today or tomorrow\.<\/p>/);
    assert.match(await pageOf('/streaks/over-2-5-goals/'), /<p class="sk-geo">As of Monday 21 December 2026, 10 teams came in for Over 2\.5 Goals/);
    assert.doesNotMatch(await pageOf('/streaks/team-win/'), /sk-geo/);
  });

  test('the hub: families in the app\'s order, a card per market with its count, best run and chips; the Boards pills and the jump links', async () => {
    const html = await pageOf('/streaks/');
    const fams = findAll(parse(html), (n) => n.tag === 'section' && cls(n, 'sk-fam')).map((n) => n.attrs.id);
    assert.deepEqual(fams, ['result', 'goals', 'btts', 'corners', 'other']);
    assert.equal(findAll(parse(html), (n) => cls(n, 'sk-mcard')).length, 11);
    assert.match(html, /<li class="sk-mcard"><a href="\/streaks\/team-win\/"><span class="sk-mcard__eye">Match result<\/span><b class="sk-mcard__t">Team wins<\/b>\s*<span class="sk-mcard__n"><b>10<\/b> teams on a run today · best run <b>7<\/b><\/span>\s*<span class="sk-mcard__top"><span class="sk-chip"><i aria-hidden="true">UNI<\/i>United<\/span>/);
    assert.match(html, /<b>0<\/b> teams on a run today/);
    assert.match(html, /<b>1<\/b> team on a run today/);
    assert.match(html, /<div class="bg-status" role="group" aria-label="Boards"><a class="bg-tool" href="\/streaks\/" aria-pressed="true">All markets<\/a><a class="bg-tool" href="\/streaks\/10-10-club\/" aria-pressed="false">10\/10 club<\/a><\/div>/);
    assert.match(html, /<nav class="sk-jump" aria-label="Market families"><a class="bg-tool" href="#result">Match result<\/a><a class="bg-tool" href="#goals">Goals<\/a>/);
    assert.match(html, /<span>2 markets<\/span>/);
  });

  test('a card is the app\'s card minus the fixture link, the actions and the "All predictions" link: every streak page, every card', async () => {
    let n = 0;
    for (const p of ROUTES) {
      const html = await pageOf(p);
      assert.doesNotMatch(html, /bg-fx__link|bg-fx__actions|bg-fx__more|bg-action|\/fixtures\/|All predictions|Match stats|#i-pred|#i-stats/, p);
      for (const li of cards(html)) {
        n += 1;
        assert.ok(find(li, (x) => cls(x, 'bg-fx__pick')) && find(li, (x) => cls(x, 'bg-fx__ph')) && find(li, (x) => cls(x, 'bg-comp')), `${p}: the card keeps its parts`);
        assert.equal(findAll(li, (x) => x.tag === 'a').length, 0, `${p}: nothing on a card is a link`);
      }
    }
    assert.ok(n > 30, `premise: ${n} cards were checked`);
  });

  test('the market page: the free rows are the bottom of the ranking, a card shows crest or placeholder, league badge or logo, flag, Lagos time, the dots and the chance', async () => {
    const html = await pageOf('/streaks/over-2-5-goals/');
    const li = cards(html);
    assert.equal(li.length, 3);
    assert.deepEqual(li.map((c) => c.attrs['data-league']), ['39', '140', '888']);
    const first = serialize(fakeDocument(html).querySelectorAll('li[data-league]')[0]);
    assert.match(first, /<li class="bg-fx" data-league="39" data-ko="2026-12-21T15:00:00Z">/);
    assert.match(first, /<span class="bg-comp__badge bg-comp__badge--logo"><img src="\/assets\/streaks\/league\/39\.aaaa1111\.webp" alt="Premier League logo" width="20" height="20" loading="lazy" decoding="async"><\/img><\/span>/);
    assert.match(first, /<span class="bg-comp__country"><img class="bg-comp__flag" src="\/assets\/streaks\/flag\/england\.bbbb2222\.webp" alt="England flag" width="15" height="15" loading="lazy" decoding="async"><\/img>England<\/span>/);
    assert.match(first, /<span class="bg-fx__time" data-st="pre"><b>16:00<\/b><em hidden><\/em><\/span>/);
    assert.match(first, /<span class="bg-eyebrow sk-eye"><svg class="ic ic--xs" aria-hidden="true"><use href="#i-flame"><\/use><\/svg>Everton on a run<\/span>/);
    assert.match(first, /<span class="bg-selection__name">Over 2\.5 Goals<\/span><\/span><span class="bg-prob" data-grade="ok" data-figure="streak-prob">80%<\/span>/);
    assert.match(first, /<span class="sk-dots" role="img" aria-label="Last 10 graded: 9 of 10"><i><\/i>(<i><\/i>){8}<i class="l"><\/i><\/span>9\/10 · 7 in a row/);
    assert.match(first, /<span class="bg-line" data-grade="ok" data-p="80">/);
    assert.match(first, /<span class="bg-ph__ring" data-grade="ok" data-figure="streak-prob" data-p="80" role="img" aria-label="80% probability">80<\/span>/);
    assert.match(first, /<b class="sk-ph__rec">9 of Last 10<\/b>/);
    const third = serialize(fakeDocument(html).querySelectorAll('li[data-league]')[2]);
    assert.match(third, /<span class="bg-comp__badge">NP<\/span>/, 'no logo: the app\'s text badge');
    assert.doesNotMatch(third, /bg-comp__country/, 'no country: no flag line');
    assert.match(third, /src="data:image\/gif;base64,/, 'no crest: the app\'s blank placeholder');
    assert.doesNotMatch(html, /style="/);
  });

  test('an own-stat market (D679): no percentage, no bar, no ring; the no-chance line on the card and on the phone card', async () => {
    const html = await pageOf('/streaks/team-clean-sheet/');
    assert.doesNotMatch(html, /bg-prob|bg-line|bg-ph__ring/);
    assert.equal(html.split(NO_CHANCE).length - 1, 2 * cards(html).length);
    assert.match(html, /<span class="sk-nochance">We don’t give a chance for this one: this is the team’s record, not a prediction<\/span>/);
    assert.match(html, /<span class="bg-ph__note sk-ph__nc">/);
    assert.match(text(html), /Teams that came in for Team keeps a clean sheet in their recent graded matches, with their record\./);
    assert.match(text(html), /These cards show the team’s record only, not a prediction\./);
  });

  test('ranking movement: the chip in the card\'s eyerow and in the phone row; nothing when the app sent none', async () => {
    const chip = (kind, label, aria) => `<span class="sk-move" data-move="${kind}" aria-label="${aria}">${label}</span>`;
    const a = await pageOf('/streaks/team-over-1-5-goals/');
    for (const [kind, label, aria] of [['up', '▲ 2', 'Up 2 places since yesterday'], ['down', '▼ 1', 'Down 1 place since yesterday'], ['same', '=', 'Same place as yesterday']]) {
      assert.equal(a.split(chip(kind, label, aria)).length - 1, 2, `${kind}: once on the card, once on the phone card`);
    }
    const b = await pageOf('/streaks/over-2-5-goals/');
    assert.equal(b.split(chip('new', 'New', 'New on this board today')).length - 1, 2);
    assert.equal(b.split(chip('down', '▼ 2', 'Down 2 places since yesterday')).length - 1, 2);
    assert.equal(b.split('class="sk-move"').length - 1, 4, 'the middle row has no movement');
    const li = cards(a)[0];
    assert.ok(find(find(li, (x) => cls(x, 'bg-fx__eyerow')), (x) => cls(x, 'sk-move')));
    assert.ok(find(find(li, (x) => cls(x, 'bg-ph__row')), (x) => cls(x, 'sk-move')));
    assert.doesNotMatch(await pageOf('/streaks/team-win/'), /sk-move/);
  });

  test('the meta line: dropped off since yesterday and new today, only above zero', async () => {
    assert.match(await pageOf('/streaks/team-over-1-5-goals/'), /<p class="sk-meta">Updated <b>09:00 Lagos<\/b> · Mon 21 Dec · Last 10 graded matches · matches drop off at kick-off · 2 dropped off since yesterday · 1 new today<\/p>/);
    assert.match(await pageOf('/streaks/over-2-5-goals/'), /matches drop off at kick-off · 1 dropped off since yesterday<\/p>/);
    assert.match(await pageOf('/streaks/10-10-club/'), /<p class="sk-meta">Updated <b>09:00 Lagos<\/b> · Mon 21 Dec · Across all markets · matches drop off at kick-off · 1 dropped off since yesterday · 2 new today<\/p>/);
    assert.match(await pageOf('/streaks/over-2-5-goals/2026-12-19/'), /<p class="sk-meta">Updated <b>09:00 Lagos<\/b> · Sat 19 Dec · Last 10 graded matches · 2 dropped off since yesterday · 1 new today<\/p>/);
    assert.doesNotMatch(await pageOf('/streaks/team-win/'), /dropped off|new today/);
    assert.match(await pageOf('/streaks/over-2-5-goals/last-5/'), /Last 5 graded matches/);
    assert.match(await pageOf('/streaks/over-2-5-goals/last-5-home/'), /<p class="sk-empty">No team is on a run here today\./);
  });

  // [page, heading, hook]: the lock frame's copy, pinned for every case of spec §4 and §5
  for (const [path, heading, hook] of [
    ['/streaks/team-win/', '7 more teams rank above these', '2 teams on 10 of 10, 5 teams on 9+ of 10.'],
    ['/streaks/over-2-5-goals/', '7 more teams rank above these', "2 teams' matches on 10 of 10, 5 teams' matches on 9+ of 10."],
    ['/streaks/team-or-draw/', '5 more teams rank above these', '3 teams on 9+ of 10.'],
    ['/streaks/both-teams-to-score/', '5 more teams rank above these', "3 teams' matches on 9+ of 10."],
    ['/streaks/team-over-0-5-goals/', '2 more teams rank above these', '1 team on 10 of 10, 2 teams on 9+ of 10.'],
    ['/streaks/team-scores-2nd-half/', '1 more team ranks above these', '1 team on 9+ of 10.'],
    ['/streaks/over-0-5-goals-ht/', '1 more team ranks above these', "1 team's matches on 10 of 10."],
    ['/streaks/over-8-5-corners/', '1 more team ranks above these', "1 team's matches on 10 of 10."],
    ['/streaks/team-clean-sheet/', '1 more team ranks above these', '1 team on 10 of 10.'],
    ['/streaks/over-2-5-goals/last-5/', '1 more team ranks above these', "1 team's matches on 4+ of 5."],
    ['/streaks/10-10-club/', '3 more teams rank above these', '3 teams on 10 of 10.'],
  ]) {
    test(`the members-only frame on ${path}: "${heading}", "${hook}", then the offer, the founders form and the on-the-list line`, async () => {
      const html = await pageOf(path);
      const frame = frameOf(html);
      assert.equal(textOf(find(frame, (n) => n.tag === 'h2')), heading);
      assert.equal(textOf(find(frame, (n) => cls(n, 'sk-hook'))), hook);
      assert.equal(textOf(find(frame, (n) => cls(n, 'bg-unlock__badge'))), 'BetGaffer Founder Program');
      assert.ok(find(frame, (n) => n.attrs['data-figure'] === 'offer'));
      assert.ok(find(frame, (n) => n.tag === 'form' && n.attrs['data-waitlist'] !== undefined && n.attrs.action === '/api/waitlist'));
      assert.match(textOf(frame), /Already on the list\? Enter the same email and the board opens\.$/);
      assert.equal(findAll(frame, (n) => cls(n, 'bg-unlock__foot') || cls(n, 'sk-age')).length, 0, 'no age or play-responsibly line inside the frame');
      assert.doesNotMatch(textOf(frame), /Sign in|Create free account|Members only/);
      assert.ok(html.indexOf('<ol class="bg-fixtures"') < html.indexOf('data-lock'), 'the free cards come before the frame (operator 12-25)');
      assert.deepEqual(ldTexts(html).map((t) => JSON.parse(t)).slice(-1), [JSON.parse(JSON.stringify(GATED_LD))]);
    });
  }

  test('a board with nothing hidden shows no frame; a one-team board shows the frame and no card', async () => {
    for (const p of ['/streaks/team-over-1-5-goals/', '/streaks/team-scores-1st-half/', '/streaks/over-2-5-goals/last-10-home/', ...PAST.map((x) => `/streaks/${x}/`)]) {
      const html = await pageOf(p);
      assert.equal(frameOf(html), null, p);
      assert.equal(ldTexts(html).length, 1, `${p}: no paywall data without a lock`);
      assert.doesNotMatch(html, /<form[^>]+data-waitlist/, `${p}: no founders form without a lock`);
    }
    const one = await pageOf('/streaks/over-8-5-corners/');
    assert.equal(cards(one).length, 0);
    assert.match(one, /<ol class="bg-fixtures" role="list" aria-label="Teams on a run" data-rows><\/ol>/);
    assert.match(await pageOf('/streaks/team-scores-1st-half/'), /<p class="sk-empty">This board has finished\. <a href="\/streaks\/">See the other boards<\/a>\.<\/p>/);
  });

  test('a finished day: every row with its result, the tally line, no kick-off hook, no frame, no Record or Venue pills', async () => {
    const html = await pageOf('/streaks/over-2-5-goals/2026-12-20/');
    const li = cards(html);
    assert.equal(li.length, 4);
    assert.deepEqual(findAll(parse(html), (n) => n.tag === 'strong' && cls(n, 'bg-chip')).map((n) => n.attrs.class), ['bg-chip bg-chip--won', 'bg-chip bg-chip--won', 'bg-chip bg-chip--lost', 'bg-chip bg-chip--lost', 'bg-chip bg-chip--void', 'bg-chip bg-chip--void', 'bg-chip bg-chip--won', 'bg-chip bg-chip--won']);
    assert.match(html, /<p class="sk-done__line">This board has finished\. <b>2 of 4 streaks came in\.<\/b><\/p>/);
    assert.doesNotMatch(html, /data-ko|aria-label="Record"|aria-label="Venue"|drop off at kick-off/);
    assert.match(html, /<span class="bg-fx__time" data-st="final"><b>16:00<\/b><em>FT<\/em><\/span>/);
    assert.match(html, /<span class="bg-fx__score">2<\/span>/);
    assert.match(html, /<p class="t-lbl">Sun 20 December 2026<\/p>/);
    assert.match(html, /<nav class="fd-crumb" aria-label="Breadcrumb"><a href="\/">Home<\/a><span aria-hidden="true">›<\/span><a href="\/streaks\/">Streaks<\/a><span aria-hidden="true">›<\/span><a href="\/streaks\/over-2-5-goals\/">Over 2\.5 Goals<\/a><span aria-hidden="true">›<\/span><span aria-current="page">20 December 2026<\/span><\/nav>/);
    assert.match(await pageOf('/streaks/team-win/2026-12-20/'), /This board has finished\. <b>0 of 2 streaks came in\.<\/b>/);
  });

  test('the day row: 7 pills around today, static states, the calendar from them (never fetched), links to the market\'s own days', async () => {
    const html = await pageOf('/streaks/over-2-5-goals/');
    const row = find(parse(html), (n) => n.attrs['data-datepicker'] !== undefined);
    assert.equal(row.attrs['data-states-url'], '');
    assert.deepEqual([row.attrs['data-today'], row.attrs['data-selected'], row.attrs['data-floor'], row.attrs['data-ceiling'], row.attrs['data-path'], row.attrs['data-base']], ['2026-12-21', '2026-12-21', '2026-12-19', '2026-12-21', '/streaks/over-2-5-goals/', '']);
    assert.deepEqual(JSON.parse(row.attrs['data-states']), { '2026-12-19': { m: 'dot', a: 'A finished board', t: null }, '2026-12-20': { m: 'dot', a: 'A finished board', t: null }, '2026-12-21': { m: 'hollow', a: 'Today’s board', t: null } });
    const pills = findAll(row, (n) => cls(n, 'bg-day'));
    assert.deepEqual(pills.map((p) => p.attrs['data-date']), ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22']);
    assert.deepEqual(pills.map((p) => p.attrs['data-days']), ['unknown', 'unknown', 'unknown', 'dot', 'dot', 'hollow', 'unknown']);
    assert.deepEqual(pills.map((p) => p.attrs.href).slice(3, 6), ['/streaks/over-2-5-goals/2026-12-19/', '/streaks/over-2-5-goals/2026-12-20/', '/streaks/over-2-5-goals/']);
    assert.equal(pills.find((p) => p.attrs['aria-current']).attrs['data-date'], '2026-12-21');
    assert.equal(find(parse(html), (n) => n.attrs.id === 'bg-calendar').attrs.popover, '');
    assert.match(html, /<span><i data-days="dot"><\/i> A finished board, with its results<\/span>\s*<span><i data-days="hollow"><\/i> Today’s board<\/span>/);
    const past = find(parse(await pageOf('/streaks/over-2-5-goals/2026-12-19/')), (n) => n.attrs['data-datepicker'] !== undefined);
    assert.deepEqual([past.attrs['data-selected'], past.attrs['data-today']], ['2026-12-19', '2026-12-21']);
    assert.equal(find(past, (n) => n.attrs['aria-current'] === 'date').attrs['data-date'], '2026-12-19');
    for (const p of ROUTES.filter((x) => !['/streaks/', '/streaks/10-10-club/'].includes(x))) assert.match(await pageOf(p), /data-states-url=""/, p);
    assert.doesNotMatch(await pageOf('/streaks/10-10-club/'), /data-datepicker/, 'the club has no day row, as on the app');
  });

  test('the League picker (more than one league on the cards), the Record and Venue pills, and the Boards pills', async () => {
    const html = await pageOf('/streaks/over-2-5-goals/');
    const picker = find(parse(html), (n) => n.attrs['data-picker-panel'] === 'leagues');
    assert.deepEqual(findAll(picker, (n) => n.attrs['data-league'] !== undefined).map((n) => n.attrs['data-league']), ['140', '888', '39']);
    assert.match(html, /placeholder="Search 3 leagues"/);
    assert.match(html, /<div class="bg-seg bg-seg--picks sk-seg" role="group" aria-label="Record"><a href="\/streaks\/over-2-5-goals\/" aria-pressed="true">Last 10<\/a><a href="\/streaks\/over-2-5-goals\/last-5\/" aria-pressed="false">Last 5<\/a><\/div>/);
    assert.match(html, /aria-label="Venue"><a href="\/streaks\/over-2-5-goals\/" aria-pressed="true">Any<\/a><a href="\/streaks\/over-2-5-goals\/last-10-home\/" aria-pressed="false">Home<\/a><a href="\/streaks\/over-2-5-goals\/last-10-away\/" aria-pressed="false">Away<\/a>/);
    assert.match(html, /<a class="bg-tool" href="\/streaks\/" aria-pressed="false">All markets<\/a><a class="bg-tool" href="\/streaks\/10-10-club\/" aria-pressed="false">10\/10 club<\/a>/);
    assert.match(await pageOf('/streaks/over-2-5-goals/last-5-home/'), /aria-label="Record"><a href="\/streaks\/over-2-5-goals\/last-10-home\/" aria-pressed="false">Last 10<\/a><a href="\/streaks\/over-2-5-goals\/last-5-home\/" aria-pressed="true">Last 5<\/a>/);
    assert.doesNotMatch(await pageOf('/streaks/over-8-5-corners/'), /data-picker-panel/, 'no card, no league to pick');
    assert.doesNotMatch(await pageOf('/streaks/10-10-club/'), /data-picker-panel/, 'the club has no picker, as on the app');
  });

  test('the club: market named on each card, the Boards pills with the club pressed, the heading, the empty copy', async () => {
    const html = await pageOf('/streaks/10-10-club/');
    assert.match(html, /<span class="bg-selection__name">Over 2\.5 Goals<\/span>/);
    assert.match(html, /<span class="bg-ph__note sk-ph__sub">Over 2\.5 Goals<\/span>/);
    assert.match(html, /<span class="bg-ph__note sk-ph__sub">Both teams to score<\/span>/);
    assert.match(html, /<p class="t-lbl">Today’s board<\/p>/);
    assert.match(html, /<a class="bg-tool" href="\/streaks\/10-10-club\/" aria-pressed="true">10\/10 club<\/a>/);
    assert.match(html, /<a class="bg-back" href="\/streaks\/"><span aria-hidden="true">&lsaquo;<\/span> Back<\/a>/);
    const { ws: w2 } = await site((dir) => edit(join(dir, 'board.json'), (b) => { b.club = { updated: '', geo: null, total: 0, dropped: null, joined: null, locked: null, rows: [] }; }));
    try { assert.match(await read(w2, 'streaks/10-10-club/index.html'), /<p class="sk-empty">Nobody is on a perfect run today\. <a href="\/streaks\/">See the other boards<\/a>\.<\/p>/); } finally { await w2.cleanup(); }
  });

  test('every streak page: the footer carries the only 18+ notice (operator 12-25), claim- and CSP-clean, no bet or ticket call to action, scripts loaded once and from the right set', async () => {
    for (const p of ROUTES) {
      const html = await pageOf(p);
      assert.equal(html.split('<p class="bg-foot__age"><span class="bg-age">18+</span>').length, 2, `${p}: the footer 18+ notice once`);
      assert.equal(html.split('18+').length, 2, `${p}: no other 18+ line`);
      assert.doesNotMatch(html, /sk-age|We are not a bookmaker\. We take no bets\./, p);
      assert.deepEqual(claimViolations(html), [], p);
      assert.deepEqual(cspViolations(html), [], p);
      const body = text(html);
      for (const banned of [/past results/i, /no guarantee/i, /\btoken/i, /\b10 minutes/i, /add to (?:ticket|slip)/i, /build (?:a )?(?:ticket|slip)/i, /place (?:a )?bet/i, /book(?:ing)? code/i]) assert.doesNotMatch(body, banned, `${p}: ${banned}`);
      const srcs = findAll(parse(html), (n) => n.tag === 'script' && n.attrs.src !== undefined).map((n) => n.attrs.src);
      assert.equal(new Set(srcs).size, srcs.length, `${p}: each script once`);
      const market = !['/streaks/', '/streaks/10-10-club/'].includes(p);
      assert.equal(srcs.includes('/assets/js/app-bg-datepicker.js'), market, p);
      assert.equal(srcs.includes('/assets/js/streaks.js'), p !== '/streaks/', p);
      assert.ok(srcs.includes('/assets/js/waitlist.js'), `${p}: waitlist.js fills the places-left counter`);
      assert.match(html, /<link rel="stylesheet" href="\/assets\/css\/streaks-app\.css">/, p);
      assert.match(html, /<body data-view="list">\n<script src="\/assets\/js\/streaks-prepaint\.js"><\/script>\n<svg class="bg-sprite"/, p);
    }
  });

  test('the app\'s phone and desktop layout rules are ported: the phone card hides the desktop parts, the day strip keeps its phone grid, the desktop is a 3-column grid', async () => {
    const css = await read(ws, 'assets/css/streaks-app.css');
    assert.match(css, /@media \(max-width:1023\.98px\)\{[^]*?body\[data-view="list"\] \.bg-fx > :is\(\.bg-comp, \.bg-fx__time, \.bg-fx__chip, \.bg-fx__teams, \.bg-fx__pick, \.bg-fx__actions, \.bg-fx__markets\)\{display:none;\}/);
    assert.match(css, /\.bg-nav:not\(:has\(\.bg-filterbtn\)\) \.bg-dates__strip\{grid-column:1 \/ 3;\}/);
    assert.match(css, /@media \(min-width:1024px\)\{\s*body\[data-view="grid"\] \.bg-fixtures\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\);\}/);
    assert.doesNotMatch(css, /data-fx-/, 'no loading-skeleton rules');
  });

  test('the pre-paint script gives a desktop the app\'s grid unless the visitor chose the list; a phone keeps the list (its card is the phone card)', async () => {
    const src = await read(ws, 'assets/js/streaks-prepaint.js');
    const view = (wide, store) => {
      const body = { dataset: { view: 'list' } };
      new Function('matchMedia', 'document', 'localStorage', src)(() => ({ matches: wide }), { body }, store);
      return body.dataset.view;
    };
    const saved = (v) => ({ getItem: () => v });
    assert.equal(view(true, saved(null)), 'grid');
    assert.equal(view(true, saved('grid')), 'grid');
    assert.equal(view(true, saved('list')), 'list');
    assert.equal(view(true, { getItem: () => { throw new Error('blocked'); } }), 'grid');
    assert.equal(view(false, saved('grid')), 'list');
  });

  test('the sprite holds exactly the icons the pages use, and every icon a page uses is in it', async () => {
    const used = new Set();
    for (const p of ROUTES) {
      const html = await pageOf(p);
      const defs = new Set([...html.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]));
      for (const [, id] of html.matchAll(/<use href="#([^"]+)"/g)) { used.add(id); assert.ok(defs.has(id), `${p}: #${id}`); }
    }
    assert.deepEqual([...used].sort(), ['i-cal', 'i-flame', 'i-globe', 'i-left', 'i-lock', 'i-right', 'i-search', 'i-x']);
  });

  test('other pages do not get the streak stylesheet, the sprite, the body attribute or the app scripts', async () => {
    for (const p of ['index.html', 'our-record/index.html', 'features/index.html', 'waitlist/index.html', '404.html']) {
      const html = await read(ws, p);
      assert.doesNotMatch(html, /streaks-app\.css|bg-sprite|<body data-|app-bg-/, p);
    }
  });

  test('the gated teams are never in a page: no hidden team name anywhere in dist but inside gated.json, which is the ciphertext copied unchanged', async () => {
    const names = [...new Set(Object.values({ ...PLAIN.markets, ...PLAIN.series }).flat().map((r) => r.pick.team))];
    assert.ok(names.length >= 6);
    const files = Object.keys(await snapshot(ws.out)).filter((f) => f !== 'streaks/gated.json' && !f.endsWith('.webp'));
    for (const f of files) for (const name of names) assert.ok(!(await read(ws, f)).includes(name), `${f} leaks ${name}`);
    assert.deepEqual(await readFile(join(ws.out, 'streaks/gated.json')), await readFile(join(ws.root, 'streaks/v2/gated.json')));
    assert.doesNotMatch(await read(ws, 'streaks/gated.json'), /Northgate/);
  });

  test('images: the files the rows name are copied to /assets/streaks/ with an immutable cache rule; nothing is hot-linked', async () => {
    for (const f of ['team/42.ab12cd34', 'league/39.aaaa1111', 'flag/spain.cccc3333']) assert.deepEqual(await readFile(join(ws.out, `assets/streaks/${f}.webp`)), await readFile(join(FIX, `img/${f}.webp`)));
    for (const p of ROUTES) assert.doesNotMatch(await pageOf(p), /<img[^>]+src="(?:https?:)?\/\//, p);
    assert.match(await read(ws, '_headers'), /\n\/assets\/streaks\/\*\n {2}Cache-Control: public, max-age=31536000, immutable\n/);
  });

  test('JSON-LD and CSP: the hub carries its ItemList, the markets carry none (their items would link fixture pages), and every JSON-LD on every page is hashed in script-src', async () => {
    const hub = ldTexts(await pageOf('/streaks/')).map((t) => JSON.parse(t));
    assert.equal(hub.length, 2);
    assert.equal(hub[1]['@type'], 'ItemList');
    assert.equal(hub[1].numberOfItems, 11);
    assert.deepEqual(hub[1].itemListElement[3], { '@type': 'ListItem', position: 4, name: 'Team wins: 10 on a run', url: 'https://betgaffer.com/streaks/team-win/' });
    for (const p of ROUTES.filter((x) => x !== '/streaks/')) assert.ok(ldTexts(await pageOf(p)).every((t) => JSON.parse(t)['@type'] !== 'ItemList'), p);
    const csp = (await read(ws, '_headers')).split('\n').find((l) => l.includes('Content-Security-Policy'));
    for (const { rel, html } of await htmlFiles(ws.out)) {
      for (const t of ldTexts(html)) assert.ok(csp.includes(`'sha256-${createHash('sha256').update(t, 'utf8').digest('base64')}'`), `${rel}: its JSON-LD hash is in script-src`);
    }
    assert.ok(csp.includes(JSON_LD_CSP_HASH));
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.ok(csp.length < 1500, 'a _headers line stays under Cloudflare\'s 2000 characters');
    assert.equal((await read(ws, '_headers')).replace(/ 'sha256-[^']+'/g, '').replace(/\/assets\/streaks\/\*\n {2}Cache-Control: public, max-age=31536000, immutable\n/, ''), HEADERS.replace(` ${JSON_LD_CSP_HASH}`, ''));
  });

  test('free streaks first (operator 12-25): the first free card (the hub: its first market card) comes before the founding card and the members-only frame', async () => {
    let seen = 0;
    for (const p of ROUTES) {
      const html = await pageOf(p);
      const first = html.search(/<li class="(bg-fx|sk-mcard)"/);
      if (first < 0) continue;
      seen++;
      assert.ok(first < html.indexOf('data-banner '), `${p}: before the founding card`);
      if (html.includes('data-lock')) assert.ok(first < html.indexOf('data-lock'), `${p}: before the frame`);
    }
    assert.ok(seen > 10, 'the hub and the market boards were checked');
  });

  test('the founding card: /streaks/ has its PAGE_VARIANTS entry, every sub-page its path hash', async () => {
    const variantOf = async (p) => Number(find(parse(await pageOf(p)), (n) => n.attrs['data-banner'] !== undefined).attrs['data-variant']);
    assert.equal(await variantOf('/streaks/'), PAGE_VARIANTS['/streaks/']);
    for (const p of ROUTES.filter((x) => x !== '/streaks/')) assert.equal(await variantOf(p), pathHash(p) % VARIANTS.length, p);
  });

  test('the topbar keeps the gold Streaks link, current on every streak page', async () => {
    for (const [rel, current] of [['index.html', false], ['streaks/index.html', true], ['streaks/over-2-5-goals/last-5/index.html', true]]) {
      const nav = (await read(ws, rel)).match(/<nav class="bg-topbar__nav"[\s\S]*?<\/nav>/)[0];
      assert.match(nav, /<a href="\/streaks\/" class="bg-topbar__streaks"( aria-current="page")?>Streaks<\/a>/, rel);
      assert.equal(/class="bg-topbar__streaks" aria-current="page"/.test(nav), current, rel);
    }
  });

  test('the main data names the board for the gate, the market and the venue for the cards it builds', async () => {
    const data = async (p) => find(parse(await pageOf(p)), (n) => n.tag === 'main').attrs;
    assert.deepEqual([(await data('/streaks/over-2-5-goals/'))['data-board'], (await data('/streaks/over-2-5-goals/'))['data-market'], (await data('/streaks/over-2-5-goals/'))['data-venue']], ['over-2-5-goals', 'Over 2.5 Goals', '']);
    assert.deepEqual([(await data('/streaks/over-2-5-goals/last-5/'))['data-board']], ['over-2-5-goals/last-5']);
    assert.equal((await data('/streaks/10-10-club/'))['data-board'], '10-10-club');
    assert.equal((await data('/streaks/over-2-5-goals/last-10-home/'))['data-venue'], 'at home');
    assert.equal((await data('/streaks/over-2-5-goals/2026-12-20/'))['data-board'], undefined, 'a finished day opens nothing');
  });
});

describe('no gated.json: the frame still counts the hidden teams but never promises the board opens', () => {
  test('', async () => {
    const { ws } = await site(async () => {}, { gated: false });
    try {
      const html = await read(ws, 'streaks/over-2-5-goals/index.html');
      assert.match(html, /7 more teams rank above these/);
      assert.doesNotMatch(html, /Already on the list/);
      await assert.rejects(read(ws, 'streaks/gated.json'));
    } finally { await ws.cleanup(); }
  });
});

describe('D795: board.json next_up says when the next day’s boards go up (the app’s line)', () => {
  const LINE = 'Tomorrow’s streaks go up at about 22:55 Lagos time.';
  const HERO = 'Tomorrow’s streaks go up at about <b>22:55</b> Lagos time.';
  test('in the hub and over a saved board; in place of the empty line of a market with no board; never on a split', async () => {
    const { ws } = await site(async (dir) => {
      await edit(join(dir, 'board.json'), (b) => { b.next_up = LINE; });
      await edit(join(dir, 'm/team-win.json'), (o) => { o.series['last-10'] = null; });
    });
    try {
      const hub = await read(ws, 'streaks/index.html');
      assert.ok(hub.includes(`<p class="sk-meta sk-next">${HERO}</p>`), 'the hub hero carries the line');
      assert.ok((await read(ws, 'streaks/over-2-5-goals/index.html')).includes(`<p class="sk-meta sk-next">${HERO}</p>`), 'a market with a board carries it under its meta');
      const empty = await read(ws, 'streaks/team-win/index.html');
      assert.ok(empty.includes(`<p class="sk-empty sk-next">${LINE} <a href="/streaks/">See the other boards</a>.</p>`) && !empty.includes('isn’t up yet'), 'no board: the line, never an unexplained empty board');
      assert.doesNotMatch(await read(ws, 'streaks/over-2-5-goals/last-5-home/index.html'), /sk-empty sk-next/, 'a split with no board still says no team is on a run');
    } finally { await ws.cleanup(); }
  });
  test('without it (an older feed, or tomorrow’s are up) nothing is added', async () => {
    const { ws } = await site();
    try { assert.doesNotMatch(await read(ws, 'streaks/index.html'), /sk-next/); } finally { await ws.cleanup(); }
  });
});

describe('an evening with every board empty (kick-offs passed)', () => {
  test('the hub and each market stay indexed and listed, with the honest empty line; splits stay noindex', async () => {
    const none = { updated: '22:01', geo: null, total: 0, dropped: null, joined: null, locked: null, rows: [] };
    const { ws } = await site(async (dir) => {
      await edit(join(dir, 'board.json'), (b) => { for (const m of b.markets) Object.assign(m, { teams: 0, best: 0, top: [] }); });
      for (const m of MARKETS) await edit(join(dir, 'm', `${m}.json`), (o) => { for (const s of SERIES) if (o.series[s]) o.series[s] = none; });
    });
    try {
      const listed = ['/streaks/', ...MARKETS.map((m) => `/streaks/${m}/`)];
      assert.deepEqual(Object.keys((await sitemaps(ws.out)).child['sitemap-streaks.xml']), [...listed].sort());
      for (const p of listed) assert.ok((await read(ws, `${p.slice(1)}index.html`)).includes(`<link rel="canonical" href="https://betgaffer.com${p}">`), p);
      assert.match(await read(ws, 'streaks/over-2-5-goals/index.html'), /This board has finished\. <a href="\/streaks\/">See the other boards/);
      assert.match(await read(ws, 'streaks/index.html'), /<b>0<\/b> teams on a run today/);
      assert.match(await read(ws, 'streaks/over-2-5-goals/last-5/index.html'), /<meta name="robots" content="noindex">/);
    } finally { await ws.cleanup(); }
  });
});

describe('every other page is what origin/main builds', () => {
  test('byte for byte: each file outside /streaks, and each shared stylesheet section', async () => {
    const { ws } = await site();
    try {
      // main's build used the v1 fixture and this clock; the artifact, the config and the code outside /streaks are the same
      const now = await snapshot(ws.out);
      for (const [rel, sha] of Object.entries(MAIN.files)) {
        assert.ok(now[rel] !== undefined, `${rel} is still built`);
        assert.equal(createHash('sha256').update(await readFile(join(ws.out, rel))).digest('hex'), sha, `${rel} changed`);
      }
      const known = new Set(Object.keys(MAIN.files));
      const added = Object.keys(now).filter((f) => !known.has(f) && !f.startsWith('streaks/') && !f.startsWith('assets/streaks/') && !f.startsWith('assets/crests/'));
      assert.deepEqual(added.sort(), ['_headers', '_redirects', 'assets/css/site.css', 'assets/css/streaks-app.css', 'assets/js/app-bg-datepicker.js', 'assets/js/app-bg-dropdown.js', 'assets/js/app-bg-menu.js', 'assets/js/lib/streak-card.js', 'assets/js/streaks-prepaint.js', 'assets/js/streaks.js', 'llms.txt', 'methodology/index.html', 'our-record/graded-picks.csv', 'sitemap-core.xml', 'sitemap-results.xml', 'sitemap-streaks.xml', 'sitemap.xml'], 'the only files that are not main\'s are the streak ones');
      const css = await read(ws, 'assets/css/site.css');
      const sections = css.split(/\/\* site\/assets\/css\/([\w-]+\.css) \*\/\n/);
      const got = Object.fromEntries(Array.from({ length: (sections.length - 1) / 2 }, (_, i) => [sections[1 + 2 * i], sections[2 + 2 * i]]));
      for (const [file, sha] of Object.entries(MAIN.css)) assert.equal(createHash('sha256').update(got[file].replace(/\n$/, '')).digest('hex'), sha, `${file} changed`);
      assert.doesNotMatch(got['streaks.css'], /\.sk-|\.bg-fx|\.bg-unlock/, 'the v1 row rules are gone from the shared stylesheet');
      assert.match(got['streaks.css'], /\.bg-topbar__nav a\.bg-topbar__streaks\{/);
    } finally { await ws.cleanup(); }
  });
});

describe('no streaks/v2/board.json', () => {
  test('no streak pages, no sitemap/llms/_redirects entries, and the CSP is the unchanged base', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      await mkdir(join(ws.root, 'streaks'), { recursive: true });
      await writeFile(join(ws.root, 'streaks/board.json'), '{"v":1}'); // the old file is not read: the site reads v2 only
      const r = await run(ws);
      assert.deepEqual(r.routes.filter((p) => p.startsWith('/streaks')), []);
      assert.equal(await read(ws, '_headers'), HEADERS);
      for (const f of ['sitemap.xml', 'sitemap-core.xml', 'sitemap-results.xml', 'llms.txt']) assert.doesNotMatch(await read(ws, f), /streaks/i);
      await assert.rejects(read(ws, '_redirects'));
      await assert.rejects(read(ws, 'assets/css/streaks-app.css'));
      assert.doesNotMatch(await read(ws, 'index.html'), /bg-topbar__streaks/);
    } finally { await ws.cleanup(); }
  });
});

describe('a bad file fails the build loudly', () => {
  const live = (o) => o.series['last-10'];
  const cases = [
    ['board v is 1', 'board.json', (b) => { b.v = 1; }, /board\.json: v must be 2/],
    ['generated_at is not an instant', 'board.json', (b) => { b.generated_at = '2026-12-21'; }, /generated_at/],
    ['a next_up that is not a sentence', 'board.json', (b) => { b.next_up = 7; }, /next_up must be/],
    ['a market slug with a capital', 'board.json', (b) => { b.markets[0].slug = 'Over'; }, /markets\[0\]: slug/],
    ['a scope that is neither team nor match', 'board.json', (b) => { b.markets[0].scope = 'both'; }, /scope must be team or match/],
    ['a duplicate market', 'board.json', (b) => { b.markets[1].slug = b.markets[0].slug; }, /duplicated/],
    ['a market named like the club', 'board.json', (b) => { b.markets[2].slug = '10-10-club'; }, /duplicated or is the club/],
    ['a retired slug that is also curated', 'board.json', (b) => { b.retired.push('team-win'); }, /retired/],
    ['a history day inside the 14-day window', 'board.json', (b) => { b.history[0].date = '2026-12-10'; }, /history/],
    ['top with four chips', 'board.json', (b) => { b.markets[0].top = [['a', 'A'], ['b', 'B'], ['c', 'C'], ['d', 'D']]; }, /top must be at most 3/],
    ['club rows without a market', 'board.json', (b) => { delete b.club.rows[0].market; }, /club.*market is required/],
    ['a locked count that is not total minus rows', 'board.json', (b) => { b.club.locked.count = 4; }, /locked must be null when nothing is hidden, else \{count: total - rows\}/],
    ['by_hits that do not add up to count', 'board.json', (b) => { b.club.locked.by_hits = [[10, 2]]; }, /by_hits must be/],
    ['by_hits not highest first', 'board.json', (b) => { b.club.locked.by_hits = [[9, 1], [10, 2]]; }, /by_hits must be/],
    ['a lock on a board with nothing hidden', 'board.json', (b) => { b.club.total = 3; }, /locked must be null/],
    ['a fixture id in a row (the whitelist)', 'board.json', (b) => { b.club.rows[0].f.id = 1234; }, /f\.id is not a field of a fixture/],
    ['odds in a pick', 'board.json', (b) => { b.club.rows[0].pick.odds = 1.9; }, /pick\.odds is not a field of a pick/],
    ['a guest field on a row', 'board.json', (b) => { b.club.rows[0].guest = true; }, /guest is not a field of a row/],
    ['cells that do not match hits', 'board.json', (b) => { b.club.rows[0].pick.hits = 3; }, /pick\.hits/],
    ['prob 0', 'board.json', (b) => { b.club.rows[0].pick.prob = 0; }, /pick\.prob/],
    ['an image path that climbs out', 'board.json', (b) => { b.club.rows[0].f.home_crest = 'team/../x.aaaaaaaa'; }, /f\.home_crest/],
    ['a result that is not won, lost or void', 'board.json', (b) => { b.club.rows[0].result = 'draw'; }, /result must be/],
    ['a move that is a fraction', 'board.json', (b) => { b.club.rows[0].move = 1.5; }, /move must be/],
    ['an unknown state', 'board.json', (b) => { b.club.rows[0].f.state = 'paused'; }, /f\.state/],
    ['a time that is not HH:MM', 'board.json', (b) => { b.club.rows[0].f.time = '8pm'; }, /f\.time/],
    ['a market file with an extra series', 'm/team-win.json', (o) => { o.series['last-3'] = null; }, /series must have exactly/],
    ['a market file for another day', 'm/team-win.json', (o) => { o.day = '2026-12-20'; }, /day must equal board\.json day/],
    ['a state that is not dot or hollow', 'm/team-win.json', (o) => { o.states['2026-12-20'] = 'star'; }, /states must map/],
    ['a market file whose slug is not its name', 'm/team-win.json', (o) => { o.slug = 'team-or-draw'; }, /slug must match the file name/],
    ['a live board whose rows exceed its total', 'm/team-win.json', (o) => { live(o).total = 2; }, /rows must be a list no longer than total/],
    ['a finished day with a row missing', 'd/2026-12-20/team-win.json', (o) => { o.total = 3; }, /rows must hold every row/],
    ['a finished day outside the 14 days', 'd/2026-12-20/team-win.json', (o) => { o.day = '2026-12-01'; }, /slug and day must match the path/],
    ['came_in above total', 'd/2026-12-20/team-win.json', (o) => { o.came_in = 9; }, /came_in/],
  ];
  for (const [name, rel, mutate, re] of cases) {
    test(name, async () => {
      const ws = await workspace();
      try {
        await copyArtifact(ws.root);
        const dir = join(ws.root, 'streaks/v2');
        await cp(FIX, dir, { recursive: true });
        await rm(join(dir, 'gated.plain.json'));
        await edit(join(dir, rel), mutate);
        await assert.rejects(run(ws), re);
      } finally { await ws.cleanup(); }
    });
  }
  test('a curated market with no m/ file', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      await cp(FIX, join(ws.root, 'streaks/v2'), { recursive: true });
      await rm(join(ws.root, 'streaks/v2/m/team-win.json'));
      await assert.rejects(run(ws), /m\/team-win\.json is missing/);
    } finally { await ws.cleanup(); }
  });
  for (const [name, text] of [['gated.json is not JSON', 'nope'], ['gated.json has a short iv', '{"v":1,"iv":"AAAA","ct":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}'], ['gated.json is the wrong version', '{"v":2,"iv":"AAAAAAAAAAAAAAAA","ct":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}']]) {
    test(name, async () => {
      const ws = await workspace();
      try {
        await copyArtifact(ws.root);
        await cp(FIX, join(ws.root, 'streaks/v2'), { recursive: true });
        await writeFile(join(ws.root, 'streaks/v2/gated.json'), text);
        await assert.rejects(run(ws), /streaks\/v2\/gated\.json/);
      } finally { await ws.cleanup(); }
    });
  }
});

describe('the card builder: the same function in the build and in the browser', () => {
  const rowOf = async (rel, pick) => pick(await readJson(join(FIX, rel)));
  test('checkRow accepts every fixture row and rejects what the build rejects', async () => {
    const m = await readJson(join(FIX, 'm/over-2-5-goals.json'));
    for (const r of m.series['last-10'].rows) assert.equal(checkRow(r, 'r'), r);
    assert.throws(() => checkRow({ ...m.series['last-10'].rows[0], extra: 1 }, 'r'), /r\.extra is not a field of a row/);
  });
  test('a name with markup stays text', async () => {
    const r = structuredClone(await rowOf('m/over-2-5-goals.json', (m) => m.series['last-10'].rows[0]));
    r.pick.team = '<img src=x onerror=alert(1)>';
    r.f.home = r.pick.team;
    const html = cardHtml(r, { market: 'Over 2.5 Goals', venue: '' });
    assert.doesNotMatch(html, /<img src=x/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; on a run/);
    assert.doesNotThrow(() => parse(`<ol>${html}</ol>`));
  });
  test('the movement chip: every value', () => {
    assert.equal(moveChip(null), '');
    assert.equal(moveChip(1), '<span class="sk-move" data-move="up" aria-label="Up 1 place since yesterday">▲ 1</span>');
    assert.equal(moveChip(-3), '<span class="sk-move" data-move="down" aria-label="Down 3 places since yesterday">▼ 3</span>');
  });
});

// ------------------------------------------------------------------ the browser module

describe('streaks.js on the real pages', () => {
  let ws;
  let mod;
  const html = {};
  before(async () => {
    ({ ws } = await site());
    mod = await import(pathToFileURL(join(ws.out, 'assets/js/streaks.js')).href); // the built module: its ./lib/ imports exist there
    for (const p of ['/streaks/over-2-5-goals/', '/streaks/team-clean-sheet/', '/streaks/team-over-1-5-goals/', '/streaks/10-10-club/', '/streaks/over-2-5-goals/2026-12-20/', '/streaks/over-2-5-goals/last-5/']) html[p] = await read(ws, `${p.slice(1)}index.html`);
  });
  after(() => ws.cleanup());

  const T_AFTER_FIRST = Date.parse('2026-12-21T15:30:00Z'); // the first card (15:00Z) is under way
  const roundTrip = async (p, { cookie = 'bg_fl_h=1', fetchFn, now = T_AFTER_FIRST, clock = { t: now } } = {}) => {
    const doc = fakeDocument(html[p]);
    doc.cookie = cookie;
    doc.visibilityState = 'visible';
    const handlers = [];
    doc.addEventListener = (t, fn) => handlers.push([t, fn]);
    const calls = [];
    const wrapped = fetchFn && (async (...a) => { calls.push(a); return fetchFn(...a); });
    await mod.init({ doc, fetchFn: wrapped, now: () => clock.t });
    return { doc, calls, handlers, clock };
  };
  const ok = (rows) => async () => ({ ok: true, json: async () => ({ rows }) });
  const liveCards = (doc) => doc.querySelectorAll('li[data-league]');

  test('a card whose kick-off has passed is removed on load, the rest stay, and without the cookie nothing is fetched', async () => {
    const { doc, calls } = await roundTrip('/streaks/over-2-5-goals/', { fetchFn: ok([]), cookie: '' });
    assert.deepEqual(liveCards(doc).map((l) => l.getAttribute('data-ko')), ['2026-12-21T16:00:00Z', '2026-12-21T17:00:00Z']);
    assert.equal(calls.length, 0);
  });

  test('a finished day has no kick-off hooks: nothing is swept, nothing fetched', async () => {
    const { doc, calls } = await roundTrip('/streaks/over-2-5-goals/2026-12-20/', { fetchFn: ok([]), now: Date.parse('2026-12-22T00:00:00Z') });
    assert.equal(liveCards(doc).length, 4);
    assert.equal(calls.length, 0);
  });

  test('with bg_fl_h=1: one fetch of /api/gate?b=<board> with credentials; the teams ranked above come in on top, the lock hides, the note shows', async () => {
    const hidden = PLAIN.markets['over-2-5-goals'];
    const { doc, calls } = await roundTrip('/streaks/over-2-5-goals/', { fetchFn: ok(hidden) });
    assert.deepEqual(calls.map((c) => c[0]), ['/api/gate?b=over-2-5-goals']);
    assert.equal(calls[0][1].credentials, 'same-origin');
    const li = liveCards(doc);
    assert.equal(li.length, 9, '7 above + the 2 free cards still to play');
    assert.equal(li[0].querySelectorAll('b')[0].textContent, '18:00', 'the top team first, then the board order');
    assert.equal(doc.querySelector('[data-lock]').hidden, true);
    assert.equal(doc.querySelector('.sk-open').textContent, "You're on the list for BetGaffer Founder Program, so the full board is open on this device.");
  });

  test('a split asks for <slug>/<series>, the club for 10-10-club (its cards name their market), a rejected fetch, a 403, bad JSON, a bad row or a non-list leave the lock', async () => {
    const calls = [(await roundTrip('/streaks/over-2-5-goals/last-5/', { fetchFn: ok(PLAIN.series['over-2-5-goals/last-5']) })).calls[0][0], (await roundTrip('/streaks/10-10-club/', { fetchFn: ok(PLAIN.markets['10-10-club']) })).calls[0][0]];
    assert.deepEqual(calls, ['/api/gate?b=over-2-5-goals%2Flast-5', '/api/gate?b=10-10-club']);
    const club = (await roundTrip('/streaks/10-10-club/', { fetchFn: ok(PLAIN.markets['10-10-club']) })).doc;
    assert.match(serialize(liveCards(club)[0]), /<span class="bg-selection__name">Over 2\.5 Goals<\/span>/);
    const good = PLAIN.markets['over-2-5-goals'];
    for (const [what, fetchFn] of [
      ['rejected', async () => { throw new Error('offline'); }], ['403', async () => ({ ok: false })], ['bad json', async () => ({ ok: true, json: async () => { throw new Error('x'); } })],
      ['bad row', ok([{ ...good[0], pick: { ...good[0].pick, prob: 100 } }])], ['unknown key', ok([{ ...good[0], odds: 1.9 }])], ['non-list', async () => ({ ok: true, json: async () => ({ rows: 'x' }) })],
    ]) {
      const { doc } = await roundTrip('/streaks/over-2-5-goals/', { fetchFn });
      assert.equal(doc.querySelector('[data-lock]').hidden, false, what);
      assert.equal(liveCards(doc).length, 2, what);
    }
  });

  test('visibilitychange sweeps again but never fetches twice; a join (bg:joined) opens the board without a reload, once', async () => {
    const r = await roundTrip('/streaks/over-2-5-goals/', { fetchFn: ok([]) });
    r.clock.t = Date.parse('2026-12-21T16:30:00Z');
    await r.handlers.find(([t]) => t === 'visibilitychange')[1]();
    assert.equal(liveCards(r.doc).length, 1);
    assert.equal(r.calls.length, 1);
    const j = await roundTrip('/streaks/over-2-5-goals/', { cookie: '', fetchFn: ok(PLAIN.markets['over-2-5-goals']) });
    assert.equal(j.calls.length, 0);
    j.doc.cookie = 'bg_fl_h=1';
    await j.handlers.find(([t]) => t === 'bg:joined')[1]();
    assert.equal(j.calls.length, 1);
    assert.equal(j.doc.querySelector('[data-lock]').hidden, true);
  });

  // the card the build rendered and the card the browser builds from the gate's row serialise the same (the sweep hook aside: a finished day has none)
  const norm = (s) => s.replace(/ data-ko="[^"]*"/, '');
  for (const [name, page, buildIndex, source] of [
    ['a normal card', '/streaks/over-2-5-goals/', 0, (m) => m.series['last-10'].rows[0]],
    ['an own-stat card (no chance)', '/streaks/team-clean-sheet/', 0, (m) => m.series['last-10'].rows[0]],
    ['a card with ranking movement', '/streaks/team-over-1-5-goals/', 0, (m) => m.series['last-10'].rows[0]],
    ['a club card (names its market)', '/streaks/10-10-club/', 0, null],
  ]) {
    test(`build card = client card: ${name}`, async () => {
      const slug = page.split('/')[2];
      const row = source ? source(await readJson(join(FIX, `m/${slug}.json`))) : (await readJson(join(FIX, 'board.json'))).club.rows[0];
      const built = serialize(fakeDocument(html[page]).querySelectorAll('li[data-league]')[buildIndex]);
      const doc = fakeDocument(html[page]);
      doc.cookie = 'bg_fl_h=1';
      doc.addEventListener = () => {};
      await mod.init({ doc, fetchFn: ok([row]), now: () => Date.parse('2026-12-21T00:00:00Z') });
      assert.equal(serialize(doc.querySelectorAll('li[data-league]')[0]), built);
    });
  }
  test('build card = client card: a finished card with its result chip', async () => {
    const row = (await readJson(join(FIX, 'd/2026-12-20/over-2-5-goals.json'))).rows[0];
    assert.equal(row.result, 'won');
    const built = serialize(fakeDocument(html['/streaks/over-2-5-goals/2026-12-20/']).querySelectorAll('li[data-league]')[0]);
    const doc = fakeDocument(html['/streaks/over-2-5-goals/']);
    doc.cookie = 'bg_fl_h=1';
    doc.addEventListener = () => {};
    await mod.init({ doc, fetchFn: ok([{ ...row, f: { ...row.f, ko: '2026-12-21T20:00:00Z' } }]), now: () => Date.parse('2026-12-21T00:00:00Z') });
    const client = serialize(doc.querySelectorAll('li[data-league]')[0]);
    assert.match(built, /bg-chip--won/);
    assert.equal(norm(client).replace(/<b>16:00<\/b>/, '<b>16:00</b>'), norm(built));
  });

  test('the League picker: unticking a league hides its cards and shows the count; Clear all and Select all work; search filters the list', async () => {
    const doc = fakeDocument(html['/streaks/over-2-5-goals/']);
    mod.leagueFilter(doc);
    const panel = doc.querySelector('[data-picker-panel="leagues"]');
    const boxes = panel.querySelectorAll('input[data-league]');
    boxes[1].checked = false;
    fire(panel, 'change');
    assert.deepEqual(doc.querySelectorAll('li[data-league]').map((l) => l.hidden), [false, false, true]);
    const count = doc.querySelector('[data-picker-count]');
    assert.deepEqual([count.textContent, count.hidden], ['2', false]);
    const button = (sel) => ({ closest: (s) => (s === sel ? {} : null) });
    fire(panel, 'click', { target: button('[data-scope-none]') });
    assert.deepEqual(doc.querySelectorAll('li[data-league]').map((l) => l.hidden), [true, true, true]);
    fire(panel, 'click', { target: button('[data-scope-all]') });
    assert.deepEqual(doc.querySelectorAll('li[data-league]').map((l) => l.hidden), [false, false, false]);
    assert.equal(count.hidden, true);
    const q = panel.querySelector('[data-picker-search]');
    q.value = 'liga';
    fire(q, 'input');
    assert.deepEqual(panel.querySelectorAll('.bg-pick__opt').map((l) => l.hidden), [false, true, true]);
  });
});

describe('card images never spill alt text', () => {
  const cardOf = (html, team) => html.split('<li class="bg-fx"').find((c) => c.includes(`<b>${team}</b>`)) ?? '';
  const imgs = (card) => [...card.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);

  test('a null flag or league logo renders no <img>; a null crest is only the app\'s 1x1 data: placeholder', async () => {
    let team;
    const { ws } = await site((dir) => edit(join(dir, 'board.json'), (b) => {
      Object.assign(b.club.rows[0].f, { flag: null, league_logo: null, home_crest: null, away_crest: null });
      team = b.club.rows[0].f.home;
    }));
    try {
      const card = cardOf(await read(ws, 'streaks/10-10-club/index.html'), team);
      assert.ok(card.includes(team), 'premise: the club page lists the edited row');
      assert.ok(imgs(card).length > 0 && imgs(card).every((i) => i.includes('src="data:image/gif;base64,')), imgs(card).join('\n'));
    } finally { await ws.cleanup(); }
  });

  test('an image whose file is missing or not a WebP is left off its card with a warning, and the build still succeeds', async () => {
    const ws = await workspace();
    try {
      await copyArtifact(ws.root);
      const dir = join(ws.root, 'streaks/v2');
      await cp(FIX, dir, { recursive: true });
      await rm(join(dir, 'gated.plain.json'));
      const b = await readJson(join(dir, 'board.json'));
      const ref = b.club.rows.map((r) => r.f.flag).find((x) => x !== null);
      assert.ok(ref, 'premise: a club row names a flag');
      await writeFile(join(dir, 'img', `${ref}.webp`), 'not an image');
      const warned = [];
      await build({ root: ws.root, out: ws.out, config: testConfig(), now: NOW, warn: (m) => warned.push(m) });
      const html = await read(ws, 'streaks/10-10-club/index.html');
      assert.ok(!html.includes(`${ref}.webp`), 'no <img> points at the broken file');
      assert.ok(warned.some((m) => m.includes(ref)), warned.join('\n'));
    } finally { await ws.cleanup(); }
  });
});

describe('places left (operator 12-21: the real count, never a flat 500)', () => {
  test('every streak page founding card, and every lock frame, carry a hidden live counter with no number in it; other pages do not', async () => {
    const { ws } = await site();
    try {
      const counter = /<p class="bg-fd-card__places mono" data-waitlist-places="long" hidden><\/p>/;
      for (const p of ROUTES) assert.match(await read(ws, `${p.slice(1)}index.html`), counter, p);
      const club = await read(ws, 'streaks/10-10-club/index.html');
      assert.ok(frameOf(club), 'premise: the club page has a lock frame');
      assert.match(club, /<p class="sk-places mono" data-waitlist-places="long" hidden><\/p>/);
      assert.doesNotMatch(await read(ws, 'index.html'), /bg-fd-card__places/, 'the home page card is unchanged');
    } finally { await ws.cleanup(); }
  });
});

describe('streaks-app.css parses to its end', () => {
  test('each [data-p] rule sets --p to its own number, and no line opens a string it does not close (one would swallow every rule after it)', async () => {
    const css = await readFile(join(REPO_ROOT, 'site/assets/css/streaks-app.css'), 'utf8');
    for (let n = 1; n <= 99; n++) assert.ok(css.includes(`.bg-line[data-p="${n}"],.bg-ph__ring[data-p="${n}"]{--p:${n}}`), `--p ${n}`);
    const odd = css.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => (l.replace(/\./g, '').match(/"/g) ?? []).length % 2 === 1);
    assert.deepEqual(odd.map(([i]) => i), [], 'lines with an unclosed double quote');
    assert.match(css, /\.bg-unlock \.sk-places,\.bg-fd-card \.bg-fd-card__places\{[^}]*color:var\(--brand\)/, 'premise: the site rules at the end are in the file');
  });

  test('ends with tools/streaks-site.css, and after the app\'s .bg-wrap padding reset gives the footer back base.css\'s top and bottom padding (operator 12-26: the footer sat on its top line)', async () => {
    const [css, siteCss, base] = await Promise.all(['site/assets/css/streaks-app.css', 'tools/streaks-site.css', 'site/assets/css/base.css'].map((p) => readFile(join(REPO_ROOT, p), 'utf8')));
    assert.ok(css.endsWith(siteCss), 'a re-port keeps the site rules');
    const reset = css.indexOf('.bg-wrap{max-width:var(--wrap); margin:0 auto; padding:0 16px;}');
    assert.ok(reset > 0, 'premise: the app zeroes .bg-wrap\'s block padding, and the footer row is a .bg-wrap');
    for (const pb of ['32px 28px', '40px 32px']) {
      assert.ok(base.includes(`padding-block:${pb}`), `premise: base.css footer padding ${pb}`);
      assert.ok(siteCss.includes(`.bg-foot__in{padding-block:${pb}}`), `the streak footer gets padding-block ${pb} back`);
    }
  });
});

describe('a match market named the feed way ("Matches: …")', () => {
  test('its title and h1 use the plain market name: never "Matches: Over 2.5 Goals: teams on a run"', async () => {
    const { ws } = await site((dir) => edit(join(dir, 'm/over-2-5-goals.json'), (m) => { m.name = 'Matches: Over 2.5 Goals'; }));
    try {
      for (const p of ['streaks/over-2-5-goals/', 'streaks/over-2-5-goals/last-5/', 'streaks/over-2-5-goals/2026-12-20/']) {
        const h = await read(ws, `${p}index.html`);
        assert.match(h, /<title>Over 2\.5 Goals streaks[^<]*: teams on a run \| BetGaffer<\/title>/, p);
        assert.equal(textOf(find(parse(h), (n) => n.tag === 'h1')), 'Over 2.5 Goals: teams whose matches are on a run', p);
        assert.match(h, /<p class="sk-lede">Teams whose matches came in for Over 2\.5 Goals in their recent graded matches, with our chance for their next game\.<\/p>/, p);
        assert.match(h, /<meta name="description" content="Teams on a run for Over 2\.5 Goals: /, p);
        assert.match(h, /last graded matches for Over 2\.5 Goals, a filled dot/, p);
        assert.doesNotMatch(h.replace(/<li class="bg-fx"[\s\S]*?<\/li>/g, '').replace(/ data-market="[^"]*"/, ''), /Matches: Over/, `${p}: only the cards (and the gate's card builder, data-market) keep the full name`);
      }
      const today = await read(ws, 'streaks/over-2-5-goals/index.html');
      assert.match(today, /<span class="bg-selection__name">Matches: Over 2\.5 Goals<\/span>/, 'a card keeps the full market name as its selection');
    } finally { await ws.cleanup(); }
  });
});
