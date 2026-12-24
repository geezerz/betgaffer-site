// Methodology page (D771 a, operator 2026-12-24): how a pick is made, frozen and graded, with the
// calibration chart built from the graded picks the site already publishes. BUILD ONLY.
//
// The copy states the method and nothing else: no money returns, no comparison with bookmaker prices
// (D771), no "past results" or no-promise line (D565: that stays in the Terms), and no percent sign:
// every chance is written "N in 100", because a percentage on a page needs a licensed figure block
// (tests/html-scan.js) and this page's figures are counts with a period instead.
//
// Interface: render(cfg, { calibration }) where calibration is graded.js calibration() of the same rows
// the CSV carries.

import { escHtml, escAttr } from '../lib/esc.js';
import { fmtInt } from '../lib/num.js';
import { CSV_PATH } from '../lib/graded.js';
import { identityCard, lastUpdated, operatorOf, fmtDateLong, POSITIONING } from './common.js';

// The date the method copy was last changed; the byline prints it.
export const CHECKED = '2026-12-24';

export const PATH = '/methodology/';
export const H1 = 'How BetGaffer makes and grades a pick';

export const META = Object.freeze({
  path: PATH,
  title: H1,
  fullTitle: H1,
  description: 'How BetGaffer turns a probability into a recommended pick, when the pick freezes, how it is graded, '
    + 'and how to check every graded pick yourself.',
});

const ANSWER = [
  'BetGaffer gives every fixture it covers a probability, recommends at most one market per fixture, freezes that pick once it is listed and grades it in public after full time.',
  'Every graded pick, the ones that came in and the ones that did not, is in a file anyone can download and check.',
];

const FAQ = [
  ['Is BetGaffer a bookmaker?', 'No. BetGaffer takes no bets, holds no stakes and pays no winnings. It publishes probabilities and grades its own picks.'],
  ['How accurate is it?', 'A figure only means something with its count and its period, so we always print both. Our Record shows them for the last 30 days, the last seven days and each month.'],
  ['Can a pick change after it is published?', 'No. A published pick is never changed, and the day\'s receipt code proves it. If a fixture\'s identity changes after publication, the row stays on the page, marked withdrawn, and is left out of every figure.'],
];

const X0 = 60; const X1 = 620; const Y0 = 360; const Y1 = 20; const LO = 70; const HI = 100;
const fx = (v) => X0 + ((v - LO) / (HI - LO)) * (X1 - X0);
const fy = (v) => Y0 - ((v - LO) / (HI - LO)) * (Y0 - Y1);
const one = (v) => (Math.round(v * 10) / 10).toFixed(1);
const bandName = (b) => `${b.lo} to ${Math.min(b.hi, 100)}`;

function chart(bands) {
  const ticks = [70, 75, 80, 85, 90, 95, 100];
  const grid = ticks.map((t) => `<line class="mt-grid" x1="${X0}" x2="${X1}" y1="${fy(t)}" y2="${fy(t)}"/><line class="mt-grid" x1="${fx(t)}" x2="${fx(t)}" y1="${Y1}" y2="${Y0}"/>`
    + `<text class="mt-tick" x="${X0 - 8}" y="${fy(t) + 4}" text-anchor="end">${t}</text><text class="mt-tick" x="${fx(t)}" y="${Y0 + 18}" text-anchor="middle">${t}</text>`).join('');
  const dots = bands.filter((b) => b.stated >= LO && b.came >= LO).map((b) => `<circle class="mt-dot${b.thin ? ' mt-dot--thin' : ''}" cx="${one(fx(b.stated))}" cy="${one(fy(b.came))}" r="${b.thin ? 6 : 7}"><title>${escHtml(`Stated ${bandName(b)}: ${fmtInt(b.won)} of ${fmtInt(b.n)} came in`)}</title></circle>`).join('');
  return `<svg class="mt-svg" viewBox="0 0 640 410" role="img" aria-labelledby="mt-chart-t mt-chart-d">
<title id="mt-chart-t">Stated chance against how often the picks came in</title>
<desc id="mt-chart-d">One dot per band of stated chance. A dot on the dashed line means the picks in that band came in exactly as often as stated. The table below holds the same figures.</desc>
${grid}<line class="mt-diag" x1="${fx(LO)}" y1="${fy(LO)}" x2="${fx(HI)}" y2="${fy(HI)}"/>${dots}
<text class="mt-axis" x="${(X0 + X1) / 2}" y="404" text-anchor="middle">Stated chance (out of 100)</text>
<text class="mt-axis" transform="translate(14 ${(Y0 + Y1) / 2}) rotate(-90)" text-anchor="middle">Came in (per 100 picks)</text>
</svg>`;
}

function table(bands) {
  const rows = bands.map((b) => `<tr><th scope="row">${escHtml(bandName(b))}</th><td class="mono">${fmtInt(b.n)}</td><td class="mono">${fmtInt(b.won)}</td>`
    + `<td class="mono">${one(b.stated)}</td><td class="mono">${one(b.came)}</td><td>${b.thin ? 'Too few to read' : ''}</td></tr>`).join('\n');
  return `<table class="mt-table">
<caption class="vh">Stated chance against how often the picks came in, by band</caption>
<thead><tr><th scope="col">Stated chance band</th><th scope="col">Picks counted</th><th scope="col">Came in</th><th scope="col">Average stated</th><th scope="col">Came in per 100</th><th scope="col">Note</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>`;
}

function calibrationSection(cal) {
  if (cal.n === 0) {
    return `<section class="ct-fsec" id="calibration" aria-labelledby="calibration-h">
<h2 class="t-d2" id="calibration-h">Stated chance against how often it happened</h2>
<p>No picks are graded yet, so there is nothing to chart. The chart appears here with the first graded picks.</p>
</section>`;
  }
  const period = `<time datetime="${escAttr(cal.first)}">${escHtml(fmtDateLong(cal.first))}</time> to <time datetime="${escAttr(cal.last)}">${escHtml(fmtDateLong(cal.last))}</time>`;
  return `<section class="ct-fsec" id="calibration" aria-labelledby="calibration-h">
<h2 class="t-d2" id="calibration-h">Stated chance against how often it happened</h2>
<p>Each pick states a chance. Group the graded picks by that chance and count how many came in. If the stated chance is honest, the two agree: picks stated at 80 in 100 should come in about 80 times in 100.</p>
<p class="mt-n">Based on ${fmtInt(cal.n)} graded picks from ${period}, counted the way Our Record counts them: won and lost only.</p>
<figure class="mt-chart">
${chart(cal.bands)}
<figcaption class="t-s">Each dot is one band of stated chances. The dashed line is where a dot sits when the stated chance matches how often it happened. Above the line, the picks came in more often than stated; below it, less often. A hollow dot is a band with fewer than 30 picks, too few to read. The axes run from 70 to 100, so a band outside that view appears only in the table.</figcaption>
</figure>
${table(cal.bands)}
</section>`;
}

export function render(cfg, { calibration: cal }) {
  const op = operatorOf(cfg);
  const faq = FAQ.map(([q, a], i) => `<div class="mt-qa"><h3 class="t-h" id="faq-${i + 1}">${escHtml(q)}</h3><p>${escHtml(a)}</p></div>`).join('\n');
  return `<article class="ct-doc ct-method">
<header class="ct-hero">
<p class="t-lbl">Method</p>
<h1 class="t-d1">${escHtml(H1)}</h1>
${lastUpdated(CHECKED, 'Method last changed')}
${ANSWER.map((t) => `<p class="ct-lead">${escHtml(t)}</p>`).join('\n')}
<p class="ct-pos">${escHtml(POSITIONING)}</p>
<p class="t-s">Written by the BetGaffer team.</p>
</header>
<section class="ct-fsec" id="probability" aria-labelledby="probability-h">
<h2 class="t-d2" id="probability-h">What a probability means</h2>
<p>A probability says how often something of this kind should happen across many comparable matches. 80 in 100 means that out of 100 such matches we expect about 80 to come in and about 20 not to. It is a statement about the group, not about one match: any single pick can go either way.</p>
</section>
<section class="ct-fsec" id="chosen" aria-labelledby="chosen-h">
<h2 class="t-d2" id="chosen-h">How a pick is chosen</h2>
<p>For each fixture in the competitions we cover, the model gives a probability for each market it prices. At most one market per fixture is recommended: the one the selection rule picks from the markets that clear a minimum stated chance. A fixture where no market clears the bar has no pick, and the page says so.</p>
<p>The selection rule and its thresholds are published in <a href="/index.json">index.json</a>, under <span class="mono">record.selection</span>.</p>
</section>
<section class="ct-fsec" id="frozen" aria-labelledby="frozen-h">
<h2 class="t-d2" id="frozen-h">When a pick is frozen</h2>
<p>A pick freezes when it is listed on the day's card. A frozen pick is final: it is not changed or swapped, whatever happens in the match.</p>
<p>Every pick records the time it was listed. A pick listed after kick-off is marked as such and still counts with its real grade.</p>
<p>Every day's card carries a receipt code, a SHA-256 fingerprint over each row, its pick and its listing time. Change one pick and the code no longer fits. The card for each day is at <span class="mono">/days/&lt;date&gt;.json</span> and holds its own code.</p>
</section>
<section class="ct-fsec" id="grading" aria-labelledby="grading-h">
<h2 class="t-d2" id="grading-h">How a pick is graded</h2>
<p>After full time, each frozen pick is graded from the final score by the rule of its own market. Four grades settle a pick and one leaves it open:</p>
<ul class="mt-grades" role="list">
<li><strong>Won</strong> and <strong>lost</strong>: counted in every figure.</li>
<li><strong>Push</strong>: the result landed exactly on the line. Shown, not counted.</li>
<li><strong>Void</strong>: the match was postponed, cancelled, abandoned or suspended, its date was never confirmed, or the result was awarded without the match being played (a walkover). Shown, not counted.</li>
<li><strong>Pending</strong>: the match has not finished. Not counted until it is graded.</li>
</ul>
<p>A <strong>withdrawn</strong> row is one whose fixture changed identity after publication. It stays on the page, marked, and is left out of every figure.</p>
</section>
${calibrationSection(cal)}
<section class="ct-fsec" id="check" aria-labelledby="check-h">
<h2 class="t-d2" id="check-h">Check it yourself</h2>
<p><a href="${escAttr(CSV_PATH)}" download>Download every graded pick as a CSV file</a>. One row per pick, with a header row: the day, kick-off, competition, teams, market, the pick, its stated chance, when it was listed, its grade and the day's receipt code. It is built from the same day files the site publishes.</p>
<p>Read the figures with their count and period on <a href="/our-record/">Our Record</a>.</p>
</section>
<section class="ct-fsec" id="faq" aria-labelledby="faq-h">
<h2 class="t-d2" id="faq-h">Questions</h2>
${faq}
</section>
${identityCard(op)}
</article>`;
}
