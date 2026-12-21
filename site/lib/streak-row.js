// One streak row's contract and its small text helpers. ISOMORPHIC: the build validates board.json
// with checkRow, and /assets/js/streaks.js validates the rows the gate returns with the same function.
import { isIsoZ, lagosParts } from './time.js';

export const SLUG_RE = /^[a-z0-9-]{1,40}$/;
/** D679 (the app's card, word for word): a team-own record carries no chance. */
export const NO_CHANCE = "We don't give a chance for this one: this is the team's record, not a prediction";
const CREST_RE = /^\d{1,9}\.[0-9a-f]{8}$/;
const LAST_RE = /^[WL]{1,30}$/; // W8 mig 889 cells VARCHAR(30): Last-N may grow past 10
const NAME_KEYS = ['team', 'market', 'home', 'away'];
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/** Throws `Error("<at>.<field> <why>")` unless r is a valid row; returns r. */
export function checkRow(r, at) {
  const bad = (k, why) => { throw new Error(`${at}.${k} ${why}`); };
  if (r === null || typeof r !== 'object' || Array.isArray(r)) throw new Error(`${at} must be an object`);
  for (const k of NAME_KEYS) {
    if (typeof r[k] !== 'string' || r[k].trim() === '' || r[k].length > 80) bad(k, 'must be a non-empty string of at most 80 characters');
  }
  if (r.crest !== null && !(typeof r.crest === 'string' && CREST_RE.test(r.crest))) bad('crest', 'must be "<id>.<8 hex>" or null');
  if (typeof r.last !== 'string' || !LAST_RE.test(r.last)) bad('last', 'must be 1-30 of W or L');
  if (!isInt(r.n, 1, 30) || r.n !== r.last.length) bad('n', 'must equal the length of last');
  if (!isInt(r.hits, 0, 30) || r.hits !== [...r.last].filter((c) => c === 'W').length) bad('hits', 'must equal the W count of last');
  if (!isInt(r.run, 0, 999)) bad('run', 'must be an integer 0-999');
  if (r.prob !== null && !isInt(r.prob, 1, 99)) bad('prob', 'must be an integer 1-99, or null for a team-own record (D679)');
  if (!isIsoZ(r.ko)) bad('ko', 'must be a YYYY-MM-DDTHH:MM:SSZ instant');
  return r;
}

/** Up to three letters of a team name for the crest-less badge. */
export const initials = (team) => [...team.replace(/[^\p{L}]/gu, '')].slice(0, 3).join('').toUpperCase() || '?';

/** 'Sun 20 Dec, 16:00' (Lagos) for a kickoff. */
export function whenText(ko) {
  const p = lagosParts(ko);
  return `${p.dow} ${p.day} ${p.mon}, ${p.hm}`;
}
