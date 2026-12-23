// Streaks pages (browser module). Three jobs:
//  - a card leaves the board at kick-off (on load, and when the tab becomes visible again; it never polls);
//  - a visitor on the list for BetGaffer Founder Program (the bg_fl_h=1 cookie the waitlist sets) gets the teams ranked above the free cards from
//    GET /api/gate, rendered by the same cardHtml() the build uses, so a card is the same markup either way;
//  - the League picker's filter (the app's own, unchanged in behaviour): a card is hidden when its league is unticked.
// Any gate failure leaves the lock frame. Imports resolve to /assets/js/lib/ (the build copies the isomorphic modules there).

import { cardHtml, checkRow } from './lib/streak-card.js';

const ENDPOINT = '/api/gate';
const OPEN_NOTE = "You're on the list for BetGaffer Founder Program, so the full board is open on this device.";

function sweep(doc, nowMs) {
  for (const li of doc.querySelectorAll('[data-ko]')) {
    if (Date.parse(li.getAttribute('data-ko')) <= nowMs) li.remove();
  }
}

async function unlock(doc, main, fetchFn, nowMs) {
  try {
    const { board, market = '', venue = '' } = main.dataset;
    const res = await fetchFn(`${ENDPOINT}?b=${encodeURIComponent(board)}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const data = await res.json();
    const list = doc.querySelector('[data-rows]');
    if (!Array.isArray(data.rows) || !list) return;
    const rows = data.rows.map((r, i) => checkRow(r, `rows[${i}]`)).filter((r) => Date.parse(r.f.ko) > nowMs);
    const fresh = doc.createElement('ol');
    fresh.innerHTML = rows.map((r) => cardHtml(r, { market, venue, showMarket: board === '10-10-club', live: true })).join('');
    const note = doc.createElement('p');
    note.className = 'sk-open';
    note.textContent = OPEN_NOTE;
    list.replaceChildren(...fresh.children, ...list.children); // they rank above the free cards
    list.before(note);
    doc.querySelector('[data-lock]').hidden = true;
  } catch {
    // the lock frame stays
  }
}

/** Dependencies are injectable (tests drive it with a fake DOM); in the browser it runs with the defaults. */
export async function init({ doc = document, fetchFn = (...a) => fetch(...a), now = Date.now } = {}) {
  const main = doc.querySelector('main');
  let asked = false;
  const run = async () => {
    sweep(doc, now());
    if (asked || !main?.dataset.board || !doc.querySelector('[data-lock]') || !/(?:^|;\s*)bg_fl_h=1(?:;|$)/.test(doc.cookie ?? '')) return;
    asked = true;
    await unlock(doc, main, fetchFn, now());
  };
  doc.addEventListener('visibilitychange', () => { if (doc.visibilityState !== 'hidden') run(); });
  // waitlist.js fires this after a join has set the cookie, so the board opens without a reload
  doc.addEventListener('bg:joined', () => { asked = false; return run(); });
  await run();
}

/** The League panel: untick a league and its cards hide; the panel's own buttons clear, select all and search. No request. */
export function leagueFilter(doc) {
  const panel = doc.querySelector('[data-picker-panel="leagues"]');
  if (!panel) return;
  const boxes = [...panel.querySelectorAll('input[data-league]')];
  const count = doc.querySelector('[data-picker-count]');
  const apply = () => {
    const on = new Set(boxes.filter((b) => b.checked).map((b) => b.getAttribute('data-league')));
    for (const li of doc.querySelectorAll('li[data-league]')) li.hidden = !on.has(li.getAttribute('data-league'));
    if (count) { count.textContent = on.size; count.hidden = on.size === boxes.length; }
  };
  panel.addEventListener('change', apply);
  panel.addEventListener('click', (e) => {
    const all = e.target.closest('[data-scope-all]');
    if (!all && !e.target.closest('[data-scope-none]')) return;
    for (const b of boxes) b.checked = !!all;
    apply();
  });
  const q = panel.querySelector('[data-picker-search]');
  if (q) {
    q.addEventListener('input', () => {
      const s = q.value.trim().toLowerCase();
      for (const l of panel.querySelectorAll('.bg-pick__opt')) l.hidden = s !== '' && !l.textContent.toLowerCase().includes(s);
    });
  }
}

if (typeof document !== 'undefined') {
  const start = () => { leagueFilter(document); init(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}
