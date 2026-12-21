// One-off: a new secret written to a file OUTSIDE every repo, for the operator to paste into Cloudflare.
//   node tools/new-secret.mjs C:/Users/<you>/Desktop/betgaffer-secrets/waitlist_secret.txt         (WAITLIST_SECRET, 64 chars)
//   node tools/new-secret.mjs --key C:/Users/<you>/Desktop/betgaffer-secrets/streaks_key.txt       (STREAKS_KEY: base64 of 32 bytes)
// Prints only "written, length N": the secret never reaches stdout, argv or a commit. kv-to-d1.mjs reads the waitlist file.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function writeSecret(path, repo = REPO, { key = false } = {}) {
  const abs = resolve(path);
  const rel = relative(repo, abs);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error('refused: the secret file must be outside the repo');
  mkdirSync(dirname(abs), { recursive: true });
  // --key: AES-256 for decryptGated (standard base64, 44 characters); else 64 base64url characters for the HMACs
  const secret = key ? randomBytes(32).toString('base64') : randomBytes(48).toString('base64url');
  writeFileSync(abs, secret, { flag: 'wx', mode: 0o600 }); // wx: never overwrites the secret already in Cloudflare
  return secret.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const key = process.argv[2] === '--key';
  const file = process.argv[key ? 3 : 2];
  if (!file) throw new Error('usage: node tools/new-secret.mjs [--key] <file outside the repo>');
  console.log(`written, length ${writeSecret(file, REPO, { key })}`);
}
