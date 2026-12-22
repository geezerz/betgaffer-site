// /signin/ (operator D681; Legal cleared 12-21): email → 6-digit code → the member's place, link and count.
// JS-only: the <noscript> line says so (6c: accepted shortcut). waitlist.js drives it ([data-signin]).
import { escHtml } from '../lib/esc.js';
import { waitlistForm } from '../lib/waitlist-form.js';
import { CLAIM_DAYS, WAITLIST_PLACES } from '../lib/founding.js';

export const META = Object.freeze({
  path: '/signin/',
  title: 'Sign in',
  description: 'Sign in with the email you joined BetGaffer Founder Program with to see your place and your link.',
  noindex: true,
});

export function render() {
  return `<section class="bg-wl-result bg-si" data-signin data-places="${WAITLIST_PLACES}" data-claim-days="${CLAIM_DAYS}" aria-labelledby="si-h">
<p class="t-lbl">BetGaffer Founder Program</p>
<h1 class="t-d2" id="si-h">Sign in to your Founder place</h1>
<noscript><p class="t-b">Signing in needs JavaScript. You can still join on the <a href="/waitlist/">founders page</a>.</p></noscript>
<div data-signin-step="email">
<p class="t-b">${escHtml("Enter the email you joined with. We'll send you a 6-digit code. New here? The same step puts you on the list for BetGaffer Founder Program.")}</p>
${waitlistForm({ idPrefix: 'si', places: false, signin: true })}
</div>
<div data-signin-code-slot hidden></div>
<div data-signin-member hidden></div>
</section>`;
}
