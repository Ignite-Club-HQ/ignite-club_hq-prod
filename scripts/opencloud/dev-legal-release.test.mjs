import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcileLegalRelease } from './dev-legal-release.mjs';

const previous = '2026-11-13';
const approved = '2026-12-21';

function fixture(values, loseResponseFrom = -1) {
  const writes = [];
  const actors = values.map((_, index) => ({
    get_app_config: async key => {
      assert.equal(key, 'legal_document_release');
      return values[index] === undefined ? [] : [values[index]];
    },
    set_app_config: async (key, value) => {
      assert.equal(key, 'legal_document_release');
      writes.push(index);
      values[index] = value;
      if (loseResponseFrom === index) throw Error('Update response lost');
      return { Ok: null };
    },
  }));
  return { actors, writes, values };
}

test('read-only check reports the two DEV labels without writing', async () => {
  const { actors, writes } = fixture([previous, approved]);
  assert.deepEqual(await reconcileLegalRelease(actors, 'check'), {
    before: [previous, approved], after: [previous, approved],
  });
  assert.deepEqual(writes, []);
});

test('rollover changes both groups once and a rerun only verifies', async () => {
  const { actors, writes } = fixture([previous, previous]);
  assert.deepEqual(await reconcileLegalRelease(actors, 'publish'), {
    before: [previous, previous], after: [approved, approved],
  });
  assert.deepEqual(await reconcileLegalRelease(actors, 'publish'), {
    before: [approved, approved], after: [approved, approved],
  });
  assert.deepEqual(writes, [0, 1]);
});

test('an unknown or unset group label stops the rollout before either group is changed', async () => {
  for (const other of ['2026-12-22', undefined]) {
    const { actors, writes } = fixture([previous, other]);
    await assert.rejects(reconcileLegalRelease(actors, 'publish'), /unexpected legal release/);
    assert.deepEqual(writes, []);
  }
});

test('a lost update response is reconciled by readback before the other group is written', async () => {
  const { actors, writes, values } = fixture([previous, previous], 0);
  await assert.rejects(reconcileLegalRelease(actors, 'publish'), /response lost/);
  assert.deepEqual(values, [approved, previous]);
  await reconcileLegalRelease(actors, 'publish');
  assert.deepEqual(writes, [0, 1]);
  assert.deepEqual(values, [approved, approved]);
});
