// The founders-list gate shared by functions/api/gate.js and (for the cookies) the waitlist.
// Runs in workerd: Web APIs only, no node: imports. Not a route (no onRequest* export).
//
// bg_fl is `<exp>.<hex HMAC-SHA256(secret, 'gate:' + exp)>`: a signed expiry, nothing about the person.
// bg_fl_h=1 is the same fact for the page script (not HttpOnly: streaks.js only asks the gate when it is set).

import { hmacHex } from './waitlist-core.js';

export { hmacHex, rateIdentity } from './waitlist-core.js';

const DAY_S = 86400;
export const COOKIE_DAYS = 180;
const MAX_AHEAD_S = 181 * DAY_S; // a day over COOKIE_DAYS for clock skew
const VALUE_RE = /^(\d{1,12})\.([0-9a-f]{64})$/;

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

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

