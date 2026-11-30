import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('Worker public binary retains the reviewed SHA-256 and has no source-relative WASM import', () => {
  const binary = resolve(frontend, 'public/wasm/ignite-private-chat-ed6c5cc9d684fbf0.wasm');
  assert.equal(createHash('sha256').update(readFileSync(binary)).digest('hex'),
    'ed6c5cc9d684fbf0ec9e40b0f91c33a25841f3daa79aa96065493ae4f51ef982');
  assert.equal(existsSync(resolve(frontend, 'private-chat-mls/pkg/ignite_dev_private_chat_mls_bg.wasm')), false);
  for (const name of ['worker.mjs', 'pkg/ignite_dev_private_chat_mls.js']) {
    const source = readFileSync(new URL(`../private-chat-mls/${name}`, import.meta.url), 'utf8');
    assert.ok(source.includes('/wasm/ignite-private-chat-ed6c5cc9d684fbf0.wasm'));
    assert.ok(!/new URL\([^)]*\.wasm[^)]*import\.meta\.url/s.test(source));
    assert.ok(!/import\s+[^;]*\.wasm/s.test(source));
  }
});