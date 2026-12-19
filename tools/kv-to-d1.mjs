// One-off: turn a KV export into the D1 import SQL, in sign-up (ts) order, ids 1..n.
//   node tools/kv-to-d1.mjs kv-export.json <secret file> > import.sql   (never commit either file: they hold addresses)
// The export is `[{"email": "...", "ts": "..."}, ...]` (the KV values, one per `e:` key). The secret is read from
// the file tools/new-secret.mjs wrote outside the repo, never from argv or the environment, and never printed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sha256Hex, refCode } from '../functions/_lib/waitlist-core.js';

const q = (s) => `'${String(s).split("'").join("''")}'`;

export async function importSql(records, secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('WAITLIST_SECRET (32+ chars) is required');
  const rows = [...records].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  const out = [];
  for (const [i, r] of rows.entries()) {
    const lower = r.email.toLowerCase();
    out.push(`INSERT OR IGNORE INTO joins (id, email_hash, email, ts, ref_code) VALUES (${i + 1}, ${q(await sha256Hex(lower))}, ${q(r.email)}, ${q(r.ts)}, ${q(await refCode(secret, lower))});`);
  }
  return out.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[3]) throw new Error('usage: node tools/kv-to-d1.mjs kv-export.json <secret file>');
  console.log(await importSql(JSON.parse(readFileSync(process.argv[2], 'utf8')), readFileSync(process.argv[3], 'utf8').trim()));
}
