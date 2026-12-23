// Regenerates tests/fixtures/streaks-v2/ (the v2 files of spec §1, one of each case the pages must handle). The files are committed;
// run this only to change them: node tools/make-streaks-fixtures.mjs
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures', 'streaks-v2');
rmSync(OUT, { recursive: true, force: true });
const put = (rel, v) => { mkdirSync(dirname(join(OUT, rel)), { recursive: true }); writeFileSync(join(OUT, rel), typeof v === 'string' || Buffer.isBuffer(v) ? v : `${JSON.stringify(v, null, 2)}\n`); };
const DAY = '2026-12-21';
const WEBP = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64'); // a real 1x1 WebP: the build skips a file that is not one
for (const i of ['team/42.ab12cd34', 'team/49.0badf00d', 'league/39.aaaa1111', 'flag/england.bbbb2222', 'flag/spain.cccc3333', 'league/140.dddd4444']) put(`img/${i}.webp`, WEBP);

const LEAGUES = [
  { league_id: 39, league: 'Premier League', country: 'England', league_logo: 'league/39.aaaa1111', flag: 'flag/england.bbbb2222' },
  { league_id: 140, league: 'La Liga', country: 'Spain', league_logo: 'league/140.dddd4444', flag: 'flag/spain.cccc3333' },
  { league_id: 888, league: 'Northern Premier', country: '', league_logo: null, flag: null }, // no logo, no flag: the app's text badge
];
const TEAMS = ['Arsenal', 'Chelsea', 'Villa', 'Everton', 'Sevilla', 'Girona', 'Rovers', 'Athletic', 'Town', 'United', 'City', 'Wanderers'];
let seq = 0;
/** One row of the spec: hits/n become cells; prob null is an own-stat market; lg picks a league. */
function row({ team, hits = 9, n = 10, run = 4, prob = 71, result = null, move = null, market, lg = 0, state = 'pre', hour = 15, scope, scores = [null, null] }) {
  seq += 1;
  const away = TEAMS[(seq + 3) % TEAMS.length];
  const cells = `${'1'.repeat(hits)}${'0'.repeat(n - hits)}`;
  return {
    f: {
      ...LEAGUES[lg], time: `${String(hour + 1).padStart(2, '0')}:00`, state, end_tag: state === 'final' ? 'FT' : null,
      home: team, away, home_crest: 'team/42.ab12cd34', away_crest: seq % 2 ? 'team/49.0badf00d' : null,
      score_home: scores[0], score_away: scores[1], ko: `${DAY}T${String(hour).padStart(2, '0')}:00:00Z`,
    },
    pick: { team, cells, hits, n, run, prob },
    result, move, ...(market ? { market } : {}), ...(scope ? { scope } : {}),
  };
}
const free = (names, o = {}) => names.map((t, i) => row({ team: t, hour: 15 + i, lg: i % 3, hits: 9, run: 7 - i, ...o, prob: o.prob === undefined ? 80 - i * 3 : o.prob }));
const L = (count, by_hits) => ({ count, by_hits });
const board = (rows, total, { updated = '09:00', geo = null, dropped = null, joined = null, locked = null } = {}) => ({ updated, geo, total, dropped, joined, locked, rows });

const MARKETS = [
  ['team-over-1-5-goals', 'Team scores 2 or more goals', 'goals', 'team'],
  ['over-2-5-goals', 'Over 2.5 Goals', 'goals', 'match'],
  ['both-teams-to-score', 'Both teams to score', 'btts', 'match'],
  ['team-win', 'Team wins', 'result', 'team'],
  ['team-or-draw', 'Team wins or draws', 'result', 'team'],
  ['team-over-0-5-goals', 'Team scores', 'goals', 'team'],
  ['team-scores-1st-half', 'Team scores in the 1st half', 'goals', 'team'],
  ['team-scores-2nd-half', 'Team scores in the 2nd half', 'goals', 'team'],
  ['over-0-5-goals-ht', 'A goal before half-time', 'goals', 'match'],
  ['team-clean-sheet', 'Team keeps a clean sheet', 'other', 'team'],
  ['over-8-5-corners', 'Over 8.5 corners', 'corners', 'match'],
];
// The lock cases of spec §4/§5 are spread over the markets; the free rows are the bottom of each ranking.
const LIVE = {
  'team-over-1-5-goals': { rows: free(['Arsenal', 'Chelsea', 'Villa'], { run: 3 }).map((r, i) => ({ ...r, move: [2, -1, 0][i] })), total: 3, dropped: 2, joined: 1 }, // all free; movement +2 -1 0
  'over-2-5-goals': { rows: free(['Everton', 'Sevilla', 'Girona']).map((r, i) => ({ ...r, move: ['new', null, -2][i] })), total: 10, locked: L(7, [[10, 2], [9, 3], [8, 2]]), dropped: 1, geo: 'As of Monday 21 December 2026, 10 teams came in for Over 2.5 Goals in at least 8 of their last 10 graded matches and play again today or tomorrow.' }, // perfect top, match
  'both-teams-to-score': { rows: free(['Rovers', 'Athletic', 'Town']), total: 8, locked: L(5, [[9, 3], [8, 2]]) }, // non-perfect top, match
  'team-win': { rows: free(['United', 'City', 'Wanderers']), total: 10, locked: L(7, [[10, 2], [9, 3], [8, 2]]) }, // perfect top, team
  'team-or-draw': { rows: free(['Arsenal', 'Chelsea', 'Villa']), total: 8, locked: L(5, [[9, 3], [8, 2]]) }, // non-perfect top, team
  'team-over-0-5-goals': { rows: free(['Everton', 'Sevilla', 'Girona']), total: 5, locked: L(2, [[10, 1], [9, 1]]) }, // singular first part, team
  'team-scores-1st-half': { rows: [], total: 0 }, // the empty curated market
  'team-scores-2nd-half': { rows: free(['Rovers', 'Athletic']), total: 3, locked: L(1, [[9, 1]]) }, // singular, non-perfect top, team
  'over-0-5-goals-ht': { rows: free(['Town', 'United', 'City']), total: 4, locked: L(1, [[10, 1]]) }, // singular, match
  'team-clean-sheet': { rows: free(['Wanderers', 'Arsenal'], { prob: null }), total: 3, locked: L(1, [[10, 1]]), own: true }, // an own-stat market: no chance
  'over-8-5-corners': { rows: [], total: 1, locked: L(1, [[10, 1]]) }, // one team: no free row, only the lock
};
const club = board(
  ['Arsenal', 'Chelsea', 'Villa'].map((t, i) => row({ team: t, hits: 10, run: 12 - i, prob: 90 - i, hour: 15 + i, market: MARKETS[i + 1][1], lg: i % 3, scope: MARKETS[i + 1][3] })), 6,
  { geo: 'As of Monday 21 December 2026, 6 teams came in for the same market in every one of their last 10 graded matches and play again today or tomorrow.', dropped: 1, joined: 2, locked: L(3, [[10, 3]]) },
);

put('board.json', {
  v: 2, generated_at: `${DAY}T09:05:00Z`, day: DAY, updated: '09:00',
  geo: 'As of Monday 21 December 2026, 24 teams across 11 markets came in for the same market in at least 8 of their last 10 graded matches and play again today or tomorrow.',
  markets: MARKETS.map(([slug, name, family, scope]) => {
    const m = LIVE[slug];
    return { slug, name, family, scope, teams: m.total, best: m.total ? 7 : 0, min: 8, n: 10, top: m.rows.slice(0, 3).map((r) => [r.pick.team, r.pick.team.slice(0, 3).toUpperCase()]) };
  }),
  retired: ['over-1-5-goals', 'ht-opponent', 'team-over-2-5-goals', 'over-3-5-goals'],
  club,
  history: [{ slug: 'over-2-5-goals', date: '2026-11-20' }, { slug: 'team-win', date: '2026-11-18' }],
});

const DAYS = { 'over-2-5-goals': ['2026-12-20', '2026-12-19'], 'team-win': ['2026-12-20'] };
for (const [slug, name, family, scope] of MARKETS) {
  const m = LIVE[slug];
  const series = Object.fromEntries(['last-10', 'last-5', 'last-10-home', 'last-10-away', 'last-5-home', 'last-5-away'].map((s) => [s, null]));
  series['last-10'] = board(m.rows, m.total, { dropped: m.dropped ?? null, joined: m.joined ?? null, geo: m.geo ?? null, locked: m.locked ?? null });
  if (slug === 'over-2-5-goals') {
    series['last-5'] = board([row({ team: 'Town', hits: 4, n: 5, run: 2, prob: 66, lg: 1 })], 2, { locked: L(1, [[4, 1]]) }); // a five-match window, singular, non-perfect top
    series['last-10-home'] = board([], 0); // a split with nobody on a run
  }
  if (slug === 'team-win') series['last-5-away'] = board([row({ team: 'City', hits: 5, n: 5, run: 5, prob: 75 }), row({ team: 'United', hits: 5, n: 5, run: 5, prob: 74, hour: 16, lg: 2 })], 2);
  put(`m/${slug}.json`, { v: 2, slug, name, family, scope, own: m.own === true, day: DAY, states: { [DAY]: 'hollow', ...Object.fromEntries((DAYS[slug] ?? []).map((d) => [d, 'dot'])) }, series });
}

// Finished days: every row, each with its result.
const past = (slug, date, names, results, o = {}) => {
  const [, name, family, scope] = MARKETS.find((x) => x[0] === slug);
  const rows = names.map((t, i) => row({ team: t, hour: 15 + i, lg: i % 3, hits: 9, run: 6 - i, prob: 70 - i, result: results[i], state: 'final', scores: [2, 1] }));
  put(`d/${date}/${slug}.json`, { v: 2, slug, name, family, scope, own: false, day: date, updated: '09:00', geo: `On ${date === '2026-12-20' ? 'Sunday 20 December 2026' : 'Saturday 19 December 2026'}, ${rows.length} teams came in for ${name} in at least 9 of their last 10 graded matches.`, total: rows.length, came_in: rows.filter((r) => r.result === 'won').length, dropped: null, joined: null, ...o, rows });
};
past('over-2-5-goals', '2026-12-20', ['Everton', 'Sevilla', 'Girona', 'Rovers'], ['won', 'lost', 'void', 'won']);
past('over-2-5-goals', '2026-12-19', ['Athletic', 'Town'], ['won', 'won'], { dropped: 2, joined: 1 });
past('team-win', '2026-12-20', ['United', 'City'], ['lost', 'lost']);

// The ciphertext source: the teams ranked above the free ones (what functions/api/gate.js returns), in board order.
const NAMES = ['Northgate Rovers', 'Westbury Town', 'Harbour City', 'Eastfield', 'Southmoor', 'Lakeside', 'Marshall FC'];
const hidden = (n, market) => NAMES.slice(0, n).map((t, i) => row({ team: t, hits: 10, run: 20 - i, prob: 95 - i, hour: 17 + (i % 3), lg: i % 3, ...(market ? { market } : {}) }));
put('gated.plain.json', {
  markets: { 'over-2-5-goals': hidden(7), 'team-win': hidden(7), 'both-teams-to-score': hidden(5), '10-10-club': hidden(3, 'Over 2.5 Goals') },
  series: { 'over-2-5-goals/last-5': hidden(1) },
});
