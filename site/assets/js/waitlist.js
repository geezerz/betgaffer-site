// Founding waitlist: progressive enhancement for form[data-waitlist] and the places counter (plan
// Task 7; Plan A Task 4). Browser module, served alone (no imports) -- tests/waitlist.test.js
// imports it directly from source (unlike predictions.js, which its own tests only import from a
// built copy), so a real './lib/num.js' import would resolve against site/assets/js/lib/, which
// exists only after a build. Without it the form still posts and the Function answers with a 303
// to a static result page.
//
// The counter and the "places taken" line are looked up at DOCUMENT level: on /waitlist/ the counter
// tile and the line sit outside the form. GET /api/waitlist is fetched at most once per page view.
//
// Server data is only ever written with textContent — never parsed as HTML.

const ENDPOINT = '/api/waitlist';
const MAX_MESSAGE = 300;

const FALLBACK = Object.freeze({
  // = THANKS_MESSAGE in site/lib/waitlist-form.js and MESSAGES.ok in functions/api/waitlist.js
  // (this module is served alone and cannot import it; tests/waitlist.test.js asserts equality).
  ok: "You're on the founding waitlist. We'll email your invite when it's ready — if you're among the first 500, you'll have 30 days from that email to claim your place.",
  invalid: 'Please check your email address and the 18+ box, then try again.',
  slow: 'Too many attempts — try again in an hour.',
  down: 'The waitlist is temporarily unavailable.',
  offline: "Couldn't reach the waitlist. Check your connection and try again.",
  sending: 'Sending…',
});

// The thanks screen (F136; Legal set AA 2026-11-20, exact lines). The link is the member's own to share:
// two share intents and a copy button, no contact upload, no address book. The server never returns
// anyone else's address, so nothing here can show who joined.
export const THANKS = Object.freeze({
  title: "You're on the founding waitlist.",
  body: 'The first 500 at invite time can claim a founding place by subscribing. Friends who join with your link '
    + 'move you up the queue, up to a limit. Ties keep sign-up order.',
  label: 'Your link',
  whatsapp: 'Share on WhatsApp',
  x: 'Share on X',
  copy: 'Copy link',
  shared: 'Shared. Your place updates when a friend joins.',
});
/** A device on the founders list (operator 12-21, Legal cleared): every form becomes this, never a second ask. */
export const ON_LIST = Object.freeze({
  title: "You're on the founders list.",
  body: "We'll email your invite when we launch. The full streak boards are open on this device.",
});
/** bg_fl_h=1: set with the HttpOnly bg_fl by every successful join (functions/_lib/gate.js); holds no identity. */
export const isJoined = (doc) => /(?:^|;\s*)bg_fl_h=1(?:;|$)/.test(doc.cookie ?? '');
export const positionTitle = (n) => `You're number ${n} on the founding waitlist.`;

const SHARE_TEXT = Object.freeze({
  whatsapp: (link) => `I'm on the BetGaffer founding waitlist, a sport prediction platform with Gaffer, an AI assistant that reads your ticket before you stake. Join with my link and I move up: ${link} (18+)`,
  x: (link) => `On the founding waitlist for @BetGaffer: recommended picks graded in public, and Gaffer reads your ticket before you stake. Join with my link and I move up: ${link} 18+`,
});

/** The share intent URL for 'whatsapp' or 'x'. */
export function shareUrl(kind, link) {
  const text = encodeURIComponent(SHARE_TEXT[kind](link));
  return kind === 'whatsapp' ? `https://wa.me/?text=${text}` : `https://twitter.com/intent/tweet?text=${text}`;
}

const REF_RE = /^[0-9a-f]{10}$/;
const LINK_PREFIX = '/join/';

/** The ref code from a location.hash string (#r=<code>), or '' when absent or malformed. */
export function refFromHash(hash) {
  const r = new URLSearchParams(String(hash || '').replace(/^#/, '')).get('r');
  return r !== null && REF_RE.test(r) ? r : '';
}

/** The link only when it is this site's own /join/<code>, so a tampered answer cannot plant a foreign URL. */
export function saneLink(link, origin) {
  if (typeof link !== 'string' || !link.startsWith(origin)) return '';
  const path = link.slice(origin.length);
  return path.startsWith(LINK_PREFIX) && REF_RE.test(path.slice(LINK_PREFIX.length)) ? link : '';
}

/** { title, link } for a success payload; position only as a positive integer. */
export function thanksView(data, origin) {
  const link = saneLink(data && data.link, origin);
  if (!link) return null;
  const n = data.position;
  return { title: Number.isInteger(n) && n > 0 ? positionTitle(n) : THANKS.title, link };
}

// = site/lib/num.js fmtInt (this module is served alone and cannot import it -- see the header
// comment; tests/num.test.js's ONE-formatter guard allowlists this exact duplicate, and
// tests/waitlist.test.js asserts it produces identical output). Unlike places/cap (always <= 500
// today), applications is uncapped and can run into four figures.
const fmtInt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** { left, cap } from a GET /api/waitlist payload, or null when the payload is not sane. */
function sanePlaces(data) {
  if (!data || typeof data !== 'object') return null;
  const { places_left: left, cap } = data;
  if (!Number.isInteger(cap) || cap <= 0 || !Number.isInteger(left) || left < 0 || left > cap) return null;
  return { left, cap };
}

/** The real, uncapped applications total from a GET /api/waitlist payload, or null when not sane. */
function saneApplications(data) {
  if (!data || typeof data !== 'object') return null;
  const { applications } = data;
  return Number.isInteger(applications) && applications >= 0 ? applications : null;
}

/**
 * The counter text from a GET /api/waitlist payload, or null when the payload is not sane (the
 * static text then stays). The tile on /waitlist/ is labelled "Waitlist places", so it reads
 * "n of 500 left" / "All 500 taken"; `long` is the form's own line, which has no label. Never a
 * date, never a countdown.
 */
export function placesText(data, { long = false } = {}) {
  const p = sanePlaces(data);
  if (!p) return null;
  if (p.left === 0) return long ? `All ${p.cap} waitlist places are taken` : `All ${p.cap} taken`;
  return long ? `${p.left} of ${p.cap} waitlist places left` : `${p.left} of ${p.cap} left`;
}

/**
 * An updater for every [data-waitlist-places] counter and [data-waitlist-full] line in doc. At 0 the
 * lines are shown; once the page has said "taken" it never shows a number again (a stale cached
 * answer from another data centre must not make the count rise in front of the reader).
 */
export function placesUpdater(doc) {
  const counters = [...doc.querySelectorAll('[data-waitlist-places]')];
  const fullLines = [...doc.querySelectorAll('[data-waitlist-full]')];
  // The tile has no safe static number (unlike places/cap, which start at the real cap) -- it ships
  // `hidden` and is only ever shown once a real count has arrived (operator 2026-10-19: "a true
  // reflection", never a placeholder guess).
  const appCounters = [...doc.querySelectorAll('[data-waitlist-applications]')];
  let full = false;
  return (data) => {
    if (!full) {
      const p = sanePlaces(data);
      if (p) {
        for (const el of counters) el.textContent = placesText(data, { long: el.getAttribute('data-waitlist-places') === 'long' });
        if (p.left === 0) {
          full = true;
          for (const el of fullLines) el.hidden = false;
        }
      }
    }
    const apps = saneApplications(data);
    if (apps !== null) {
      for (const el of appCounters) {
        el.textContent = `${fmtInt(apps)} ${apps === 1 ? 'application' : 'applications'}`;
        el.hidden = false;
      }
    }
  };
}

/** The message to show for a POST response: the server's when it is a sane string, else a fallback. */
export function messageFor(status, data) {
  const m = data && typeof data === 'object' ? data.message : undefined;
  if (typeof m === 'string' && m.trim() !== '' && m.length <= MAX_MESSAGE) return m;
  if (status >= 200 && status < 300) return FALLBACK.ok;
  if (status === 429) return FALLBACK.slow;
  if (status >= 400 && status < 500) return FALLBACK.invalid;
  return FALLBACK.down;
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

let placesPromise = null;
function loadPlaces() {
  if (!placesPromise) {
    placesPromise = fetch(ENDPOINT, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then((res) => (res.ok ? readJson(res) : null))
      .catch(() => null);
  }
  return placesPromise;
}

function el(doc, tag, props = {}, text = '') {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) node.setAttribute(k, v);
  node.textContent = text;
  return node;
}

/** Builds the thanks block (title, body, link, WhatsApp / X / copy) after the form and hides the form. */
function showThanks(form, view, win) {
  const doc = form.ownerDocument;
  const box = el(doc, 'section', { class: 'bg-wl-thanks', 'data-waitlist-thanks': '', tabindex: '-1' });
  box.append(el(doc, 'h2', { class: 't-d2' }, view.title), el(doc, 'p', { class: 't-b' }, THANKS.body));
  box.append(el(doc, 'label', { class: 'bg-wl__label', for: 'wl-link' }, THANKS.label));
  const field = el(doc, 'input', { class: 'bg-wl__input', id: 'wl-link', type: 'text', readonly: '', value: view.link });
  const actions = el(doc, 'div', { class: 'bg-wl-thanks__actions' });
  const note = el(doc, 'p', { class: 'bg-wl__status', role: 'status', 'aria-live': 'polite' });
  const said = () => { note.textContent = THANKS.shared; note.setAttribute('data-state', 'ok'); };
  for (const [kind, label] of [['whatsapp', THANKS.whatsapp], ['x', THANKS.x]]) {
    const a = el(doc, 'a', { class: 'bg-btn', href: shareUrl(kind, view.link), target: '_blank', rel: 'noopener noreferrer' }, label);
    a.addEventListener('click', said);
    actions.append(a);
  }
  const copy = el(doc, 'button', { class: 'bg-btn', type: 'button' }, THANKS.copy);
  copy.addEventListener('click', async () => {
    try {
      await win.navigator.clipboard.writeText(view.link);
    } catch {
      field.select(); // the clipboard API is refused in some in-app browsers: the field is selected to copy by hand
    }
    said();
  });
  actions.append(copy);
  box.append(field, actions, note);
  form.hidden = true;
  form.after(box);
  box.focus();
}

/** Replaces a form with the on-the-list state (once). */
function showOnList(form) {
  if (form.hidden) return null;
  const doc = form.ownerDocument;
  const box = el(doc, 'section', { class: 'bg-wl-thanks', 'data-waitlist-onlist': '', tabindex: '-1' });
  box.append(el(doc, 'h2', { class: 't-d2' }, ON_LIST.title), el(doc, 'p', { class: 't-b' }, ON_LIST.body));
  form.hidden = true;
  form.after(box);
  return box;
}

function enhance(form, win = typeof window === 'undefined' ? null : window) {
  const ref = win ? refFromHash(win.location.hash) : '';
  const status = form.querySelector('[data-waitlist-status]');
  const button = form.querySelector('button[type="submit"]');
  let busy = false;

  const say = (text, state) => {
    if (!status) return;
    status.textContent = text;
    if (state) status.setAttribute('data-state', state); else status.removeAttribute('data-state');
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault(); // the browser has already enforced required / type=email
    if (busy) return;
    busy = true;
    if (button) button.disabled = true;
    form.setAttribute('aria-busy', 'true');
    say(FALLBACK.sending, null);
    try {
      const res = await fetch(form.action || ENDPOINT, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams([...new FormData(form), ...(ref ? [['ref', ref]] : [])]),
        credentials: 'same-origin',
      });
      const data = await readJson(res);
      const ok = res.ok && data !== null && data.ok === true;
      const view = ok ? thanksView(data, win.location.origin) : null;
      if (view) showThanks(form, view, win); // D681: a share link only if the operator keeps the referral loop
      else if (!ok) say(messageFor(res.status, data), 'error');
      if (ok) {
        form.reset();
        // The join set the cookies: this form, every other form on the page and the streak boards switch now.
        form.ownerDocument.dispatchEvent(new win.CustomEvent('bg:joined', { detail: { form } }));
      }
    } catch {
      say(FALLBACK.offline, 'error');
    } finally {
      busy = false;
      if (button) button.disabled = false;
      form.removeAttribute('aria-busy');
    }
  });
}

/**
 * Wire every waitlist form on the page and fill the counters. Dependencies are injectable (tests
 * drive it with a fake DOM); in the browser it runs with the defaults. Resolves once the counters
 * have been filled (or left as they are).
 */
export async function init({ doc = document, load = loadPlaces } = {}) {
  const forms = [...doc.querySelectorAll('form[data-waitlist]')];
  const onList = (focusOn) => {
    for (const form of forms) {
      const box = showOnList(form);
      if (box && form === focusOn) box.focus();
    }
  };
  doc.addEventListener('bg:joined', (e) => onList(e.detail?.form));
  if (isJoined(doc)) onList(null);
  else for (const form of forms) enhance(form);
  if (doc.querySelector('[data-waitlist-places]') || doc.querySelector('[data-waitlist-full]')) {
    const update = placesUpdater(doc);
    try {
      update(await load());
    } catch {
      // the counter keeps its static text
    }
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { init(); }, { once: true });
  else init();
}
