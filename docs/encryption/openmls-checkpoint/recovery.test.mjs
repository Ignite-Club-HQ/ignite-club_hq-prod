import test from 'node:test';
import assert from 'node:assert/strict';
import { syntheticSecret, sealSyntheticBackup, openSyntheticBackup } from './recovery.mjs';

const scope = ['synthetic:DEV', 'synthetic:member', 'synthetic:dm', 'synthetic:device'];
const history = new TextEncoder().encode('Synthetic retained private-chat history');

test('personal recovery secret restores exact encrypted history', async () => {
  const secret = syntheticSecret();
  const backup = await sealSyntheticBackup(history, secret, scope);
  assert.deepEqual(await openSyntheticBackup(backup, secret, scope), history);
});

test('another personal secret cannot recover history', async () => {
  const backup = await sealSyntheticBackup(history, syntheticSecret(), scope);
  await assert.rejects(openSyntheticBackup(backup, syntheticSecret(), scope));
});

test('administrator scope does not unlock a member backup', async () => {
  const secret = syntheticSecret();
  const backup = await sealSyntheticBackup(history, secret, scope);
  await assert.rejects(openSyntheticBackup(backup, secret,
    [scope[0], 'synthetic:administrator', ...scope.slice(2)]));
});

test('DEV backup cannot unlock in PROD scope', async () => {
  const secret = syntheticSecret();
  const backup = await sealSyntheticBackup(history, secret, scope);
  await assert.rejects(openSyntheticBackup(backup, secret, ['synthetic:PROD', ...scope.slice(1)]));
});

test('backup is bound to its conversation and device', async () => {
  const secret = syntheticSecret();
  const backup = await sealSyntheticBackup(history, secret, scope);
  await assert.rejects(openSyntheticBackup(backup, secret,
    [scope[0], scope[1], 'synthetic:another-dm', scope[3]]));
  await assert.rejects(openSyntheticBackup(backup, secret,
    [...scope.slice(0, 3), 'synthetic:another-device']));
});

test('modified backup is rejected', async () => {
  const secret = syntheticSecret();
  const backup = await sealSyntheticBackup(history, secret, scope);
  backup.ciphertext[0] ^= 1;
  await assert.rejects(openSyntheticBackup(backup, secret, scope));
});

test('repeated backup encryption uses different random salt and nonce', async () => {
  const secret = syntheticSecret();
  const first = await sealSyntheticBackup(history, secret, scope);
  const second = await sealSyntheticBackup(history, secret, scope);
  assert.notDeepEqual(first.salt, second.salt);
  assert.notDeepEqual(first.iv, second.iv);
  assert.notDeepEqual(first.ciphertext, second.ciphertext);
});

test('password-length secrets are rejected rather than silently weakened', async () => {
  await assert.rejects(sealSyntheticBackup(history, new Uint8Array(8), scope));
});

test('oversized backup and unknown format are rejected', async () => {
  const secret = syntheticSecret();
  await assert.rejects(sealSyntheticBackup(new Uint8Array(4 * 1024 * 1024 + 1), secret, scope));
  const backup = await sealSyntheticBackup(history, secret, scope);
  await assert.rejects(openSyntheticBackup({ ...backup, format: 2 }, secret, scope));
});