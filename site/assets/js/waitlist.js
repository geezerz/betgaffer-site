// BetGaffer Founder Program: progressive enhancement for form[data-waitlist] and the places counter (plan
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
  // = SENT in functions/api/signin/request.js (this module is served alone and cannot import it;
  // tests/waitlist.test.js asserts equality): a join and a sign-in both answer with the code-sent line.
  ok: 'Check your email for a 6-digit code. It works for ten minutes. Asked more than once? Use the newest code.',
  invalid: 'Please check your email address and the 18+ box, then try again.',
  slow: 'Too many attempts — try again in an hour.',
  down: 'The waitlist is temporarily unavailable.',
  offline: "Couldn't reach the waitlist. Check your connection and try again.",
  sending: 'Sending…',
});

// The signed-in member panel (operator D681; Legal cleared 12-21, exact lines; the share labels are F136's AA set).
// The link is the member's own to share: two share intents and a copy button, no contact upload, no address book.
export const MEMBER = Object.freeze({
  place: (n) => `You're #${n} on the list for BetGaffer Founder Program.`,
  // = the welcome email's "What happens next" (functions/_lib/mail.js, the operator's wording 12-22; a test holds them equal; past
  // `places` the email adds its own "You're #N on the list." opener). Past `places` a place comes only if one comes free.
  rule: (places, days, place) => (place <= places
    ? [`As Founding Member #${place} on the waitlist, your place is reserved until 11:59pm Lagos time on the ${days}th day after launch.`,
      'When we launch, your place becomes yours when you subscribe, using the email you joined with and a verified phone number.']
    : [`Founder places go to our first ${places} paid members, and the first ${places} on the list are reserved.`,
      "We'll email you an invite at launch too.",
      `Any reserved place not claimed by 11:59 pm Lagos time on the ${days}th day after launch goes to the earliest paying member without one.`]).join('\n'),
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
/** A device on the list for BetGaffer Founder Program (operator 12-21, Legal cleared): every form becomes this, never a second ask. */
export const ON_LIST = Object.freeze({
  title: "You're on the list for BetGaffer Founder Program.",
  body: "We'll email your invite when we launch. The full streak boards are open on this device.",
});
/** bg_fl_h=1: set with the HttpOnly bg_fl by every successful join (functions/_lib/gate.js); holds no identity. */
export const isJoined = (doc) => /(?:^|;\s*)bg_fl_h=1(?:;|$)/.test(doc.cookie ?? '');

const SHARE_TEXT = Object.freeze({
  whatsapp: (link) => `I've joined the BetGaffer Founder Program waitlist. BetGaffer is a sport prediction platform with Gaffer, an AI assistant that reads your ticket before you stake. Join with my link and I move up: ${link} (18+)`,
  x: (link) => `On the @BetGaffer Founder Program waitlist: recommended picks graded in public, and Gaffer reads your ticket before you stake. Join with my link and I move up: ${link} 18+`,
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
        for (const el of counters) {
          el.textContent = placesText(data, { long: el.getAttribute('data-waitlist-places') === 'long' });
          el.hidden = false; // a counter that ships hidden (the /streaks pages) has no number until a real count arrives
        }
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
  box.append(el(doc, 'h2', { class: 't-d2' }, MEMBER.place(me.place)), el(doc, 'p', { class: 't-b' }, MEMBER.rule(places, days, me.place)),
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
  if (form.hasAttribute('data-onlist')) return null;
  form.setAttribute('data-onlist', '');
  const doc = form.ownerDocument;
  const box = el(doc, 'section', { class: 'bg-wl-thanks', 'data-waitlist-onlist': '', tabindex: '-1' });
  const signIn = el(doc, 'p', { class: 't-b' });
  signIn.append(el(doc, 'a', { href: '/signin/' }, SIGN_IN_LINK));
  box.append(el(doc, 'h2', { class: 't-d2' }, ON_LIST.title), el(doc, 'p', { class: 't-b' }, ON_LIST.body), signIn);
  form.hidden = true;
  form.after(box);
  return box;
}

function enhance(form, win = typeof window === 'undefined' ? null : window, fetchFn = (...a) => fetch(...a)) {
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
      const field = (name) => form.querySelector(`input[name="${name}"]`);
      const body = new URLSearchParams({ email: field('email').value, adult: field('adult').checked ? 'yes' : '', bg_ref: field('bg_ref').value, ...(ref ? { ref } : {}) });
      const { res, data } = await postForm(fetchFn, form.action || ENDPOINT, body);
      if (!(res.ok && data !== null && data.ok === true)) { say(messageFor(res.status, data), 'error'); return; }
      // Join with a code (operator 12-21): the address joins once the emailed code is entered here.
      say('', null);
      const prefix = (form.querySelector('input[type="email"]')?.id ?? 'wl-email').replace(/-email$/, '');
      const step = codeStep(form.ownerDocument, {
        prefix, submit: JOIN_SUBMIT, sent: messageFor(res.status, data), win, fetchFn, origin: form,
        again: () => postForm(fetchFn, form.action || ENDPOINT, body),
        verifyBody: (code) => new URLSearchParams({ email: body.get('email'), code }),
        onDone: async () => { step.form.remove(); },
      });
      form.hidden = true;
      form.after(step.form);
      step.focus();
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
const JOIN_SUBMIT = 'Join BetGaffer Founder Program';
const CODE_RE = /^\d{6}$/;
const CODE_STEP = Object.freeze({
  lead: 'Enter the 6-digit code we sent. It works for ten minutes.',
  label: '6-digit code',
  resend: "Didn't get it? Send a new code",
});

/** POST a form body; { res, data } (a network failure reads as status 0). */
async function postForm(fetchFn, path, body) {
  try {
    const res = await fetchFn(path, { method: 'POST', headers: { Accept: 'application/json' }, body, credentials: 'same-origin' });
    return { res, data: await readJson(res) };
  } catch {
    return { res: { ok: false, status: 0 }, data: null };
  }
}

const mark = (node, attr, on) => (on ? node.setAttribute(attr, '') : node.removeAttribute(attr));

/**
 * The code step (operator 12-21), the same on /signin/ and under every join form: six boxes painted over ONE real
 * input (paste and one-time-code autofill keep working), the sixth digit submits by itself, "Send a new code" is a
 * text link with its countdown, and the primary button is a full row. Returns { form, focus }; onDone runs once the
 * code is verified (verify has set the founders-list and session cookies by then).
 */
function codeStep(doc, { prefix, submit, sent, again, verifyBody, win, fetchFn, onDone, origin = null }) {
  const form = el(doc, 'form', { class: 'bg-wl bg-code', method: 'post', action: '/api/signin/verify', 'data-signin-code': '' });
  const otp = el(doc, 'div', { class: 'bg-otp', 'data-otp': '' });
  const wrap = el(doc, 'div', { class: 'bg-otp__wrap' });
  const box = el(doc, 'div', { class: 'bg-otp__cells', 'aria-hidden': 'true' });
  const cells = Array.from({ length: 6 }, () => el(doc, 'span', { class: 'bg-otp__cell' }));
  box.append(...cells);
  const input = el(doc, 'input', {
    class: 'bg-otp__input', id: `${prefix}-code`, name: 'code', type: 'text', inputmode: 'numeric',
    autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxlength: '6', required: '', spellcheck: 'false',
  });
  wrap.append(box, input);
  otp.append(el(doc, 'label', { class: 'bg-wl__label', for: `${prefix}-code` }, CODE_STEP.label), wrap);
  const resendLine = el(doc, 'p', { class: 'bg-otp__resend' });
  const resend = el(doc, 'button', { type: 'button', class: 'bg-otp__link', 'data-signin-resend': '' }, CODE_STEP.resend);
  const wait = el(doc, 'span', { class: 'bg-otp__wait', 'data-signin-wait': '' });
  resendLine.append(resend, wait);
  const actions = el(doc, 'div', { class: 'bg-wl__actions' });
  actions.append(el(doc, 'button', { type: 'submit', class: 'bg-btn bg-btn--primary bg-code__go' }, submit));
  const status = el(doc, 'p', { class: 'bg-wl__status', role: 'status', 'aria-live': 'polite', 'data-signin-status': '' });
  form.append(el(doc, 'p', { class: 't-b' }, CODE_STEP.lead), otp, resendLine, actions, status);

  const say = (text, state) => { status.textContent = text; status.setAttribute('data-state', state); };
  const paint = () => {
    const v = input.value;
    const focused = doc.activeElement === input;
    cells.forEach((c, i) => {
      c.textContent = v[i] ?? '';
      mark(c, 'data-filled', Boolean(v[i]));
      mark(c, 'data-active', focused && i === Math.min(v.length, cells.length - 1));
    });
  };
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
  const check = async () => {
    if (sending) return;
    const code = input.value;
    if (!CODE_RE.test(code)) { otp.setAttribute('data-state', 'error'); input.focus(); paint(); return; }
    sending = true;
    mark(form, 'aria-busy', true);
    otp.setAttribute('data-state', 'busy');
    const { res, data } = await postForm(fetchFn, '/api/signin/verify', verifyBody(code));
    sending = false;
    mark(form, 'aria-busy', false);
    if (!(res.ok && data && data.ok === true)) {
      otp.setAttribute('data-state', 'error');
      say(messageFor(res.status, data), 'error');
      input.value = '';
      input.focus();
      paint();
      return;
    }
    otp.setAttribute('data-state', 'ok');
    doc.dispatchEvent(new win.CustomEvent('bg:joined', { detail: { form: origin } })); // the founders-list cookies are set now
    await onDone();
  };
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').slice(0, cells.length);
    if (digits !== input.value) input.value = digits;
    if (otp.getAttribute('data-state') === 'error') otp.removeAttribute('data-state');
    paint();
    if (digits.length === cells.length) check();
  });
  for (const type of ['focus', 'blur', 'keyup', 'click']) input.addEventListener(type, paint);
  form.addEventListener('submit', (event) => { event.preventDefault(); check(); });
  resend.addEventListener('click', async () => {
    resend.disabled = true;
    const { res, data } = await again();
    say(messageFor(res.status, data), res.ok ? 'ok' : 'error');
    input.focus();
    armResend();
  });
  say(sent, 'ok');
  armResend();
  return { form, focus: () => { input.focus(); paint(); } };
}

/**
 * /signin/ ([data-signin], operator D681): email → 6-digit code → the member panel. GET /api/me runs only on a device
 * that joined (bg_fl_h=1), so a stranger's page view costs no request. Every message shown is the server's.
 */
async function signin(root, { win, fetchFn }) {
  const doc = root.ownerDocument;
  const emailStep = root.querySelector('[data-signin-step="email"]');
  const emailForm = root.querySelector('form[data-signin-email]');
  const slot = root.querySelector('[data-signin-code-slot]');
  const member = root.querySelector('[data-signin-member]');
  const counts = { places: Number(root.getAttribute('data-places')), days: Number(root.getAttribute('data-claim-days')) };
  const show = (step) => {
    emailStep.hidden = step !== 'email';
    slot.hidden = step !== 'code';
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
      await postForm(fetchFn, '/api/signout', new URLSearchParams(everywhere ? { everywhere: 'yes' } : {}));
      member.replaceChildren();
      show('email');
    }));
    slot.replaceChildren();
    show('member');
  };
  let busy = false;
  emailForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return; // one request per tap, however many taps
    const field = (name) => emailForm.querySelector(`input[name="${name}"]`);
    if (field('bg_ref').value) return; // the honeypot: a bot gets nothing
    const ref = refFromHash(win.location.hash);
    const body = new URLSearchParams({ email: field('email').value, adult: field('adult').checked ? 'yes' : '', bg_ref: '', ...(ref ? { ref } : {}) });
    busy = true;
    mark(emailForm, 'aria-busy', true);
    const { res, data } = await postForm(fetchFn, '/api/signin/request', body);
    busy = false;
    mark(emailForm, 'aria-busy', false);
    const s = emailForm.querySelector('[role="status"]');
    if (!(res.ok && data && data.ok === true)) { s.textContent = messageFor(res.status, data); s.setAttribute('data-state', 'error'); return; }
    const step = codeStep(doc, {
      prefix: 'si', submit: 'Sign in', sent: messageFor(res.status, data), win, fetchFn, onDone: loadMember,
      again: () => postForm(fetchFn, '/api/signin/request', body),
      verifyBody: (code) => new URLSearchParams({ email: body.get('email'), code }),
    });
    slot.replaceChildren(step.form);
    show('code');
    step.focus();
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
  else for (const form of forms) enhance(form, win, fetchFn);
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
