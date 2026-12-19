// The founders-list gate shared by functions/api/gate.js and (for the cookies) the waitlist.
// Runs in workerd: Web APIs only, no node: imports. Not a route (no onRequest* export).
//
// bg_fl is `<exp>.<hex HMAC-SHA256(secret, 'gate:' + exp)>`: a signed expiry, nothing about the person.
// bg_fl_h=1 is the same fact for the page script (not HttpOnly: streaks.js only asks the gate when it is set).

const DAY_S = 86400;
export const COOKIE_DAYS = 180;
const MAX_AHEAD_S = 181 * DAY_S; // a day over COOKIE_DAYS for clock skew
const VALUE_RE = /^(\d{1,12})\.([0-9a-f]{64})$/;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
}

/** The cookie value for a gate that expires at expSec (epoch seconds). */
export async function sign(secret, expSec) {
  return `${expSec}.${await hmacHex(secret, `gate:${expSec}`)}`;
}

/** True for a well-formed, unexpired value signed with `secret` that does not outlive COOKIE_DAYS + a day. */
export async function verify(secret, value, nowSec) {
  const m = typeof value === 'string' ? VALUE_RE.exec(value) : null;
  if (!m) return false;
  const exp = Number(m[1]);
  if (!(exp > nowSec && exp <= nowSec + MAX_AHEAD_S)) return false;
  const want = await hmacHex(secret, `gate:${exp}`);
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0;
}

/** The two Set-Cookie strings the waitlist sends on a successful join. */
export async function gateCookies(secret, nowSec) {
  const attrs = `Secure; SameSite=Lax; Path=/; Max-Age=${COOKIE_DAYS * DAY_S}`;
  return [`bg_fl=${await sign(secret, nowSec + COOKIE_DAYS * DAY_S)}; HttpOnly; ${attrs}`, `bg_fl_h=1; ${attrs}`];
}

/** AES-256-GCM: { iv, ct } base64 (ct = ciphertext + the 16-byte tag, as WebCrypto writes it) -> parsed JSON. Throws on any failure. */
export async function decryptGated(keyB64, { iv, ct }) {
  const raw = b64(keyB64);
  if (raw.length !== 32) throw new Error('key length');
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(iv) }, key, b64(ct))));
}

/**
 * The rate-limit identity: an IPv4 address as-is, an IPv6 address reduced to its /56 (as in
 * functions/api/waitlist.js, whose copy this is). Unparseable input is used verbatim; it is only ever hashed.
 */
export function rateIdentity(ip) {
  let s = ip.trim().toLowerCase();
  if (!s.includes(':')) return `v4:${s}`;
  s = s.replace(/%.*$/, '');
  const v4tail = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4tail) {
    const o = v4tail.slice(2).map(Number);
    if (o.some((n) => n > 255)) return `raw:${s}`;
    s = `${v4tail[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return `raw:${s}`;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups;
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return `raw:${s}`;
    groups = [...head, ...Array(missing).fill('0'), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return `raw:${s}`;
  const n = groups.map((g) => parseInt(g, 16));
  if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) return `v4:${n[6] >> 8}.${n[6] & 255}.${n[7] >> 8}.${n[7] & 255}`;
  return `v6:${n.slice(0, 3).map((x) => x.toString(16)).join(':')}:${(n[3] & 0xff00).toString(16)}::/56`;
}
