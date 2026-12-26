// The /streaks pages (the app's streak pages, 1:1, minus the fixture link and the add-to-ticket actions).
// BUILD ONLY. Reads <root>/streaks/v2/ (written into the repo by the publisher), validates every file, and renders the hub,
// the club, the 11 curated market pages with their 5 splits, and 14 finished days each. Like the blog, the section exists only
// when its data does: no v2/board.json, no pages. A bad file throws and fails the build.
//
// The teams ranked above the free rows are never in this HTML: v2/gated.json is AES-GCM ciphertext that the build copies
// unchanged, and functions/api/gate.js opens it for a visitor on the list for BetGaffer Founder Program.

import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { escAttr, escHtml } from './esc.js';
import { DISCOUNT_PCT, PLAN_CREDITS_PCT } from './founding.js';
import { OG_DEFAULT } from './layout.js';
import { SPRITE } from './streaks-sprite.js';
import { addDays, isDate, isIsoZ } from './time.js';
import { cardHtml, checkRow, SLUG_RE } from './streak-card.js';
import { waitlistForm } from './waitlist-form.js';

/** The paywall data on a page with a lock frame. One fixed object, so build.mjs pins one CSP hash for it. */
export const GATED_LD = Object.freeze({
  '@context': 'https://schema.org',
  '@type': 'WebPage',
  isAccessibleForFree: false,
  hasPart: Object.freeze({ '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.bg-unlock' }),
});

export const CLUB = '10-10-club';
export const SERIES = Object.freeze(['last-10', 'last-5', 'last-10-home', 'last-10-away', 'last-5-home', 'last-5-away']);
export const KEEP_DAYS = 14; // how many days back the app keeps finished boards
const FAMILIES = Object.freeze({ result: 'Match result', goals: 'Goals', btts: 'Both teams to score', corners: 'Corners', cards: 'Cards', asian_handicap: 'Asian handicap', ht_ft: 'Half-time / full-time', other: 'More markets' });
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const IMG_FILE_RE = /^(\d{1,9}|[a-z0-9-]{1,60})\.[0-9a-f]{8}\.webp$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const OFFER = `${DISCOUNT_PCT}% off subscription payments while they stay subscribed, plus ${PLAN_CREDITS_PCT}% more plan Credits`;
const PREPAINT = '<script src="/assets/js/streaks-prepaint.js"></script>\n'; // the app's pre-paint hint: grid on a desktop until the visitor picks the list
const AGE = '<p class="sk-age">18+ · We are not a bookmaker. We take no bets.</p>';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const d3 = (date) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fmtDay = (date) => `${DOW[d3(date).getUTCDay()]} ${d3(date).getUTCDate()} ${MON[d3(date).getUTCMonth()].slice(0, 3)}`; // Mon 21 Dec
const fmtDmy = (date) => `${d3(date).getUTCDate()} ${MON[d3(date).getUTCMonth()]} ${d3(date).getUTCFullYear()}`; // 21 December 2026
const fmtDowDmy = (date) => `${DOW[d3(date).getUTCDay()]} ${fmtDmy(date)}`;
const daysBetween = (a, b) => Math.round((d3(b) - d3(a)) / 86400000);

// ------------------------------------------------------------------ reading and validating

/** The words under the lock frame's heading: how many of the hidden teams sit at the top. `n` is the board's window; the club always speaks of teams. */
export function hookLine({ by_hits: byHits }, n, scope) {
  const [top, k] = byHits[0];
  const who = (c) => (scope === 'match' ? `${c} ${c === 1 ? "team's" : "teams'"} matches` : `${c} ${c === 1 ? 'team' : 'teams'}`);
  if (top < n) return `${who(k)} on ${top}+ of ${n}.`;
  const near = byHits.filter(([h]) => h >= n - 1).reduce((t, [, c]) => t + c, 0);
  return near > k ? `${who(k)} on ${n} of ${n}, ${who(near)} on ${n - 1}+ of ${n}.` : `${who(k)} on ${n} of ${n}.`;
}

/** The two lines every board and day file carries: when it was saved (HH:MM Lagos, or '' for none) and the app's GEO sentence. */
function checkStamp(o, fail) {
  if (typeof o.updated !== 'string' || !/^(?:\d\d:\d\d)?$/.test(o.updated)) fail('updated must be HH:MM or empty');
  if (o.geo !== null && (typeof o.geo !== 'string' || o.geo.trim() === '' || o.geo.length > 500)) fail('geo must be a sentence of at most 500 characters, or null');
}

function checkLive(b, at, { club = false } = {}) {
  const fail = (m) => { throw new Error(`${at}: ${m}`); };
  if (!isObj(b)) fail('must be an object');
  checkStamp(b, fail);
  if (!Number.isInteger(b.total) || b.total < 0 || b.total > 1000) fail('total must be an integer 0-1000');
  for (const k of ['dropped', 'joined']) if (b[k] !== null && b[k] !== undefined && !(Number.isInteger(b[k]) && b[k] >= 0 && b[k] <= 1000)) fail(`${k} must be a non-negative integer or null`);
  if (!Array.isArray(b.rows) || b.rows.length > b.total) fail('rows must be a list no longer than total');
  b.rows.forEach((r, i) => { try { checkRow(r, `rows[${i}]`); } catch (e) { fail(e.message); } if (club && !r.market) fail(`rows[${i}].market is required on the club`); });
  const hidden = b.total - b.rows.length;
  if (hidden === 0 ? b.locked !== null : !(isObj(b.locked) && b.locked.count === hidden)) fail('locked must be null when nothing is hidden, else {count: total - rows}');
  if (hidden > 0) {
    const sum = Array.isArray(b.locked.by_hits) && b.locked.by_hits.every((e) => Array.isArray(e) && e.length === 2 && Number.isInteger(e[0]) && Number.isInteger(e[1]) && e[1] > 0)
      && b.locked.by_hits.every((e, i, a) => i === 0 || a[i - 1][0] > e[0]) ? b.locked.by_hits.reduce((s, e) => s + e[1], 0) : -1;
    if (sum !== hidden) fail('locked.by_hits must be [hits, count] pairs, highest first, adding up to count');
  }
  return b;
}

function checkMarketMeta(m, at) {
  const fail = (x) => { throw new Error(`${at}: ${x}`); };
  if (!isObj(m) || typeof m.slug !== 'string' || !SLUG_RE.test(m.slug)) fail('slug must match the slug pattern');
  if (typeof m.name !== 'string' || m.name.trim() === '' || m.name.length > 80) fail('name must be a non-empty string');
  if (typeof m.family !== 'string' || !SLUG_RE.test(m.family)) fail('family must be a slug');
  if (!['team', 'match'].includes(m.scope)) fail('scope must be team or match');
}

function checkBoard(o) {
  const fail = (m) => { throw new Error(`streaks/v2/board.json: ${m}`); };
  if (!isObj(o) || o.v !== 2) fail('v must be 2');
  if (!isIsoZ(o.generated_at)) fail('generated_at must be a YYYY-MM-DDTHH:MM:SSZ instant');
  if (!isDate(o.day)) fail('day must be a real YYYY-MM-DD date');
  checkStamp(o, fail);
  if (o.next_up != null && (typeof o.next_up !== 'string' || o.next_up.trim() === '' || o.next_up.length > 200)) fail('next_up must be a sentence of at most 200 characters, or null');
  if (!Array.isArray(o.markets) || o.markets.length === 0) fail('markets must be a non-empty list');
  const seen = new Set();
  o.markets.forEach((m, i) => {
    checkMarketMeta(m, `markets[${i}]`);
    for (const k of ['teams', 'best', 'min', 'n']) if (!Number.isInteger(m[k]) || m[k] < 0 || m[k] > 1000) fail(`markets[${i}].${k} must be an integer 0-1000`);
    if (!Array.isArray(m.top) || m.top.length > 3 || m.top.some((t) => !Array.isArray(t) || t.length !== 2 || t.some((s) => typeof s !== 'string' || s.trim() === '' || s.length > 80))) fail(`markets[${i}].top must be at most 3 [team, code] pairs`);
    if (seen.has(m.slug) || m.slug === CLUB) fail(`market slug ${m.slug} is duplicated or is the club`);
    seen.add(m.slug);
  });
  if (!Array.isArray(o.retired) || o.retired.some((s) => typeof s !== 'string' || !SLUG_RE.test(s) || seen.has(s) || s === CLUB)) fail('retired must be a list of slugs that are not curated markets');
  if (!Array.isArray(o.history) || o.history.some((h) => !isObj(h) || !SLUG_RE.test(h.slug) || !isDate(h.date) || !(daysBetween(h.date, o.day) > KEEP_DAYS))) fail(`history must be {slug, date} entries more than ${KEEP_DAYS} days back`);
  checkLive(o.club, 'streaks/v2/board.json club', { club: true });
  return o;
}

function checkMarketFile(o, slug, board) {
  const at = `streaks/v2/m/${slug}.json`;
  const fail = (m) => { throw new Error(`${at}: ${m}`); };
  if (!isObj(o) || o.v !== 2 || o.slug !== slug) fail('v must be 2 and slug must match the file name');
  checkMarketMeta(o, at);
  if (typeof o.own !== 'boolean') fail('own must be a boolean');
  if (o.day !== board.day) fail('day must equal board.json day');
  if (!isObj(o.states) || Object.entries(o.states).some(([d, s]) => !isDate(d) || !['dot', 'hollow'].includes(s))) fail('states must map dates to dot or hollow');
  if (!isObj(o.series) || Object.keys(o.series).sort().join() !== [...SERIES].sort().join()) fail(`series must have exactly ${SERIES.join(', ')}`);
  for (const s of SERIES) if (o.series[s] !== null) checkLive(o.series[s], `${at} series.${s}`);
  return o;
}

function checkDayFile(o, slug, date, board) {
  const at = `streaks/v2/d/${date}/${slug}.json`;
  const fail = (m) => { throw new Error(`${at}: ${m}`); };
  if (!isObj(o) || o.v !== 2 || o.slug !== slug || o.day !== date) fail('v must be 2, slug and day must match the path');
  checkMarketMeta(o, at);
  const back = daysBetween(date, board.day);
  if (back < 1 || back > KEEP_DAYS) fail(`day must be 1-${KEEP_DAYS} days before board.json day`);
  checkStamp(o, fail);
  if (!Number.isInteger(o.total) || o.total < 1 || o.total > 1000) fail('total must be an integer 1-1000');
  if (o.came_in !== null && !(Number.isInteger(o.came_in) && o.came_in >= 0 && o.came_in <= o.total)) fail('came_in must be an integer up to total, or null');
  for (const k of ['dropped', 'joined']) if (o[k] !== null && o[k] !== undefined && !(Number.isInteger(o[k]) && o[k] >= 0)) fail(`${k} must be a non-negative integer or null`);
  if (!Array.isArray(o.rows) || o.rows.length !== o.total) fail('rows must hold every row of the board');
  o.rows.forEach((r, i) => { try { checkRow(r, `rows[${i}]`); } catch (e) { fail(e.message); } });
  return o;
}

function checkGated(raw) {
  const fail = (m) => { throw new Error(`streaks/v2/gated.json: ${m}`); };
  let g;
  try { g = JSON.parse(raw); } catch (e) { fail(e.message); }
  if (!isObj(g) || g.v !== 1) fail('v must be 1');
  for (const k of ['iv', 'ct']) if (typeof g[k] !== 'string' || !B64_RE.test(g[k])) fail(`${k} must be base64`);
  if (Buffer.from(g.iv, 'base64').length !== 12) fail('iv must be 12 bytes');
  if (Buffer.from(g.ct, 'base64').length < 16) fail('ct is shorter than the GCM tag');
}

const readDir = async (dir) => {
  try { return await readdir(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
};
const readJson = async (file) => {
  let raw;
  try { raw = await readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; }
  try { return JSON.parse(raw); } catch (e) { throw new Error(`${file}: ${e.message}`); }
};

/**
 * Read <root>/streaks/v2. null when there is no board.json (no streak pages at all). Otherwise
 * { board, markets: Map slug -> file, days: [file], images: Set of "<kind>/<id>.<hash>", copies: [[from, rel-in-dist]], gated }.
 */
export async function readStreaks(root, warn = (m) => process.stderr.write(`${m}
`)) {
  const dir = join(root, 'streaks', 'v2');
  const board = await readJson(join(dir, 'board.json'));
  if (board === undefined) return null;
  checkBoard(board);
  const markets = new Map();
  for (const m of board.markets) {
    const f = await readJson(join(dir, 'm', `${m.slug}.json`));
    if (f === undefined) throw new Error(`streaks/v2/m/${m.slug}.json is missing (every curated market has one)`);
    markets.set(m.slug, checkMarketFile(f, m.slug, board));
  }
  const days = [];
  for (const date of (await readDir(join(dir, 'd'))).filter(isDate).sort()) {
    for (const file of (await readDir(join(dir, 'd', date))).sort()) {
      const slug = file.replace(/\.json$/, '');
      if (!file.endsWith('.json') || !markets.has(slug)) throw new Error(`streaks/v2/d/${date}/${file}: not a curated market's file`);
      days.push(checkDayFile(await readJson(join(dir, 'd', date, file)), slug, date, board));
    }
  }
  const images = new Set();
  const copies = [];
  for (const kind of ['team', 'league', 'flag']) {
    for (const f of (await readDir(join(dir, 'img', kind))).filter((x) => IMG_FILE_RE.test(x))) {
      const head = await readFile(join(dir, 'img', kind, f)).then((b) => b.subarray(0, 12).toString('latin1'));
      if (!/^RIFF[\s\S]{4}WEBP$/.test(head)) { warn(`warning: streaks/v2/img/${kind}/${f} is not a WebP; its rows show no image`); continue; }
      images.add(`${kind}/${f.slice(0, -5)}`);
      copies.push([join(dir, 'img', kind, f), `assets/streaks/${kind}/${f}`]);
    }
  }
  let gated = false;
  try {
    checkGated(await readFile(join(dir, 'gated.json'), 'utf8'));
    copies.push([join(dir, 'gated.json'), 'streaks/gated.json']); // the path functions/api/gate.js reads
    gated = true;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const data = { board, markets, days, images, copies, gated };
  const seen = [board.club, ...[...markets.values()].flatMap((m) => Object.values(m.series)), ...days];
  for (const r of seen.flatMap((b) => b?.rows ?? [])) {
    // A missing or broken image would show as a broken <img> with its alt text spilled on the card: the row shows none instead (cosmetic, so it never fails the build).
    for (const k of ['league_logo', 'flag', 'home_crest', 'away_crest']) if (r.f[k] !== null && !images.has(r.f[k])) { warn(`warning: streaks/v2 image ${r.f[k]} has no usable file; shown without it`); r.f[k] = null; }
  }
  return data;
}

// ------------------------------------------------------------------ rendering

const icon = (id, cls = 'ic') => `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;

/** bg.streaks.boards: the Boards pills. */
const boardsHtml = ({ club = false, hub = false }) => `<div class="bg-status" role="group" aria-label="Boards"><a class="bg-tool" href="/streaks/" aria-pressed="${!club && hub}">All markets</a><a class="bg-tool" href="/streaks/10-10-club/" aria-pressed="${club}">10/10 club</a></div>`;
const toolbar = (inner) => `<div class="bg-toolbar sk-filters mt-16">${inner}</div>`;
const pageBody = (inner) => `<div class="sk-main">
${inner}
</div>
${AGE}`;

/** The app's breadcrumb: the Back chip and the trail, Home first. */
function crumbs(trail) {
  const all = [['Home', '/'], ...trail];
  const up = all.slice(0, -1).map((c) => c[1]).filter((p) => p !== null).at(-1);
  const nav = all.map(([label, path], i) => (i === all.length - 1 ? `<span aria-current="page">${escHtml(label)}</span>` : `<a href="${escAttr(path)}">${escHtml(label)}</a><span aria-hidden="true">›</span>`)).join('');
  return `<div class="fd-backbar"><a class="bg-back" href="${escAttr(up)}"><span aria-hidden="true">&lsaquo;</span> Back</a></div><nav class="fd-crumb" aria-label="Breadcrumb">${nav}</nav>`;
}

/** bg.pick_foot + bg.dropdown around the league list (the League picker). */
function leaguePicker(leagues) {
  const body = `<label class="bg-pick__search">${icon('i-search')}<input type="search" autocomplete="off" spellcheck="false" placeholder="Search ${leagues.length} leagues" aria-label="Search leagues" data-picker-search></label>
<div class="bg-pick__list" role="group" aria-label="Leagues">${leagues.map(([id, name, n]) => `<label class="bg-pick__opt"><input type="checkbox" checked data-league="${id}"><span class="bg-pick__name">${escHtml(name)}</span><span class="sk-pc">${n}</span></label>`).join('')}</div>
<div class="bg-pick__foot v5-scfoot"><div class="bg-pick__actions"><button type="button" class="bg-btn bg-btn--quiet" data-scope-none>Clear all</button><button type="button" class="bg-btn bg-btn--quiet" data-scope-all>Select all</button></div><button type="button" class="bg-btn bg-btn--primary" data-dd-close>Apply Filter</button></div>`;
  return `<div class="bg-dd" data-dd data-dd-float data-dd-sheet>
  <button class="bg-tool" type="button" data-dd-trigger data-picker="leagues" aria-expanded="false" aria-controls="bg-pick-leagues">${icon('i-globe', 'ic ic--s')} <span data-dd-label>Leagues</span> <span class="bg-tool__count" data-picker-count hidden></span></button>
  <div class="bg-dd__panel" id="bg-pick-leagues" role="group" aria-labelledby="bg-pick-leagues-t" data-dd-panel data-picker-panel="leagues" hidden>
    <div class="bg-dd__head"><h2 class="bg-menu__title" id="bg-pick-leagues-t">Leagues</h2><span class="bg-pick__sub" data-picker-sub></span><button class="bg-menu__close bg-dd__x" type="button" data-dd-close aria-label="Close">${icon('i-x', 'ic ic--s')}</button></div>
    <div class="bg-pick__body" data-dd-body data-picker-body>${body}</div>
  </div>
</div>`;
}

/** bg.date_row: 7 day pills, the paging arrows and "Pick a date"; the states are static (data-states-url is empty). */
function dateRow({ today, day, states, root }) {
  const stateOf = (iso) => (states[iso] === undefined ? null : { m: states[iso], a: states[iso] === 'hollow' ? 'Today’s board' : 'A finished board' });
  const near = Object.fromEntries(Object.keys(states).sort().filter((k) => Math.abs(daysBetween(day, k)) <= 8).map((k) => [k, { ...stateOf(k), t: null }]));
  const home = day >= addDays(today, -5) && day <= addDays(today, 1);
  const from = home ? addDays(today, -5) : addDays(day, -3);
  const pills = Array.from({ length: 7 }, (_, i) => {
    const iso = addDays(from, i);
    const st = stateOf(iso) ?? { m: 'unknown', a: '' };
    const c = d3(iso);
    const lbl = `${DOW[c.getUTCDay()]} ${c.getUTCDate()} ${MON[c.getUTCMonth()]}${st.a !== '' ? `, ${st.a}` : ''}`;
    const fig = st.m !== 'unknown' && iso <= today ? '–' : '';
    return `<a class="bg-day" href="${escAttr(`${root}${iso === today ? '' : `${iso}/`}`)}" data-date="${iso}" data-days="${st.m}"${iso === today ? ' data-today=""' : ''}${iso === day ? ' aria-current="date"' : ''} aria-label="${escAttr(lbl)}" title="${escAttr(st.a)}"><span class="bg-day__dow">${DOW[c.getUTCDay()]}</span><span class="bg-day__dm"><span class="bg-day__num">${c.getUTCDate()}</span><span class="bg-day__mon">${MON[c.getUTCMonth()].slice(0, 3)} ’${String(c.getUTCFullYear()).slice(2)}</span></span><span class="bg-day__st"><span class="bg-day__state"></span><span class="bg-day__pct">${fig}</span></span></a>`;
  }).join('\n      ');
  return `  <div class="bg-dates mt-16" data-datepicker data-path="${escAttr(root)}" data-base=""
       data-today="${today}" data-selected="${day}" data-floor="${addDays(today, -KEEP_DAYS)}" data-ceiling="${today}"
       data-panel="#bg-calendar" data-states="${escAttr(JSON.stringify(near))}" data-states-url="">
    <button class="bg-dates__nav" type="button" data-dstep="-1" aria-label="Previous day">${icon('i-left')}</button>
    <button class="bg-dates__nav" type="button" data-step="-1" aria-label="Earlier days">${icon('i-left')}</button>
    <div class="bg-dates__strip" data-strip${home ? (day > today ? ' data-home="next"' : ' data-home') : ''} role="group" aria-label="Choose a day">
      ${pills}
    </div>
    <button class="bg-dates__nav" type="button" data-step="1" aria-label="Later days">${icon('i-right')}</button>
    <button class="bg-dates__nav" type="button" data-dstep="1" aria-label="Next day">${icon('i-right')}</button>
    <button class="bg-dates__month" type="button" data-openmonth data-menu="#bg-calendar" data-menu-align="end" aria-label="Pick a date">
      ${icon('i-cal')} <span>Pick a date</span>
    </button>
  </div>`;
}

/** bg.date_panel with the streak boards' own key. */
const datePanel = () => `<div class="bg-menu bg-menu--cal" id="bg-calendar" popover role="dialog" data-menu-focus="self" aria-labelledby="bg-cal-title">
  <div class="bg-menu__head bg-menu__head--row">
    <h2 class="bg-menu__title" id="bg-cal-title">Pick a date</h2>
    <button class="bg-menu__close" type="button" data-closepanel aria-label="Close">${icon('i-x', 'ic ic--s')}</button>
  </div>
  <div class="bg-cal__bar">
    <button class="bg-dates__nav" type="button" data-month="-1" aria-label="Previous month">${icon('i-left')}</button>
    <span class="bg-cal__spacer"></span>
    <button class="bg-dates__nav" type="button" data-month="1" aria-label="Next month">${icon('i-right')}</button>
  </div>
  <div class="bg-cal__months" data-calgrid></div>
  <div class="bg-cal__key">
    <span><i data-days="dot"></i> A finished board, with its results</span>
    <span><i data-days="hollow"></i> Today’s board</span>
  </div>
</div>`;

/** The members-only frame (bg.unlock_panel) with the teaser's founders form in place of Sign in / Create free account. */
function lockFrame(locked, { n, scope, gated }) {
  const heading = `${locked.count} more ${locked.count === 1 ? 'team ranks' : 'teams rank'} above these`;
  return `<div class="bg-unlock-stage" data-lock><div class="bg-unlock-stage">
<div class="bg-unlock__sk" aria-hidden="true"><div></div><div></div><div></div><div></div><div></div></div>
<section class="bg-unlock" aria-labelledby="bg-unlock-h">
  <span class="bg-unlock__badge">${icon('i-lock', 'ic ic--xs')}BetGaffer Founder Program</span>
  <h2 id="bg-unlock-h">${escHtml(heading)}</h2>
  <p class="sk-hook">${escHtml(hookLine(locked, n, scope))}</p>
  <p class="sk-places mono" data-waitlist-places="long" hidden></p>
  <p data-figure="offer">Founders get ${OFFER}.</p>
  ${waitlistForm({ idPrefix: 'sk', places: false })}
  ${gated ? '<p class="sk-lock__alt">Already on the list? Enter the same email and the board opens.</p>' : ''}
</section>
</div></div>`;
}

/** The market page and the club page share this: hero lines come from `head`, the cards and the frame from the board; the free cards come first, the frame below them (operator 12-25). */
function boardBody({ head, metaTail, b, ctx, past, empty, tool, about }) {
  const rows = b?.rows ?? [];
  const n = rows[0]?.pick.n ?? ctx.n;
  const meta = b && b.updated !== '' ? `<p class="sk-meta">Updated <b>${escHtml(b.updated)} Lagos</b> · ${fmtDay(ctx.day)} · ${metaTail(n)}${b.dropped > 0 ? ` · ${b.dropped} dropped off since yesterday` : ''}${b.joined > 0 ? ` · ${b.joined} new today` : ''}</p>` : '';
  const locked = !past && b?.locked;
  // D795 (the app's twin): when the next day's boards go up (board.json next_up); in the hero over a saved board, in place of the empty line when none is saved
  const up = !past && ctx.next ? escHtml(ctx.next) : '';
  const none = !b || b.updated === '';   // never on a split: a split with no board has no team on a run (StreakBoard saves none)
  const list = rows.length || locked ? `<ol class="bg-fixtures" role="list" aria-label="${escAttr(ctx.listLabel)}" data-rows>${rows.map((r) => cardHtml(r, { market: ctx.market, venue: ctx.venue, showMarket: ctx.showMarket, live: !past })).join('')}</ol>`
    : up && none && !ctx.split ? `<p class="sk-empty sk-next">${up} <a href="/streaks/">See the other boards</a>.</p>` : `<p class="sk-empty">${empty}</p>`;
  return `${head(meta + (up && !none ? `
    <p class="sk-meta sk-next">${up.replace(/\d\d:\d\d/, '<b>$&</b>')}</p>` : ''))}
${b?.geo ? `<p class="sk-geo">${escHtml(b.geo)}</p>` : ''}
${tool}
${past && b ? `<p class="sk-done__line">${b.came_in === null ? 'This board has finished.' : `This board has finished. <b>${b.came_in} of ${b.total} streaks came in.</b>`}</p>\n` : ''}${list}
${locked ? `${lockFrame(b.locked, { n, scope: ctx.scope, gated: ctx.gated })}\n` : ''}${about}`;
}

/**
 * Everything the build needs from the streaks data.
 * @param {object} s  readStreaks() result
 * @param {{origin: string, scripts: object}} o  scripts: the same-origin module paths build.mjs knows
 * @returns {{pages: object[], indexed: string[], lastmod: string, llms: string, redirects: string, copies: Array, lds: object[]}}
 */
export function renderStreaks({ board: b, markets, days, copies, gated }, { origin, scripts }) {
  const pages = [];
  const indexed = [];
  const lds = [GATED_LD];
  // foundingPlaces (operator 12-21): every streak page counts the real waitlist places left, never a flat 500; waitlist.js fills it.
  // bannerBelow (operator 12-25): the free streaks come first, the founding card after them.
  const shell = { styles: ['/assets/css/streaks-app.css'], bodyAttrs: { 'data-view': 'list' }, bodyStart: PREPAINT + SPRITE, ogImage: OG_DEFAULT, foundingPlaces: true, bannerBelow: true };

  // Hub.
  const teams = b.markets.reduce((s, m) => s + m.teams, 0);
  const groups = new Map();
  for (const m of b.markets) groups.set(FAMILIES[m.family] ? m.family : 'other', [...(groups.get(FAMILIES[m.family] ? m.family : 'other') ?? []), m]);
  const order = Object.keys(FAMILIES).filter((k) => groups.has(k));
  const hubLd = { '@context': 'https://schema.org', '@type': 'ItemList', name: 'Football streaks today', numberOfItems: b.markets.length,
    itemListElement: b.markets.map((m, i) => ({ '@type': 'ListItem', position: i + 1, name: `${m.name}: ${m.teams} on a run`, url: `${origin}/streaks/${m.slug}/` })) };
  if (teams > 0) lds.push(hubLd);
  const fam = (k) => `<section class="sk-fam" id="${k}"><h2 class="sk-fam__h">${escHtml(FAMILIES[k])} <span>${groups.get(k).length} ${groups.get(k).length === 1 ? 'market' : 'markets'}</span></h2>
    <ul class="sk-mgrid" role="list">${groups.get(k).map((m) => `
      <li class="sk-mcard"><a href="/streaks/${escAttr(m.slug)}/"><span class="sk-mcard__eye">${escHtml(FAMILIES[k])}</span><b class="sk-mcard__t">${escHtml(m.name)}</b>
        <span class="sk-mcard__n"><b>${m.teams}</b> ${m.teams === 1 ? 'team' : 'teams'} on a run today · best run <b>${m.best}</b></span>
        <span class="sk-mcard__top">${m.top.map(([t, code]) => `<span class="sk-chip"><i aria-hidden="true">${escHtml(code)}</i>${escHtml(t)}</span>`).join('')}</span>
        <span class="sk-mcard__go">See the board ›</span></a></li>`).join('')}</ul></section>`;
  pages.push({
    path: '/streaks/',
    title: 'Football streaks today: teams on a run, by market',
    fullTitle: 'Football streaks today: teams on a run, by market | BetGaffer',
    description: 'Every football market with teams on a run today: how many of their last 10 graded matches they came in, and our chance for their next game.',
    noindex: teams === 0,
    body: pageBody(`${crumbs([['Streaks', '/streaks/']])}
  <div class="sk-hero">
    <p class="t-lbl">Streaks</p>
    <h1 class="sk-h1">Teams on a run, by market</h1>
    <p class="sk-lede">Every market where teams came in for the same bet in their recent graded matches. Pick a market to see its teams and their next match.</p>
    ${b.updated !== '' ? `<p class="sk-meta">Updated <b>${escHtml(b.updated)} Lagos</b> · ${fmtDay(b.day)} · Last 10 graded matches</p>` : ''}
    ${b.next_up ? `<p class="sk-meta sk-next">${escHtml(b.next_up).replace(/\d\d:\d\d/, '<b>$&</b>')}</p>` : ''}
  </div>
  ${b.geo ? `<p class="sk-geo">${escHtml(b.geo)}</p>` : ''}
  ${toolbar(boardsHtml({ hub: true }))}
  <nav class="sk-jump" aria-label="Market families">${order.map((k) => `<a class="bg-tool" href="#${k}">${escHtml(FAMILIES[k])}</a>`).join('')}</nav>
  ${order.map(fam).join('\n  ')}`),
    jsonLd: teams > 0 ? [hubLd] : [],
    scripts: [scripts.waitlist],
    ...shell,
  });
  if (teams > 0) indexed.push('/streaks/');

  // Club.
  const c = b.club;
  const clubHead = (meta) => `${crumbs([['Streaks', '/streaks/'], ['10/10 club', '/streaks/10-10-club/']])}
  <div class="sk-hero">
    <p class="t-lbl">Today’s board</p>
    <h1 class="sk-h1">10/10 club: teams on a perfect run</h1>
    <p class="sk-lede">Teams that came in for the same market in every one of their recent graded matches, with our chance for their next game.</p>
    ${meta}
  </div>`;
  pages.push({
    path: `/streaks/${CLUB}/`,
    title: '10/10 club: teams that came in every time',
    fullTitle: '10/10 club: teams that came in every time | BetGaffer',
    description: `Teams that came in for the same market in all of their last ${c.rows[0]?.pick.n ?? 10} graded matches, with our chance for their next game.`,
    noindex: true,
    body: pageBody(boardBody({
      head: clubHead,
      metaTail: () => 'Across all markets · matches drop off at kick-off',
      b: c,
      ctx: { day: b.day, n: 10, listLabel: 'Teams on a perfect run', market: '', venue: '', showMarket: true, scope: 'team', gated, next: b.next_up },
      past: false,
      empty: 'Nobody is on a perfect run today. <a href="/streaks/">See the other boards</a>.',
      tool: toolbar(boardsHtml({ club: true })),
      about: '',
    })),
    scripts: [scripts.waitlist, scripts.streaks],
    mainData: { board: CLUB },
    ...(c.locked ? { jsonLd: [GATED_LD] } : {}),
    ...shell,
  });

  // Market pages: today's last-10 board, the 5 splits, and the finished days.
  const dayFiles = Map.groupBy(days, (d) => d.slug);
  for (const [slug, m] of markets) {
    const name = m.name;
    const plain = name.replace(/^Matches: /, ''); // titles and headings name the market plainly: never "Matches: X: teams on a run" (6c/Legal 12-21)
    const todayRoot = `/streaks/${slug}/`;
    const statesOf = m.states;
    for (const series of SERIES) {
      const s = m.series[series];
      const split = series !== 'last-10';
      const w = series.startsWith('last-5') ? 5 : 10;
      const venue = series.endsWith('-home') ? 'at home' : series.endsWith('-away') ? 'away' : '';
      const v = series.endsWith('-home') ? 'home' : series.endsWith('-away') ? 'away' : 'any';
      const to = (win, vv) => `${todayRoot}${win === 10 && vv === 'any' ? '' : `last-${win}${vv === 'any' ? '' : `-${vv}`}/`}`;
      const path = split ? `${todayRoot}${series}/` : todayRoot;
      pages.push(marketPage({
        path, slug, name, m, s, series, split, venue, w, v, to, root: todayRoot, today: b.day, past: false, day: b.day, gated, scripts, shell, next: b.next_up,
        trail: [['Streaks', '/streaks/'], [plain, todayRoot]],
        title: `${plain} streaks today${split ? `, last ${w} ${{ home: 'home ', away: 'away ', any: '' }[v]}matches` : ''}: teams on a run | BetGaffer`,
        noindex: split || !s || s.total === 0,
        board: split ? `${slug}/${series}` : slug,
      }));
      if (!split && s && s.total > 0) indexed.push(todayRoot);
    }
    for (const d of dayFiles.get(slug) ?? []) {
      pages.push(marketPage({
        path: `${todayRoot}${d.day}/`, slug, name, m, s: d, series: 'last-10', split: false, venue: '', w: 10, v: 'any', to: () => todayRoot, root: todayRoot, today: b.day, past: true, day: d.day, gated, scripts, shell,
        trail: [['Streaks', '/streaks/'], [plain, todayRoot], [fmtDmy(d.day), `${todayRoot}${d.day}/`]],
        title: `${plain} streaks, ${fmtDmy(d.day)}: teams on a run | BetGaffer`,
        noindex: true,
        board: null,
      }));
    }
  }

  const have = new Set(pages.map((p) => p.path));
  const redirects = [
    ...b.retired.flatMap((s) => [`/streaks/${s}/ /streaks/ 301`, `/streaks/${s} /streaks/ 301`]),
    `/streaks/${CLUB}/:day /streaks/${CLUB}/ 301`, `/streaks/${CLUB}/:day/ /streaks/${CLUB}/ 301`,
    ...b.history.flatMap((h) => (have.has(`/streaks/${h.slug}/${h.date}/`) ? [] : [`/streaks/${h.slug}/${h.date}/ /streaks/ 301`, `/streaks/${h.slug}/${h.date} /streaks/ 301`])),
  ];
  const llms = `## Streaks\n\n- [Streaks](${origin}/streaks/): teams on a run for the same market in their recent graded matches\n`
    + b.markets.map((m) => `- [${m.name}](${origin}/streaks/${m.slug}/): teams that came in for this market in their recent graded matches\n`).join('')
    + '\n';
  return { pages, indexed, lastmod: b.generated_at, llms, redirects: `${redirects.join('\n')}\n`, copies, lds };
}

/** One /streaks/<slug>/…/ page: today's board, a split, or a finished day (the app's market page). */
function marketPage({ path, slug, name, m, s, series, split, venue, w, v, to, root, today, past, day, gated, scripts, shell, trail, title, noindex, board, next }) {
  const rows = s?.rows ?? [];
  // A match market's page words its market plainly (the app, W8 12-21); its cards keep the full name ("Matches: …") as their selection label.
  const plain = name.replace(/^Matches: /, '');
  const lg = new Map();
  for (const r of rows) lg.set(r.f.league_id, [r.f.league_id, r.f.league, (lg.get(r.f.league_id)?.[2] ?? 0) + 1]);
  const leagues = [...lg.values()].sort((x, y) => y[2] - x[2] || x[1].localeCompare(y[1]));
  const seg = (label, href, on) => `<a href="${escAttr(href)}" aria-pressed="${on}">${escHtml(label)}</a>`;
  const tool = `<div class="sk-nav">
    <div class="bg-toolbar sk-filters mt-16">
      ${boardsHtml({})}
      ${leagues.length > 1 ? leaguePicker(leagues) : ''}
      ${past ? '' : `<div class="bg-seg bg-seg--picks sk-seg" role="group" aria-label="Record">${seg('Last 10', to(10, v), w === 10)}${seg('Last 5', to(5, v), w === 5)}</div>
      <div class="bg-seg bg-seg--picks sk-seg" role="group" aria-label="Venue">${seg('Any', to(w, 'any'), v === 'any')}${seg('Home', to(w, 'home'), v === 'home')}${seg('Away', to(w, 'away'), v === 'away')}</div>`}
    </div>
    <div class="bg-nav sk-daynav">
${dateRow({ today, day, states: m.states, root })}
    </div>
  </div>`;
  const body = boardBody({
    metaTail: (n) => `Last ${n} graded matches${venue === '' ? '' : ` ${venue}`}${past ? '' : ' · matches drop off at kick-off'}`,
    head: (meta) => `${crumbs(trail)}
  <div class="sk-hero">
    <p class="t-lbl">${past ? fmtDowDmy(day) : 'Today’s board'}</p>
    <h1 class="sk-h1">${escHtml(`${plain}: teams ${m.scope === 'match' ? 'whose matches are on a run' : 'on a run'}`)}</h1>
    <p class="sk-lede">Teams ${m.scope === 'match' ? 'whose matches' : 'that'} came in for ${escHtml(plain)} in their recent graded matches${m.own ? ', with their record.' : ', with our chance for their next game.'}</p>
    ${meta}
  </div>`,
    b: s,
    ctx: { day, n: w, listLabel: 'Teams on a run', market: name, venue, showMarket: false, scope: m.scope, gated, next, split },
    past,
    empty: `${split ? 'No team is on a run here today.' : s === null ? 'Today’s board isn’t up yet.' : 'This board has finished.'} <a href="/streaks/">See the other boards</a>.`,
    tool,
    about: `<section class="sk-about"><h2>How to read this board</h2>
    <p>Each card is the team’s next match. The flame line shows its last graded matches for ${escHtml(plain)}, a filled dot for every match where it came in, and how many in a row it is on right now.</p>
    <p>${m.own ? 'These cards show the team’s record only, not a prediction.' : 'The percentage is our chance for that match.'} A team leaves the board at kick-off, and the next day’s board goes up the night before.</p></section>
  ${datePanel()}`,
  });
  return {
    path,
    title: title.replace(/ \| BetGaffer$/, ''),
    fullTitle: title,
    description: `Teams on a run for ${plain}: how many of their last 10 graded matches they came in${m.own ? ', with their record only.' : ', and our chance for their next game.'}`,
    noindex,
    body: pageBody(body),
    scripts: [scripts.waitlist, scripts.menu, scripts.dropdown, scripts.datepicker, scripts.streaks],
    ...(board ? { mainData: { board, market: name, venue } } : {}),
    ...(s?.locked && !past ? { jsonLd: [GATED_LD] } : {}),
    ...shell,
  };
}
