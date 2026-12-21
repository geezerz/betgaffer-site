// One streak card (the app's streak card view, minus the fixture link, the action buttons and the
// "All predictions" link). ISOMORPHIC: the build renders every card with cardHtml(), and /assets/js/streaks.js renders the
// rows the gate returns with the same function, so a card is the same markup however it got there.
import { escAttr, escHtml } from './esc.js';
import { isIsoZ } from './time.js';

export const SLUG_RE = /^[a-z0-9-]{1,40}$/;
/** D679, the app's words: a team-own record carries no chance. */
export const NO_CHANCE = 'We don’t give a chance for this one: this is the team’s record, not a prediction';
const IMG_RE = /^(?:team|league|flag)\/[a-z0-9-]{1,60}\.[0-9a-f]{8}$/;
const CELLS_RE = /^[01]{1,30}$/;
const TIME_RE = /^[0-2]\d:[0-5]\d$/;
const F_KEYS = ['league_id', 'league', 'country', 'league_logo', 'flag', 'time', 'state', 'end_tag', 'home', 'away', 'home_crest', 'away_crest', 'score_home', 'score_away', 'ko'];
const PICK_KEYS = ['team', 'cells', 'hits', 'n', 'run', 'prob'];
const ROW_KEYS = ['f', 'pick', 'result', 'move', 'market', 'scope'];
const GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const FLAME = '<svg class="ic ic--xs" aria-hidden="true"><use href="#i-flame"/></svg>';
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 80;

/** Throws `Error("<at>.<field> <why>")` unless r is a v2 row; returns r. An unknown key is an error: the feed's whitelist is the contract. */
export function checkRow(r, at) {
  const bad = (k, why) => { throw new Error(`${at}.${k} ${why}`); };
  if (!isObj(r)) throw new Error(`${at} must be an object`);
  for (const k of Object.keys(r)) if (!ROW_KEYS.includes(k)) bad(k, 'is not a field of a row');
  const { f, pick: p } = r;
  if (!isObj(f)) bad('f', 'must be an object');
  if (!isObj(p)) bad('pick', 'must be an object');
  for (const k of Object.keys(f)) if (!F_KEYS.includes(k)) bad(`f.${k}`, 'is not a field of a fixture');
  for (const k of Object.keys(p)) if (!PICK_KEYS.includes(k)) bad(`pick.${k}`, 'is not a field of a pick');
  if (!isInt(f.league_id, 1, 1e9)) bad('f.league_id', 'must be a positive integer');
  for (const k of ['league', 'home', 'away']) if (!text(f[k])) bad(`f.${k}`, 'must be a non-empty string of at most 80 characters');
  if (typeof f.country !== 'string' || f.country.length > 80) bad('f.country', 'must be a string of at most 80 characters');
  for (const k of ['league_logo', 'flag', 'home_crest', 'away_crest']) if (f[k] !== null && !(typeof f[k] === 'string' && IMG_RE.test(f[k]))) bad(`f.${k}`, 'must be "<kind>/<id>.<8 hex>" or null');
  if (typeof f.time !== 'string' || !TIME_RE.test(f.time)) bad('f.time', 'must be HH:MM');
  if (!['pre', 'live', 'final'].includes(f.state)) bad('f.state', 'must be pre, live or final');
  if (f.end_tag !== null && !['FT', 'AET', 'AP'].includes(f.end_tag)) bad('f.end_tag', 'must be FT, AET, AP or null');
  for (const k of ['score_home', 'score_away']) if (f[k] !== null && !isInt(f[k], 0, 99)) bad(`f.${k}`, 'must be 0-99 or null');
  if (!isIsoZ(f.ko)) bad('f.ko', 'must be a YYYY-MM-DDTHH:MM:SSZ instant');
  if (!text(p.team)) bad('pick.team', 'must be a non-empty string of at most 80 characters');
  if (typeof p.cells !== 'string' || !CELLS_RE.test(p.cells)) bad('pick.cells', 'must be 1-30 of 0 or 1');
  if (p.n !== p.cells.length) bad('pick.n', 'must equal the length of cells');
  if (p.hits !== [...p.cells].filter((c) => c === '1').length) bad('pick.hits', 'must equal the 1 count of cells');
  if (!isInt(p.run, 0, 999)) bad('pick.run', 'must be an integer 0-999');
  if (p.prob !== null && !isInt(p.prob, 1, 99)) bad('pick.prob', 'must be an integer 1-99, or null for a team-own record (D679)');
  if (![null, 'won', 'lost', 'void'].includes(r.result)) bad('result', 'must be won, lost, void or null');
  if (r.move !== null && r.move !== 'new' && !isInt(r.move, -99, 99)) bad('move', 'must be an integer, "new" or null');
  if (r.market !== undefined && !text(r.market)) bad('market', 'must be a non-empty string of at most 80 characters');
  if (r.scope !== undefined && !['team', 'match'].includes(r.scope)) bad('scope', 'must be team or match');
  return r;
}

const img = (u, alt, px, cls = '') => (u === null ? '' : `<img${cls ? ` class="${cls}"` : ''} src="/assets/streaks/${escAttr(u)}.webp" alt="${escAttr(alt)}" width="${px}" height="${px}" loading="lazy" decoding="async">`);
const crest = (u, name) => img(u, `${name} crest`, 20) || `<img alt="${escAttr(name)} crest" width="20" height="20" loading="lazy" decoding="async" src="${GIF}">`;
const badge = (name) => [...name.split(/[^\p{L}]+/u).filter(Boolean).map((w) => w[0]).join('').toUpperCase()].slice(0, 3).join('');
const CHIP = { won: 'Won', lost: 'Lost', void: 'Void' };

/** The movement chip (D-c): nothing when the app sent no movement. */
export function moveChip(move) {
  if (move === null) return '';
  const [kind, label, aria] = move === 'new' ? ['new', 'New', 'New on this board today']
    : move === 0 ? ['same', '=', 'Same place as yesterday']
      : move > 0 ? ['up', `▲ ${move}`, `Up ${move} ${move === 1 ? 'place' : 'places'} since yesterday`]
        : ['down', `▼ ${-move}`, `Down ${-move} ${move === -1 ? 'place' : 'places'} since yesterday`];
  return `<span class="sk-move" data-move="${kind}" aria-label="${escAttr(aria)}">${escHtml(label)}</span>`;
}

/**
 * @param {object} r  a checked row
 * @param {{market: string, venue: string, showMarket?: boolean, live?: boolean}} ctx  the board's market name, 'at home' | 'away' | '',
 *   whether the phone card names the market (the club), and whether the card leaves the page at kick-off (a live board)
 */
export function cardHtml(r, { market, venue, showMarket = false, live = false }) {
  const { f, pick: p } = r;
  const name = showMarket && r.market ? r.market : market;
  const pct = p.prob;
  const chip = r.result === null ? '' : `<strong class="bg-chip bg-chip--${r.result}">${CHIP[r.result]}</strong>`;
  const rec = `${p.hits}/${p.n}${venue === '' ? '' : ` ${venue}`}${p.run > 0 ? ` · ${p.run} in a row` : ''}`;
  const dots = `<span class="sk-dots" role="img" aria-label="Last ${p.n} graded: ${p.hits} of ${p.n}">${[...p.cells].map((c) => (c === '1' ? '<i></i>' : '<i class="l"></i>')).join('')}</span>`;
  const mark = (on) => (on ? '<svg class="ic ic--s sk-ph__flame" aria-hidden="true"><use href="#i-flame"/></svg><span class="visually-hidden"> (on the run)</span>' : '');
  const score = (v) => (v === null ? '—' : String(v));
  const flag = (px, cls) => (f.flag === null ? '' : img(f.flag, `${f.country} flag`, px, cls));
  const nc = escHtml(NO_CHANCE);
  const move = moveChip(r.move);
  const sub = [venue, showMarket ? name : ''].filter(Boolean).join(' · ');
  return `<li class="bg-fx" data-league="${f.league_id}"${live ? ` data-ko="${escAttr(f.ko)}"` : ''}>
  <span class="bg-comp">${f.league_logo !== null ? `<span class="bg-comp__badge bg-comp__badge--logo">${img(f.league_logo, `${f.league} logo`, 20)}</span>` : `<span class="bg-comp__badge">${escHtml(badge(f.league))}</span>`}<span class="bg-comp__text">
    <span class="bg-comp__name">${escHtml(f.league)}</span>${f.country !== '' ? `<span class="bg-comp__country">${flag(15, 'bg-comp__flag')}${escHtml(f.country)}</span>` : ''}</span></span>
  <span class="bg-fx__time" data-st="${f.state}"><b>${f.time}</b><em${f.state === 'final' ? `>${f.end_tag ?? 'FT'}` : ' hidden>'}</em></span>
  <span class="bg-fx__teams">
    <span class="bg-fx__team">${crest(f.home_crest, f.home)}<b>${escHtml(f.home)}</b></span><span class="bg-fx__score">${score(f.score_home)}</span>
    <span class="bg-fx__team">${crest(f.away_crest, f.away)}<b>${escHtml(f.away)}</b></span><span class="bg-fx__score">${score(f.score_away)}</span>
  </span>
  <span class="bg-fx__pick">
    <span class="bg-fx__pickhead">
      <span class="bg-fx__eyerow"><span class="bg-eyebrow sk-eye">${FLAME}${escHtml(p.team)} on a run</span>${move}</span>
      <span class="bg-fx__selrow"><span class="bg-selection"><span class="bg-selection__name">${escHtml(name)}</span></span>${pct === null ? '' : `<span class="bg-prob" data-grade="ok" data-figure="streak-prob">${pct}%</span>`}</span>
    </span>
    <span class="bg-fx__markets sk-rec">${dots}${escHtml(rec)}</span>
    <span class="bg-fx__barrow">${pct === null ? `<span class="sk-nochance">${nc}</span>` : `<span class="bg-line" data-grade="ok" data-p="${pct}"><span class="bg-line__margin"></span></span>`}${chip}</span>
  </span>
  <span class="bg-fx__ph sk-ph">
    <span class="bg-ph__meta"><span class="bg-ph__lg">${flag(13, 'bg-ph__ic bg-ph__ic--flag')}${escHtml(f.country !== '' ? f.country : 'World')} · ${img(f.league_logo, `${f.league} logo`, 12, 'bg-ph__ic')}${escHtml(f.league)}</span><span class="bg-ph__when"><b>${f.time}</b></span></span>
    <span class="sk-ph__teams">
      <span class="sk-ph__t">${crest(f.home_crest, f.home)}<b>${escHtml(f.home)}</b>${mark(p.team === f.home)}${f.score_home === null ? '' : `<em>${f.score_home}</em>`}</span>
      <span class="sk-ph__t">${crest(f.away_crest, f.away)}<b>${escHtml(f.away)}</b>${mark(p.team === f.away && p.team !== f.home)}${f.score_away === null ? '' : `<em>${f.score_away}</em>`}</span>
    </span>
    ${pct === null ? '' : `<span class="bg-ph__ring" data-grade="ok" data-figure="streak-prob" data-p="${pct}" role="img" aria-label="${pct}% probability">${pct}</span>`}
    <span class="bg-ph__row"><span class="bg-ph__pick sk-ph__run">${p.run > 0 ? `${p.run} in a row` : ''}</span><b class="sk-ph__rec">${p.hits} of Last ${p.n}</b>${move}${chip}</span>
    ${sub === '' ? '' : `<span class="bg-ph__note sk-ph__sub">${escHtml(sub)}</span>`}
    ${pct === null ? `<span class="bg-ph__note sk-ph__nc">${nc}</span>` : ''}
  </span>
</li>`;
}
