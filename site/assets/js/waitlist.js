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

// The signed-in member panel (operator D681; Legal cleared 12-21, exact lines; the share labels are F136's AA set).
// The link is the member's own to share: two share intents and a copy button, no contact upload, no address book.
export const MEMBER = Object.freeze({
  place: (n) => `You're number ${n} on the founders list.`,
  rule: (places, days) => `The first ${places} get a founding place, claimed with a paid subscription within ${days} days of launch.`,
  share: 'Share your link: friends who join with it move you up, up to 20.',
  friends: (n) => `${n} ${n === 1 ? 'friend' : 'friends'} joined with your link`,
  label: 'Your link',
  whatsapp: 'Share on WhatsApp',
  x: 'Share on X',
  copy: 'Copy link',
  shared: 'Shared. Your place updates when a friend joins.',
  signOut: 'Sign out',
  everywhere: 'Sign out on every device',
});
export const SIGN_IN_LINK = 'Sign in to see your place and your link';
/** A device on the founders list (operator 12-21, Legal cleared): every form becomes this, never a second ask. */
export const ON_LIST = Object.freeze({
  title: "You're on the founders list.",
  body: "We'll email your invite when we launch. The full streak boards are open on this device.",
});
/** bg_fl_h=1: set with the HttpOnly bg_fl by every successful join (functions/_lib/gate.js); holds no identity. */
export const isJoined = (doc) => /(?:^|;\s*)bg_fl_h=1(?:;|$)/.test(doc.cookie ?? '');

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

/** The signed-in panel: place, link (share / copy), count, and the two sign-out buttons. */
function memberPanel(doc, me, { places, days }, win, onSignOut) {
  const box = el(doc, 'section', { class: 'bg-wl-thanks', 'data-member': '', tabindex: '-1' });
  box.append(el(doc, 'h2', { class: 't-d2' }, MEMBER.place(me.place)), el(doc, 'p', { class: 't-b' }, MEMBER.rule(places, days)),
    el(doc, 'p', { class: 't-b' }, MEMBER.share));
  box.append(el(doc, 'label', { class: 'bg-wl__label', for: 'si-link' }, MEMBER.label));
  const field = el(doc, 'input', { class: 'bg-wl__input', id: 'si-link', type: 'text', readonly: '', value: me.link });
  const actions = el(doc, 'div', { class: 'bg-wl-thanks__actions' });
  const note = el(doc, 'p', { class: 'bg-wl__status', role: 'status', 'aria-live': 'polite' });
  const said = () => { note.textContent = MEMBER.shared; note.setAttribute('data-state', 'ok'); };
  for (const [kind, label] of [['whatsapp', MEMBER.whatsapp], ['x', MEMBER.x]]) {
    const a = el(doc, 'a', { class: 'bg-btn', href: shareUrl(kind, me.link), target: '_blank', rel: 'noopener noreferrer' }, label);
    a.addEventListener('click', said);
    actions.append(a);
  }
  const copy = el(doc, 'button', { class: 'bg-btn', type: 'button' }, MEMBER.copy);
  copy.addEventListener('click', async () => {
    try {
      await win.navigator.clipboard.writeText(me.link);
    } catch {
      field.select(); // the clipboard API is refused in some in-app browsers: the field is selected to copy by hand
    }
    said();
  });
  actions.append(copy);
  const out = el(doc, 'div', { class: 'bg-wl-thanks__actions' });
  for (const [label, everywhere] of [[MEMBER.signOut, false], [MEMBER.everywhere, true]]) {
    const b = el(doc, 'button', { class: 'bg-btn', type: 'button', 'data-signout': everywhere ? 'everywhere' : 'here' }, label);
    b.addEventListener('click', () => onSignOut(everywhere));
    out.append(b);
  }
  box.append(field, actions, note, el(doc, 'p', { class: 't-b', 'data-member-friends': '' }, MEMBER.friends(me.referrals)), out);
  return box;
}

/** A /api/me payload the panel can show, or null (a tampered or partial answer shows nothing personal). */
export function saneMe(data, origin) {
  if (!data || !Number.isInteger(data.place) || data.place < 1 || !Number.isInteger(data.referrals) || data.referrals < 0) return null;
  const link = saneLink(data.link, origin);
  return link ? { place: data.place, link, referrals: data.referrals } : null;
}

/** Replaces a form with the on-the-list state (once). */
function showOnList(form) {
  if (form.hidden) return null;
  const doc = form.ownerDocument;
  const box = el(doc, 'section', { class: 'bg-wl-thanks', 'data-waitlist-onlist': '', tabindex: '-1' });
  const signIn = el(doc, 'p', { class: 't-b' });
  signIn.append(el(doc, 'a', { href: '/signin/' }, SIGN_IN_LINK));
  box.append(el(doc, 'h2', { class: 't-d2' }, ON_LIST.title), el(doc, 'p', { class: 't-b' }, ON_LIST.body), signIn);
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
      if (!ok) say(messageFor(res.status, data), 'error');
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

const RESEND_AFTER_S = 60;
const CODE_RE = /^\d{6}$/;

/**
 * /signin/ ([data-signin], operator D681): email → 6-digit code → the member panel. GET /api/me runs only on a device
 * that joined (bg_fl_h=1), so a stranger's page view costs no request. Every message shown is the server's.
 */
async function signin(root, { win, fetchFn }) {
  const doc = root.ownerDocument;
  const emailStep = root.querySelector('[data-signin-step="email"]');
  const emailForm = root.querySelector('form[data-signin-email]');
  const codeForm = root.querySelector('form[data-signin-code]');
  const member = root.querySelector('[data-signin-member]');
  const resend = root.querySelector('[data-signin-resend]');
  const status = (form) => form.querySelector('[role="status"]');
  const say = (form, text, state) => { const s = status(form); s.textContent = text; s.setAttribute('data-state', state); };
  const counts = { places: Number(root.getAttribute('data-places')), days: Number(root.getAttribute('data-claim-days')) };
  const post = async (path, body) => {
    try {
      const res = await fetchFn(path, { method: 'POST', headers: { Accept: 'application/json' }, body, credentials: 'same-origin' });
      return { res, data: await readJson(res) };
    } catch {
      return { res: { ok: false, status: 0 }, data: null };
    }
  };
  let email = '';
  let adult = '';
  const show = (step) => {
    emailStep.hidden = step !== 'email';
    codeForm.hidden = step !== 'code';
    member.hidden = step !== 'member';
  };
  const loadMember = async () => {
    let me = null;
    try {
      const res = await fetchFn('/api/me', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      me = res.ok ? saneMe(await readJson(res), win.location.origin) : null;
    } catch { /* stays signed out */ }
    if (!me) { show('email'); return; }
    member.replaceChildren(memberPanel(doc, me, counts, win, async (everywhere) => {
      await post('/api/signout', new URLSearchParams(everywhere ? { everywhere: 'yes' } : {}));
      member.replaceChildren();
      show('email');
    }));
    show('member');
  };
  const ask = async () => {
    const ref = refFromHash(win.location.hash);
    return post('/api/signin/request', new URLSearchParams({ email, adult, bg_ref: '', ...(ref ? { ref } : {}) }));
  };
  // The code step: six boxes painted over ONE real input, so paste and one-time-code autofill keep working;
  // the sixth digit submits by itself.
  const otp = codeForm.querySelector('[data-otp]');
  const input = otp.querySelector('input[name="code"]');
  const cells = [...otp.querySelectorAll('.bg-otp__cell')];
  const wait = root.querySelector('[data-signin-wait]');
  const mark = (node, attr, on) => (on ? node.setAttribute(attr, '') : node.removeAttribute(attr));
  const paint = () => {
    const v = input.value;
    const focused = doc.activeElement === input;
    cells.forEach((c, i) => {
      c.textContent = v[i] ?? '';
      mark(c, 'data-filled', Boolean(v[i]));
      mark(c, 'data-active', focused && i === Math.min(v.length, cells.length - 1));
    });
  };
  const busy = (form, on) => mark(form, 'aria-busy', on);
  const armResend = () => {
    resend.disabled = true;
    let left = RESEND_AFTER_S;
    const tick = () => {
      if (left <= 0) { resend.disabled = false; wait.textContent = ''; return; }
      wait.textContent = ` in ${left}s`;
      left -= 1;
      win.setTimeout(tick, 1000);
    };
    tick();
  };
  let sending = false;
  const submitCode = async () => {
    if (sending) return;
    const code = input.value;
    if (!CODE_RE.test(code)) { otp.setAttribute('data-state', 'error'); input.focus(); paint(); return; }
    sending = true;
    busy(codeForm, true);
    otp.setAttribute('data-state', 'busy');
    const { res, data } = await post('/api/signin/verify', new URLSearchParams({ email, code }));
    sending = false;
    busy(codeForm, false);
    if (!(res.ok && data && data.ok === true)) {
      otp.setAttribute('data-state', 'error');
      say(codeForm, messageFor(res.status, data), 'error');
      input.value = '';
      input.focus();
      paint();
      return;
    }
    otp.setAttribute('data-state', 'ok');
    doc.dispatchEvent(new win.CustomEvent('bg:joined', { detail: {} })); // verify set the founders-list cookies too
    await loadMember();
    input.value = '';
    otp.removeAttribute('data-state');
    paint();
  };
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').slice(0, cells.length);
    if (digits !== input.value) input.value = digits;
    if (otp.getAttribute('data-state') === 'error') otp.removeAttribute('data-state');
    paint();
    if (digits.length === cells.length) submitCode();
  });
  for (const type of ['focus', 'blur', 'keyup', 'click']) input.addEventListener(type, paint);
  codeForm.addEventListener('submit', (event) => { event.preventDefault(); submitCode(); });
  emailForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const field = (name) => emailForm.querySelector(`input[name="${name}"]`);
    if (field('bg_ref').value) return; // the honeypot: a bot gets nothing
    email = field('email').value;
    adult = field('adult').checked ? 'yes' : '';
    busy(emailForm, true);
    const { res, data } = await ask();
    busy(emailForm, false);
    if (!(res.ok && data && data.ok === true)) { say(emailForm, messageFor(res.status, data), 'error'); return; }
    show('code');
    say(codeForm, messageFor(res.status, data), 'ok');
    input.focus();
    paint();
    armResend();
  });
  resend.addEventListener('click', async () => {
    resend.disabled = true;
    const { res, data } = await ask();
    say(codeForm, messageFor(res.status, data), res.ok ? 'ok' : 'error');
    input.focus();
    armResend();
  });
  if (isJoined(doc)) await loadMember(); else show('email');
}

/**
 * Wire every waitlist form on the page and fill the counters. Dependencies are injectable (tests
 * drive it with a fake DOM); in the browser it runs with the defaults. Resolves once the counters
 * have been filled (or left as they are).
 */
export async function init({
  doc = document, load = loadPlaces, win = typeof window === 'undefined' ? null : window, fetchFn = (...a) => fetch(...a),
} = {}) {
  for (const root of doc.querySelectorAll('[data-signin]')) await signin(root, { win, fetchFn });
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
