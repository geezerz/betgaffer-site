// D770 (the graded-picks CSV) and D771 (the methodology page's calibration chart): both read one dataset,
// graded.js, from the same verified day files the site publishes.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { build } from '../site/build.mjs';
import { calibration, gradedCsv, gradedRows, MIN_BAND_N } from '../site/lib/graded.js';
import { claimViolations, find, findAll, parse, textOf } from './html-scan.js';
import { testConfig, workspace, copyArtifact, addArchive, readJson, htmlFiles } from './site-fixtures.js';

const row = (fx, pct, grade, over = {}) => ({
  fx, ko: '2026-10-07T18:00:00Z', comp: 'League', home: 'A', away: 'B', home_id: 1, away_id: 2, status: 'FT', withdrawn: false,
  frozen_at: '2026-10-07T10:00:00Z', pre_ko: true, grade, pick: { market: 'm', label: 'Over 1.5 Goals', pct, price: 1.2, price_est: false, why: null }, ...over,
});
const day = (fixtures, over = {}) => ({ picks_hash: 'sha256:abc', accuracy_rule: 2, fixtures, ...over });

describe('gradedRows: settled, counted picks only', () => {
  const days = new Map([
    ['2026-10-08', day([row(2, 80, 'lost'), row(1, 81, 'won')])],
    ['2026-10-07', day([row(3, 82, 'push'), row(4, 83, 'void'), row(5, 84, 'pending'), row(6, 85, 'withdrawn', { withdrawn: true }), row(7, 86, null, { pick: null }), row(8, 87, 'won', { pre_ko: false })], { accuracy_rule: 1 })],
    ['2026-10-01', { compacted: true, picks_hash: 'sha256:abc', accuracy_rule: 2 }],
  ]);
  test('days ascending, then kickoff and fixture; push and void kept; pending, withdrawn, no pick, a compacted day and a rule-1 after-kickoff pick dropped', () => {
    assert.deepEqual(gradedRows(days).map((r) => `${r.day}#${r.fx}:${r.grade}`), ['2026-10-07#3:push', '2026-10-07#4:void', '2026-10-08#1:won', '2026-10-08#2:lost']);
  });
});

describe('gradedCsv', () => {
  test('a header row, one row per pick, quoting, and a leading = + - @ defused', () => {
    const rows = gradedRows(new Map([['2026-10-07', day([row(1, 80, 'won', { home: 'Real, Madrid', away: '=SUM(1)', comp: 'Say "hi"' })])]]));
    const [head, line, tail] = gradedCsv(rows).split('\n');
    assert.equal(head, 'day,kickoff_utc,competition,home,away,market,pick,stated_chance_pct,listed_at_utc,listed_before_kickoff,grade,day_receipt');
    assert.equal(line, '2026-10-07,2026-10-07T18:00:00Z,"Say ""hi""","Real, Madrid",\'=SUM(1),m,Over 1.5 Goals,80,2026-10-07T10:00:00Z,true,won,sha256:abc');
    assert.equal(tail, '');
    assert.doesNotMatch(gradedCsv(rows), /1\.2/, 'no bookmaker price column');
  });
});

describe('calibration', () => {
  test('bands of five points; only won and lost count; thin bands flagged; period and n', () => {
    const fx = [
      ...Array.from({ length: MIN_BAND_N }, (_, i) => row(i, 82, i < 24 ? 'won' : 'lost')),
      row(100, 91, 'won'), row(101, 92, 'push'), row(102, 95, 'void'),
    ];
    const c = calibration(gradedRows(new Map([['2026-10-07', day(fx)], ['2026-10-09', day([row(200, 99, 'lost')])]])));
    assert.equal(c.n, MIN_BAND_N + 2);
    assert.deepEqual([c.first, c.last], ['2026-10-07', '2026-10-09']);
    assert.deepEqual(c.bands.map((b) => [b.lo, b.hi, b.n, b.won, b.thin]), [[80, 84, MIN_BAND_N, 24, false], [90, 94, 1, 1, true], [95, 99, 1, 0, true]]);
    assert.equal(c.bands[0].came, 80);
    assert.equal(c.bands[0].stated, 82);
  });
});

describe('the built site', () => {
  let ws;
  before(async () => {
    ws = await workspace();
    await copyArtifact(ws.root);
    await addArchive(ws.root); // a full day with graded picks
    await build({ root: ws.root, out: ws.out, config: testConfig(), now: Date.parse('2026-10-07T22:30:00Z'), warn: () => {} });
  });
  after(() => ws.cleanup());
  const read = (rel) => readFile(join(ws.out, rel), 'utf8');

  test('the CSV has a header and exactly the settled counted picks of the day files', async () => {
    const lines = (await read('our-record/graded-picks.csv')).trimEnd().split('\n');
    let want = 0;
    for (const name of (await readdir(join(ws.root, 'days'))).filter((n) => !n.endsWith('.min.json'))) {
      const d = await readJson(join(ws.root, 'days', name));
      for (const f of d.fixtures) {
        if (d.accuracy_rule !== 2 && f.pre_ko === false) continue;
        if (f.pick && !f.withdrawn && ['won', 'lost', 'push', 'void'].includes(f.grade)) want++;
      }
    }
    assert.ok(want > 0, 'premise: the fixture has settled picks');
    assert.equal(lines.length, want + 1);
  });

  test('the method page: ids on every heading, the CSV and Our Record linked, no percent sign, claim-clean', async () => {
    const html = await read('methodology/index.html');
    const doc = parse(html);
    const main = find(doc, (n) => n.tag === 'main');
    const heads = findAll(main, (n) => n.tag === 'h1' || n.tag === 'h2' || n.tag === 'h3');
    assert.ok(heads.length >= 9, 'premise: the page has its sections and its FAQ');
    for (const h of heads.filter((n) => n.tag !== 'h1')) assert.ok(h.attrs.id, `${textOf(h)} has an id`);
    assert.equal(textOf(find(main, (n) => n.tag === 'h1')), 'How BetGaffer makes and grades a pick');
    assert.ok(find(main, (n) => n.tag === 'a' && n.attrs.href === '/our-record/graded-picks.csv'));
    assert.doesNotMatch(textOf(main), /%/);
    assert.ok(find(main, (n) => n.tag === 'svg' && n.attrs.role === 'img'), 'the chart is there');
    assert.deepEqual(claimViolations(html), []);
    const rec = await read('our-record/index.html');
    assert.ok(rec.includes('href="/methodology/"') && rec.includes('href="/our-record/graded-picks.csv"'), 'Our Record links both');
  });

  test('one name: no "Bet Gaffer" in any built page; the Organization block is on every page', async () => {
    const files = await htmlFiles(ws.out);
    assert.ok(files.length > 10);
    for (const { rel, html } of files) {
      assert.doesNotMatch(html, /Bet Gaffer/i, rel);
      assert.match(html, /"@type":"Organization","@id":"https:\/\/betgaffer\.com\/#org","name":"BetGaffer"/, `${rel}: Organization JSON-LD`);
    }
  });
});
