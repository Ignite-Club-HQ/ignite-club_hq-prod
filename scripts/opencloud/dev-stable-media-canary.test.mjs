import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { canaryTarget, checkCanary } from './dev-stable-media-canary.mjs';

const config = file => JSON.parse(readFileSync(new URL(`../../deploy/opencloud/${file}.json`, import.meta.url)));
const target = 'fsqsj-haaaa-aaac5-aad4a-cai';

test('pins main and the exact DEV Group 2 media canister', () => {
  const dev = config('dev'), prod = config('prod');
  assert.equal(canaryTarget(dev, prod, 'main'), target);
  assert.throws(() => canaryTarget(dev, prod, 'prod'), /main only/);
  assert.throws(() => canaryTarget(prod, dev, 'main'), /DEV configuration/);
  dev.groups.find(g => g.id === 'g2').canisterIds.media_blob_store = 'aaaaa-aa';
  assert.throws(() => canaryTarget(dev, prod, 'main'));
});

function fixture({ bytes = 0n, fail = false, limitAfter = 2n } = {}) {
  let calls = 0, enabled = false;
  const store = {
    get_usage: async () => ({ total_bytes: bytes, capacity_limit_bytes: enabled ? limitAfter : 2n, accepting_uploads: true }),
    stable_storage_status: async () => ({ enabled, legacy_count: 0n, indexed_count: 0n }),
    enable_stable_media_storage: async () => {
      calls++;
      if (fail) throw Error('connection lost');
      enabled = true;
      return { Ok: null };
    },
  };
  return { store, calls: () => calls };
}

test('only enable mode mutates an empty store and repeat invocation just reads back', async () => {
  const f = fixture();
  assert.equal((await checkCanary(f.store)).enabled, false);
  assert.equal(f.calls(), 0);
  assert.deepEqual(await checkCanary(f.store, true), { enabled: true, limit: 2n });
  assert.equal((await checkCanary(f.store, true)).enabled, true);
  assert.equal(f.calls(), 1);
});

test('blocks existing data, uncertain write replay and changed capacity', async () => {
  const occupied = fixture({ bytes: 1n });
  await assert.rejects(checkCanary(occupied.store, true), /contains media/);
  assert.equal(occupied.calls(), 0);
  const interrupted = fixture({ fail: true });
  await assert.rejects(checkCanary(interrupted.store, true), /read-only check/);
  assert.equal(interrupted.calls(), 1);
  await assert.rejects(checkCanary(fixture({ limitAfter: 3n }).store, true), /readback/);
});
