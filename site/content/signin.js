// /signin/ (operator D681; Legal cleared 12-21): email → 6-digit code → the member's place, link and count.
// JS-only: the <noscript> line says so (6c: accepted shortcut). waitlist.js drives it ([data-signin]).
import { escHtml } from '../lib/esc.js';
import { waitlistForm } from '../lib/waitlist-form.js';
import { CLAIM_DAYS, WAITLIST_PLACES } from '../lib/founding.js';

export const META = Object.freeze({
  path: '/signin/',
  title: 'Sign in',
  description: 'Sign in with the email you joined the founders list with to see your place and your link.',
  noindex: true,
});

export function render() {
  return `<section class="bg-wl-result bg-si" data-signin data-places="${WAITLIST_PLACES}" data-claim-days="${CLAIM_DAYS}" aria-labelledby="si-h">
<p class="t-lbl">Founders list</p>
<h1 class="t-d2" id="si-h">Sign in to your founding place</h1>
<noscript><p class="t-b">Signing in needs JavaScript. You can still join on the <a href="/waitlist/">founders page</a>.</p></noscript>
<div data-signin-step="email">
<p class="t-b">${escHtml("Enter the email you joined with. We'll send you a 6-digit code. New here? The same step puts you on the founders list.")}</p>
${waitlistForm({ idPrefix: 'si', places: false, signin: true })}
</div>
<form class="bg-wl" method="post" action="/api/signin/verify" data-signin-code hidden>
<p class="t-b">Enter the 6-digit code we sent. It works for ten minutes.</p>
<div class="bg-otp" data-otp>
<label class="bg-wl__label" for="si-code">6-digit code</label>
<div class="bg-otp__wrap">
<div class="bg-otp__cells" aria-hidden="true">${'<span class="bg-otp__cell"></span>'.repeat(6)}</div>
<input class="bg-otp__input" id="si-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required spellcheck="false">
</div>
</div>
<p class="bg-otp__resend"><button type="button" class="bg-otp__link" data-signin-resend disabled>Didn't get it? Send a new code</button><span class="bg-otp__wait" data-signin-wait></span></p>
<div class="bg-wl__actions">
<button type="submit" class="bg-btn bg-btn--primary bg-si__go">Sign in</button>
</div>
<p class="bg-wl__status" role="status" aria-live="polite" data-signin-status></p>
</form>
<div data-signin-member hidden></div>
</section>`;
}
