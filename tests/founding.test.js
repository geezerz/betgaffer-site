import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../site/lib/founding.js';
import config from '../site/config.js';

test('founding numbers match the programme rules (founding-member-programme.md §1-§3)', () => {
  assert.equal(F.TOTAL_PLACES, 500); // D363: the founding offer closes at 500, every place a waitlist place
  assert.equal(F.WAITLIST_PLACES, 500);
  assert.equal(F.TOTAL_PLACES, F.WAITLIST_PLACES);
  assert.equal(F.LAUNCH_PLACES, undefined, 'no launch pool (D363)');
  assert.equal(F.CLAIM_DAYS, 30);
  assert.equal(F.GRACE_DAYS, 30); // D700 a (12-22)
  assert.equal(F.DISCOUNT_PCT, 30);
  assert.equal(F.TOPUP_BONUS_PCT, 20);
  assert.equal(F.SUPPORT_REPLY_HOURS, 24);
  // Programme §2 "No downgrades": an equal or better replacement, with 30 days' notice.
  assert.equal(F.NOTICE_DAYS, 30);
});

test('FP consistency 12-22 (operator S527 #1374): who gets a place (W3) and how a reserved place is held (W1), word for word', () => {
  assert.equal(F.PLACES_RULE, 'There are 500 Founder places. They go to our first 500 paid members, with places reserved for the Founder list in list order at launch. Your list position can change before launch.');
  assert.equal(F.LIST_RULE, "Joining the Founder list reserves you a place in list order at launch, among the 500 Founder places for our first 500 paid members. Your position can change before launch (friends who join with your link move you up).", 'Legal 12-22: the Now column and the queue answer');
  assert.equal(F.CLAIM_RULE, "If you're among the first 500 on the Founder list, your place is reserved until 11:59 pm Lagos time on the 30th day after launch. It's yours when your first paid subscription payment succeeds by then, made from the same email address with a verified phone number, at the Founder price. A place not claimed by then passes to the earliest-paying subscriber without a place.");
});

test('every printed offer percentage is derived from DISCOUNT_PCT / TOPUP_BONUS_PCT, never typed', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../site/lib/founding.js', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  // No literal "<digits>%" in the module's code: B1's title, SUMMARY and the sentences use the constants.
  assert.deepEqual(code.match(/\d+%/g) ?? [], []);
  assert.ok(F.BENEFITS[0].title.startsWith(`${F.DISCOUNT_PCT}% off`));
  assert.ok(F.SUMMARY.startsWith(`Founders get ${F.DISCOUNT_PCT}% off`));
});

test('Legal addendum 2 + D322: no variant says "every payment", "double" or "% more Credits" without "plan"; the Features summary is variant 0\'s line', () => {
  const text = (segs) => segs.map((s) => s.t).join('');
  for (const [i, v] of F.VARIANTS.entries()) {
    const t = text([...v.heading, ...v.line]);
    assert.doesNotMatch(t, /every payment/i, `variant ${i}`);
    assert.doesNotMatch(t, /doubl/i, `variant ${i}`);
    assert.doesNotMatch(t, /% more credits/i, `variant ${i}`);
  }
  assert.match(text(F.CTA_TEASER), /25% more plan Credits/);
  for (const b of F.BENEFITS) assert.doesNotMatch(b.title + b.text, /doubl/i, b.id);
  assert.equal(text(F.VARIANTS[0].line), F.SUMMARY);
  // Premise: the guard's patterns fire on the old copy.
  assert.match('30% off every payment', /every payment/i);
  assert.match('double plan Credits', /doubl/i);
  assert.match('25% more Credits every month', /% more credits/i);
});

test('Legal addendum 3: B6 card text; the Ticket Builder banner names "Coming at launch" once', () => {
  assert.equal(F.BENEFITS.find((b) => b.id === 'B6').text,
    'A first reply from a person within 24 hours of a message to support@betgaffer.com, every day.');
  const t = (v) => [...v.heading, ...v.line].map((s) => s.t).join('');
  assert.equal(t(F.VARIANTS[9]).split('Coming at launch').length, 2);
});

test('the waitlist cap in config is the founding waitlist cap', () => {
  assert.equal(config.waitlist_places, F.WAITLIST_PLACES);
});

test('CTA_TEASER: the subtle benefit line under every variant\'s CTA (operator, 2026-10-19)', () => {
  assert.ok(Object.isFrozen(F.CTA_TEASER));
  assert.equal(md(F.CTA_TEASER), 'Founders: **30% off** while subscribed, **25% more plan Credits**, early access.');
  assert.equal(F.CTA_TEASER.filter((s) => s.offer).length, 2, 'only the two percentages are tagged offer');
});

test('isNear: itself and one step away, circularly (the phone carousel window, operator 2026-10-23)', () => {
  // n=10 (the real VARIANTS count): the middle of the pool, and both wrapped ends.
  assert.deepEqual([...Array(10).keys()].filter((k) => F.isNear(k, 5, 10)), [4, 5, 6]);
  assert.deepEqual([...Array(10).keys()].filter((k) => F.isNear(k, 0, 10)), [0, 1, 9], 'wraps at the low end');
  assert.deepEqual([...Array(10).keys()].filter((k) => F.isNear(k, 9, 10)), [0, 8, 9], 'wraps at the high end');
  // Small n: every dot ends up within one step of any other, so every dot is near.
  for (const n of [1, 2, 3]) {
    for (let i = 0; i < n; i++) assert.deepEqual([...Array(n).keys()].filter((k) => F.isNear(k, i, n)), [...Array(n).keys()], `n=${n} i=${i}`);
  }
});
// md() (defined below, alongside SPEC_VARIANTS) is in scope here: test callbacks run after the whole
// module's synchronous top level has already executed, so md is assigned by the time this one fires.

test('benefits: six, in programme order, each with a title and one sentence', () => {
  assert.deepEqual(F.BENEFITS.map((b) => b.id), ['B1', 'B2', 'B3', 'B5', 'B6', 'B7']);
  assert.equal(F.BENEFITS.at(-1).text, 'A one-off welcome of 50 (Amateur), 150 (Pro) or 600 (Elite) Credits, once the refund window on the payment that gives you your place has closed.', 'D702 a: the app terms line, word for word');
  for (const b of F.BENEFITS) {
    assert.ok(b.title.length > 0 && b.text.length > 0, b.id);
    assert.doesNotMatch(b.text, /100%/, 'no bare 100% (charter)');
  }
  // Legal addendum 5 (11-12): exact cards.
  const [b1, b2, , b5] = F.BENEFITS;
  assert.equal(b1.title, '30% off while you stay subscribed');
  assert.equal(b1.text, 'Founders get 30% off their subscription payments while they stay subscribed. When it starts depends on how you got your place: see the Subscription Terms.');
  assert.equal(b2.title, '25% more plan Credits');
  assert.equal(b2.text, "Your plan's monthly Credit allowance gets 25% more, on any paid plan.");
  assert.equal(b5.text, "You're invited to try new features before everyone else. Fixes, security updates and legally required changes go to everyone at once.");
  assert.match(F.BENEFITS[4].text, /within 24 hours/);
  assert.doesNotMatch(F.BENEFITS[3].text, /d+ hours/, 'W6: no early-access figure');
});

test('plans are the operator-decided prices (2026-10-08)', () => {
  assert.equal(config.pricing.show_prices, true);
  assert.deepEqual(config.pricing.tiers.map((t) => [t.name, t.monthly]),
    [['Free account', 0], ['Starter', 1500], ['Pro', 3000], ['Elite', 5000]]);
});

// ── The founding card's ten copy variants (spec §16.5, variants 4 and 9 as corrected in the spec) ──
// Typed out from the spec table on purpose (never derived from founding.js): **bold** marks the words
// the card highlights (bold, in the accent colour).
const SPEC_VARIANTS = Object.freeze([
  ['Be one of our **500 Founders.**', 'Founders get **30% off** subscription payments while they stay subscribed · **25% more plan Credits** · **20% extra** on top-ups · **early access** to new features · **priority support**'],
  ['**30% off** while you stay subscribed', 'Founders get **30%** off their subscription payments while they stay subscribed. There are **500 Founder places**.'],
  ['Reserve your **Founder place**', 'The first **500** people on the waitlist get a Founder place, claimed with a paid subscription within **30 days** of launch. Joining the waitlist is **free**.'],
  ["Your plan's Credits, **25% more**", 'Founders get **25% more plan Credits** every month on any paid plan, and **20% extra** Credits on every top-up.'],
  ['See new features **before everyone else**', "Founders get **early access** to new features and help **shape them** while they're built."],
  ['Help when you need it, **first**', "**Priority support** on any paid plan, plus a Founders' **WhatsApp community** with our team."],
  ['Only **500 Founder places**', 'The first **500** people on the waitlist reserve them. Any not claimed in time go to the first subscribers at launch.'],
  ['Founder benefits that **stay with you**', 'Stay subscribed and keep your **30% off**, **25% more plan Credits** and **priority support**.'],
  ['Get the **Founder** badge', 'A **Founder badge**, **30% off** and **25% more plan Credits**, for our **500 Founders**.'],
  ['Coming at launch: **the Ticket Builder**', "You'll be able to set your stake and target odds and get a ticket built from our model's rated picks, to your rules."],
]);
/** Segments -> the spec's **markdown** form. */
const md = (segs) => segs.map((s) => (s.hl ? `**${s.t}**` : s.t)).join('');

describe('VARIANTS: the founding card copy (spec §16.5)', () => {
  test('ten variants, each the spec heading and line, with the spec highlights', () => {
    assert.equal(F.VARIANTS.length, 10);
    F.VARIANTS.forEach((v, i) => {
      assert.deepEqual(Object.keys(v).sort(), ['heading', 'line'], `variant ${i + 1}`);
      assert.equal(md(v.heading), SPEC_VARIANTS[i][0], `variant ${i + 1} heading`);
      assert.equal(md(v.line), SPEC_VARIANTS[i][1], `variant ${i + 1} line`);
    });
  });

  test('variants 4 and 9 carry the corrected spec copy (plan C amendments)', () => {
    assert.equal(md(F.VARIANTS[3].line), 'Founders get **25% more plan Credits** every month on any paid plan, and **20% extra** Credits on every top-up.');
    assert.equal(md(F.VARIANTS[7].line), 'Stay subscribed and keep your **30% off**, **25% more plan Credits** and **priority support**.');
  });

  test('segments: a non-empty string t, hl only as true, offer exactly when the segment prints a %', () => {
    let offers = 0;
    for (const [i, v] of F.VARIANTS.entries()) {
      for (const s of [...v.heading, ...v.line]) {
        assert.ok(typeof s.t === 'string' && s.t.length > 0, `variant ${i + 1}: ${JSON.stringify(s)}`);
        for (const k of Object.keys(s)) assert.ok(['t', 'hl', 'offer'].includes(k), `variant ${i + 1}: key ${k}`);
        if ('hl' in s) assert.equal(s.hl, true);
        assert.equal(s.offer === true, s.t.includes('%'), `variant ${i + 1}: ${JSON.stringify(s)}`);
        if ('offer' in s) { assert.equal(s.offer, true); offers++; }
      }
      // No two plain segments in a row (they would be one segment).
      for (const segs of [v.heading, v.line]) {
        segs.forEach((s, j) => { if (j > 0) assert.ok(s.hl || segs[j - 1].hl || s.offer || segs[j - 1].offer, `variant ${i + 1} seg ${j}`); });
      }
    }
    assert.equal(offers, 12, 'premise: the twelve % segments of the table (v1 ×3, v2 ×2, v4 ×3, v8 ×2, v9 ×2)');
  });

  test('every percentage is one of the three offer numbers, built from the constants', () => {
    const pcts = F.VARIANTS.flatMap((v) => [...v.heading, ...v.line]).flatMap((s) => s.t.match(/\d+%/g) ?? []);
    assert.deepEqual([...new Set(pcts)].sort(), [`${F.TOPUP_BONUS_PCT}%`, `${F.DISCOUNT_PCT}%`, `${F.PLAN_CREDITS_PCT}%`].sort());
  });

  test('the place counts track the constants (D363: 500, never 1,000)', () => {
    const text = (v) => [...v.heading, ...v.line].map((s) => s.t).join('');
    assert.match(text(F.VARIANTS[0]), /500 Founders/);
    assert.match(text(F.VARIANTS[6]), /^Only 500 Founder placesThe first 500 people on the waitlist reserve them\./);
    assert.ok(F.VARIANTS.every((v) => !/1,?000|launch places/.test(text(v))), 'never 1,000, never a launch pool');
  });

  test('frozen: a page cannot rewrite the copy', () => {
    assert.ok(Object.isFrozen(F.VARIANTS));
    for (const v of F.VARIANTS) {
      assert.ok(Object.isFrozen(v) && Object.isFrozen(v.heading) && Object.isFrozen(v.line));
      for (const s of [...v.heading, ...v.line]) assert.ok(Object.isFrozen(s));
    }
  });

  test('the copy passes the banned-phrase scan and makes no time commitment', async () => {
    const { findBanned } = await import('../site/lib/claims.js');
    const { commitmentSentences } = await import('../site/lib/commitments.js');
    for (const [i, v] of F.VARIANTS.entries()) {
      const t = `<p>${md(v.heading)}</p><p>${md(v.line)}</p>`.replace(/\*\*/g, '');
      assert.deepEqual(findBanned(t), [], `variant ${i + 1}`);
      // Variant 3 (index 2) carries the one approved claim window (Legal addendum 2); no other card may commit to a time.
      assert.deepEqual(commitmentSentences(t), i === 2 ? ['the first 500 people on the waitlist get a founder place, claimed with a paid subscription within 30 days of launch.'] : [], `variant ${i + 1}`);
    }
    // Premise: both scans fire on this kind of copy.
    assert.deepEqual(findBanned('<p>A sure bet for Founders.</p>'), ['sure bet']);
    assert.equal(commitmentSentences('<p>Priority support within 12 hours.</p>').length, 1);
  });
});

describe('variantFor(path): the static variant of a page', () => {
  test('pathHash is FNV-1a 32-bit (stable across builds and runtimes)', () => {
    assert.equal(F.pathHash(''), 0x811c9dc5);
    assert.equal(F.pathHash('a'), 0xe40c292c);
    assert.equal(F.pathHash('foobar'), 0xbf9cf968);
  });

  test('a dated page (day / archive): an index into VARIANTS from its path hash, deterministic', () => {
    for (const p of ['/day/2026-10-07/', '/day/2026-10-08/', '/day/2025-01-01/']) {
      const i = F.variantFor(p);
      assert.ok(Number.isInteger(i) && i >= 0 && i < F.VARIANTS.length, `${p}: ${i}`);
      assert.equal(F.variantFor(p), i);
      assert.equal(i, F.pathHash(p) % F.VARIANTS.length);
    }
    assert.throws(() => F.variantFor(7), TypeError);
  });

  test('the fixed pages have an explicit variant each, all different; the home page shows variant 1', () => {
    const map = F.PAGE_VARIANTS;
    assert.ok(Object.isFrozen(map));
    assert.equal(map['/'], 0, "operator's pick (2026-10-08): the home page leads with variant 1");
    assert.equal(F.VARIANTS[F.variantFor('/')].heading.map((x) => x.t).join(''), 'Be one of our 500 Founders.');
    const values = Object.values(map);
    assert.ok(values.every((i) => Number.isInteger(i) && i >= 0 && i < F.VARIANTS.length), String(values));
    assert.equal(new Set(values).size, values.length, `distinct: ${JSON.stringify(map)}`);
    for (const [p, i] of Object.entries(map)) assert.equal(F.variantFor(p), i, `${p} uses its mapped variant, not its hash`);
    assert.ok(Object.keys(map).some((p) => F.pathHash(p) % F.VARIANTS.length !== map[p]), 'premise: the map overrides the hash somewhere');
    assert.equal(Object.hasOwn(map, 'toString'), false);
    assert.equal(F.variantFor('toString'), F.pathHash('toString') % F.VARIANTS.length, 'only own keys of the map count');
  });

  test('different pages carry different copy: at least 5 distinct variants over the site\'s paths', () => {
    const paths = ['/', '/404.html', '/day/2026-10-07/', '/day/2026-10-08/', '/features/', '/our-record/', '/privacy/', '/refunds/', '/terms/'];
    const seen = new Set(paths.map(F.variantFor));
    assert.ok(seen.size >= 5, `${seen.size} distinct`);
  });
});
