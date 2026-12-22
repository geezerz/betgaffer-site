// BetGaffer Founder Program (FP) in numbers and words — the ONE source every page and test reads.
// Authority: the operator-approved founding programme rules (2026-10-08). Change a number here only
// together with those rules.
import { fmtInt } from './num.js';

export const TOTAL_PLACES = 500; // D363 (operator 12-16): the founding offer closes at 500, every place a waitlist place
export const WAITLIST_PLACES = 500;
export const CLAIM_DAYS = 30;
export const GRACE_DAYS = 30; // D700 a (operator 12-22): 30 days everywhere
export const DISCOUNT_PCT = 30;
export const TOPUP_BONUS_PCT = 20;
export const PLAN_CREDITS_PCT = 25; // D322 (operator 12-10), founding plan Credits
const MORE = `${PLAN_CREDITS_PCT}% more plan Credits`;
export const SUPPORT_REPLY_HOURS = 24; // operator R-214: option C (Legal addendum 4), staffed every day
/** Notice before an equal-or-better replacement of a founding benefit (programme §2, "No downgrades"). */
export const NOTICE_DAYS = 30;
/** D702 a (operator 12-22): the one-off Founder welcome Credits per plan, as the app terms state them. */
export const WELCOME_CREDITS = Object.freeze({ Amateur: 50, Pro: 150, Elite: 600 });
export const WELCOME_FIGURES = `${WELCOME_CREDITS.Amateur} (Amateur), ${WELCOME_CREDITS.Pro} (Pro) or ${WELCOME_CREDITS.Elite} (Elite)`;

// FP consistency 12-22 (operator S527 #1374), word for word: W3 who gets a place, W1 how a reserved place is held.
// W1 is also the /signin/ panel's and the welcome email's rule (assets/js/waitlist.js MEMBER.rule; a test holds them equal).
export const PLACES_RULE = `There are ${TOTAL_PLACES} Founder places. They go to our first ${TOTAL_PLACES} paid members, with places reserved for the Founder list in list order at launch. Your list position can change before launch.`;
// Legal 12-22: the terms Now column and the /waitlist/ queue answer, aligned with W3.
export const LIST_RULE = `Joining the Founder list reserves you a place in list order at launch, among the ${TOTAL_PLACES} Founder places for our first ${TOTAL_PLACES} paid members. Your position can change before launch (friends who join with your link move you up).`;
export const CLAIM_RULE = `If you're among the first ${WAITLIST_PLACES} on the Founder list, your place is reserved until 11:59 pm Lagos time on the ${CLAIM_DAYS}th day after launch. It's yours when your first paid subscription payment succeeds by then, made from the same email address with a verified phone number, at the Founder price. A place not claimed by then passes to the earliest-paying subscriber without a place.`;

/** Public benefit cards (spec §3.4), in programme order B1-B6. */
export const BENEFITS = Object.freeze([
  { id: 'B1', title: `${DISCOUNT_PCT}% off while you stay subscribed`, text: `Founders get ${DISCOUNT_PCT}% off their subscription payments while they stay subscribed. When it starts depends on how you got your place: see the Subscription Terms.` },
  { id: 'B2', title: `${PLAN_CREDITS_PCT}% more plan Credits`, text: `Your plan's monthly Credit allowance gets ${PLAN_CREDITS_PCT}% more, on any paid plan.` },
  { id: 'B3', title: 'More from every top-up', text: `Every Credit top-up comes with ${TOPUP_BONUS_PCT}% extra.` },
  { id: 'B5', title: 'First look at new features', text: `You're invited to try new features before everyone else. Fixes, security updates and legally required changes go to everyone at once.` },
  { id: 'B6', title: 'Priority support', text: `A first reply from a person within ${SUPPORT_REPLY_HOURS} hours of a message to support@betgaffer.com, every day.` },
  { id: 'B7', title: 'Welcome Credits', text: `A one-off welcome of ${WELCOME_FIGURES} Credits, once the refund window on the payment that gives you your place has closed.` },
].map(Object.freeze));

/** The founding summary line used on Features (Legal-cleared wording, 2026-11-12). */
export const SUMMARY = `Founders get ${DISCOUNT_PCT}% off subscription payments while they stay subscribed · ${MORE} · ${TOPUP_BONUS_PCT}% extra on top-ups · early access to new features · priority support`;

/**
 * One run of card copy. `hl`: a key word (bold, accent colour). `offer` is derived, never typed: every
 * segment that prints a percentage sits in data-figure="offer" (the claim guard allows it nowhere else).
 */
function seg(t, hl = false) {
  return Object.freeze({ t, ...(hl ? { hl: true } : {}), ...(t.includes('%') ? { offer: true } : {}) });
}
const P = (t) => seg(t);
const H = (t) => seg(t, true);
const variant = (heading, line) => Object.freeze({ heading: Object.freeze(heading), line: Object.freeze(line) });

const OFF = `${DISCOUNT_PCT}% off`;
const ALL = fmtInt(TOTAL_PLACES);

/**
 * The founding card's eleven copy variants (spec §16.5; variants 4 and 9 as corrected there). The build
 * renders one per page (variantFor), banner.js swaps in another per page view. No time commitments,
 * nothing beyond the programme rules.
 * @type {readonly {heading: readonly {t: string, hl?: true, offer?: true}[], line: readonly {t: string, hl?: true, offer?: true}[]}[]}
 */
export const VARIANTS = Object.freeze([
  variant([P('Be one of our '), H(`${ALL} Founders.`)],
    [P('Founders get '), H(OFF), P(' subscription payments while they stay subscribed · '), H(MORE), P(' · '), H(`${TOPUP_BONUS_PCT}% extra`),
      P(' on top-ups · '), H('early access'), P(' to new features · '), H('priority support')]),
  variant([H(OFF), P(' while you stay subscribed')],
    [P('Founders get '), H(`${DISCOUNT_PCT}%`), P(' off their subscription payments while they stay subscribed. There are '), H(`${ALL} Founder places`), P('.')]),
  variant([P('Reserve your '), H('Founder place')],
    [P('The first '), H(fmtInt(WAITLIST_PLACES)), P(' people on the waitlist get a Founder place, claimed with a paid subscription within '), H(`${CLAIM_DAYS} days`),
      P(' of launch. Joining the waitlist is '), H('free'), P('.')]),
  variant([P("Your plan's Credits, "), H(`${PLAN_CREDITS_PCT}% more`)],
    [P('Founders get '), H(MORE), P(' every month on any paid plan, and '), H(`${TOPUP_BONUS_PCT}% extra`), P(' Credits on every top-up.')]),
  variant([P('See new features '), H('before everyone else')],
    [P('Founders get '), H('early access'), P(' to new features and help '), H('shape them'), P(" while they're built.")]),
  variant([P('Help when you need it, '), H('first')],
    [H('Priority support'), P(" on any paid plan, plus a Founders' "), H('WhatsApp community'), P(' with our team.')]),
  variant([P('Only '), H(`${ALL} Founder places`)],
    [P('The first '), H(fmtInt(WAITLIST_PLACES)), P(' people on the waitlist reserve them. Any not claimed in time go to the first subscribers at launch.')]),
  variant([P('Founder benefits that '), H('stay with you')],
    [P('Stay subscribed and keep your '), H(OFF), P(', '), H(MORE), P(' and '), H('priority support'), P('.')]),
  variant([P('Get the '), H('Founder'), P(' badge')],
    [P('A '), H('Founder badge'), P(', '), H(OFF), P(' and '), H(MORE), P(', for our '), H(`${ALL} Founders`), P('.')]),
  // Feature teaser (operator, 2026-10-19): no live feature to try yet, so the CTA still reads as a
  // founding-waitlist ask like every other variant — it just leads with what's coming instead of a
  // membership perk. Joins the same rotation pool (operator: "features cards becomes part of the
  // cards picked at random... still link to Founder registrations").
  variant([P('Coming at launch: '), H('the Ticket Builder')],
    [P("You'll be able to set your stake and target odds and get a ticket built from our model's rated picks, to your rules.")]),
]);

/** The short benefit line under the CTA on every variant (spec: subtle, same on phone and desktop). */
export const CTA_TEASER = Object.freeze([P('Founders: '), H(OFF), P(' while subscribed, '), H(MORE), P(', early access.')]);

/**
 * The carousel dots (operator 2026-10-23): on a phone only the previous/current/next dot shows
 * (founding.css hides the rest below 1024px) -- true whenever k is i itself or one step away,
 * circularly (so the window wraps at both ends of the n variants). Shared by the build (the dot's
 * initial "near" class) and banner.js (kept in sync on every rotate/click).
 */
export function isNear(k, i, n) {
  const d = Math.abs(k - i);
  return d === 0 || d === 1 || d === n - 1;
}

/** FNV-1a, 32-bit, over UTF-16 code units: the same number in the build and in any browser. */
export function pathHash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The static variant of every fixed page with the card, each a different one (a reader moving between
 * them without JS sees different copy). The home page leads with variant 1, "Be one of 500 founding
 * members" (operator, 2026-10-08). tests/build.test.js fails when a fixed page is added or removed
 * without updating this map. Dated pages (/day/YYYY-MM-DD/) are not listed: they use the path hash.
 */
export const PAGE_VARIANTS = Object.freeze({
  '/': 0, // Be one of 500 Founders
  '/our-record/': 1, // 30% off for as long as you subscribe
  '/features/': 4, // See new features before everyone else
  '/privacy/': 2, // Reserve your Founder place
  '/terms/': 7, // Founder benefits that stay with you
  '/refunds/': 5, // Help when you need it, first
  '/404.html': 6, // Only 500 Founder places
  '/streaks/': 3, // Your plan's Credits, 25% more (only when streaks/board.json exists; its sub-pages use the path hash)
});

/** The variant a page's static HTML carries: its PAGE_VARIANTS entry, else a stable hash of its site path. */
export function variantFor(path) {
  if (typeof path !== 'string') throw new TypeError(`variantFor: path must be a string, got ${typeof path}`);
  if (Object.hasOwn(PAGE_VARIANTS, path)) return PAGE_VARIANTS[path];
  return pathHash(path) % VARIANTS.length;
}
