// The founding page /waitlist/ and the sitewide founding card (spec §2, §3 as amended in §14, §16.5; Plan A
// Task 4). BUILD ONLY.
//
// Every number comes from site/lib/founding.js, the benefit cards from its BENEFITS, so the page and
// the programme rules cannot drift. Every percentage printed sits inside data-figure="offer" (the claim
// guard allows the two offer numbers there and nowhere else). The time commitments on this page (B5,
// B6 and step 2's claim window) are approved sentences in site/lib/commitments.js; the commitments
// guard scans the built page.
//
// Interface:
//   META                          route metadata for the build (path, title, description)
//   render(cfg, { waitlistHtml }) the <main> fragment; waitlistHtml is waitlistForm({ places: false })
//                                 (the counter tile above the form is the page's one counter)
//   foundingCard(variantIndex)    the spec §16.5 founding card (one of VARIANTS) that layout.page()
//                                 puts under the header on every page except /waitlist/*

import { escHtml } from '../lib/esc.js';
import { fmtInt } from '../lib/num.js';
import {
  BENEFITS, CLAIM_DAYS, CTA_TEASER, DISCOUNT_PCT, GRACE_DAYS, isNear, PLAN_CREDITS_PCT, TOTAL_PLACES, VARIANTS, WAITLIST_PLACES,
} from '../lib/founding.js';

export const META = Object.freeze({
  path: '/waitlist/',
  title: 'Founding members',
  description: `${fmtInt(TOTAL_PLACES)} founding places. ${DISCOUNT_PCT}% off subscription payments while you `
    + `stay subscribed, ${PLAN_CREDITS_PCT}% more plan Credits, early access to new features and priority support.`,
});

const LEDE = `${fmtInt(TOTAL_PLACES)} places. Founding members get ${DISCOUNT_PCT}% off subscription payments `
  + `while they stay subscribed, plus ${PLAN_CREDITS_PCT}% more plan Credits, early access to new features and priority support.`;

const FULL_LINE = `All ${fmtInt(TOTAL_PLACES)} founding places are reserved. Join anyway and we'll email you if one comes free.`;

const STEPS = Object.freeze([
  ['Join the waitlist.', `The first ${fmtInt(WAITLIST_PLACES)} people reserve a founding place.`],
  ['Claim it at launch.', `We'll email your invite. Start any paid plan within ${CLAIM_DAYS} days of it and the place `
    + 'is yours. Places not claimed in time go to the earliest-paying subscribers without a place.'],
  ['Keep it while you subscribe.', `If your subscription lapses, you have ${GRACE_DAYS} days to come back and keep `
    + 'everything. After that, the place passes to the next member in line.'],
]);

export const QUEUE_LINE = 'Join the waitlist, and move up as friends join with your link.';
const QUEUE_ANSWER = 'Your place is your sign-up order, and friends who join with your link move you up, up to a limit. '
  + `The first ${fmtInt(WAITLIST_PLACES)} at invite time can claim a founding place by subscribing. A referral counts only when the friend's address is new.`;

const QUESTIONS = Object.freeze([
  ['When does Bet Gaffer launch?',
    "Invites go out in batches. Join the waitlist and we'll email you when yours is ready."],
  [`What if I miss the ${CLAIM_DAYS} days?`,
    'Your place goes to the earliest-paying subscriber without a place. If a place is still free when you subscribe, '
    + "you'll get it."],
  ['Does the free account or a free trial count?',
    'No. Founding status starts with your first paid subscription. A first payment that is refunded or reversed '
    + "doesn't count."],
  ['Can I give my place to someone else?',
    "No. Founding places are personal and can't be transferred or exchanged for anything. Claiming a place needs a "
    + 'verified phone number — one place per number.'],
  [`Does the ${DISCOUNT_PCT}% combine with other discounts?`,
    'No. If another percentage discount applies, you get whichever saves you more.'],
  ['How does the queue work?', QUEUE_ANSWER],
  ['What if I cancel?',
    `You have ${GRACE_DAYS} days after your last paid period ends to subscribe again and keep everything. After that, `
    + 'the place passes to the next member in line.'],
]);

// The Gaffer column (spec §17.3): Gaffer ships at launch on the plans that include it, so the cards continue a
// lead-in ("When Gaffer launches, it will:") as verb phrases — nothing reads as a feature you can use today.
// Legal addendum 7 wording, one sentence each. No prices, dates, Credits or figures; "booking code" only in
// card 1, and never a claim that Gaffer makes one (tests/waitlist-page.test.js holds the ban list and allowlist).
const GAFFER_HEADING = 'Gaffer, your AI football assistant';
const GAFFER_LINE = 'At launch, on the plans that include it.';
const GAFFER_LEAD = 'When Gaffer launches, it will:';
const GAFFER = Object.freeze([
  // Legal addendum 7 (Marketing 5214dbeb2), fact-checked against the code. Card 2 is R-206 (launch scope, 6c 11-12);
  // card 6 stays only while the Ticket Builder is "Coming at launch".
  ['Check your ticket', 'Read a SportyBet booking code you paste, show how likely we rate the ticket to win, and give our read on each leg it can match.'],
  ['Spot shared matches', "Warn you when a new ticket shares a match with one you've already played and, where we can, how likely both are to lose there."],
  ['Swap a weak leg', 'Suggest a replacement for a weak leg, from our own recommended picks, on the plans that include swaps.'],
  ['Match opinions', 'Answer questions about a match with form, head-to-head, the table and our probabilities in one reply.'],
  ['The pick, explained', 'Lead with our recommended pick, then explain why.'],
  ['How your bets are doing', 'Recap your Ticket Builder tickets in plain words.'],
]);

const hasPct = (s) => /%/.test(s);
/** data-figure="offer" on any element whose copy prints a percentage. */
const offerAttr = (...copy) => (copy.some(hasPct) ? ' data-figure="offer"' : '');

function benefitCard(b) {
  return `<li class="bg-fd__benefit" data-benefit="${escHtml(b.id)}"${offerAttr(b.title, b.text)}>
<h3 class="bg-fd__benefit-h">${escHtml(b.title)}</h3>
<p class="bg-fd__benefit-t">${escHtml(b.text)}</p>
</li>`;
}

function step([title, text]) {
  return `<li class="bg-fd__step">
<h3 class="bg-fd__step-h">${escHtml(title)}</h3>
<p class="bg-fd__step-t">${escHtml(text)}</p>
</li>`;
}

function tool([title, text]) {
  return `<li class="bg-fd__tool">
<h3 class="bg-fd__tool-h">${escHtml(title)}</h3>
<p class="bg-fd__tool-t">${escHtml(text)}</p>
</li>`;
}

/**
 * The Gaffer aside (spec §17.3). In the DOM right after the join form: below 1024px it follows the form
 * full width; from 1024px founding.css moves it to the second grid column beside every other section.
 */
function gafferAside() {
  return `<aside class="bg-fd__gaffer" aria-labelledby="fd-gaffer-h" aria-describedby="fd-gaffer-soon">
<div class="bg-fd__gaffer-head">
<h2 class="bg-fd__gaffer-h" id="fd-gaffer-h">${escHtml(GAFFER_HEADING)}</h2>
<p class="bg-fd__gaffer-soon" id="fd-gaffer-soon">${escHtml(GAFFER_LINE)}</p>
</div>
<p class="bg-fd__gaffer-lead">${escHtml(GAFFER_LEAD)}</p>
<ul class="bg-fd__tools" role="list">
${GAFFER.map(tool).join('\n')}
</ul>
</aside>`;
}

function question([q, a]) {
  const summary = hasPct(q) ? `<span data-figure="offer">${escHtml(q)}</span>` : escHtml(q);
  return `<details class="bg-fd__q">
<summary class="bg-fd__q-s">${summary}</summary>
<p class="bg-fd__q-a">${escHtml(a)}</p>
</details>`;
}

/**
 * The /waitlist/ body: the seven sections of spec §3, in order, with the spec §17.3 Gaffer aside after
 * the join form (founding.css: from 1024px it spans all seven left-column rows — keep that span in step
 * with the number of sections here; tests/layout.test.js pins both).
 * @param {object} cfg  the site config (unused today; kept for the content-module interface)
 * @param {{ waitlistHtml: string }} o  the waitlist form (trusted HTML from waitlistForm())
 */
export function render(cfg, { waitlistHtml } = {}) {
  if (typeof waitlistHtml !== 'string' || !/<form\b[^>]*\bdata-waitlist[\s>]/.test(waitlistHtml)) {
    throw new TypeError('waitlist: render needs { waitlistHtml } — the waitlist form from waitlistForm()');
  }
  return `<article class="bg-fd">
<header class="bg-fd__hero">
<p class="t-lbl">Founding members</p>
<h1 class="t-d1 bg-fd__title">Become a founding member</h1>
<p class="bg-fd__lede" data-figure="offer">${escHtml(LEDE)}</p>
</header>
<section class="bg-fd__counts" aria-labelledby="fd-counts-h">
<h2 class="vh" id="fd-counts-h">Founding places</h2>
<div class="bg-fd__tile bg-fd__tile--waitlist">
<p class="t-lbl t-lbl--quiet">Waitlist places</p>
<p class="bg-fd__count mono" data-waitlist-places>${escHtml(`${fmtInt(WAITLIST_PLACES)} places`)}</p>
<p class="bg-fd__tile-note">${escHtml(`for the first ${fmtInt(WAITLIST_PLACES)} people to join the waitlist.`)}</p>
</div>
<div class="bg-fd__tile">
<p class="t-lbl t-lbl--quiet">Applications</p>
<p class="bg-fd__count mono" data-waitlist-applications hidden></p>
<p class="bg-fd__tile-note">Approved first come, first served.</p>
</div>
</section>
<section class="bg-fd__join" aria-labelledby="fd-join-h">
<h2 class="vh" id="fd-join-h">Join the founding waitlist</h2>
<p class="bg-fd__full" data-waitlist-full hidden>${escHtml(FULL_LINE)}</p>
<p class="t-b">${escHtml(QUEUE_LINE)}</p>
${waitlistHtml}
</section>
${gafferAside()}
<section class="bg-fd__sec" aria-labelledby="fd-benefits-h">
<h2 class="t-d2" id="fd-benefits-h">What founding members get</h2>
<ul class="bg-fd__benefits" role="list">
${BENEFITS.map(benefitCard).join('\n')}
</ul>
</section>
<section class="bg-fd__sec" aria-labelledby="fd-how-h">
<h2 class="t-d2" id="fd-how-h">How it works</h2>
<ol class="bg-fd__steps" role="list">
${STEPS.map(step).join('\n')}
</ol>
</section>
<section class="bg-fd__sec" aria-labelledby="fd-faq-h">
<h2 class="t-d2" id="fd-faq-h">Questions</h2>
<div class="bg-fd__faq">
${QUESTIONS.map(question).join('\n')}
</div>
</section>
<p class="bg-fd__rules"><a href="/terms/#founding">Read the full programme rules</a></p>
</article>`;
}

/** One copy segment as HTML: a key word is strong.fd-hl; a segment printing a % sits in an offer figure. */
function segmentHtml({ t, hl, offer }) {
  const fig = offer ? ' data-figure="offer"' : '';
  if (hl) return `<strong class="fd-hl"${fig}>${escHtml(t)}</strong>`;
  return offer ? `<span${fig}>${escHtml(t)}</span>` : escHtml(t);
}

/**
 * The founding card (spec §16.5): one per page, directly under the header, on every page except
 * /waitlist/* (layout.page() places it). `variantIndex` picks the copy from VARIANTS; banner.js swaps
 * in another variant per page view (the same nodes, built with DOM APIs) and shows the close button,
 * which ships hidden: without JS the card shows and cannot be closed. data-banner / data-banner-close
 * are the hooks banner.js and balloon.js find it by. No heading element: on most pages it comes
 * before the page's <h1>.
 */
export function foundingCard(variantIndex) {
  if (!Number.isInteger(variantIndex) || variantIndex < 0 || variantIndex >= VARIANTS.length) {
    throw new RangeError(`foundingCard: variantIndex must be an integer 0-${VARIANTS.length - 1}, got ${String(variantIndex)}`);
  }
  const v = VARIANTS[variantIndex];
  const dots = VARIANTS.map((_, i) => {
    const cls = ['bg-fd-card__dot', i === variantIndex ? ' on' : '', isNear(i, variantIndex, VARIANTS.length) ? ' near' : ''].join('');
    return `<button type="button" class="${cls}" aria-label="Show message ${i + 1} of ${VARIANTS.length}" aria-pressed="${i === variantIndex ? 'true' : 'false'}"></button>`;
  }).join('');
  return `<aside class="bg-wrap bg-fd-slot" aria-label="Founding members" data-banner data-variant="${variantIndex}">
<div class="bg-fd-card">
<div class="bg-fd-card__row">
<div class="bg-fd-card__body">
<p class="bg-fd-card__title" data-fd-heading>${v.heading.map(segmentHtml).join('')}</p>
<p class="bg-fd-card__line" data-fd-line>${v.line.map(segmentHtml).join('')}</p>
</div>
<div class="bg-fd-card__cta-col">
<p class="bg-fd-card__teaser">${CTA_TEASER.map(segmentHtml).join('')}</p>
<a class="bg-btn bg-btn--primary bg-btn--glow bg-fd-card__cta" href="/waitlist/">See the founding benefits</a>
</div>
</div>
<div class="bg-fd-card__dots" data-fd-dots role="group" aria-label="Choose a message">${dots}</div>
<button type="button" class="bg-fd-card__x" data-banner-close aria-label="Hide the founding card" hidden>×</button>
</div>
</aside>`;
}
