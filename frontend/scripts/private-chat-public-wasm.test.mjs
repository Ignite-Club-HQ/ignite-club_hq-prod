import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('Worker public binary retains the reviewed SHA-256 and has no source-relative WASM import', () => {
  const binary = resolve(frontend, 'public/wasm/ignite-private-chat-422c25570035684e.wasm');
  assert.equal(createHash('sha256').update(readFileSync(binary)).digest('hex'),
    '422c25570035684e777a5d1c82e672c898596bed18bd25e1886f419469e08eac');
  assert.equal(existsSync(resolve(frontend, 'private-chat-mls/pkg/ignite_dev_private_chat_mls_bg.wasm')), false);
  for (const name of ['worker.mjs', 'pkg/ignite_dev_private_chat_mls.js']) {
    const source = readFileSync(new URL(`../private-chat-mls/${name}`, import.meta.url), 'utf8');
    assert.ok(source.includes('/wasm/ignite-private-chat-422c25570035684e.wasm'));
    assert.ok(!/new URL\([^)]*\.wasm[^)]*import\.meta\.url/s.test(source));
    assert.ok(!/import\s+[^;]*\.wasm/s.test(source));
  }
});