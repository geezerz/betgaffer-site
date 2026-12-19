// One-off: a new WAITLIST_SECRET written to a file OUTSIDE every repo, for the operator to paste into Cloudflare.
//   node tools/new-secret.mjs C:/Users/<you>/Desktop/betgaffer-secrets/waitlist_secret.txt
// Prints only "written, length 64": the secret never reaches stdout, argv or a commit. kv-to-d1.mjs reads the same file.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function writeSecret(path, repo = REPO) {
  const abs = resolve(path);
  const rel = relative(repo, abs);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error('refused: the secret file must be outside the repo');
  mkdirSync(dirname(abs), { recursive: true });
  const secret = randomBytes(48).toString('base64url'); // 64 characters
  writeFileSync(abs, secret, { flag: 'wx', mode: 0o600 }); // wx: never overwrites the secret already in Cloudflare
  return secret.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('usage: node tools/new-secret.mjs <file outside the repo>');
  console.log(`written, length ${writeSecret(process.argv[2])}`);
}
