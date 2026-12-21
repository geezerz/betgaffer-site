// Streaks pages (browser module): a row leaves the board at kick-off, and a visitor on the founders list
// (the bg_fl_h=1 cookie the waitlist sets) gets the full board from GET /api/gate. Rows are built with
// createElement/textContent, never innerHTML. Runs on load and when the tab becomes visible again; it
// never polls, and asks the gate at most once per page view. Any failure leaves the lock card.
//
// Imports resolve to /assets/js/lib/ (the build copies the isomorphic modules there).

import { checkRow, initials, NO_CHANCE, whenText } from './lib/streak-row.js';

const ENDPOINT = '/api/gate';
const OPEN_NOTE = "You're on the founders list, so the full board is open on this device.";

function el(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** One row, the same structure as the build's rowHtml (site/lib/streaks.js). */
export function rowEl(doc, r, withMarket) {
  const li = el(doc, 'li', 'sk');
  li.setAttribute('data-ko', r.ko);
  const badge = el(doc, 'span', 'sk__init', initials(r.team));
  badge.setAttribute('aria-hidden', 'true');
  if (r.crest === null) {
    li.append(badge);
  } else {
    const img = el(doc, 'img', 'sk__crest');
    for (const [k, v] of [['src', `/assets/crests/${r.crest}.webp`], ['alt', ''], ['width', '36'], ['height', '36'], ['loading', 'lazy']]) img.setAttribute(k, v);
    img.addEventListener('error', () => { img.before(badge); img.remove(); });
    li.append(img);
  }
  const chance = el(doc, 'span', r.prob === null ? 'sk__chance sk__chance--none' : 'sk__chance', r.prob === null ? NO_CHANCE : undefined);
  if (r.prob !== null) {
    chance.setAttribute('data-figure', 'streak-prob');
    chance.append(el(doc, 'b', '', `${r.prob}%`), ' ', el(doc, 'span', '', 'our chance'));
  }
  const when = el(doc, 'time', '', whenText(r.ko));
  when.setAttribute('datetime', r.ko);
  const next = el(doc, 'span', 'sk__next');
  next.append(`${withMarket ? `${r.market} · ` : ''}Next: ${r.home} v ${r.away} · `, when, ' Lagos');
  const dots = el(doc, 'span', 'sk__dots');
  dots.setAttribute('role', 'img');
  dots.setAttribute('aria-label', `Last ${r.n} graded: ${r.hits} of ${r.n}`);
  for (const c of r.last) dots.append(el(doc, 'i', c === 'W' ? '' : 'l'));
  const rec = el(doc, 'span', 'sk__rec');
  rec.append(dots, el(doc, 'span', 'sk__frac', `${r.hits}/${r.n}`));
  if (r.run > 0) rec.append(el(doc, 'span', 'sk__run', `${r.run} in a row`));
  li.append(el(doc, 'span', 'sk__team', r.team), chance, next, rec);
  return li;
}

/** Remove every row whose kickoff has passed; on a day page whose last kickoff (locked rows included) has passed, swap in the finished block. */
function sweep(doc, nowMs) {
  for (const li of doc.querySelectorAll('[data-ko]')) {
    if (Date.parse(li.getAttribute('data-ko')) <= nowMs) li.remove();
  }
  const done = doc.querySelector('[data-finished]');
  if (!done) return false;
  if (!done.hidden) return true;
  if (!(Date.parse(doc.querySelector('main')?.dataset.lastKo) <= nowMs)) return false;
  done.hidden = false;
  const live = doc.querySelector('[data-live]');
  if (live) live.hidden = true;
  return true;
}

async function unlock(doc, board, fetchFn, nowMs) {
  try {
    const res = await fetchFn(`${ENDPOINT}?b=${encodeURIComponent(board)}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const data = await res.json();
    const list = doc.querySelector('[data-rows]');
    if (!Array.isArray(data.rows) || !list) return;
    const rows = data.rows.map((r, i) => checkRow(r, `rows[${i}]`)).filter((r) => Date.parse(r.ko) > nowMs);
    list.append(...rows.map((r) => rowEl(doc, r, board.includes('/'))));
    const lock = doc.querySelector('[data-lock]');
    if (lock) lock.hidden = true;
    list.after(el(doc, 'p', 'sk-open', OPEN_NOTE));
  } catch {
    // the lock card stays
  }
}

/** Dependencies are injectable (tests drive it with a fake DOM); in the browser it runs with the defaults. */
export async function init({ doc = document, fetchFn = (...a) => fetch(...a), now = Date.now } = {}) {
  const board = doc.querySelector('main')?.dataset.board;
  let asked = false;
  const run = async () => {
    if (sweep(doc, now()) || asked || !board || !/(?:^|;\s*)bg_fl_h=1(?:;|$)/.test(doc.cookie ?? '')) return;
    asked = true;
    await unlock(doc, board, fetchFn, now());
  };
  doc.addEventListener('visibilitychange', () => { if (doc.visibilityState !== 'hidden') run(); });
  // waitlist.js fires this after a join has set the cookie, so the board opens without a reload
  doc.addEventListener('bg:joined', () => { asked = false; run(); });
  await run();
}

/** The All markets panel opens below its button, or above it when the viewport has more room there (the platform's panel rule, never a centred modal). */
export function placePanel(det, viewportHeight) {
  const sheet = det.querySelector('.sk-sheet');
  det.removeAttribute('data-up');
  if (!det.open || !sheet) return;
  const r = det.getBoundingClientRect();
  const below = viewportHeight - r.bottom;
  if (below < sheet.offsetHeight + 6 && r.top > below) det.setAttribute('data-up', '');
}

/** Wires each panel: place on open; Esc and a tap outside close it. Without JS the <details> still opens, below. */
function panels(doc, win) {
  for (const det of doc.querySelectorAll('details.sk-mkts')) {
    det.addEventListener('toggle', () => placePanel(det, win.innerHeight));
    doc.addEventListener('click', (e) => { if (det.open && !det.contains(e.target)) det.open = false; });
    doc.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && det.open) { det.open = false; det.querySelector('summary').focus(); }
    });
  }
}

if (typeof document !== 'undefined') {
  const start = () => { panels(document, window); init(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}
