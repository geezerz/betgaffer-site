// The /unsubscribe pages (S533 #1405). functions/unsubscribe.js serves them at /unsubscribe?t=…, so the stop form
// has no action: it posts back to that same URL, token included, and the page itself never holds the token.
import { escHtml } from './esc.js';

const KEEP = ['You keep your place on the list.', "You'll still get one email when we launch, with your invite."];

const PAGES = Object.freeze({
  stop: {
    title: 'Stop these emails',
    heading: 'Stop emails from BetGaffer?',
    lines: ["We'll stop sending you news about BetGaffer Founder Program.", ...KEEP],
    button: 'Stop these emails',
  },
  stopped: {
    title: "You're unsubscribed",
    heading: "Done. We've stopped these emails.",
    lines: KEEP,
  },
  'bad-link': {
    title: 'Link not recognised',
    heading: "That link didn't work.",
    lines: ['Use the "Stop these emails" link in the email we sent you, or email support@betgaffer.com from the address you joined with.'],
  },
});

export const EMAIL_PAGE_KINDS = Object.freeze(Object.keys(PAGES));

/** { path, title, description, noindex, banner, body } for site/build.mjs's add(). */
export function emailPage(kind) {
  const p = PAGES[kind];
  const form = p.button ? `\n<form method="post"><button type="submit" class="bg-btn bg-btn--primary">${escHtml(p.button)}</button></form>` : '';
  return {
    path: `/email/${kind}/`,
    title: p.title,
    description: p.heading,
    noindex: true,
    banner: false,
    body: `<section class="bg-wl-result" aria-labelledby="em-h">
<p class="t-lbl">BetGaffer Founder Program</p>
<h1 class="t-d2" id="em-h">${escHtml(p.heading)}</h1>
${p.lines.map((l) => `<p class="t-b">${escHtml(l)}</p>`).join('\n')}${form}
<p class="bg-wl-result__back"><a href="/">Back to today's predictions</a></p>
</section>`,
  };
}
