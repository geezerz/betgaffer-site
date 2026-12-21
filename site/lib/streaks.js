// The /streaks pages: streaks/board.json (the public part of the day's boards, written into the repo
// by the publisher) -> validated -> hub, market pages, dated 10/10 club day pages, sitemap lastmod,
// llms.txt section, _redirects. BUILD ONLY. Like the blog, the section exists only when its data does:
// no board.json, no pages. A bad file throws and fails the build, exactly as a bad day file does.
//
// The rows past the free ones are never in this HTML: streaks/gated.json is AES-GCM ciphertext that
// the build copies unchanged, and functions/api/gate.js opens it for a visitor on the founders list.

import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { escAttr, escHtml } from './esc.js';
import { DISCOUNT_PCT, PLAN_CREDITS_PCT, TOTAL_PLACES } from './founding.js';
import { fmtLong } from './blog.js';
import { OG_DEFAULT } from './layout.js';
import { fmtInt, plural } from './num.js';
import { addDays, fmtDayLong, isDate, isIsoZ, lagosParts } from './time.js';
import { checkRow, initials, NO_CHANCE, SLUG_RE, whenText } from './streak-row.js';
import { waitlistForm } from './waitlist-form.js';

/** The JSON-LD marking the gated part of a page (paywalled-content structured data). One fixed object,
 *  so build.mjs pins one CSP hash for it. */
export const GATED_LD = Object.freeze({
  '@context': 'https://schema.org',
  '@type': 'WebPage',
  isAccessibleForFree: false,
  hasPart: Object.freeze({ '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.sk-gated' }),
});

/** The known series: an unknown one in board.json fails the build, because its copy would be missing. */
const SERIES = Object.freeze({
  '10-10-club': {
    label: '10/10 club',
    blurb: '10 of their last 10',
    lede: (dow) => `Every team below came in for its market in all of its last 10 graded matches. Here is our chance for ${dow}.`,
  },
});
const DOW_LONG = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
const CREST_FILE_RE = /^(\d{1,9}\.[0-9a-f]{8})\.webp$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const HUB_BOARDS = 12; // boards on the hub
const HISTORY_DAYS = 14; // a finished day page stays this long, so a caption link never 404s
const AGE = '<p class="sk-age">18+ · We are not a bookmaker. We take no bets.</p>';
const LOCK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const dayName = (date) => DOW_LONG[fmtDayLong(date).slice(0, 3)];
const dayTitle = (date) => `${dayName(date)} ${fmtLong(date).split(' ').slice(0, 2).join(' ')}`;
const dayShort = (date) => fmtDayLong(date).split(' ').slice(0, 3).join(' ');
const teams = (n) => plural(n, 'team', 'teams');

// ------------------------------------------------------------------ reading and validating

function validateBoard(o) {
  const fail = (m) => { throw new Error(`streaks/board.json: ${m}`); };
  if (!isObj(o) || o.v !== 1) fail('v must be 1');
  for (const k of ['generated_at', 'saved_at']) if (!isIsoZ(o[k])) fail(`${k} must be a YYYY-MM-DDTHH:MM:SSZ instant`);
  const list = (v, at) => (Array.isArray(v) ? v : fail(`${at} must be an array`));
  const slug = (v, at) => { if (typeof v !== 'string' || !SLUG_RE.test(v)) fail(`${at} must match ${SLUG_RE}`); };
  const seen = new Set();
  const once = (id) => { if (seen.has(id)) fail(`${id} appears twice`); seen.add(id); };
  const board = (b, at, { key, slugKeys }) => {
    if (!isObj(b)) fail(`${at} must be an object`);
    for (const k of slugKeys) slug(b[k], `${at}.${k}`);
    once(key(b));
    list(b.rows, `${at}.rows`).forEach((r, i) => { try { checkRow(r, `${at}.rows[${i}]`); } catch (e) { fail(e.message); } });
    if (!Number.isInteger(b.total) || b.total < b.rows.length || b.total > 1000) fail(`${at}.total must be an integer from rows.length to 1000`);
  };
  list(o.markets, 'markets').forEach((m, i) => {
    board(m, `markets[${i}]`, { key: (b) => `market ${b.slug}`, slugKeys: ['slug'] });
    if (typeof m.label !== 'string' || m.label.trim() === '' || m.label.length > 80) fail(`markets[${i}].label must be a non-empty string`);
  });
  list(o.series, 'series').forEach((s, i) => {
    board(s, `series[${i}]`, { key: (b) => `series ${b.series}/${b.day}`, slugKeys: ['series', 'day'] });
    if (!Object.hasOwn(SERIES, s.series)) fail(`series[${i}].series ${JSON.stringify(s.series)} is not a known series`);
    if (!isDate(s.date)) fail(`series[${i}].date must be a real YYYY-MM-DD date`);
    // the board's last kickoff, gated rows included: free rows alone would finish a day whose locked rows are still to play
    if (!isIsoZ(s.last_ko) || s.rows.some((r) => r.ko > s.last_ko)) fail(`series[${i}].last_ko must be an instant no earlier than any row's ko`);
  });
  list(o.history, 'history').forEach((h, i) => {
    if (!isObj(h)) fail(`history[${i}] must be an object`);
    slug(h.series, `history[${i}].series`);
    slug(h.day, `history[${i}].day`);
    if (!Object.hasOwn(SERIES, h.series)) fail(`history[${i}].series ${JSON.stringify(h.series)} is not a known series`);
    if (!isDate(h.date)) fail(`history[${i}].date must be a real YYYY-MM-DD date`);
  });
  for (const m of o.markets) if (Object.hasOwn(SERIES, m.slug)) fail(`market slug ${m.slug} is also a series`);
  // Optional (the feed adds them; an older board has none): the app's dated GEO sentence, and whether today's board was saved.
  for (const [at, x] of [['board', o], ...o.markets.map((m, i) => [`markets[${i}]`, m]), ...o.series.map((s, i) => [`series[${i}]`, s])]) {
    if (x.geo != null && (typeof x.geo !== 'string' || x.geo.trim() === '' || x.geo.length > 400)) fail(`${at}.geo must be a sentence of at most 400 characters, or null`);
  }
  for (const [i, m] of o.markets.entries()) if (m.saved !== undefined && typeof m.saved !== 'boolean') fail(`markets[${i}].saved must be a boolean`);
  return o;
}

function validateGated(raw) {
  const fail = (m) => { throw new Error(`streaks/gated.json: ${m}`); };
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

/**
 * Read <root>/streaks. null when there is no board.json (no streak pages at all). Otherwise
 * { board, crests: Set of "<id>.<hash>", copies: [[from, rel-in-dist]], gated: whether gated.json ships }.
 */
export async function readStreaks(root) {
  const dir = join(root, 'streaks');
  let raw;
  try { raw = await readFile(join(dir, 'board.json'), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  let board;
  try { board = JSON.parse(raw); } catch (e) { throw new Error(`streaks/board.json: ${e.message}`); }
  validateBoard(board);
  const files = (await readDir(join(dir, 'crests'))).filter((f) => CREST_FILE_RE.test(f));
  const copies = files.map((f) => [join(dir, 'crests', f), `assets/crests/${f}`]);
  try {
    validateGated(await readFile(join(dir, 'gated.json'), 'utf8'));
    copies.push([join(dir, 'gated.json'), 'streaks/gated.json']);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return { board, crests: new Set(files.map((f) => CREST_FILE_RE.exec(f)[1])), copies, gated: copies.some(([, to]) => to === 'streaks/gated.json') };
}

// ------------------------------------------------------------------ rendering

function rowHtml(r, crests, withMarket) {
  const crest = r.crest !== null && crests.has(r.crest)
    ? `<img class="sk__crest" src="/assets/crests/${escAttr(r.crest)}.webp" alt="" width="36" height="36" loading="lazy">`
    : `<span class="sk__init" aria-hidden="true">${escHtml(initials(r.team))}</span>`;
  const dots = [...r.last].map((c) => (c === 'W' ? '<i></i>' : '<i class="l"></i>')).join('');
  return `<li class="sk" data-ko="${escAttr(r.ko)}">${crest}
<span class="sk__team">${escHtml(r.team)}</span>
${r.prob === null ? `<span class="sk__chance sk__chance--none">${escHtml(NO_CHANCE)}</span>` : `<span class="sk__chance" data-figure="streak-prob"><b>${r.prob}%</b> <span>our chance</span></span>`}
<span class="sk__next">${withMarket ? `${escHtml(r.market)} · ` : ''}Next: ${escHtml(r.home)} v ${escHtml(r.away)} · <time datetime="${escAttr(r.ko)}">${escHtml(whenText(r.ko))}</time> Lagos</span>
<span class="sk__rec"><span class="sk__dots" role="img" aria-label="Last ${r.n} graded: ${r.hits} of ${r.n}">${dots}</span><span class="sk__frac">${r.hits}/${r.n}</span>${r.run > 0 ? `<span class="sk__run">${r.run} in a row</span>` : ''}</span></li>`;
}

// No whitespace inside, so a list with no rows is :empty (streaks.css hides it) and streaks.js can append to it.
const listHtml = (rows, crests, withMarket) => `<ul class="sk-list" role="list" data-rows>${rows.map((r) => rowHtml(r, crests, withMarket)).join('')}</ul>`;

const OFFER = `${DISCOUNT_PCT}% off subscription payments while they stay subscribed, plus ${PLAN_CREDITS_PCT}% more plan Credits`;

function ctaHtml(id, formPrefix = 'sk') {
  return `<section class="sk-cta" aria-labelledby="cta-${id}">
<p class="t-lbl">Founding members · ${fmtInt(TOTAL_PLACES)} places</p>
<h2 id="cta-${id}">Be one of our first ${fmtInt(TOTAL_PLACES)} members</h2>
<p data-figure="offer">Founding members get ${OFFER}, early access to new features and priority support.</p>
${waitlistForm({ idPrefix: formPrefix, places: false })}
</section>`;
}

function lockHtml(id, headline, gated) {
  // Without gated.json no join opens the board (DROP 1: the unlock ships with the D1 waitlist), so the card promises nothing it can't do.
  const open = gated
    ? `<h2 id="lk-${id}">Join the founders list to see the full board</h2>
<p data-figure="offer">The board opens straight away on this device. Founding members also get ${OFFER}.</p>
${waitlistForm({ idPrefix: 'sk', places: false })}
<p class="sk-lock__alt">Already on the list? Enter the same email and the board opens.</p>`
    : `<h2 id="lk-${id}">Join the founders list</h2>
<p data-figure="offer">Founding members get ${OFFER}.</p>
${waitlistForm({ idPrefix: 'sk', places: false })}`;
  return `<section class="sk-lock sk-gated" data-lock aria-labelledby="lk-${id}">
<p class="sk-lock__n">${LOCK_ICON}${escHtml(headline)}</p>
${open}
</section>`;
}

// h = 'h2' inside a live page's hidden finished block, so a page never carries two <h1>.
const finishedHtml = (series, date, formPrefix, h = 'h1') => `<div class="sk-done"><p class="t-lbl">${escHtml(`${SERIES[series].label} · ${dayTitle(date)}`)}</p><${h} class="t-d1">This board has finished</${h}>
<p class="sk-lede">${escHtml(`Every match on ${dayName(date)}'s board has kicked off. Today's board is up now.`)}</p>
<p class="sk-done__act"><a class="bg-btn bg-btn--primary" href="/streaks/">See today's board</a></p></div>
${ctaHtml(`${series}-${date}`, formPrefix)}`;

/** The app's dated GEO sentence (answer engines quote it), when the feed sent one. */
const geoHtml = (geo) => (geo ? `\n<p class="sk-geo">${escHtml(geo)}</p>` : '');

const explainer = (label) => `<section class="sk-about" aria-labelledby="about-h">
<h2 id="about-h">How to read this board</h2>
<p>${escHtml(`This board lists teams that came in for ${label} in their recent graded matches. Each row shows the team's last graded matches as dots, a filled dot for every match where it came in, and how many in a row it is on right now.`)}</p>
<p>The percentage is our chance for the team's next match. A team leaves the board at kick-off, and a new board goes up every morning.</p>
</section>`;

/**
 * Everything the build needs from the streaks data.
 * @param {{board: object, crests: Set<string>, copies: Array, gated?: boolean}} s  readStreaks() result
 * @param {{waitlist: string, streaks: string}} scripts  the two script paths (build.mjs's SCRIPT)
 * @returns {{pages: object[], indexed: string[], lastmod: string, llms: string, redirects: string, copies: Array}}
 */
export function renderStreaks({ board: b, crests, copies, gated = false }, { origin, scripts }) {
  const genMs = Date.parse(b.generated_at);
  const genDate = lagosParts(b.generated_at).date;
  const u = lagosParts(b.saved_at);
  const updated = `Updated <b>${u.hm} Lagos</b> · ${u.dow} ${u.day} ${u.mon}`;
  const gatedLd = { jsonLd: [GATED_LD] };
  const pages = [];
  const indexed = [];

  const historyIds = new Set(b.history.map((h) => `${h.series}/${h.day}`));
  const dayMeta = (series, date) => ({
    title: `${SERIES[series].label}: ${dayTitle(date)}`,
    description: `The ${SERIES[series].label} board for ${dayTitle(date)}: teams on a run, with our chance for their next game.`,
    noindex: true,
    ogImage: OG_DEFAULT,
  });
  const finishedPage = (series, day, date) => pages.push({
    path: `/streaks/${series}/${day}/`,
    ...dayMeta(series, date),
    body: `<p class="sk-crumbs"><a href="/streaks/">Streaks</a> / ${escHtml(SERIES[series].label)}</p>\n${finishedHtml(series, date, 'sk')}\n${AGE}`,
    scripts: [scripts.waitlist],
  });

  // Day pages: live rows + lock, or the finished state (history, or the board's last kickoff has passed).
  const live = [];
  for (const s of b.series) {
    const id = `${s.series}/${s.day}`;
    if (historyIds.has(id) || Date.parse(s.last_ko) <= genMs) {
      finishedPage(s.series, s.day, s.date);
      continue;
    }
    live.push(s);
    const n = s.total - s.rows.length;
    const lede = SERIES[s.series].lede(dayName(s.date));
    const tail = n > 0
      ? lockHtml(id.replace('/', '-'), `${plural(n, 'more team', 'more teams')} on ${dayName(s.date)}'s ${SERIES[s.series].label}`, gated)
      : s.rows.length > 0 ? ctaHtml(id.replace('/', '-')) : `<p class="sk-empty">Today's board goes up this morning.</p>\n${ctaHtml(id.replace('/', '-'))}`;
    pages.push({
      path: `/streaks/${id}/`,
      ...dayMeta(s.series, s.date),
      body: `<p class="sk-crumbs"><a href="/streaks/">Streaks</a> / ${escHtml(SERIES[s.series].label)}</p>
<div data-live>
<div class="sk-hero"><p class="t-lbl">${escHtml(SERIES[s.series].label)}</p><h1 class="t-d1">${escHtml(dayTitle(s.date))}</h1>
<p class="sk-lede">${escHtml(lede)}</p>
<p class="sk-meta">${updated} · ${teams(s.total)} · matches drop off at kick-off</p>${geoHtml(s.geo)}</div>
${listHtml(s.rows, crests, true)}
${tail}
</div>
<div data-finished hidden>${finishedHtml(s.series, s.date, 'skf', 'h2')}</div>
${AGE}`,
      scripts: [scripts.waitlist, scripts.streaks],
      mainData: { board: id, lastKo: s.last_ko },
      ...(n > 0 ? gatedLd : {}),
    });
  }

  // History within the window keeps a finished page; older days redirect (only where no page exists).
  const have = new Set(pages.map((p) => p.path));
  const since = addDays(genDate, -HISTORY_DAYS);
  const redirects = [];
  for (const h of b.history) {
    const path = `/streaks/${h.series}/${h.day}/`;
    if (have.has(path)) continue;
    if (h.date >= since) { finishedPage(h.series, h.day, h.date); have.add(path); } else redirects.push(`${path} /streaks/ 301`, `${path.slice(0, -1)} /streaks/ 301`);
  }

  // Market pages.
  for (const m of b.markets) {
    const n = m.total - m.rows.length;
    const path = `/streaks/${m.slug}/`;
    const tail = n > 0
      ? lockHtml(m.slug, `${plural(n, 'more team', 'more teams')} on today's ${m.label} board`, gated)
      : m.rows.length > 0 ? ctaHtml(m.slug) : `<p class="sk-empty">${m.saved ? 'This board has finished.' : "Today's board goes up this morning."}</p>\n${ctaHtml(m.slug)}`;
    if (m.rows.length > 0) indexed.push(path);
    pages.push({
      path,
      // The app's own title and description for the same path, so rankings carry over at cut-over (D558).
      title: `${m.label}: teams on a run`,
      fullTitle: `${m.label} streaks today: teams on a run | BetGaffer`,
      description: `Teams on a run for ${m.label}: how many of their last 10 graded matches they came in, and our chance for their next game.`,
      noindex: m.rows.length === 0,
      body: `<p class="sk-crumbs"><a href="/streaks/">Streaks</a> / ${escHtml(m.label)}</p>
<div class="sk-hero"><p class="t-lbl">Today's board</p><h1 class="t-d1">${escHtml(`${m.label}: teams on a run`)}</h1>
<p class="sk-lede">${escHtml(`Teams that came in for ${m.label} in their recent graded matches, with our chance for their next game.`)}</p>
<p class="sk-meta">${updated} · Last 10 graded matches · matches drop off at kick-off</p>${geoHtml(m.geo)}</div>
${explainer(m.label)}
${listHtml(m.rows, crests, false)}
${tail}
${AGE}`,
      scripts: [scripts.waitlist, scripts.streaks],
      mainData: { board: m.slug },
      ogImage: OG_DEFAULT,
      ...(n > 0 ? gatedLd : {}),
    });
  }

  // Hub.
  // The hub keeps the HUB_BOARDS boards with the highest chance on view (68 markets x 3 rows was too long; equal team counts
  // left them alphabetical); the modal links every market page.
  const best = (m) => Math.max(...m.rows.map((r) => r.prob)); // a chance-less (null) row counts as 0, so its board sorts last
  const shown = b.markets.filter((m) => m.rows.length > 0).sort((x, y) => best(y) - best(x) || x.label.localeCompare(y.label)).slice(0, HUB_BOARDS);
  const sheet = b.markets.length > 5 // more than five choices go in a panel, never inline
    ? `<details class="sk-mkts"><summary class="bg-btn bg-btn--ghost">${escHtml(`All ${b.markets.length} markets`)}</summary><nav class="sk-sheet" aria-label="All markets"><ul>${
      b.markets.map((m) => `<li><a href="/streaks/${escAttr(m.slug)}/">${escHtml(m.label)}<span class="mono">${m.total}</span></a></li>`).join('')}</ul></nav></details>`
    : '';
  const days = live.map((s) => `<a href="/streaks/${escAttr(s.series)}/${escAttr(s.day)}/"><b>${escHtml(`${SERIES[s.series].label} · ${dayShort(s.date)}`)}</b><span>${escHtml(`${teams(s.total)}, ${SERIES[s.series].blurb}`)}</span></a>`).join('\n');
  const sections = shown.map((m, i) => `<div class="sk-bar"><h2>${escHtml(m.label)}</h2>${i === 0 ? sheet : ''}</div>
${listHtml(m.rows, crests, false)}<a class="sk-more" href="/streaks/${escAttr(m.slug)}/">See the full board →</a>`).join('\n');
  indexed.unshift('/streaks/');
  pages.push({
    path: '/streaks/',
    title: 'Streaks: teams on a run',
    fullTitle: 'Football streaks today: teams on a run, by market | BetGaffer', // the app's hub title (D558 cut-over parity)
    description: 'Every football market with teams on a run today: how many of their last 10 graded matches they came in, and our chance for their next game.',
    noindex: shown.length === 0,
    body: `<div class="sk-hero"><p class="t-lbl">Streaks</p>
<h1 class="t-d1">Teams on a run, by market</h1>
<p class="sk-lede">Teams that came in for the same market in their recent graded matches, with our chance for their next game. Matches drop off this page at kick-off.</p>
<p class="sk-meta">${updated} · Last 10 graded matches</p>${geoHtml(b.geo)}</div>
${days ? `<div class="sk-series">\n${days}\n</div>\n` : ''}${sections || '<p class="sk-empty">Today\'s boards go up this morning.</p>'}
<p class="sk-note">A team is listed only when we have a probability for its next match. Ties are ranked by our chance.</p>
${ctaHtml('streaks')}
${AGE}`,
    scripts: [scripts.waitlist, scripts.streaks],
    ogImage: OG_DEFAULT,
  });

  const llms = `## Streaks\n\n- [Streaks](${origin}/streaks/): teams on a run for the same market in their recent graded matches\n`
    + b.markets.map((m) => `- [${m.label}](${origin}/streaks/${m.slug}/): teams that came in for this market in their recent graded matches\n`).join('')
    + '\n';
  return { pages, indexed, lastmod: b.saved_at, llms, redirects: redirects.length ? `${redirects.join('\n')}\n` : '', copies };
}
