// The site build (plan S2–S8, Task 6): artifact -> validate -> verify hashes -> render -> dist/.
//
//   node site/build.mjs [--root <dir>] [--out <dir>] [--config <file>]
//     --root    the published artifact (index.json + days/); default: the repository root
//     --out     output directory; default: ./dist
//     --config  a module whose default export is the site config; default: site/config.js
//
// Any invalid input throws and the CLI exits 1, leaving the previous output (and so the previous
// Cloudflare Pages deploy) exactly as it was: a stale page is better than a misrendered receipt.
//
// Atomicity (S2): everything is rendered in memory first; then written to <out>.tmp; then <out>
// is renamed to <out>.old, <out>.tmp to <out>, and <out>.old removed. Windows cannot rename over a
// directory, hence the three steps. A failure before the second rename leaves <out> untouched and
// removes <out>.tmp; a crash between the two renames is repaired at the start of the next build.
//
// Tests import build(); nothing here spawns a process.

import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { requireOperator } from './config.js';
import { loadSite } from './lib/data.js';
import { escAttr, escHtml } from './lib/esc.js';
import { receiptCode, renderDay } from './lib/fixtures.js';
import {
  JSON_LD_CONTENT, OG_DAY, OG_DEFAULT, OG_FEATURES, OG_HOME, OG_RECORD, ldText, page,
} from './lib/layout.js';
import { readBlog, receiptFooter, receipts, renderBlog } from './lib/blog.js';
import { renderRecord } from './lib/record.js';
import { calibration, CSV_PATH, gradedCsv, gradedRows } from './lib/graded.js';
import { readStreaks, renderStreaks } from './lib/streaks.js';
import { ring } from './lib/ring.js';
import { fmtInt, plural } from './lib/num.js';
import { addDays, fmtDayLong, lagosToday } from './lib/time.js';
import { waitlistForm, waitlistResultMeta, waitlistResultPage, WAITLIST_RESULT_KINDS } from './lib/waitlist-form.js';
import { emailPage, EMAIL_PAGE_KINDS } from './lib/email-pages.js';
import * as features from './content/features.js';
import * as method from './content/method.js';
import * as privacy from './content/privacy.js';
import * as terms from './content/terms.js';
import * as refunds from './content/refunds.js';
import * as waitlist from './content/waitlist.js';
import * as signin from './content/signin.js';

const SITE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SITE, '..');

/** site.css = these files, in this order. */
export const CSS_ORDER = Object.freeze(['base.css', 'fixtures.css', 'predictions.css', 'balloon.css', 'record.css', 'content.css', 'waitlist.css', 'founding.css', 'blog.css', 'streaks.css']);
/** Linked from <noscript> by layout.js (NOJS_CSS); copied as its own file, never concatenated. */
const NOJS_CSS_FILE = 'nojs.css';
/** site/lib modules that run in the browser too, copied to /assets/js/lib/ (archive loader, toolbar, floating ring, founding card). */
export const ISOMORPHIC_LIB = Object.freeze(['esc.js', 'time.js', 'num.js', 'hash.js', 'ring.js', 'fixtures.js', 'search.js', 'balloon-model.js', 'founding.js', 'streak-card.js']);
/** Same-site browser entry modules. */
const SCRIPT = Object.freeze({
  stale: '/assets/js/stale.js', day: '/assets/js/day.js', waitlist: '/assets/js/waitlist.js', predictions: '/assets/js/predictions.js',
  balloon: '/assets/js/balloon.js', streaks: '/assets/js/streaks.js',
  menu: '/assets/js/app-bg-menu.js', dropdown: '/assets/js/app-bg-dropdown.js', datepicker: '/assets/js/app-bg-datepicker.js',
});
/** The predictions toolbar loads where a day card has its toolbar slot (a zero-fixture day has none). */
const hasDayTools = (body) => /\bdata-day-tools[\s>]/.test(body);

/** CSP hash-source for the one approved inline script (JSON-LD, layout.js's JSON_LD_CONTENT) --
 *  the shell's no-inline-script rule (plan S4 Task 2) stands; this is a pinned, reviewable
 *  exception for exactly that content, never 'unsafe-inline'. */
export const JSON_LD_CSP_HASH = `'sha256-${createHash('sha256').update(JSON_LD_CONTENT, 'utf8').digest('base64')}'`;

/** The CSP hash-source for one JSON-LD object. The streak pages' JSON-LD (the paywall data, the hub's ItemList) joins script-src only
 *  in a build that has streak pages: exact-content hashes, never a looser policy. */
const ldHash = (o) => `'sha256-${createHash('sha256').update(ldText(o), 'utf8').digest('base64')}'`;

/** dist/_headers (Cloudflare Pages), exactly as the plan states it. The pages.dev host (production alias and
 *  every branch preview) is a duplicate of betgaffer.com: kept out of search (blog plan 2026-11-12 §3.7). */
export const HEADERS = `/*
  Content-Security-Policy: default-src 'self'; script-src 'self' ${JSON_LD_CSP_HASH} https://static.cloudflareinsights.com; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Strict-Transport-Security: max-age=31536000
/days/*
  Cache-Control: public, max-age=300
/index.json
  Cache-Control: public, max-age=120
/assets/fonts/*
  Cache-Control: public, max-age=31536000, immutable
/assets/crests/*
  Cache-Control: public, max-age=31536000, immutable
https://:project.pages.dev/*
  X-Robots-Tag: noindex
`;

/** HEADERS plus the streak pages' JSON-LD hashes and the immutable cache of their content-named images. */
const streakHeaders = (lds) => HEADERS
  .replace(JSON_LD_CSP_HASH, [JSON_LD_CSP_HASH, ...new Set(lds.map(ldHash))].join(' '))
  .replace('https://:project.pages.dev/*', '/assets/streaks/*\n  Cache-Control: public, max-age=31536000, immutable\nhttps://:project.pages.dev/*');

/**
 * The floating ring's figures for <main> (spec §6, §15): the shown day's accuracy as data-ring-*,
 * and the index entry for EXACTLY the day before as data-yday-* (compacted entries carry their
 * accuracy too). No such entry: no yesterday, never an older day standing in for it. A null pct
 * (nothing graded) becomes no attribute (page() omits nulls); balloon.js validates all of it.
 */
function ringData(accuracy, date, listed) {
  const out = {};
  const put = (p, a, d) => {
    Object.assign(out, {
      [`${p}Won`]: a.won, [`${p}Lost`]: a.lost, [`${p}Pushes`]: a.pushes, [`${p}Graded`]: a.graded, [`${p}Pct`]: a.pct, [`${p}Date`]: d,
    });
  };
  put('ring', accuracy, date);
  const before = addDays(date, -1);
  const y = listed.find((e) => e.day === before);
  if (y) put('yday', y.accuracy, before);
  return out;
}

// ------------------------------------------------------------------ choosing days

/**
 * Which day the home page shows (plan Task 6 step 3).
 *   home      = today when listed and not compacted, else the newest listed non-compacted day
 *               before today (missingToday = true), else null;
 *   tomorrow  = index.newest_day when it is the calendar day after today, listed and not compacted
 *               (a day further ahead is not "tomorrow", and is labelled by its date).
 */
export function chooseDays(index) {
  if (!index) return { today: null, home: null, tomorrow: null, missingToday: false };
  const { today, days } = index;
  const full = days.filter((d) => !d.compacted);
  const home = full.some((d) => d.day === today) ? today : (full.find((d) => d.day < today)?.day ?? null);
  const next = addDays(today, 1);
  const tomorrow = index.newest_day === next && full.some((d) => d.day === next) ? next : null;
  return { today, home, tomorrow, missingToday: home !== today };
}

// ------------------------------------------------------------------ page parts

const DOW_LONG = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
const MON_LONG = { Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', May: 'May', Jun: 'June', Jul: 'July', Aug: 'August', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December' };

/**
 * A day's accuracy as a pill percentage (spec §17.1): one decimal, rounded half up on the published
 * two decimals (87.55 -> '87.6%'). A day with a wrong pick never reads 100.0% (capped at 99.9%, as
 * record.js caps its figures) -- that would be false. A genuinely perfect day (every
 * graded pick won) reads its real 100.0%, same pattern as any other day (operator, 2026-10-27).
 * null when nothing is graded.
 */
export function pillPct(a) {
  if (a.graded === 0 || a.pct === null) return null;
  const tenths = Math.round(Math.round(a.pct * 100) / 10);
  const capped = a.won === a.graded ? tenths : Math.min(tenths, 999);
  return `${(capped / 10).toFixed(1)}%`;
}

/**
 * The day pills (spec §17.1): a window anchored on the index's `today` (D), not on the page's own
 * day — the listed calendar days D-3, D-2, D-1, then D, then D+1; a gap day is absent, nothing
 * beyond D+1 shows, and fewer than two pills render nothing. `current` (the page's day, or the
 * home page's shown day) carries aria-current ("page" on a day page, "true" on /); a day outside
 * the window gets no current pill.
 *
 * Each pill is one link: weekday + date, the day's figure from index.days[] (past and today: the
 * percentage -- a perfect day reads its real 100.0%, same pattern as any other -- or "—";
 * tomorrow: its fixture count) and a small
 * line beneath (the "won of graded" fraction, "No results yet" — as the ring says, since grading can lag
 * and pushes are not counted — or "fixtures"), a meter
 * of the same share, and the full date in visually hidden text. A pill with a percentage is a
 * data-figure="record-row" with data-period (tests/html-scan.js: the claim needs its fraction and
 * that date). The build writes date forms only; stale.js fills the empty, hidden relative label
 * (data-rel="pill": Yesterday / Today / Tomorrow) and the "so far" note (data-rel="sofar", only on
 * pills with a figure) for the VISITOR's Lagos date, and moves data-when and the aria-label prefix.
 * The static data-when="today" marks the build's today (the outline without JS).
 */
export function dayPills(listed, today, current, { onDayPage }) {
  const by = new Map(listed.map((e) => [e.day, e]));
  const days = [-3, -2, -1, 0, 1].map((n) => addDays(today, n)).filter((d) => by.has(d));
  if (days.length < 2) return '';
  const tomorrow = addDays(today, 1);
  const items = days.map((d) => {
    const { accuracy: a, fixtures } = by.get(d);
    const [dow, dd, mon] = fmtDayLong(d).split(' ');
    const aDate = `${DOW_LONG[dow]} ${dd} ${MON_LONG[mon]}`;
    const isToday = d === today;
    let fig;
    let figCls = '';
    let sub;
    let aria;
    let share = null; // the meter's filled share, 0..100; null: an empty (dashed) track
    let figure = '';
    let flame = ''; // 90% and up (operator, 2026-10-27), aria-hidden: decoration, not information
    if (d === tomorrow) {
      fig = fmtInt(fixtures);
      sub = fixtures === 1 ? 'fixture' : 'fixtures';
      aria = `${fmtInt(fixtures)} ${sub}`;
    } else if (a.graded === 0) {
      fig = '—';
      sub = 'No results yet';
      aria = 'no results yet';
    } else {
      const pct = pillPct(a);
      fig = pct;
      figCls = ' day-pill__fig--won';
      sub = `${fmtInt(a.won)} of ${fmtInt(a.graded)}`;
      aria = `${sub} picks right, ${pct}`;
      share = Math.round((a.won / a.graded) * 10000) / 100;
      figure = ` data-figure="record-row" data-period="${escAttr(d)}"`;
      if (a.pct >= 90) flame = '<span class="day-pill__flame" aria-hidden="true">🔥</span>';
    }
    const current1 = d === current ? (onDayPage ? ' aria-current="page"' : ' aria-current="true"') : '';
    const when = isToday ? ' data-when="today"' : '';
    const sofar = share !== null ? ` <span class="day-pill__sofar" data-rel-day="${escAttr(d)}" data-rel="sofar" hidden></span>` : '';
    const meter = '<svg class="day-pill__meter" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true" focusable="false">'
      + (share === null
        ? '<line class="day-pill__track day-pill__track--empty" x1="0" y1="2" x2="100" y2="2" stroke-dasharray="2 3"/>'
        : `<rect class="day-pill__track" width="100" height="4"/><rect class="day-pill__bar" width="${escAttr(share)}" height="4"/>`)
      + '</svg>';
    return `<li><a class="day-pill" href="/day/${escAttr(d)}/"${current1}${when}${figure} aria-label="${escAttr(`${aDate}: ${aria}`)}">`
      + '<span class="day-pill__head">'
      + `<span class="day-pill__rel" data-rel-day="${escAttr(d)}" data-rel="pill" hidden></span>`
      + `<span class="day-pill__dow">${escHtml(dow)}</span> `
      + `<span class="day-pill__date"><span class="day-pill__dd">${escHtml(dd)}</span> <span class="day-pill__mon">${escHtml(mon)}</span></span>`
      + '</span>'
      + `<span class="day-pill__fig${figCls}">${escHtml(fig)}</span>${flame} `
      + `<span class="day-pill__sub">${escHtml(sub)}${sofar}</span>`
      + meter
      + `<span class="vh">${escHtml(fmtDayLong(d))}</span></a></li>`;
  }).join('');
  return `<nav class="day-pills" aria-label="Recent days"><ol class="day-pills__list" role="list">${items}</ol></nav>`;
}

const pageHead = (sub) => `<header class="day-head home-head"><div class="day-head__title"><h1 class="t-d1">Football predictions</h1>${sub ? `<p class="day-head__date">${sub}</p>` : ''}</div></header>`;

function tomorrowLine(tomorrow) {
  if (!tomorrow) return '';
  // The lead is the date form (stale.js relLabel 'next'); stale.js says "Tomorrow's"/"Today's" in the browser.
  return `<p class="home-next"><span data-rel-day="${escAttr(tomorrow)}" data-rel="next">${escHtml(`The card for ${fmtDayLong(tomorrow)} is published:`)}</span> <a href="/day/${escAttr(tomorrow)}/">${escHtml(fmtDayLong(tomorrow))}</a></p>`;
}

function homeBody({ index, choice, days, neighbours }) {
  if (!index) {
    return `${pageHead('')}
<div class="bg-empty home-empty">
<h2>No card yet</h2>
<p>The first card publishes the evening before match day: every fixture we cover that day, at most one recommended pick each, with its probability.</p>
<div class="bg-empty__row"><a class="bg-btn bg-btn--ghost" href="/features/">What BetGaffer does</a></div>
</div>`;
  }
  const { today, home, tomorrow, missingToday } = choice;
  const strip = dayPills(index.days, today, home, { onDayPage: false });
  if (home === null) {
    return `${pageHead('')}
<div class="bg-empty home-empty">
<h2>${escHtml(`No card has been published for ${fmtDayLong(today)} yet.`)}</h2>
<p>Each day's card publishes the evening before match day.</p>
${tomorrow ? tomorrowLine(tomorrow) : ''}
</div>
${strip}`;
  }
  const notice = missingToday
    ? `<div class="home-notice" role="note"><p>${escHtml(`No card was published for ${fmtDayLong(today)}.`)} ${escHtml(`This is the most recent card, for ${fmtDayLong(home)}.`)}</p></div>\n`
    : '';
  const { prev, next } = neighbours(home);
  // The founding card is under the header (layout.page(), spec §16.5), not repeated in the day card.
  const card = renderDay(days.get(home), { prevDay: prev, nextDay: next, generatedAt: index.generated_at });
  return `${notice}${tomorrowLine(tomorrow)}
${strip}
${card}`;
}

function stubBody(entry, { prev, next }) {
  const d = entry.day;
  const long = fmtDayLong(d);
  const head = '<header class="day-head">'
    + '<div class="day-head__title">'
    + `<p class="t-lbl day-head__rel" data-rel-day="${escAttr(d)}" data-rel="eyebrow" hidden></p>`
    // Same SEO fix as the full card's own header (fixtures.js): a unique, date-specific <h1>.
    + `<h1 class="t-d1">Football predictions<span class="vh"> — ${escHtml(long)}</span></h1>`
    + `<p class="day-head__date" aria-hidden="true">${escHtml(long)}</p>`
    + `<p class="day-head__count mono">${escHtml(`${plural(entry.fixtures, 'fixture', 'fixtures')} listed`)}</p>`
    + '</div>'
    + ring(entry.accuracy, { dayLabel: `Picks published for ${long}, settled so far`, date: d, relDay: d })
    + '<p class="day-head__note">The ring counts this card’s own published picks. The graded record, every settled pick over time, is on <a href="/our-record/">Our Record</a>.</p>'
    + `<p class="day-receipt mono">receipt <span class="mono">${escHtml(receiptCode(entry.picks_hash))}</span></p>`
    + '</header>';
  if (entry.compacted) {
    return `<div id="day-root" class="day-root" data-day="${escAttr(d)}"><div class="day day--stub">${head}`
      + `<p class="day-stub__note">This day's full card is no longer kept on the site.</p></div></div>`;
  }
  return `<div id="day-root" class="day-root" data-day="${escAttr(d)}" data-src="/days/${escAttr(d)}.json" `
    + `data-hash="${escAttr(entry.picks_hash)}" data-prev="${escAttr(prev ?? '')}" data-next="${escAttr(next ?? '')}">`
    + `<div class="day day--stub">${head}`
    + `<noscript><p class="day-stub__note">Turn on JavaScript to load this day's card.</p></noscript>`
    + '</div></div>';
}

function notFoundBody() {
  return `<section class="bg-empty nf" aria-labelledby="nf-h">
<h1 class="t-d2" id="nf-h">Page not found</h1>
<p>There is no page at this address. The link may be mistyped, or the page may have moved.</p>
<div class="bg-empty__row"><a class="bg-btn bg-btn--primary" href="/">Today's predictions</a><a class="bg-btn bg-btn--ghost" href="/our-record/">Our Record</a></div>
</section>`;
}

// ------------------------------------------------------------------ filesystem

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** fs op with retries for Windows' transient locks (an indexer or a server holding a handle). */
async function retry(fn, tries = 6) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries - 1 || !RETRY_CODES.has(e.code)) throw e;
      await sleep(40 * 2 ** i);
    }
  }
}
const rmrf = (p) => rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

function inside(child, parent) {
  const r = relative(parent, child);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}

/** Refuse an out directory whose removal or replacement could destroy a source. */
function checkOut(outAbs, rootAbs) {
  if (dirname(outAbs) === outAbs) throw new Error(`build: out ${outAbs} is a filesystem root`);
  if (inside(rootAbs, outAbs)) throw new Error(`build: out ${outAbs} is or contains the data root ${rootAbs}`);
  if (inside(REPO_ROOT, outAbs)) throw new Error(`build: out ${outAbs} is or contains the repository ${REPO_ROOT}`);
  for (const p of [join(rootAbs, 'days'), ...['site', 'functions', 'tests', 'days', '.git'].map((s) => join(REPO_ROOT, s))]) {
    if (inside(outAbs, p)) throw new Error(`build: out ${outAbs} is inside ${p}`);
  }
}

/**
 * The file that marks a directory as this build's own output. It ships with the rest of the output,
 * so the host may serve it at /.betgaffer-build; it holds only MARKER_TEXT (no path, time or name),
 * which is public by design. Keeping it in the output is what lets the next build recognise and
 * replace its own directory.
 */
export const MARKER = '.betgaffer-build';
const MARKER_TEXT = 'This directory is generated by site/build.mjs (BetGaffer) and is replaced whole on every build.\n';

/**
 * Refuse to replace or delete anything the build did not make (review I1): `p` may be absent, an
 * empty directory, or a directory carrying MARKER. A file, a link, or a non-empty directory
 * without the marker (a README.md, a notes folder, a home directory) is refused untouched.
 */
async function assertOwned(p) {
  let st;
  try {
    st = await lstat(p);
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  if (!st.isDirectory()) throw new Error(`build: ${p} exists and is not a directory; refusing to replace it (choose another --out)`);
  const entries = await readdir(p);
  if (entries.length > 0 && !entries.includes(MARKER)) {
    throw new Error(`build: ${p} is not a build output (it has no ${MARKER} marker); refusing to replace or delete it (choose another --out, or empty it)`);
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // exists, owned by someone else
  }
}

/**
 * <out>.lock (review M6): one build at a time per output, so two builds can never interleave their
 * tmp/swap steps. A lock whose pid is no longer running is stale and taken over. Returns release().
 */
async function acquireLock(lock, outAbs) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let fh;
    try {
      fh = await open(lock, 'wx');
    } catch (e) {
      if (e.code !== 'EEXIST') throw new Error(`build: cannot create the lock ${lock} (${e.code ?? e.message})`);
      let text;
      try {
        text = await readFile(lock, 'utf8');
      } catch (e2) {
        throw new Error(`build: the lock ${lock} cannot be read (${e2.code ?? e2.message}); delete it if no build is running`);
      }
      const pid = /^\d+\s*$/.test(text) ? Number.parseInt(text, 10) : NaN;
      if (!Number.isSafeInteger(pid) || pid <= 0) {
        throw new Error(`build: another build may be writing ${outAbs} (unreadable lock ${lock}); delete it if no build is running`);
      }
      if (alive(pid)) throw new Error(`build: another build (pid ${pid}) is writing ${outAbs}; if none is running, delete ${lock}`);
      await rm(lock, { force: true }); // stale: its build is gone
      continue;
    }
    try {
      await fh.writeFile(`${process.pid}\n`);
    } finally {
      await fh.close();
    }
    return async () => {
      try {
        if ((await readFile(lock, 'utf8')) === `${process.pid}\n`) await rm(lock, { force: true });
      } catch {
        // already gone
      }
    };
  }
  throw new Error(`build: could not take the lock ${lock}`);
}

async function filesIn(dir) {
  return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name).sort();
}

const routeFile = (path) => (path.endsWith('/') ? `${path.slice(1)}index.html` : path.slice(1));
const sitemapXml = (root, tag, entries) => `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`
  + entries.map(([loc, lm]) => `  <${tag}><loc>${escHtml(loc)}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ''}</${tag}>`).join('\n') + `\n</${root}>\n`;
const newest = (dates) => dates.filter(Boolean).sort().at(-1);

// ------------------------------------------------------------------ build

/**
 * Build the site. Throws on any invalid input or failure, leaving `out` as it was.
 *
 * @param {object} o
 * @param {string} [o.root]       artifact directory (index.json + days/); default the repo root
 * @param {string} [o.out]        output directory; default <repo>/dist
 * @param {object} o.config       site config (REQUIRED; the CLI loads site/config.js or --config)
 * @param {number} [o.now]        epoch ms; fixes the copyright year and no-data "today"
 * @param {(m:string)=>void} [o.warn]  warnings (unlisted day files); default stderr
 * @param {(tmp:string)=>Promise<void>} [o.beforeSwap]  test seam: runs after <out>.tmp is complete
 * @param {string} [o.blogDir]    blog content (blog.json + bodies); default <root>/content/blog, so only a build of the repo itself has a blog
 * @param {string} [o.configPath] the config file's path, named in operator errors (the CLI passes it)
 * @returns {Promise<{ out: string, routes: string[], files: number }>}
 */
export async function build({ root = REPO_ROOT, out = join(REPO_ROOT, 'dist'), config, ...rest } = {}) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('build: config is required (the CLI loads site/config.js or --config <file>)');
  }
  const rootAbs = resolve(root);
  const outAbs = resolve(out);
  checkOut(outAbs, rootAbs);
  const release = await acquireLock(`${outAbs}.lock`, outAbs);
  try {
    return await buildLocked({ rootAbs, outAbs, config, ...rest });
  } finally {
    await release();
  }
}

async function buildLocked({ rootAbs, outAbs, config, now = Date.now(), warn, beforeSwap, configPath, blogDir = join(rootAbs, 'content', 'blog') }) {
  const tmp = `${outAbs}.tmp`;
  const old = `${outAbs}.old`;
  for (const p of [outAbs, tmp, old]) await assertOwned(p);

  // A crash between the swap's two renames left <out> missing and the last good site in <out>.old.
  if (!(await exists(outAbs)) && (await exists(old))) await retry(() => rename(old, outAbs));

  // 1. Validation + hash verification (S6); 2. operator identity (S8), naming the file in use.
  const { index, days } = await loadSite(rootAbs, warn ? { warn } : {});
  try {
    requireOperator(config);
  } catch (e) {
    if (typeof configPath !== 'string' || configPath === '') throw e;
    throw new Error(e.message.replace(/^site\/config\.js:/, `${configPath}:`));
  }

  // 3. Days.
  const choice = chooseDays(index);
  const listed = index ? index.days : [];
  const listedAsc = listed.map((d) => d.day).sort();
  const neighbours = (d) => {
    const i = listedAsc.indexOf(d);
    return { prev: i > 0 ? listedAsc[i - 1] : null, next: i >= 0 && i < listedAsc.length - 1 ? listedAsc[i + 1] : null };
  };
  const year = Number(lagosToday(now).slice(0, 4));
  const today = index ? index.today : lagosToday(now);
  const staleAfterHours = Number.isFinite(config.stale_after_hours) && config.stale_after_hours > 0 ? config.stale_after_hours : 6;

  // The blog exists only with >= 3 live pieces (renderBlog returns null otherwise).
  const lagosDay = lagosToday(now);
  const rc = receipts(new Set(listed.filter((e) => e.picks_hash).map((e) => e.day)), lagosDay);
  const receiptLine = receiptFooter(rc.since);
  const blog = renderBlog(await readBlog(blogDir), { today: lagosDay, origin: config.origin, rc });
  // The streak pages exist only with streaks/board.json (like the blog with its pieces).
  const streakData = await readStreaks(rootAbs, warn ?? undefined);
  const streaks = streakData && renderStreaks(streakData, { origin: config.origin, scripts: SCRIPT });

  // 4–5. Render every page in memory first: a renderer that throws stops the build before disk.
  const pages = new Map();
  const blogPages = new Map(); // not in the sitemaps built here: the blog has its own
  const add = (o, into = pages) => {
    if (pages.has(o.path) || blogPages.has(o.path)) throw new Error(`build: route ${o.path} rendered twice`);
    into.set(o.path, page({ config, year, blog: blog !== null, streaks: streaks !== null, receiptLine, ...o }));
  };
  for (const o of blog?.pages ?? []) add(o, blogPages);

  const home = homeBody({ index, choice, days, neighbours });
  add({
    path: '/',
    // Date-specific when a card is actually showing (choice.home), same template the day pages
    // use -- a static title regardless of content is the generic-title mistake this exists to
    // avoid (SEO 2026-10-19). Falls back to the generic form in the empty states (no card at all).
    title: choice.home ? `Football predictions for ${fmtDayLong(choice.home)}` : 'Football predictions',
    description: 'The day’s football in the competitions BetGaffer covers: at most one recommended pick per fixture, '
      + 'with its probability, graded in public after full time.',
    body: home,
    scripts: [...(hasDayTools(home) ? [SCRIPT.stale, SCRIPT.predictions] : [SCRIPT.stale]), ...(choice.home ? [SCRIPT.balloon] : [])],
    mainData: {
      generatedAt: index ? index.generated_at : null,
      day: choice.home,
      tomorrow: choice.tomorrow,
      view: 'home',
      staleAfterHours,
      ...(choice.home ? ringData(days.get(choice.home).accuracy, choice.home, listed) : {}),
    },
    ogImage: OG_HOME,
  });

  for (const entry of listed) {
    const d = entry.day;
    const { prev, next } = neighbours(d);
    const full = d === choice.home || d === choice.tomorrow;
    // The founding card is under the header (layout.page(), spec §16.5), not repeated in the day card.
    const body = full
      ? renderDay(days.get(d), { prevDay: prev, nextDay: next, generatedAt: index.generated_at })
      : stubBody(entry, { prev, next });
    const isStubWithFetch = !full && !entry.compacted;
    add({
      path: `/day/${d}/`,
      title: `Football predictions for ${fmtDayLong(d)}`,
      description: `The BetGaffer card for ${fmtDayLong(d)}: each fixture we cover, at most one recommended pick with its probability, graded after full time.`,
      body: `${dayPills(listed, index.today, d, { onDayPage: true })}\n${body}`,
      // The home page shows this same card: name / as the canonical URL (review M7).
      canonicalPath: d === choice.home && d === today ? '/' : undefined,
      // A stub's day.js imports predictions.js itself and enhances the card once it is verified.
      // The floating ring loads on every day page, stubs included, from the figures on <main>.
      scripts: [...(isStubWithFetch ? [SCRIPT.stale, SCRIPT.day] : hasDayTools(body) ? [SCRIPT.stale, SCRIPT.predictions] : [SCRIPT.stale]), SCRIPT.balloon],
      mainData: {
        generatedAt: index.generated_at, day: d, tomorrow: choice.tomorrow, view: 'day', staleAfterHours,
        // The same figures as the page's static ring: a full card's day file, a stub's index entry.
        ...ringData(full ? days.get(d).accuracy : entry.accuracy, d, listed),
      },
      ogImage: OG_DAY,
    });
  }

  // SEO 2026-10-19: the same "X of Y" headline sentence the page body already states
  // (record.js's own rec-hero__cap wording, data-claim="headline"), not a bare percentage --
  // the page's own figure-licensing rule applies here too even though no test enforces it on
  // meta text. Falls back to the generic sentence when there is nothing settled yet to state.
  const last30 = index && index.record ? index.record.last_30 : null;
  const recordDescription = last30 && last30.graded > 0
    ? `Our recommended BetGaffer picks were right ${fmtInt(last30.won)} times out of ${fmtInt(last30.graded)} `
      + `in the last 30 days: every graded pick, with its count and its period.`
    : 'Every graded BetGaffer card pick: each figure with its count and its period.';
  add({
    path: '/our-record/',
    title: 'Our Record',
    description: recordDescription,
    body: renderRecord(index ? index.record : null, { today, days: listedAsc, since: rc.since }),
    scripts: [SCRIPT.stale], // labels today's strip row "Today · so far"; the stale-data banner
    mainData: { generatedAt: index ? index.generated_at : null, view: 'record', staleAfterHours },
    ogImage: OG_RECORD,
  });

  add({ ...features.META, body: features.render({ ...config, blog: blog !== null }), ogImage: OG_FEATURES });
  // D770/D771: the graded picks as one dataset, read once for the methodology chart and the CSV.
  const graded = gradedRows(days);
  add({
    ...method.META,
    body: method.render(config, { calibration: calibration(graded) }),
    ogImage: OG_DEFAULT,
  });
  for (const mod of [privacy, terms, refunds]) add({ ...mod.META, body: mod.render(config), ogImage: OG_DEFAULT });

  // The founding page (spec §3): no founding card (it IS the founding page), the founding OG image, and a
  // form without its own places line — the counter tile above it is the page's one counter.
  add({
    ...waitlist.META,
    body: waitlist.render(config, { waitlistHtml: waitlistForm({ places: false }) }),
    scripts: [SCRIPT.waitlist],
    banner: false,
    ogImage: OG_DEFAULT,
  });
  add({ ...signin.META, body: signin.render(), scripts: [SCRIPT.waitlist], banner: false, ogImage: OG_DEFAULT });
  for (const kind of WAITLIST_RESULT_KINDS) {
    const meta = waitlistResultMeta(kind);
    const body = waitlistResultPage(kind);
    // A page with a form loads waitlist.js for the fetch submit; with no counter on the page, the
    // script never calls GET /api/waitlist (the KV list budget is spent on /waitlist/ only).
    add({ ...meta, body, banner: false, scripts: /data-waitlist[\s>]/.test(body) ? [SCRIPT.waitlist] : [] });
  }

  for (const kind of EMAIL_PAGE_KINDS) add(emailPage(kind));

  for (const o of streaks?.pages ?? []) add(o);

  add({ path: '/404.html', title: 'Page not found', description: 'There is no page at this address.', body: notFoundBody(), noindex: true });

  // 6. What gets copied (sources checked before anything is written).
  const copies = [];
  if (index) {
    copies.push([join(rootAbs, 'index.json'), 'index.json']);
    for (const e of listed) {
      const name = `${e.day}${e.compacted ? '.min' : ''}.json`;
      copies.push([join(rootAbs, 'days', name), `days/${name}`]);
    }
  }
  copies.push(...(streaks?.copies ?? []));
  if (streaks) copies.push([join(SITE, 'assets', 'css', 'streaks-app.css'), 'assets/css/streaks-app.css']);
  const assets = join(SITE, 'assets');
  for (const sub of ['fonts', 'img', 'js']) {
    for (const f of await filesIn(join(assets, sub))) copies.push([join(assets, sub, f), `assets/${sub}/${f}`]);
  }
  for (const f of ISOMORPHIC_LIB) copies.push([join(SITE, 'lib', f), `assets/js/lib/${f}`]);
  // The no-JS stylesheet (spec §16.3) ships on its own; it is never part of site.css.
  copies.push([join(assets, 'css', NOJS_CSS_FILE), `assets/css/${NOJS_CSS_FILE}`]);
  const css = (await Promise.all(CSS_ORDER.map(async (f) => `/* site/assets/css/${f} */\n${await readFile(join(assets, 'css', f), 'utf8')}`))).join('\n');

  // sitemap.xml (SEO 2026-10-19) is an index of one child per section, named as on the app. A page is listed only
  // when its own html names itself canonical (a noindex page has no canonical), so it cannot drift from the page.
  const indexable = [...pages].filter(([path, html]) => html.includes(`<link rel="canonical" href="${escAttr(config.origin + path)}">`)).map(([path]) => path).concat(CSV_PATH);
  // A lastmod is stated only where it is true, never the build's time.
  const latestDay = newest([...days.values()].map((d) => d.grades_as_of));
  const dated = new Map([
    ['/', index?.generated_at], ['/our-record/', latestDay], [CSV_PATH, latestDay], [method.PATH, newest([method.CHECKED, latestDay])],
    ...[privacy, terms, refunds].map((m) => [m.META.path, m.LAST_UPDATED]),
  ]);
  const lastmodOf = (path) => {
    if (path.startsWith('/day/')) return days.get(path.split('/')[2]).grades_as_of;
    return path.startsWith('/streaks/') ? streaks.lastmod : dated.get(path);
  };
  const groups = { core: [], results: [], streaks: [] };
  for (const path of indexable.sort()) groups[path.startsWith('/day/') ? 'results' : path.startsWith('/streaks/') ? 'streaks' : 'core'].push(path);
  groups.results.reverse(); // newest first
  const children = Object.entries(groups).filter(([, paths]) => paths.length)
    .map(([name, paths]) => [`sitemap-${name}.xml`, paths.map((p) => [config.origin + p, lastmodOf(p)])])
    .map(([file, urls]) => ({ file, xml: sitemapXml('urlset', 'url', urls), lastmod: newest(urls.map(([, lm]) => lm)) }));
  if (blog) children.push({ file: 'sitemap-blog.xml', xml: blog.sitemap, lastmod: newest([...blog.sitemap.matchAll(/<lastmod>([^<]+)</g)].map((m) => m[1])) });
  const sitemap = sitemapXml('sitemapindex', 'sitemap', children.map((c) => [`${config.origin}/${c.file}`, c.lastmod]));
  // AI policy OD-SEO-1 "B+" (operator 2026-11-10): answer engines may read and cite us live; training-only
  // crawlers may not, because a trained model repeats a dated figure without its period. Google-Extended
  // stays allowed so the Gemini app can ground on us (the operator accepted Gemini training for that).
  // A Cloudflare AI-bot WAF rule overrides this file, so the dashboard must match it.
  const robots = `User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nAllow: /\n\n`
    + ['GPTBot', 'ClaudeBot', 'anthropic-ai', 'Applebot-Extended', 'CCBot', 'Meta-ExternalAgent', 'Bytespider',
      'cohere-training-data-crawler', 'Amazonbot', 'Diffbot', 'omgili'].map((b) => `User-agent: ${b}\n`).join('')
    + `Disallow: /\n\nSitemap: ${config.origin}/sitemap.xml\n`;
  // llms.txt (SEO spec §5): a charter-checked description for agents that read it. NO figures: a number
  // here would go stale and travel without its period.
  const llms = `# BetGaffer\n\n> BetGaffer publishes football predictions as model probabilities and grades every recommended pick in public. It is not a bookmaker and takes no bets.\n\n`
    + `## Pages\n\n`
    + `- [Home](${config.origin}/): what BetGaffer is\n`
    + `- [Our Record](${config.origin}/our-record/): every graded recommended pick, by day and by month, with its sample size and period\n`
    + `- [How BetGaffer makes and grades a pick](${config.origin}${method.PATH}): the method, with a chart of stated chance against how often it happened\n`
    + `- [Graded picks (CSV)](${config.origin}${CSV_PATH}): every graded pick, one row each, with its stated chance and grade\n`
    + `- [Features](${config.origin}/features/): what the platform does\n`
    + `- [Terms](${config.origin}/terms/): terms of use, including responsible play\n\n`
    + (blog ? blog.llms : '')
    + (streaks ? streaks.llms : '')
    + `## Quoting our figures\n\n`
    + `An accuracy figure from BetGaffer is only true with its sample size and period. Quote both and link Our Record.\n`;

  // 7–8. Write <out>.tmp, then swap.
  await rmrf(tmp);
  let fileCount = 0;
  try {
    const write = async (rel, data) => {
      const p = join(tmp, rel);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, data);
      fileCount++;
    };
    for (const [path, html] of [...pages, ...blogPages]) await write(routeFile(path), html);
    if (blog) await write('blog/feed.xml', blog.feed);
    for (const c of children) await write(c.file, c.xml);
    await write('assets/css/site.css', css);
    await write('sitemap.xml', sitemap);
    await write(CSV_PATH.slice(1), gradedCsv(graded));
    await write('robots.txt', robots);
    await write('llms.txt', llms);
    await write('_headers', streaks ? streakHeaders(streaks.lds) : HEADERS);
    if (streaks?.redirects) await write('_redirects', streaks.redirects);
    await write(MARKER, MARKER_TEXT);
    for (const [from, rel] of copies) {
      const p = join(tmp, rel);
      await mkdir(dirname(p), { recursive: true });
      await copyFile(from, p);
      fileCount++;
    }
    if (beforeSwap) await beforeSwap(tmp);

    await rmrf(old); // garbage from an earlier run whose final cleanup failed
    const hadOut = await exists(outAbs);
    if (hadOut) await retry(() => rename(outAbs, old));
    try {
      await retry(() => rename(tmp, outAbs));
    } catch (e) {
      if (hadOut) await retry(() => rename(old, outAbs)).catch(() => {});
      throw e;
    }
  } catch (e) {
    await rmrf(tmp).catch(() => {});
    throw e;
  }
  try {
    await rmrf(old);
  } catch (e) {
    (warn ?? ((m) => process.stderr.write(`${m}\n`)))(`warning: could not remove ${old} (${e.code ?? e.message}); the next build removes it`);
  }
  return { out: outAbs, routes: [...pages.keys(), ...blogPages.keys()], files: fileCount };
}

// ------------------------------------------------------------------ CLI

/** --root/--out/--config (space or = form). Unknown flags and stray arguments throw. */
export function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { root: { type: 'string' }, out: { type: 'string' }, config: { type: 'string' } },
    strict: true,
    allowPositionals: false,
  });
  return { root: values.root, out: values.out, config: values.config };
}

/** The default export of a config module. */
export async function loadConfig(file) {
  const abs = resolve(file);
  let mod;
  try {
    mod = await import(pathToFileURL(abs).href);
  } catch (e) {
    throw new Error(`build: cannot load config ${abs}: ${e.message}`);
  }
  if (mod.default === null || typeof mod.default !== 'object') {
    throw new Error(`build: config ${abs} has no default export (it must \`export default { … }\`)`);
  }
  return mod.default;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const a = parseCli(process.argv.slice(2));
    const config = await loadConfig(a.config ?? join(SITE, 'config.js'));
    const configPath = a.config ?? 'site/config.js';
    const r = await build({ root: a.root ?? REPO_ROOT, out: a.out ?? 'dist', config, configPath });
    console.log(`built ${r.routes.length} pages (${r.files} files) into ${r.out}`);
  } catch (e) {
    console.error(`build failed: ${e.message}`);
    process.exitCode = 1;
  }
}

