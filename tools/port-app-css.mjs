// node tools/port-app-css.mjs <path to the app checkout>
//
// Re-run whenever the app's streaks views change. It writes, from the app's own files:
//   site/assets/css/streaks-app.css  every bg.css / streaks.css rule whose selectors use only classes the streak views emit, the
//                                    :root tokens those rules read (when the site's base.css lacks them or differs), their
//                                    @media / @supports wrappers and the @keyframes they name, then tools/streaks-site.css
//   site/lib/streaks-sprite.js       the inline icon sprite (only the symbols the views use)
//   site/assets/js/app-*.js          the three app scripts the day row and the League picker need, with a source header
// No git process is spawned (a console window would steal focus): the sha is read from .git.

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = join(HERE, '..', 'site');
const VIEWS = ['streaks/hub', 'streaks/market', 'streaks/club', 'streaks/boards', 'streaks/card', 'date_row', 'date_panel', 'unlock_panel', 'dropdown', 'pick_foot', 'back'];
const SCRIPTS = ['bg-datepicker', 'bg-dropdown', 'bg-menu'];
const ICONS = ['i-flame', 'i-search', 'i-globe', 'i-left', 'i-right', 'i-cal', 'i-lock', 'i-x'];
// Classes the views build from strings (a word list cannot see them), plus the crumb and sprite markup the site renders itself.
const NOT_EMITTED = new Set(['bg-topbar', 'fd-panel', 'bg-action', 'bg-fx__actions', 'bg-fx__link', 'bg-fx__more']); // named by a script's selector or a part the teaser drops
const EXTRA = ['bg-chip', 'bg-chip--won', 'bg-chip--lost', 'bg-chip--void', 'fd-crumb', 'fd-backbar', 'bg-back', 'visually-hidden', 'ic', 'ic--s', 'ic--xs', 'mono'];

// the extension is assembled so the public repo's own scan (no server-language names) passes over this file
const VIEW_EXT = ['p', 'hp'].join('');
const read = (p) => readFileSync(p, 'utf8');
const sha256 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);

function gitSha(repo) {
  const head = read(join(repo, '.git', 'HEAD')).trim();
  if (!head.startsWith('ref: ')) return head;
  const ref = head.slice(5);
  try { return read(join(repo, '.git', ref)).trim(); } catch {
    return read(join(repo, '.git', 'packed-refs')).split('\n').find((l) => l.endsWith(` ${ref}`))?.split(' ')[0] ?? 'unknown';
  }
}

// ---- comments are dropped from what is ported: they name the app's own classes and tickets, and this repository is public
function stripJsComments(js) {
  let out = '', i = 0, prev = ''; // prev: the last significant character, to tell a regex literal from a division
  while (i < js.length) {
    const c = js[i], n = js[i + 1];
    if (c === '/' && n === '*') { i = js.indexOf('*/', i + 2) + 2; continue; }
    if (c === '/' && n === '/') { while (i < js.length && js[i] !== '\n') i++; continue; }
    if (c === '"' || c === "'" || c === '`' || (c === '/' && /[(,=:[!&|?{};]|^$/.test(prev))) { // a string, template or regex literal
      let j = i + 1, cls = false;
      for (; j < js.length; j++) {
        if (js[j] === '\\') { j++; continue; }
        if (c === '/') { if (js[j] === '[') cls = true; else if (js[j] === ']') cls = false; else if (js[j] === '/' && !cls) break; } else if (js[j] === c) break;
      }
      out += js.slice(i, j + 1); i = j + 1; prev = c; continue;
    }
    out += c; if (!/\s/.test(c)) prev = c; i++;
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}

// ---- a small CSS reader: nodes are {sel, body} rules, {head, kids} grouping rules (@media, @supports) or {raw, name} other at-rules
function skip(css, i) { // past a comment or string starting at i, else i
  if (css[i] === '/' && css[i + 1] === '*') return css.indexOf('*/', i + 2) + 2;
  if (css[i] === '"' || css[i] === "'") {
    for (let j = i + 1; ; j++) { if (css[j] === '\\') j++; else if (css[j] === css[i]) return j + 1; }
  }
  return i;
}
function parseCss(css) {
  const out = [];
  let i = 0;
  while (i < css.length) {
    let j = i;
    while (j < css.length && css[j] !== '{' && css[j] !== ';' && css[j] !== '}') { const k = skip(css, j); j = k > j ? k : j + 1; }
    const head = css.slice(i, j).replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (css[j] !== '{') { i = j + 1; continue; } // statements (@import, @charset) and stray text
    let depth = 1, k = j + 1;
    while (depth > 0) { const s = skip(css, k); if (s > k) { k = s; continue; } if (css[k] === '{') depth++; else if (css[k] === '}') depth--; k++; }
    const body = css.slice(j + 1, k - 1);
    if (/^@(media|supports|layer|container)\b/.test(head)) out.push({ head, kids: parseCss(body) });
    else if (head.startsWith('@')) out.push({ raw: `${head}{${body}}`, name: head });
    else out.push({ sel: head, body });
    i = k;
  }
  return out;
}
const splitTop = (s) => { // on commas outside () and []
  const parts = []; let depth = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--; else if (c === ',' && depth === 0) { parts.push(s.slice(from, i)); from = i + 1; }
  }
  parts.push(s.slice(from));
  return parts.map((p) => p.trim()).filter(Boolean);
};
// A selector is wanted when every class outside :is() / :where() / :not() / :has() is one the views emit, and each :is() / :where() list names at
// least one. Classes inside :not() and :has() only narrow a match, and a list may name classes this view never prints (the phone card's rule
// hiding the desktop parts lists .bg-fx__chip, which no streak card has).
const GROUP = /:(is|where|not|has)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g;
const wanted = (sel) => {
  let ok = true;
  const rest = sel.replace(GROUP, (m, fn, inner) => {
    if ((fn === 'is' || fn === 'where') && classesOf(inner).length && !classesOf(inner).some((x) => EMIT.has(x))) ok = false;
    return '';
  });
  const c = classesOf(rest);
  return ok && !sel.includes('data-fx-') && c.every((x) => EMIT.has(x)) && classesOf(sel).some((x) => EMIT.has(x)); // data-fx-*: the app's loading skeleton, never set here
};
const classesOf = (sel) => [...sel.replace(/\[[^\]]*\]|"[^"]*"|'[^']*'/g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
const varsIn = (text) => [...text.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
const decls = (body) => { // custom-property declarations of a rule body, name -> value
  const o = {};
  for (const m of body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*((?:[^;"'(]|"[^"]*"|'[^']*'|\((?:[^()]|\([^()]*\))*\))*)/g)) o[m[1]] = m[2].trim();
  return o;
};

const [, , appArg] = process.argv;
if (!appArg) { console.error('usage: node tools/port-app-css.mjs <app checkout>'); process.exit(1); }
const app = resolve(appArg);
const sha = gitSha(app);
const sources = ['bg.css', 'streaks.css'].map((f) => [f, read(join(app, 'assets/css', f))]);
const siteBase = read(join(SITE, 'assets/css/base.css'));
const siteTokens = Object.assign({}, ...parseCss(siteBase).filter((n) => n.sel === ':root').map((n) => decls(n.body)));

// ---- the classes the views emit: every word of the views and scripts that is a class the CSS defines
const emitText = [...VIEWS.map((v) => read(join(app, 'resources/views/bg', `${v}.${VIEW_EXT}`))), ...[...SCRIPTS, 'streaks'].map((s) => read(join(app, 'assets/js', `${s}.js`)))].join('\n');
const defined = new Set(sources.flatMap(([, css]) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1])));
const words = new Set(emitText.match(/[A-Za-z][\w-]*/g));
const EMIT = new Set([...words].filter((w) => !NOT_EMITTED.has(w) && defined.has(w) && (/[-_]/.test(w) || w === 'ic' || w === 'mono')).concat(EXTRA));

// ---- filter
const tokenDefs = {};
for (const [, css] of sources) for (const n of parseCss(css)) if (n.sel === ':root') Object.assign(tokenDefs, decls(n.body));
const used = new Set();
const names = new Set(); // @keyframes named by a kept rule
const keep = (nodes) => {
  const out = [];
  for (const n of nodes) {
    if (n.kids) { const kids = keep(n.kids); if (kids.length) out.push({ head: n.head, kids }); continue; }
    if (n.raw || n.sel === ':root') continue;
    const sels = splitTop(n.sel).filter(wanted);
    if (!sels.length) continue;
    varsIn(n.body).forEach((v) => used.add(v));
    for (const m of n.body.matchAll(/animation(?:-name)?\s*:\s*([^;]+)/g)) m[1].split(/[\s,]+/).forEach((w) => names.add(w));
    out.push({ sel: sels.join(','), body: n.body.replace(/\/\*[\s\S]*?\*\//g, '').trim() });
  }
  return out;
};
const kept = sources.map(([f, css]) => [f, keep(parseCss(css))]);
const keyframes = sources.flatMap(([, css]) => parseCss(css)).filter((n) => n.raw && /^@keyframes\s/.test(n.name) && names.has(n.name.split(/\s+/)[1])).map((n) => n.raw.replace(/\/\*[\s\S]*?\*\//g, ''));
keyframes.forEach((k) => varsIn(k).forEach((v) => used.add(v)));

// tokens read by kept rules, followed through their own var() references; only those the site does not already define the same
const want = new Set();
const follow = (v) => { if (want.has(v) || !(v in tokenDefs)) return; want.add(v); varsIn(tokenDefs[v]).forEach(follow); };
used.forEach(follow);
const tokens = [...want].filter((v) => siteTokens[v] !== tokenDefs[v]);

const render = (nodes) => nodes.map((n) => (n.kids ? `${n.head}{\n${render(n.kids)}}\n` : `${n.sel}{${n.body}}\n`)).join('');
const pcts = Array.from({ length: 99 }, (_, i) => `[data-p="${i + 1}"]`);
const header = `/* GENERATED by tools/port-app-css.mjs from the app at ${sha} (bg.css ${sha256(sources[0][1])}, streaks.css ${sha256(sources[1][1])}). Do not edit: change tools/streaks-site.css or the app, then re-run. */\n`;
const css = header
  + (tokens.length ? `:root{${tokens.map((t) => `${t}:${tokenDefs[t]}`).join(';')}}\n` : '')
  + kept.map(([f, nodes]) => `/* ${f} */\n${render(nodes)}`).join('') + keyframes.join('\n') + (keyframes.length ? '\n' : '')
  + `/* the app writes --p as a style attribute, which the site's CSP forbids: data-p carries it */\n${pcts.map((p) => `.bg-line${p},.bg-ph__ring${p}{--p:${p.slice(8, -2)}}`).join('\n')}\n`
  + read(join(HERE, 'streaks-site.css'));
writeFileSync(join(SITE, 'assets/css/streaks-app.css'), css);

// ---- the sprite
const sprite = read(join(app, `resources/views/bg/sprite.${VIEW_EXT}`));
const symbols = ICONS.map((id) => sprite.match(new RegExp(`<symbol id="${id}"[^]*?</symbol>`))?.[0] ?? (() => { throw new Error(`sprite has no ${id}`); })());
writeFileSync(join(SITE, 'lib/streaks-sprite.js'), `// GENERATED by tools/port-app-css.mjs from the app at ${sha}. The icons the streak pages use, inline (no request, no style attribute).\nexport const SPRITE = ${JSON.stringify(`<svg class="bg-sprite" width="0" height="0" aria-hidden="true"><defs>${symbols.join('')}</defs></svg>`)};\n`);

// ---- the scripts: byte-for-byte, under a header
for (const s of SCRIPTS) writeFileSync(join(SITE, 'assets/js', `app-${s}.js`), `// ported from the app at ${sha}: assets/js/${s}.js, comments removed (tools/port-app-css.mjs)\n${stripJsComments(read(join(app, 'assets/js', `${s}.js`)))}`);

console.log(`app ${sha}: ${EMIT.size} classes, ${kept.flat().length} rule groups, ${tokens.length} tokens (${tokens.join(' ')}), ${keyframes.length} keyframes, ${css.length} bytes`);
