import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

export const CHAT_TARGETS = ['gzgek-byaaa-aaac5-aadwq-cai', 'f4s7b-4qaaa-aaac5-aad5a-cai'];
export const CHAT_IDENTITY = 'h5lly-yyaaa-aaac5-aadqq-cai';
export const CHAT_FLAGS = ['IGNITE_DEV_PRIVATE_CHAT_PILOT', 'IGNITE_DEV_PRIVATE_CHAT_ALL_ACCOUNTS'];
export const CONFIRMATION = 'ENABLE DEV ENCRYPTED CHATS';

function canonicalState(state) {
  return { ...state, env: [...state.env].sort((a, b) => a.name.localeCompare(b.name)) };
}
export function verifyState(actual, expected, message) {
  // Settings are a name/value map, not an ordered array. Never put values in errors.
  if (!isDeepStrictEqual(canonicalState(actual), canonicalState(expected))) throw Error(message);
}

export function mergedSettings(entries) {
  const vars = new Map(entries.map(({ name, value }) => [name, value]));
  assert.equal(vars.size, entries.length, 'Duplicate environment setting');
  assert.equal(vars.get('IGNITE_ACCOUNT_ADMISSION_RELEASE'), '1', 'Admission must already be enabled');
  assert.equal(vars.get('IGNITE_ACCOUNT_SERVICE_IDENTITY'), CHAT_IDENTITY, 'Wrong identity authority');
  for (const flag of ['IGNITE_ACCOUNT_REMOVAL_RELEASE', 'IGNITE_ACCOUNT_GROUP_LOCAL_REHEARSAL']) {
    assert.notEqual(vars.get(flag), '1', 'Removal/rehearsal must remain disabled');
  }
  for (const flag of CHAT_FLAGS) {
    assert.ok(!vars.has(flag) || ['0', '1'].includes(vars.get(flag)), 'Unexpected chat permission');
    vars.set(flag, '1');
  }
  assert.ok(vars.size <= 32, 'Engine environment capacity exceeded; no settings were removed');
  return [...vars].map(([name, value]) => ({ name, value }));
}

export async function activateChat({ mode, confirmation, targets, inspect, configure, reload, report }) {
  assert.ok(['check', 'enable'].includes(mode), 'Explicit check/enable mode required');
  if (mode === 'enable') assert.equal(confirmation, CONFIRMATION, 'Explicit DEV activation confirmation required');
  assert.deepEqual(targets.map(t => t.id).sort(), [...CHAT_TARGETS].sort(), 'Exact DEV messaging pair required');
  // Check both groups completely before the first settings write.
  const before = [];
  for (const target of targets) {
    const state = await inspect(target);
    before.push({ state, desired: mergedSettings(state.env) });
  }
  if (mode === 'check') {
    for (let i = 0; i < targets.length; i++) report(targets[i], 'checked', before[i].state);
    return;
  }
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i], { state, desired } = before[i];
    verifyState(await inspect(target), state, 'Live settings/module changed since preflight');
    if (JSON.stringify(desired) !== JSON.stringify(state.env)) {
      // Never replay a failed/unknown write. A later operator check must reconcile it.
      await configure(target, desired);
    }
    const configured = await inspect(target);
    verifyState(configured, { ...state, env: desired }, 'Settings readback mismatch');
    report(target, 'settings verified; reload pending', configured);
    await reload(target, configured);
    const after = await inspect(target);
    verifyState(after, configured, 'Reload changed the installed module, controllers or settings');
    report(target, 'same-module reload verified; account delivery untested', after);
  }
}