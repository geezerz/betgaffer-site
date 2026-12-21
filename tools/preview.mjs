// node tools/preview.mjs [out-dir]   builds the fixture site (tests/fixtures/streaks-v2 over the test artifact) so the /streaks pages
// can be opened or shot: serve out-dir with any static server. The gated.json is encrypted with a throwaway key, so the unlock
// flow (the /api/gate function) is not served here; the lock frame is.
import { cp, rm } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from '../site/build.mjs';
import { copyArtifact, encryptGated, readJson, testConfig, workspace, writeJson, REPO_ROOT } from '../tests/site-fixtures.js';

const out = process.argv[2] ?? join(tmpdir(), 'bgs-streaks-preview');
const ws = await workspace();
try {
  await copyArtifact(ws.root);
  const dir = join(ws.root, 'streaks', 'v2');
  await cp(join(REPO_ROOT, 'tests/fixtures/streaks-v2'), dir, { recursive: true });
  const plain = await readJson(join(dir, 'gated.plain.json'));
  await rm(join(dir, 'gated.plain.json'));
  await writeJson(join(dir, 'gated.json'), await encryptGated(webcrypto.getRandomValues(new Uint8Array(32)), plain));
  const r = await build({ root: ws.root, out, config: testConfig(), now: Date.parse('2026-12-21T10:00:00Z') });
  console.log(`${r.routes.filter((p) => p.startsWith('/streaks')).join('\n')}\nbuilt ${r.files} files into ${r.out}`);
} finally {
  await ws.cleanup();
}
