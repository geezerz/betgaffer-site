// The dedicated founding page /waitlist/, its result pages and the home founding card (Plan A Task 4,
// spec §2 and §3 as amended in §14 and the plan's "Task 4 additions"). The copy below is typed out
// from the spec on purpose, not imported from the page module: a test that read the page's own
// constants would pass whatever the page said.
//
// Built over the fixture artifact with the exported build(); nothing is spawned.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { build } from '../site/build.mjs';
import * as waitlist from '../site/content/waitlist.js';
import * as F from '../site/lib/founding.js';
import { THANKS_MESSAGE, waitlistForm } from '../site/lib/waitlist-form.js';
import { init as waitlistInit, placesText, ON_LIST, SIGN_IN_LINK } from '../site/assets/js/waitlist.js';
import {
  parse, find, findAll, textOf, visibleText, claimViolations, percentagesOutsideOffers, cspViolations,
} from './html-scan.js';
import { fakeDocument, fire } from './fake-dom.js';
import { REPO_ROOT, workspace, copyArtifact, testConfig, htmlFiles } from './site-fixtures.js';
import { findBanned } from '../site/lib/claims.js';
import { commitmentSentences, commitmentViolations } from '../site/lib/commitments.js';

const NOW = Date.parse('2026-10-07T22:30:00Z');

// ── spec copy (§2, §3; amendments "Task 4 additions") ──────────────────────────────────────────
const LEDE = '500 places. Founders get 30% off subscription payments while they stay subscribed, plus 25% more plan Credits, early access to new features and priority support.';
const FULL_LINE = "All 500 Founder places are reserved. Join anyway and we'll email you if one comes free.";
const STEPS = [
  ['Join the waitlist.', 'There are 500 Founder places. They go to our first 500 paid members, with places reserved for the Founder list in list order at launch. Your list position can change before launch.'],
  ['Claim it at launch.', "If you're among the first 500 on the Founder list, your place is reserved until 11:59 pm Lagos time on the 30th day after launch. It's yours when your first paid subscription payment succeeds by then, made from the same email address with a verified phone number, at the Founder price. A place not claimed by then passes to the earliest-paying subscriber without a place."],
  ['Keep it while you subscribe.', 'If your subscription lapses, you have 30 days to come back and keep everything. After that, the place passes to the next member in line.'],
];
const QUESTIONS = [
  ['When does Bet Gaffer launch?', "Invites go out in batches. Join the waitlist and we'll email you when yours is ready."],
  ['What if I miss the 30 days?', "Your place goes to the earliest-paying subscriber without a place. If a place is still free when you subscribe, you'll get it."],
  ['Does the free account or a free trial count?', "No. Founder status starts with your first paid subscription. A first payment that is refunded or reversed doesn't count."],
  ['Can I give my place to someone else?', "No. Founder places are personal and can't be transferred or exchanged for anything. Claiming a place needs a verified phone number — one place per number."],
  ['Does the 30% combine with other discounts?', 'No. If another percentage discount applies, you get whichever saves you more.'],
  ['How does the queue work?', "Joining the Founder list reserves you a place in list order at launch, among the 500 Founder places for our first 500 paid members. Your position can change before launch (friends who join with your link move you up). Referrals count up to a limit, and only when the friend's address is new."],
  ['What if I cancel?', 'You have 30 days after your last paid period ends to subscribe again and keep everything. After that, the place passes to the next member in line.'],
];
const META_DESCRIPTION = '500 Founder places. 30% off subscription payments while you stay subscribed, 25% more plan Credits, early access to new features and priority support.';
// Join with a code (operator 12-21): the no-JS thanks page sends the visitor to /signin/ for the emailed code.
const THANKS = 'Check your email for a 6-digit code. To finish joining, enter the same email and the code on the sign-in page. It works for ten minutes.';

const RESULT_KINDS = ['thanks', 'invalid', 'slow-down', 'unavailable'];

// spec §17.3: the Gaffer column. Headings are the spec's; sentences are the final ux-copy wording.
const GAFFER_HEADING = 'Gaffer, your AI football assistant';
const GAFFER_LINE = 'At launch, on the plans that include it.';
// Gaffer is not live (D4 review): a lead-in under the coming-soon line, and every card sentence continues it
// as a verb phrase ("When Gaffer launches, it will: Show …"), so no card reads as a feature you can use today.
const GAFFER_LEAD = 'When Gaffer launches, it will:';
const GAFFER_CARDS = [
  // Legal addendum 7 (Marketing 5214dbeb2), fact-checked against the code. Card 2 is R-206 (launch scope, 6c 11-12);
  // card 6 stays only while the Lab is "Coming at launch".
  ['Check your ticket', 'Read a SportyBet booking code you paste, show how likely we rate the ticket to win, and give our read on each leg it can match.'],
  ['Spot shared matches', "Warn you when a new ticket shares a match with one you've already played and, where we can, how likely both are to lose there."],
  ['Swap a weak leg', 'Suggest a replacement for a weak leg, from our own recommended picks, on the plans that include swaps.'],
  ['Match opinions', 'Answer questions about a match with form, head-to-head, the table and our probabilities in one reply.'],
  ['The pick, explained', 'Lead with our recommended pick, then explain why.'],
  ['How your bets are doing', 'Recap your Ticket Builder tickets in plain words.'],
];
/**
 * The aside's own ban list (spec §17.3): phrases the features page bans for its own reasons plus the ones
 * Gaffer must never say while it is not live. Scoped to the aside's text: the rest of the page legitimately
 * says "25% more plan Credits". Returns the patterns that match (by source), [] when clean.
 */
const GAFFER_BANNED = [
  /\b(?:create|make|generate|get)s?\s+(?:a|your|the)?\s*booking codes?\b/i, /\bbooking codes for\b/i, /\bexposure\b/i,
  /\bsuggested stakes?\b/i, /\bguarantee/i, /\bsure\b/i, /\bedge\b/i, /\bvalue\b/i, /\bcredits?\b/i, /₦/, /%/, /\d/,
  /\bprices?\b/i, /\bfree\b/i,
];
const gafferViolations = (text) => GAFFER_BANNED.filter((re) => re.test(text)).map((re) => re.source);

/** Percentages written in s that are not one of the programme's two offer numbers. */
const OFFER = new Set([`${F.DISCOUNT_PCT}%`, `${F.TOPUP_BONUS_PCT}%`, `${F.PLAN_CREDITS_PCT}%`]);
const strayPercentages = (s) => [...s.matchAll(/\d[\d.,]*%/g)].map((m) => m[0]).filter((p) => !OFFER.has(p));

const has = (n, c) => (n.attrs.class ?? '').split(/\s+/).includes(c);
const exists = (p) => access(p).then(() => true, () => false);

// ── the module, without a build ────────────────────────────────────────────────────────────────

describe('site/content/waitlist.js', () => {
  test('META: /waitlist/, title "BetGaffer Founder Program", the spec §3 description', () => {
    assert.equal(waitlist.META.path, '/waitlist/');
    assert.equal(waitlist.META.title, 'BetGaffer Founder Program');
    assert.equal(waitlist.META.description, META_DESCRIPTION);
  });

  test('META.description: its only percentages are offer percentages (meta tags cannot carry data-figure)', () => {
    assert.deepEqual(strayPercentages(waitlist.META.description), []);
    assert.match(waitlist.META.description, /30% off/, 'premise: the description does carry the offer');
    // Premise: a wrong value (or a stray accuracy figure) in the description is caught.
    assert.deepEqual(strayPercentages(waitlist.META.description.replace('30%', '35%')), ['35%']);
    assert.deepEqual(strayPercentages(`${waitlist.META.description} Right 84.48% of the time.`), ['84.48%']);
    assert.deepEqual(strayPercentages(waitlist.META.description.replace('30%', '130%')), ['130%']);
  });

  test('render() needs the form HTML; anything else throws instead of shipping a page without its form', () => {
    for (const bad of [undefined, null, 42, '', '<p>no form</p>']) {
      assert.throws(() => waitlist.render(testConfig(), { waitlistHtml: bad }), TypeError, String(bad));
    }
    assert.throws(() => waitlist.render(testConfig()), TypeError);
    assert.doesNotThrow(() => waitlist.render(testConfig(), { waitlistHtml: waitlistForm({ places: false }) }));
  });

  test('foundingCard(i): all ten variants render the stand-out card (spec §16.5)', () => {
    assert.equal(F.VARIANTS.length, 10, 'premise: ten variants');
    for (const [i, v] of F.VARIANTS.entries()) {
      const html = waitlist.foundingCard(i);
      const doc = parse(html);
      const slots = findAll(doc, (n) => n.attrs['data-banner'] !== undefined);
      assert.equal(slots.length, 1, `variant ${i}: one [data-banner]`);
      const [slot] = slots;
      assert.equal(slot.tag, 'aside', `variant ${i}`);
      assert.ok(has(slot, 'bg-wrap') && has(slot, 'bg-fd-slot'), `variant ${i}: in the page column`);
      assert.equal(slot.attrs['aria-label'], 'Founders');
      assert.equal(slot.attrs['data-variant'], String(i));
      const cards = findAll(slot, (n) => has(n, 'bg-fd-card'));
      assert.equal(cards.length, 1, `variant ${i}: one card`);
      const head = find(slot, (n) => n.attrs['data-fd-heading'] !== undefined);
      const line = find(slot, (n) => n.attrs['data-fd-line'] !== undefined);
      assert.ok(head && has(head, 'bg-fd-card__title') && head.tag === 'p', `variant ${i}: the heading (a <p>: no heading before the page h1)`);
      assert.ok(line && has(line, 'bg-fd-card__line') && line.tag === 'p', `variant ${i}: the line`);
      assert.equal(textOf(head), v.heading.map((x) => x.t).join(''), `variant ${i} heading`);
      assert.equal(textOf(line), v.line.map((x) => x.t).join(''), `variant ${i} line`);
      // Highlights: strong.fd-hl, one per hl segment, in order. Scoped to head+line: the teaser
      // (checked once, below, since it is the same on every variant) has its own highlights.
      const strongs = [...findAll(head, (n) => n.tag === 'strong'), ...findAll(line, (n) => n.tag === 'strong')];
      assert.deepEqual(strongs.map((n) => [n.attrs.class, textOf(n)]),
        [...v.heading, ...v.line].filter((x) => x.hl).map((x) => ['fd-hl', x.t]), `variant ${i} highlights`);
      // Offer figures: exactly the % segments (again scoped to head+line, the teaser has its own).
      assert.deepEqual(
        [...findAll(head, (n) => n.attrs['data-figure'] === 'offer'), ...findAll(line, (n) => n.attrs['data-figure'] === 'offer')].map(textOf),
        [...v.heading, ...v.line].filter((x) => x.offer).map((x) => x.t), `variant ${i} offers`,
      );
      assert.deepEqual(percentagesOutsideOffers(html), [], `variant ${i}`);
      // The subtle teaser line under the CTA (operator, 2026-10-19): same on every variant.
      const teaser = find(slot, (n) => has(n, 'bg-fd-card__teaser'));
      assert.equal(teaser.tag, 'p', `variant ${i}: teaser`);
      assert.equal(textOf(teaser), 'Founders: 30% off while subscribed, 25% more plan Credits, early access.', `variant ${i}`);
      assert.deepEqual(findAll(teaser, (n) => n.tag === 'strong').map((n) => [n.attrs.class, textOf(n)]),
        [['fd-hl', '30% off'], ['fd-hl', '25% more plan Credits']], `variant ${i}: teaser highlights`);
      assert.equal(find(teaser, (n) => n.attrs['data-figure'] === 'offer') && textOf(find(teaser, (n) => n.attrs['data-figure'] === 'offer')),
        '30% off', `variant ${i}: teaser offer figure`);
      // Rotation dots: one clickable button per variant, the current one marked "on"/pressed,
      // and only the ones within one step of it (circularly) are "near" (shown on a phone).
      const dotsWrap = find(slot, (n) => n.attrs['data-fd-dots'] !== undefined);
      assert.equal(dotsWrap.attrs.role, 'group', `variant ${i}`);
      const dots = findAll(dotsWrap, (n) => n.tag === 'button');
      assert.equal(dots.length, F.VARIANTS.length, `variant ${i}: one dot per variant`);
      dots.forEach((d, k) => {
        assert.equal(d.attrs.type, 'button', `variant ${i} dot ${k}`);
        assert.equal(d.attrs['aria-label'], `Show message ${k + 1} of ${F.VARIANTS.length}`, `variant ${i} dot ${k}`);
        assert.equal(d.attrs['aria-pressed'], k === i ? 'true' : 'false', `variant ${i} dot ${k}`);
        assert.equal(has(d, 'on'), k === i, `variant ${i} dot ${k}: on`);
        assert.equal(has(d, 'near'), F.isNear(k, i, F.VARIANTS.length), `variant ${i} dot ${k}: near`);
      });
      // The button and the close control.
      const a = findAll(slot, (n) => n.tag === 'a');
      assert.deepEqual(a.map((n) => [n.attrs.href, textOf(n)]), [['/waitlist/', 'See the Founder benefits']]);
      assert.ok(has(a[0], 'bg-btn') && has(a[0], 'bg-btn--primary') && has(a[0], 'bg-btn--glow') && has(a[0], 'bg-fd-card__cta'));
      // Scoped past the dots: carousel buttons too, same tag, a different control (checked below).
      const x = findAll(slot, (n) => n.tag === 'button' && !has(n, 'bg-fd-card__dot'));
      assert.equal(x.length, 1);
      assert.equal(x[0].attrs.type, 'button');
      assert.ok(x[0].attrs['data-banner-close'] !== undefined, 'data-banner-close');
      assert.ok(x[0].attrs.hidden !== undefined, 'hidden until banner.js runs');
      assert.equal(x[0].attrs['aria-label'], 'Hide the BetGaffer Founder Program card');
      assert.equal(findAll(slot, (n) => /^h[1-6]$/.test(n.tag)).length, 0, 'no heading element');
      assert.match(html, /^<aside\b/, 'a single top-level element');
      assert.ok(html.trimEnd().endsWith('</aside>'));
      assert.doesNotMatch(html, /\sstyle=|<script|<style/i, 'CSP');
    }
  });

  test('foundingCard(i): every variant passes the claim scan, the banned list and the commitments guard', () => {
    const wrap = (h) => `<!doctype html><html lang="en-NG"><head><title>t</title></head><body>${h}</body></html>`;
    for (let i = 0; i < F.VARIANTS.length; i++) {
      const html = waitlist.foundingCard(i);
      assert.deepEqual(claimViolations(wrap(html)), [], `variant ${i}`);
      assert.deepEqual(findBanned(html), [], `variant ${i}`);
      assert.deepEqual(commitmentSentences(html), i === 2 ? ['the first 500 people on the waitlist get a founder place, claimed with a paid subscription within 30 days of launch.'] : [], `variant ${i}: no unapproved time commitment (index 2: the approved claim window)`);
      assert.deepEqual(commitmentViolations(html), { unapproved: [], refundable: [] }, `variant ${i}`);
    }
    // Premise: each scan fires on a card.
    const card = waitlist.foundingCard(0);
    assert.ok(claimViolations(wrap(card.replace(' data-figure="offer"', ''))).some((m) => /30%/.test(m)), 'a % outside its offer figure');
    assert.deepEqual(findBanned(card.replace('priority support', 'a sure bet')), ['sure bet']);
    assert.equal(commitmentSentences(card.replace('priority support', 'support within 12 hours')).length, 1);
  });

  test('foundingCard(i): anything but an index into VARIANTS throws', () => {
    for (const bad of [undefined, null, -1, F.VARIANTS.length, 1.5, '3', NaN]) {
      assert.throws(() => waitlist.foundingCard(bad), RangeError, String(bad));
    }
  });
});

// ── the built site ─────────────────────────────────────────────────────────────────────────────

describe('/waitlist/ and the founding card in the built site', () => {
  let ws;
  let page;
  let doc;
  const read = (rel) => readFile(join(ws.out, rel), 'utf8');
  before(async () => {
    ws = await workspace();
    await copyArtifact(ws.root);
    await build({ root: ws.root, out: ws.out, config: testConfig(), now: NOW, warn: () => {} });
    page = await read('waitlist/index.html');
    doc = parse(page);
  });
  after(async () => { await ws?.cleanup(); });

  test('dist/waitlist/index.html exists; title, description and og tags are the spec\'s', async () => {
    assert.ok(await exists(join(ws.out, 'waitlist/index.html')));
    assert.match(page, /<title>BetGaffer Founder Program \(FP\)<\/title>/, 'D713: the name already carries the brand, so no " — BetGaffer" suffix');
    const meta = (k, v) => find(doc, (n) => n.tag === 'meta' && n.attrs[k] === v)?.attrs.content;
    assert.equal(meta('name', 'description'), META_DESCRIPTION);
    assert.equal(meta('property', 'og:description'), META_DESCRIPTION);
    assert.equal(meta('property', 'og:image'), 'https://betgaffer.com/assets/img/og-default.jpg');
    assert.equal(meta('property', 'og:image:width'), '1584');
    assert.equal(meta('property', 'og:image:height'), '672');
    assert.ok(meta('property', 'og:image:alt'));
    assert.equal(find(doc, (n) => n.tag === 'link' && n.attrs.rel === 'canonical')?.attrs.href, 'https://betgaffer.com/waitlist/');
    assert.doesNotMatch(page, /name="robots"/, 'the founding page is indexed');
    // Built meta tags: offer percentages only.
    for (const m of findAll(doc, (n) => n.tag === 'meta' && n.attrs.content !== undefined)) {
      assert.deepEqual(strayPercentages(m.attrs.content), [], `${m.attrs.name ?? m.attrs.property}`);
    }
  });

  test('loads the menu script (every page, spec §16.3) then waitlist.js, nothing else; no banner, no banner.js', () => {
    const scripts = findAll(doc, (n) => n.tag === 'script').map((s) => [s.attrs.type, s.attrs.src]);
    assert.deepEqual(scripts, [['application/ld+json', undefined], ['module', '/assets/js/nav.js'], ['module', '/assets/js/waitlist.js']]);
    assert.equal(find(doc, (n) => n.attrs['data-banner'] !== undefined), null);
    assert.deepEqual(cspViolations(page), []);
  });

  test('the seven sections of spec §3, in order', () => {
    const main = find(doc, (n) => n.tag === 'main');
    const h1 = findAll(main, (n) => n.tag === 'h1');
    assert.equal(h1.length, 1);
    assert.equal(textOf(h1[0]), 'Become a Founder');
    const preorder = findAll(main, () => true); // every element, in document order
    const at = (pred, what) => {
      const hit = find(main, pred);
      assert.ok(hit, `${what} is on the page`);
      return preorder.indexOf(hit);
    };
    const order = [
      ['hero h1', (n) => n.tag === 'h1'],
      ['counter tile', (n) => n.attrs['data-waitlist-places'] !== undefined],
      ['form', (n) => n.tag === 'form' && n.attrs['data-waitlist'] !== undefined],
      // spec §17.3: the Gaffer aside comes right after the join form in the DOM (below 1024 px it follows
      // the form full width; from 1024 px CSS moves it to the right column).
      ['Gaffer aside', (n) => n.tag === 'aside' && has(n, 'bg-fd__gaffer')],
      ...GAFFER_CARDS.map(([h]) => [`Gaffer: ${h}`, (n) => n.tag === 'h3' && textOf(n) === h]),
      ...F.BENEFITS.map((b) => [`benefit ${b.id}`, (n) => /^h[23]$/.test(n.tag) && textOf(n) === b.title]),
      ['How it works', (n) => n.tag === 'h2' && textOf(n) === 'How it works'],
      ...STEPS.map(([title], i) => [`step ${i + 1}`, (n) => n.tag === 'h3' && textOf(n) === title]),
      ['Questions', (n) => n.tag === 'h2' && textOf(n) === 'Questions'],
      ...QUESTIONS.map(([q]) => [q, (n) => n.tag === 'summary' && textOf(n) === q]),
      ['rules link', (n) => n.tag === 'a' && n.attrs.href === '/terms/#founding'],
    ];
    let last = -1;
    for (const [what, pred] of order) {
      const pos = at(pred, what);
      assert.ok(pos > last, `${what} comes after the previous section`);
      last = pos;
    }
  });

  test('hero: the FOUNDING MEMBERS eyebrow and the spec lede, its percentage in an offer figure', () => {
    const t = visibleText(page);
    assert.ok(t.includes(LEDE), 'lede verbatim');
    const hero = find(doc, (n) => n.tag === 'header' && has(n, 'bg-fd__hero'));
    assert.ok(hero, 'the hero header');
    const eyebrow = find(hero, (n) => n.tag === 'p' && has(n, 't-lbl'));
    assert.equal(textOf(eyebrow), 'Founders');
    const lede = find(hero, (n) => textOf(n) === LEDE && n.tag === 'p');
    assert.equal(lede.attrs['data-figure'], 'offer');
  });

  test('counters: ONE waitlist counter (the tile, outside the form) reading "500 places"; no launch tile (D363)', () => {
    const counters = findAll(doc, (n) => n.attrs['data-waitlist-places'] !== undefined);
    assert.equal(counters.length, 1, 'one counter on the page');
    assert.equal(textOf(counters[0]), '500 places');
    assert.ok(has(counters[0], 'bg-fd__count') && has(counters[0], 'mono'));
    const form = find(doc, (n) => n.tag === 'form' && n.attrs['data-waitlist'] !== undefined);
    assert.equal(find(form, (n) => n.attrs['data-waitlist-places'] !== undefined), null, 'the form has no places line');
    const tiles = findAll(doc, (n) => has(n, 'bg-fd__tile'));
    assert.equal(tiles.length, 2);
    assert.equal(textOf(tiles[0]), 'Waitlist places 500 places for the first 500 people to join the waitlist.');
    assert.equal(textOf(tiles[1]), 'Applications Approved first come, first served.', 'no number until JS has a real count');
  });

  test('applications tile: the count ships hidden (no safe static guess) and un-hides once JS has a real figure', () => {
    const apps = find(doc, (n) => n.attrs['data-waitlist-applications'] !== undefined);
    assert.ok(apps, 'the applications counter is on the page');
    assert.equal(textOf(apps), '');
    assert.ok(apps.attrs.hidden !== undefined, 'hidden until JS fills a real count');
    assert.ok(has(apps, 'bg-fd__count') && has(apps, 'mono'));
  });

  test('the form: the shared waitlist form, button "Join BetGaffer Founder Program", the hidden "places taken" line above it', () => {
    const form = find(doc, (n) => n.tag === 'form' && n.attrs['data-waitlist'] !== undefined);
    assert.equal(form.attrs.action, '/api/waitlist');
    assert.equal(form.attrs.method, 'post');
    const btn = findAll(form, (n) => n.tag === 'button' && n.attrs.type === 'submit');
    assert.equal(btn.length, 1);
    assert.equal(textOf(btn[0]), 'Join BetGaffer Founder Program');
    const full = findAll(doc, (n) => n.attrs['data-waitlist-full'] !== undefined);
    assert.equal(full.length, 1);
    assert.ok(full[0].attrs.hidden !== undefined, 'hidden until JS sees places_left === 0');
    assert.equal(textOf(full[0]), FULL_LINE);
    assert.equal(find(form, (n) => n.attrs['data-waitlist-full'] !== undefined), null, 'outside the form');
    assert.ok(page.indexOf('data-waitlist-full') < page.indexOf('<form'), 'above the form');
  });

  test('benefits: six cards in programme order, each the founding.js title + sentence; percentages in offer figures', () => {
    const cards = findAll(doc, (n) => n.tag === 'li' && has(n, 'bg-fd__benefit'));
    assert.equal(cards.length, F.BENEFITS.length);
    assert.equal(cards.length, 6);
    cards.forEach((c, i) => {
      const b = F.BENEFITS[i];
      assert.equal(c.attrs['data-benefit'], b.id);
      const h = find(c, (n) => n.tag === 'h3');
      assert.equal(textOf(h), b.title);
      assert.ok(textOf(c).includes(b.text), `${b.id} sentence verbatim`);
      if (/%/.test(`${b.title} ${b.text}`)) assert.equal(c.attrs['data-figure'], 'offer', `${b.id} offer figure`);
    });
    assert.ok(find(doc, (n) => n.tag === 'h2' && textOf(n) === 'What Founders get'));
  });

  test('how it works: three numbered steps, verbatim', () => {
    const ol = find(doc, (n) => n.tag === 'ol' && has(n, 'bg-fd__steps'));
    assert.ok(ol, '<ol class="bg-fd__steps">');
    const items = findAll(ol, (n) => n.tag === 'li');
    assert.equal(items.length, 3);
    items.forEach((li, i) => assert.equal(textOf(li), `${STEPS[i][0]} ${STEPS[i][1]}`));
  });

  test('questions: six details/summary pairs (keyboard operable without JS), verbatim answers', () => {
    const details = findAll(doc, (n) => n.tag === 'details');
    assert.equal(details.length, QUESTIONS.length);
    details.forEach((d, i) => {
      const s = findAll(d, (n) => n.tag === 'summary');
      assert.equal(s.length, 1);
      assert.equal(textOf(s[0]), QUESTIONS[i][0]);
      assert.equal(d.children.filter((c) => c.tag !== undefined)[0], s[0], 'summary is the first child');
      assert.equal(textOf(d), `${QUESTIONS[i][0]} ${QUESTIONS[i][1]}`);
    });
    // The percentage in the 5th question sits in an offer figure.
    const q5 = find(details[4], (n) => n.attrs['data-figure'] === 'offer');
    assert.ok(q5 && /30%/.test(textOf(q5)));
  });

  test('the rules link reads "Read the full BetGaffer Founder Program rules" and the Terms carry that anchor', async () => {
    const a = findAll(doc, (n) => n.tag === 'a' && n.attrs.href === '/terms/#founding');
    assert.equal(a.length, 1);
    assert.equal(textOf(a[0]), 'Read the full BetGaffer Founder Program rules');
    assert.match(await read('terms/index.html'), /id="founding"/);
  });

  test('claims: no stray percentage, no banned phrase; the scan fires on a bare or wrong offer', () => {
    assert.deepEqual(claimViolations(page), []);
    assert.deepEqual(percentagesOutsideOffers(page), []);
    const plant = (frag) => page.replace('</main>', `${frag}</main>`);
    assert.ok(claimViolations(plant('<p>30% off</p>')).some((m) => /"30%"/.test(m)));
    assert.ok(claimViolations(plant('<p data-figure="offer">35% off</p>')).some((m) => /"35%"/.test(m)));
  });

  test('the Gaffer aside (spec §17.3): one aside, the next sibling of the join section, heading + line + the eight cards verbatim', () => {
    const main = find(doc, (n) => n.tag === 'main');
    const asides = findAll(main, (n) => n.tag === 'aside');
    assert.equal(asides.length, 1, 'one aside on the page');
    const [aside] = asides;
    assert.ok(has(aside, 'bg-fd__gaffer'));
    const article = find(main, (n) => n.tag === 'article' && has(n, 'bg-fd'));
    const kids = article.children.filter((c) => c.tag !== undefined);
    const at = kids.indexOf(aside);
    assert.ok(at > 0, 'a direct child of the founding article (the CSS grid places it)');
    assert.ok(kids[at - 1].tag === 'section' && has(kids[at - 1], 'bg-fd__join'), 'right after the join form');
    // Named by its heading.
    const h2 = findAll(aside, (n) => /^h[1-6]$/.test(n.tag) && n.tag !== 'h3');
    assert.equal(h2.length, 1);
    assert.equal(h2[0].tag, 'h2');
    assert.equal(textOf(h2[0]), GAFFER_HEADING);
    assert.ok(h2[0].attrs.id && aside.attrs['aria-labelledby'] === h2[0].attrs.id, 'aria-labelledby the heading');
    // Not live (D4 review): the coming-soon line describes the aside, and it and the lead-in come before the cards.
    const soon = findAll(aside, (n) => n.tag === 'p' && textOf(n) === GAFFER_LINE);
    assert.equal(soon.length, 1, 'the coming-soon line');
    assert.ok(soon[0].attrs.id, 'the line has an id');
    assert.equal(aside.attrs['aria-describedby'], soon[0].attrs.id, 'aria-describedby the coming-soon line');
    const lead = findAll(aside, (n) => n.tag === 'p' && textOf(n) === GAFFER_LEAD);
    assert.equal(lead.length, 1, 'the lead-in');
    const list = findAll(aside, (n) => n.tag === 'ul');
    assert.equal(list.length, 1);
    const pre = findAll(aside, () => true);
    assert.ok(pre.indexOf(h2[0]) < pre.indexOf(soon[0]) && pre.indexOf(soon[0]) < pre.indexOf(lead[0])
      && pre.indexOf(lead[0]) < pre.indexOf(list[0]), 'heading, coming-soon line, lead-in, then the cards');
    // The eight cards, in order, each a short heading and one sentence that continues the lead-in.
    const items = findAll(list[0], (n) => n.tag === 'li');
    assert.deepEqual(items.map((li) => [textOf(find(li, (n) => n.tag === 'h3')), textOf(find(li, (n) => n.tag === 'p'))]), GAFFER_CARDS);
    items.forEach((li, i) => assert.equal(textOf(li), GAFFER_CARDS[i].join(' '), `card ${i + 1}: nothing else in it`));
    for (const [, s] of GAFFER_CARDS) {
      assert.equal(s.split(/[.!?](?:\s|$)/).filter(Boolean).length, 1, `one sentence: ${s}`);
      // A verb phrase after "it will:", never a present-tense claim about Gaffer.
      assert.doesNotMatch(s, /\bGaffer\b|\b(?:shows|warns|opens|checks|builds|offers|gives)\b/, `continues the lead-in: ${s}`);
    }
    // Static: no link, form, button or figure inside (not live; nothing to click, nothing to measure).
    assert.equal(find(aside, (n) => ['a', 'form', 'button', 'input', 'script'].includes(n.tag)), null);
    assert.equal(find(aside, (n) => n.attrs['data-figure'] !== undefined), null);
  });

  test('the Gaffer aside says nothing Gaffer cannot back: its own ban list, findBanned and the claim scan are clean; each guard fires', () => {
    const start = page.indexOf('<aside class="bg-fd__gaffer"');
    assert.ok(start > -1, 'premise: the aside markup');
    const html = page.slice(start, page.indexOf('</aside>', start) + '</aside>'.length);
    const text = textOf(parse(html));
    assert.ok(text.includes(GAFFER_HEADING) && text.includes(GAFFER_CARDS.at(-1)[1]), 'premise: the whole aside was sliced');
    assert.deepEqual(gafferViolations(text), []);
    assert.deepEqual(findBanned(html), []);
    assert.deepEqual(claimViolations(page), []);
    // Premise: the "Credit" ban is scoped — the page itself does say Credits, outside the aside.
    assert.match(visibleText(page), /\bCredits\b/, 'premise: the rest of the page names Credits');
    // Prove each guard fires on a planted sentence inside the aside.
    // Plant into card 7: its sentence has no apostrophe, so the raw text is also the escaped HTML.
    const last = GAFFER_CARDS.at(-2)[1];
    assert.ok(html.includes(last), 'premise: the plant target is in the markup verbatim');
    const plant = (s) => textOf(parse(html.replace(last, s)));
    for (const [s, hit] of [
      ['Gaffer can create a booking code for you.', 'booking'], ['Make a booking code in one tap.', 'booking'],
      ['Gaffer makes booking codes for any slip.', 'booking'], ['Booking codes for every slip.', 'booking codes for'],
      ['Watch your Exposure across slips.', 'exposure'], ['See a suggested stake for each slip.', 'suggested stakes'],
      ['We guarantee a better slip.', 'guarantee'], ['Make sure every leg is right.', 'sure'],
      ['See the edge on every leg.', 'edge'], ['Spot value in every market.', 'value'],
      ['Each answer costs Credits.', 'credits'], ['Each answer costs ₦50.', '₦'], ['Right 9 times in 10.', '\\d'],
      ['Our price beats the market.', 'prices'], ['Free for Founders.', 'free'],
    ]) {
      const v = gafferViolations(plant(s));
      assert.ok(v.some((x) => x.includes(hit)), `"${s}" -> ${JSON.stringify(v)}`);
    }
    assert.deepEqual(findBanned(html.replace(last, 'A sure bet, every time.')), ['sure bet']);
    assert.ok(claimViolations(page.replace(last, 'Right 84% of the time.')).some((m) => /84%/.test(m)), 'a stray percentage');
  });

  test('booking codes appear in card 1 only (its sentence, exactly once; Legal addendum 7 merged the old card 3 into it); planted anywhere else they are caught', () => {
    const start = page.indexOf('<aside class="bg-fd__gaffer"');
    const html = page.slice(start, page.indexOf('</aside>', start) + '</aside>'.length);
    const BC = /booking codes?/gi;
    /** Allowlist on the premise: every mention is inside card 1, and card 1 has exactly its one. */
    const bookingCodeViolations = (asideHtml) => {
      const d = parse(asideHtml);
      const cards = findAll(d, (n) => n.tag === 'li');
      const out = [];
      if (cards.length !== GAFFER_CARDS.length) out.push(`${cards.length} cards`);
      const inCard1 = (textOf(cards[0] ?? { children: [] }).match(BC) ?? []).length;
      const total = (textOf(d).match(BC) ?? []).length;
      if (inCard1 !== 1) out.push(`card 1 mentions booking codes ${inCard1} times, not 1`);
      if (total !== inCard1) out.push(`${total - inCard1} mention(s) outside card 1`);
      return out;
    };
    assert.deepEqual(bookingCodeViolations(html), []);
    assert.equal((textOf(parse(html)).match(BC) ?? []).length, 1, 'premise: card 1 sentence');
    const other = GAFFER_CARDS.at(-2)[1];
    assert.ok(html.includes(other), 'premise: the plant target');
    for (const s of ['Help with making a booking code.', 'Help with creating a booking code.', 'Gaffer builds a booking code.',
      'It turns your slip into a booking code.', 'Share booking codes with friends.']) {
      assert.ok(bookingCodeViolations(html.replace(other, s)).some((m) => /outside card 1/.test(m)), s);
    }
    // Card 1 itself can't grow a second mention or lose its one.
    const c1 = GAFFER_CARDS[0][1];
    assert.ok(bookingCodeViolations(html.replace(c1, `${c1.slice(0, -1)} and turn it into a booking code.`)).some((m) => /card 1/.test(m)));
    assert.ok(bookingCodeViolations(html.replace(c1, 'Read a slip you paste and give our read on each leg it can match.')).some((m) => /card 1/.test(m)));
  });

  test('the Gaffer aside is on /waitlist/ only, not on its result pages', async () => {
    assert.match(page, /bg-fd__gaffer/, 'premise: on /waitlist/');
    for (const k of RESULT_KINDS) {
      const html = await read(`waitlist/${k}/index.html`);
      assert.doesNotMatch(html, /bg-fd__gaffer|<aside/, k);
      assert.ok(!visibleText(html).includes(GAFFER_HEADING), k);
    }
  });

  test('the four result pages are built with no banner (the every-page banner rule is in build.test.js)', async () => {
    for (const k of RESULT_KINDS) {
      const html = await read(`waitlist/${k}/index.html`);
      assert.equal(findAll(parse(html), (n) => n.attrs['data-banner'] !== undefined).length, 0, k);
      assert.doesNotMatch(html, /banner\.js/, k);
    }
  });

  test('the thanks page and THANKS_MESSAGE carry the code-step copy and link to /signin/', async () => {
    assert.equal(THANKS_MESSAGE, THANKS);
    const html = await read('waitlist/thanks/index.html');
    assert.ok(visibleText(html).includes(THANKS));
    assert.match(html, /<a href="\/signin\/">Go to the sign-in page<\/a>/);
  });

  test('/waitlist/invalid/: the retry form has no places line, keeps waitlist.js (progressive submit) and never fetches the counter', async () => {
    const html = await read('waitlist/invalid/index.html');
    const d = parse(html);
    assert.ok(find(d, (n) => n.tag === 'form' && n.attrs['data-waitlist'] !== undefined), 'the retry form');
    assert.equal(find(d, (n) => n.attrs['data-waitlist-places'] !== undefined), null, 'no counter');
    assert.ok(find(d, (n) => n.tag === 'script' && n.attrs.src === '/assets/js/waitlist.js'), 'the script still enhances the submit');
    let loads = 0;
    const fd = fakeDocument(html);
    await waitlistInit({ doc: fd, load: async () => { loads++; return { places_left: 3, cap: 500 }; } });
    assert.equal(loads, 0, 'no GET /api/waitlist on a page without a counter');
    // Premise: on /waitlist/ (which has the counter) the same init does load once.
    await waitlistInit({ doc: fakeDocument(page), load: async () => { loads++; return null; } });
    assert.equal(loads, 1);
  });

  test('a device on the list for BetGaffer Founder Program (bg_fl_h=1) is never asked again: every form becomes the on-the-list note; a join switches them all', async () => {
    const run = async (cookie) => {
      const d = fakeDocument(page);
      d.cookie = cookie;
      const handlers = [];
      d.addEventListener = (t, fn) => handlers.push([t, fn]);
      await waitlistInit({ doc: d, load: async () => null });
      return { d, handlers, forms: [...d.querySelectorAll('form[data-waitlist]')], notes: () => [...d.querySelectorAll('[data-waitlist-onlist]')] };
    };
    for (const c of ['bg_fl_h=1', 'a=1; bg_fl_h=1; b=2']) {
      const { forms, notes } = await run(c);
      assert.ok(forms.length > 0 && forms.every((f) => f.hidden), c);
      assert.equal(notes().length, forms.length, c);
      assert.equal(notes()[0].textContent, ON_LIST.title + ON_LIST.body + SIGN_IN_LINK, c);
      assert.ok(notes()[0].querySelector('a[href="/signin/"]'), `${c}: the note links to sign-in`);
    }
    for (const c of ['', 'bg_fl_h=0', 'xbg_fl_h=1', 'bg_fl_h=1x']) {
      const { forms, notes } = await run(c);
      assert.ok(forms.every((f) => !f.hidden), c);
      assert.equal(notes().length, 0, c);
    }
    const { forms, notes, handlers } = await run('');
    handlers.find(([t]) => t === 'bg:joined')[1]({ detail: { form: forms[0] } });
    assert.ok(forms.every((f) => f.hidden));
    assert.equal(notes().length, forms.length, 'every form on the page switches, once');
  });

  test('/signin/: noindex, no founding card, waitlist.js only, a <noscript> line, the 18+ box and consent on step 1', async () => {
    const html = await read('signin/index.html');
    assert.match(html, /<meta name="robots" content="noindex/);
    assert.match(html, /<noscript><p class="t-b">Signing in needs JavaScript\./);
    const d = parse(html);
    assert.ok(find(d, (n) => n.tag === 'form' && n.attrs.action === '/api/signin/request' && n.attrs['data-signin-email'] !== undefined));
    assert.ok(find(d, (n) => n.tag === 'input' && n.attrs.name === 'adult' && n.attrs.required !== undefined), '18+ box');
    assert.ok(find(d, (n) => n.attrs['data-signin-code-slot'] !== undefined && n.attrs.hidden !== undefined), 'the code step is built in place once a code is sent');
    assert.match(visibleText(html), /Enter the email you joined with\. We'll send you a 6-digit code\. New here\? The same step puts you on the list for BetGaffer Founder Program\./);
  });

  test('/signin/ flow: email → code → the member panel; a wrong code shows the server\'s line; /api/me only on a joined device', async () => {
    const html = await read('signin/index.html');
    const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
    const setup = (cookie, answers) => {
      const d = fakeDocument(html);
      d.cookie = cookie;
      d.dispatchEvent = () => true;
      const calls = [];
      const fetchFn = async (path, init = {}) => {
        calls.push([path, init.body ? String(init.body) : null]);
        const [status, body] = answers[path].shift();
        return { ok: status >= 200 && status < 300, status, json: async () => body };
      };
      const timers = [];
      const win = { location: { origin: 'https://betgaffer.com', hash: '' }, setTimeout: (fn) => timers.push(fn), CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i?.detail; } }, navigator: {} };
      return { d, calls, timers, init: () => waitlistInit({ doc: d, load: async () => null, win, fetchFn }) };
    };
    const ME = { place: 7, link: 'https://betgaffer.com/join/0123456789', referrals: 2 };
    const sent = 'Check your email for a 6-digit code. It works for ten minutes. Asked more than once? Use the newest code.';
    const wrong = "That code didn't work. Check it, or ask for a new one.";

    const s = setup('', { '/api/signin/request': [[200, { ok: true, message: sent }]], '/api/signin/verify': [[400, { ok: false, message: wrong }], [200, { ok: true }]], '/api/me': [[200, ME]] });
    await s.init();
    assert.deepEqual(s.calls, [], 'a stranger\'s page view makes no request');
    const q = (sel) => s.d.querySelector(sel);
    q('#si-email').value = 'ada@example.com';
    q('#si-adult').checked = true;
    fire(q('form[data-signin-email]'), 'submit');
    await flush();
    assert.deepEqual(s.calls[0], ['/api/signin/request', 'email=ada%40example.com&adult=yes&bg_ref=']);
    assert.equal(q('[data-signin-step="email"]').hidden, true);
    assert.equal(q('[data-signin-code-slot]').hidden, false);
    const input = q('#si-code');
    assert.deepEqual([input.getAttribute('autocomplete'), input.getAttribute('inputmode'), input.getAttribute('maxlength')], ['one-time-code', 'numeric', '6']);
    assert.equal(s.d.querySelectorAll('.bg-otp__cell').length, 6);
    assert.equal(q('[data-signin-status]').textContent, sent);
    assert.equal(q('[data-signin-resend]').disabled, true, 'resend waits 60 s');
    assert.equal(q('[data-signin-wait]').textContent, ' in 60s');
    let ticks = 0;
    while (s.timers.length) { s.timers.shift()(); ticks++; }
    assert.equal(ticks, 60, 'one tick a second');
    assert.equal(q('[data-signin-resend]').disabled, false);
    assert.equal(q('[data-signin-wait]').textContent, '');
    const code = q('#si-code');
    const otp = q('[data-otp]');
    const cells = () => [...s.d.querySelectorAll('.bg-otp__cell')];
    code.value = '12 34 5';
    fire(code, 'input');
    await flush();
    assert.equal(code.value, '12345', 'digits only');
    assert.deepEqual(cells().map((c) => c.textContent), ['1', '2', '3', '4', '5', '']);
    assert.equal(s.calls.length, 1, 'five digits never submit');
    fire(q('form[data-signin-code]'), 'submit');
    await flush();
    assert.equal(s.calls.length, 1, 'nor does the button with five');
    assert.equal(otp.getAttribute('data-state'), 'error');
    code.value = '111111';
    fire(code, 'input');
    await flush();
    assert.equal(s.calls.length, 2, 'the sixth digit submits by itself');
    assert.equal(q('[data-signin-status]').textContent, wrong);
    assert.equal(otp.getAttribute('data-state'), 'error');
    assert.equal(code.value, '', 'a wrong code is cleared for the next try');
    assert.ok(cells().every((c) => c.textContent === ''));
    code.value = '1234 56';   // a pasted code with a space
    fire(code, 'input');
    await flush();
    assert.deepEqual(s.calls.map(([p]) => p), ['/api/signin/request', '/api/signin/verify', '/api/signin/verify', '/api/me']);
    assert.equal(s.calls[2][1], 'email=ada%40example.com&code=123456');
    const panel = q('[data-member]');
    assert.ok(panel && q('[data-signin-member]').hidden === false && q('[data-signin-code-slot]').hidden === true);
    assert.match(panel.textContent, /You're #7 on the list for BetGaffer Founder Program\.As Founding Member #7 on the waitlist, your place is reserved until 11:59pm Lagos time on the 30th day after launch\.\nWhen we launch, your place becomes yours when you subscribe, using the email you joined with and a verified phone number\./);
    assert.equal(q('#si-link').value, ME.link);
    assert.match(panel.textContent, /2 friends joined with your link/);

    const j = setup('bg_fl_h=1', { '/api/me': [[401, { signed_in: false }]] });
    await j.init();
    assert.deepEqual(j.calls.map(([p]) => p), ['/api/me'], 'a joined device asks once');
    assert.equal(j.d.querySelector('[data-signin-step="email"]').hidden, false, 'signed out: the email step');
    assert.equal(j.d.querySelector('[data-member]'), null, 'nothing personal');
  });

  test('join with a code (operator 12-21): the form sends a code, the code step opens under it, the sixth digit joins and the note replaces both', async () => {
    const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
    const d = fakeDocument(page);
    d.cookie = '';
    const handlers = [];
    d.addEventListener = (t, fn) => handlers.push([t, fn]);
    d.dispatchEvent = (ev) => { for (const [t, fn] of handlers) if (t === ev.type) fn(ev); return true; };
    const calls = [];
    const answers = {
      '/api/waitlist': [[200, { ok: true, message: 'Check your email for a 6-digit code. It works for ten minutes. Asked more than once? Use the newest code.' }]],
      '/api/signin/verify': [[200, { ok: true }]],
    };
    const fetchFn = async (path, init = {}) => {
      calls.push([path, init.body ? String(init.body) : null]);
      const [status, body] = answers[path].shift();
      return { ok: status >= 200 && status < 300, status, json: async () => body };
    };
    const win = { location: { origin: 'https://betgaffer.com', hash: '#r=0123456789' }, setTimeout: () => {}, CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i?.detail; } }, navigator: {} };
    await waitlistInit({ doc: d, load: async () => null, win, fetchFn });
    const form = d.querySelector('form[data-waitlist]');
    form.querySelector('input[name="email"]').value = 'ada@example.com';
    form.querySelector('input[name="adult"]').checked = true;
    fire(form, 'submit');
    await flush();
    assert.deepEqual(calls[0], ['/api/waitlist', 'email=ada%40example.com&adult=yes&bg_ref=&ref=0123456789']);
    assert.equal(form.hidden, true);
    const step = d.querySelector('form[data-signin-code]');
    const code = step && step.querySelector('input[name="code"]');
    assert.ok(code, 'the code step opens under the form');
    assert.equal(step.querySelector('.bg-code__go').textContent, 'Join BetGaffer Founder Program');
    assert.equal(d.querySelectorAll('[data-waitlist-onlist]').length, 0, 'not on the list before the code');
    code.value = '123456';
    fire(code, 'input');
    await flush();
    assert.deepEqual(calls[1], ['/api/signin/verify', 'email=ada%40example.com&code=123456']);
    assert.equal(d.querySelector('form[data-signin-code]'), null, 'the code step is gone');
    assert.equal(d.querySelectorAll('[data-waitlist-onlist]').length, d.querySelectorAll('form[data-waitlist]').length, 'every form on the page is now the on-the-list note');
  });

  test('every betgaffer.com link in the emails lands on a built page and anchor (Legal 12-21)', async () => {
    const { welcomeEmail, codeEmail } = await import('../functions/_lib/mail.js');
    const html = welcomeEmail({ place: 1, link: 'https://betgaffer.com/join/0123456789' }).html + codeEmail('012345').html;
    const targets = [...html.matchAll(/href="https:\/\/betgaffer\.com(\/[^"#]*)(?:#([^"]+))?"/g)].filter((m) => !m[1].startsWith('/join/'));
    assert.ok(targets.some((m) => m[1] === '/terms/' && m[2] === 'founding'), 'premise: the Subscription Terms link is checked');
    for (const [, path, id] of targets) {
      const page = await read(`${path.replace(/^\//, '')}index.html`);
      if (id) assert.match(page, new RegExp(`id="${id}"`), `${path}#${id}`);
    }
    const terms = await read('terms/index.html');
    for (const label of ['Feature previews and reviews.', 'Founder polls.', 'Events.', 'Founder pack (Elite only).']) assert.ok(terms.includes(label), `D695: the email's ${label} line is in the terms`);
    const imgs = [...html.matchAll(/<img [^>]*src="https:\/\/betgaffer\.com\/([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(imgs, ['assets/img/founders-welcome-v2.gif'], 'premise: the welcome image is checked');
    for (const f of imgs) assert.equal((await readFile(join(ws.out, f))).subarray(0, 6).toString('latin1'), 'GIF89a', `${f} ships as a GIF`);
  });

  test('/features/ has no form and does not load waitlist.js', async () => {
    const html = await read('features/index.html');
    assert.doesNotMatch(html, /<form/);
    assert.doesNotMatch(html, /waitlist\.js/);
  });

  test('every page but /waitlist/*: one founding card directly under the header, outside <main>, its variant chosen by path', async () => {
    const files = await htmlFiles(ws.out);
    const variants = new Set();
    let withCard = 0;
    for (const { rel, html } of files) {
      const d = parse(html);
      const cards = findAll(d, (n) => has(n, 'bg-fd-card'));
      if (rel.startsWith('waitlist/') || rel.startsWith('email/') || rel === 'signin/index.html') {
        assert.equal(cards.length, 0, `${rel}: no card on the founding page, its result pages, /signin/ or the /email/ pages (#1405)`);
        continue;
      }
      assert.equal(cards.length, 1, `${rel}: exactly one card`);
      const slot = find(d, (n) => n.attrs['data-banner'] !== undefined);
      assert.ok(slot && slot.children.includes(cards[0]), `${rel}: the card is the [data-banner] slot's`);
      assert.equal(find(find(d, (n) => n.tag === 'main'), (n) => has(n, 'bg-fd-card')), null, `${rel}: not inside <main>`);
      assert.match(html, /<\/header>\n<aside class="bg-wrap bg-fd-slot"/, `${rel}: directly after the header`);
      assert.ok(html.indexOf('bg-fd-slot') < html.indexOf('<main'), `${rel}: before <main>`);
      const path = rel === 'index.html' ? '/' : rel.endsWith('/index.html') ? `/${rel.slice(0, -'index.html'.length)}` : `/${rel}`;
      const i = F.variantFor(path);
      assert.equal(slot.attrs['data-variant'], String(i), `${rel} (${path})`);
      assert.equal(textOf(find(slot, (n) => n.attrs['data-fd-heading'] !== undefined)), F.VARIANTS[i].heading.map((x) => x.t).join(''), rel);
      assert.deepEqual(claimViolations(html), [], rel);
      // The slim banner and the in-list card are gone.
      assert.doesNotMatch(html, /bg-banner|See the benefits →/, `${rel}: no slim banner`);
      variants.add(i);
      withCard++;
    }
    assert.equal(withCard, files.length - 9, 'premise: every page outside /waitlist/*, /email/* and /signin/ was scanned');
    assert.ok(variants.size >= 5, `no-JS readers see different copy on different pages: ${variants.size} variants`);
  });

  test('home and full day pages: the card is not repeated inside the day card (one card, under the header)', async () => {
    for (const rel of ['index.html', 'day/2026-10-07/index.html', 'day/2026-10-08/index.html']) {
      const html = await read(rel);
      const d = parse(html);
      const day = find(d, (n) => n.tag === 'div' && has(n, 'day') && n.attrs['data-day'] !== undefined);
      assert.ok(day, `${rel}: premise, the day card`);
      assert.equal(find(day, (n) => has(n, 'bg-fd-card')), null, `${rel}: no card in the list`);
      assert.equal((html.match(/class="bg-fd-card"/g) ?? []).length, 1, rel);
      assert.ok(html.indexOf('class="bg-fd-card"') < html.indexOf('<h1'), `${rel}: above the day header`);
    }
  });


  test('waitlist.js finds the counter and the "places taken" line at DOCUMENT level (both sit outside the form)', async () => {
    const run = async (data) => {
      const d = fakeDocument(page);
      await waitlistInit({ doc: d, load: async () => data });
      return {
        tile: d.querySelector('[data-waitlist-places]').textContent,
        fullHidden: d.querySelector('[data-waitlist-full]').hidden,
      };
    };
    assert.deepEqual(await run({ places_left: 377, cap: 500 }), { tile: '377 of 500 left', fullHidden: true });
    assert.deepEqual(await run({ places_left: 0, cap: 500 }), { tile: 'All 500 taken', fullHidden: false });
    assert.deepEqual(await run(null), { tile: '500 places', fullHidden: true }, 'no data: the static text stays');
    assert.equal(placesText({ places_left: 0, cap: 500 }), 'All 500 taken');
  });

  test('founding.css styles every class the waitlist page and the founding card use', async () => {
    const css = readFileSync(join(REPO_ROOT, 'site/assets/css/founding.css'), 'utf8');
    const waitlistCss = readFileSync(join(REPO_ROOT, 'site/assets/css/waitlist.css'), 'utf8');
    const main = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    const home = await read('index.html');
    const cardHtml = home.slice(home.indexOf('<aside class="bg-wrap bg-fd-slot"'), home.indexOf('</aside>', home.indexOf('<aside class="bg-wrap bg-fd-slot"')));
    assert.match(cardHtml, /bg-fd-card__cta/, 'premise: the card markup was found');
    const classes = new Set([...`${main(page)}${cardHtml}`.matchAll(/\bclass="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
    const fromBase = new Set(['bg-wrap', 'bg-page', 'vh', 'bg-btn', 'bg-btn--primary', 'bg-btn--ghost', 'bg-btn--glow', 't-lbl', 't-lbl--quiet', 't-s', 't-b', 't-h', 't-d1', 't-d2', 'mono', 'stale']);
    let checked = 0;
    for (const c of classes) {
      if (fromBase.has(c) || c.startsWith('bg-wl')) continue;
      assert.ok(new RegExp(`\\.${c.replace(/[-_]/g, '\\$&')}(?![\\w-])`).test(css), `.${c} is styled in founding.css`);
      checked++;
    }
    assert.ok(checked >= 10, `premise: the page uses its own classes (${checked})`);
    for (const c of [...classes].filter((x) => x.startsWith('bg-wl'))) assert.ok(waitlistCss.includes(`.${c}`), `.${c}`);
    assert.doesNotMatch(css, /@import|url\(\s*['"]?https?:/i);
    // Brand tokens only: no raw hex colour outside a var() fallback-free token use.
    const props = css.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.deepEqual(props.match(/#[0-9a-f]{3,8}\b/gi) ?? [], [], 'colours come from base.css tokens');
  });
});

test('waitlist.css: a hidden form stays hidden after a join ([hidden] beats .bg-wl display:flex)', () => {
  const css = readFileSync(join(REPO_ROOT, 'site/assets/css/waitlist.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.bg-wl\[hidden\]\s*\{\s*display\s*:\s*none/);
});
