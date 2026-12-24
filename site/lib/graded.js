// BUILD ONLY. The graded picks as plain rows, from the same verified day files the site already publishes
// under /days/ (loadSite checks every picks_hash first). Feeds the downloadable CSV and the methodology
// page's calibration chart, so both are one reading of one dataset.
//
// A row is a pick with a settled grade (won, lost, push, void). Withdrawn rows and pending rows are not
// in it. Under accuracy rule 1 (older day files) a pick listed after kick-off was not counted, so it is
// left out here too, exactly as the day's own accuracy figures leave it out.

export const CSV_PATH = '/our-record/graded-picks.csv';
export const SETTLED = new Set(['won', 'lost', 'push', 'void']);

/** Band width, in whole points of stated chance, for the calibration chart. */
const BAND = 5;
/** A band with fewer counted picks than this is drawn hollow and labelled "too few to read". */
export const MIN_BAND_N = 30;

/** @param {Map<string, object>} days validated days (full ones carry fixtures) */
export function gradedRows(days) {
  const rows = [];
  for (const [day, d] of [...days].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (d.compacted === true) continue;
    for (const f of d.fixtures) {
      if (f.pick === null || f.withdrawn || !SETTLED.has(f.grade) || f.pick.pct === null) continue;
      if (d.accuracy_rule !== 2 && f.pre_ko === false) continue;
      rows.push({ day, receipt: d.picks_hash, ...f });
    }
  }
  return rows.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.ko < b.ko ? -1 : a.ko > b.ko ? 1 : a.fx - b.fx));
}

const COLUMNS = ['day', 'kickoff_utc', 'competition', 'home', 'away', 'market', 'pick', 'stated_chance_pct', 'listed_at_utc', 'listed_before_kickoff', 'grade', 'day_receipt'];

/** One CSV field: quoted when it holds a comma, quote or line break; a leading = + - @ is defused so a spreadsheet never reads it as a formula. */
function cell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function gradedCsv(rows) {
  const lines = rows.map((r) => [r.day, r.ko, r.comp, r.home, r.away, r.pick.market, r.pick.label, r.pick.pct, r.frozen_at, r.pre_ko, r.grade, r.receipt].map(cell).join(','));
  return `${COLUMNS.join(',')}\n${lines.map((l) => `${l}\n`).join('')}`;
}

/**
 * Stated chance against how often it came in, in bands of BAND points. Only won and lost count, the
 * record's own rule (pushes and voids are not in any percentage).
 * @returns {{bands: {lo: number, hi: number, n: number, won: number, stated: number, came: number, thin: boolean}[], n: number, first: string|null, last: string|null}}
 */
export function calibration(rows) {
  const by = new Map();
  let first = null;
  let last = null;
  let n = 0;
  for (const r of rows) {
    if (r.grade !== 'won' && r.grade !== 'lost') continue;
    const lo = Math.floor(r.pick.pct / BAND) * BAND;
    const b = by.get(lo) ?? { lo, hi: lo + BAND - 1, n: 0, won: 0, sum: 0 };
    b.n += 1;
    b.sum += r.pick.pct;
    if (r.grade === 'won') b.won += 1;
    by.set(lo, b);
    n += 1;
    first = first === null || r.day < first ? r.day : first;
    last = last === null || r.day > last ? r.day : last;
  }
  const bands = [...by.values()].sort((a, b) => a.lo - b.lo)
    .map(({ lo, hi, n: bn, won, sum }) => ({ lo, hi, n: bn, won, stated: sum / bn, came: (100 * won) / bn, thin: bn < MIN_BAND_N }));
  return { bands, n, first, last };
}
