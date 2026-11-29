import test from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_TARGETS, CHAT_IDENTITY, CHAT_FLAGS, CONFIRMATION, mergedSettings, activateChat } from './dev-chat-activation-policy.mjs';

const env = () => [{ name: 'IGNITE_ACCOUNT_ADMISSION_RELEASE', value: '1' }, { name: 'IGNITE_ACCOUNT_SERVICE_IDENTITY', value: CHAT_IDENTITY }, { name: 'OTHER', value: 'retained' }];
test('enables both flags for all admitted DEV accounts and preserves unrelated settings', () => {
  const result = mergedSettings(env());
  for (const flag of CHAT_FLAGS) assert.equal(result.find(v => v.name === flag)?.value, '1');
  assert.deepEqual(result.filter(v => !CHAT_FLAGS.includes(v.name)), env());
});
test('never changes admission or accepts PROD identity', () => {
  for (const changes of [{ IGNITE_ACCOUNT_ADMISSION_RELEASE: '0' }, { IGNITE_ACCOUNT_SERVICE_IDENTITY: 'fyeax-jqaaa-aaac5-aaeaq-cai' }]) {
    assert.throws(() => mergedSettings(env().map(v => ({ ...v, value: changes[v.name] ?? v.value }))));
  }
});
test('does not bypass removal or recovery holds', () => {
  for (const name of ['IGNITE_ACCOUNT_REMOVAL_RELEASE', 'IGNITE_ACCOUNT_GROUP_LOCAL_REHEARSAL']) assert.throws(() => mergedSettings([...env(), { name, value: '1' }]));
});
test('refuses overflow instead of dropping existing settings', () => {
  assert.throws(() => mergedSettings([...env(), ...Array.from({ length: 28 }, (_, i) => ({ name: `KEEP_${i}`, value: 'keep' }))]));
});
function fixture() {
  const states = CHAT_TARGETS.map(() => ({ moduleHash: 'reviewed', controllers: ['unchanged'], memoryLimit: 42n, env: env() }));
  const calls = [];
  return { calls, states, mode: 'enable', confirmation: CONFIRMATION, targets: CHAT_TARGETS.map((id, index) => ({ id, index })), inspect: async t => structuredClone(states[t.index]), configure: async (t, desired) => { calls.push(['configure', t.index]); states[t.index].env = desired; }, reload: async t => { calls.push(['reload', t.index]); }, report: () => {} };
}
test('checks both groups and reloads the same modules with preserved settings', async () => {
  const f = fixture(); await activateChat(f);
  assert.deepEqual(f.calls, [['configure', 0], ['reload', 0], ['configure', 1], ['reload', 1]]);
  assert.equal(f.states[1].env.find(v => v.name === CHAT_FLAGS[1])?.value, '1');
});
test('check mode is read-only', async () => {
  const f = fixture(); await activateChat({ ...f, mode: 'check' }); assert.deepEqual(f.calls, []);
});
test('confirmation and exact two DEV targets are mandatory', async () => {
  const f = fixture(); await assert.rejects(activateChat({ ...f, confirmation: '' }));
  await assert.rejects(activateChat({ ...f, targets: [{ id: 'PROD' }, f.targets[1]] })); assert.deepEqual(f.calls, []);
});
test('second-group failure blocks all writes', async () => {
  const f = fixture(); f.states[1].env[0].value = '0'; await assert.rejects(activateChat(f)); assert.deepEqual(f.calls, []);
});
test('unknown settings response stops without reload or second-group writes', async () => {
  const f = fixture(); await assert.rejects(activateChat({ ...f, configure: async () => { f.calls.push('unknown'); throw Error('unknown'); } })); assert.deepEqual(f.calls, ['unknown']);
});
test('unknown reload response never replays or advances to second group', async () => {
  const f = fixture(); await assert.rejects(activateChat({ ...f, reload: async () => { f.calls.push('unknown'); throw Error('unknown'); } })); assert.deepEqual(f.calls, [['configure', 0], 'unknown']);
});
test('existing enabled settings are preserved but transient configuration still reloads', async () => {
  const f = fixture(); f.states.forEach(s => { s.env = mergedSettings(s.env); }); await activateChat(f); assert.deepEqual(f.calls, [['reload', 0], ['reload', 1]]);
});
test('OpenCloud setting reordering must not block exact flags readback and reload', async () => {
  const f = fixture();
  await activateChat({ ...f, configure: async (t, desired) => {
    f.calls.push(['configure', t.index]);
    f.states[t.index].env = [...desired].sort((a, b) => a.name.localeCompare(b.name));
  } });
  assert.deepEqual(f.calls, [['configure', 0], ['reload', 0], ['configure', 1], ['reload', 1]]);
});
test('settings value drift still stops reload without leaking environment values', async () => {
  const f = fixture();
  await assert.rejects(activateChat({ ...f, configure: async (t, desired) => {
    f.states[t.index].env = desired.map(v => v.name === 'OTHER' ? { ...v, value: 'SECRET_CHANGED' } : v);
  } }), error => {
    assert.equal(error.message, 'Settings readback mismatch');
    assert.equal(JSON.stringify(error).includes('SECRET_CHANGED'), false);
    return true;
  });
  assert.deepEqual(f.calls, []);
});