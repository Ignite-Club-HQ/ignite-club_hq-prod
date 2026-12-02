import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { activation, guard, plan, reconciliationPlan, upgradeArgs, previewEnv, execute, summary } from './dev-auto.mjs';

const config = JSON.parse(readFileSync(new URL('../../deploy/opencloud/dev.json', import.meta.url)));
const peer = JSON.parse(readFileSync(new URL('../../deploy/opencloud/prod.json', import.meta.url)));
const on = { ...config, activation: { lovableRouting: true, autoDeploy: true } };

test('activation defaults off and explicit switches independently control DEV routing and deployment', () => {
  const off = { ...config, activation: {} };
  const autoOnly = { ...config, activation: { autoDeploy: true, lovableRouting: false } };
  assert.deepEqual(activation(off), { lovableRouting: false, autoDeploy: false, threadVetKeys: false });
  assert.deepEqual(activation(autoOnly), { lovableRouting: false, autoDeploy: true, threadVetKeys: false });
  assert.equal(previewEnv(off, 'k'), null);
  assert.equal(previewEnv(autoOnly, 'k'), null);
  assert.deepEqual(activation(on), { lovableRouting: true, autoDeploy: true, threadVetKeys: false });
  assert.throws(() => activation({ activation: { autoDeploy: 'yes' } }));
});

test('only main, opencloud-dev and the exact 32 targets are accepted', () => {
  assert.equal(guard({ config, peer, branch: 'main' }).length, 32);
  assert.throws(() => guard({ config, peer, branch: 'prod' }));
  assert.throws(() => guard({ config: peer, peer: config, branch: 'main' }));
  const mainnet = new Set([config.shared.identity_access]);
  assert.throws(() => guard({ config, peer, branch: 'main', forbidden: mainnet }));
});

test('a group service change upgrades it in both groups; shared changes upgrade all 31', () => {
  const rows = guard({ config, peer, branch: 'main' });
  const one = plan(rows, ['backend/club_domain/src/main.mo']);
  assert.deepEqual(one.targets.map(t => t.name), ['g1_club_domain', 'g2_club_domain']);
  assert.equal(one.frontend, false);
  assert.equal(plan(rows, ['backend/shared/x.rs']).targets.length, 31);
  const all = plan(rows, null).targets;
  assert.equal(all.length, 31); assert.equal(all[0].service, 'identity_access'); assert.equal(all.at(-1).service, 'shard_router');
  assert.equal(plan(rows, ['frontend/src/App.tsx']).frontend, true);
  assert.equal(plan(rows, ['deploy/opencloud/dev.json']).frontend, true);
  assert.equal(plan(rows, ['frontend/src/a.test.ts']).frontend, false);
});

test('install commands are upgrade-only and keep Motoko memory', () => {
  const row = { id: config.groups[0].canisterIds.club_domain, service: 'club_domain', name: 'g1_club_domain' };
  const args = upgradeArgs(row, { ...row, moduleSha256: 'a'.repeat(64), upgradePersistence: 'keep' }, '/w.gz');
  assert.equal(args[args.indexOf('--mode') + 1], 'upgrade');
  assert.equal(args[args.indexOf('--proxy') + 1], config.operatorId);
  assert.equal(args[args.indexOf('--wasm-memory-persistence') + 1], 'keep');
  assert.throws(() => upgradeArgs(row, { ...row, id: 'other', moduleSha256: 'a'.repeat(64) }, '/w'));
});

test('execution stops at the first hash mismatch and reports commit and canisters', () => {
  const rows = guard({ config, peer, branch: 'main' });
  const targets = plan(rows, ['backend/club_domain/x']).targets;
  const manifest = { canisters: targets.map(t => ({ id: t.id, service: t.service, wasm: 'a.gz', moduleSha256: 'b'.repeat(64), upgradePersistence: 'keep' })) };
  const calls = [];
  const run = (cmd, args) => { assert.equal(args[args.indexOf('--proxy') + 1], config.operatorId); calls.push(args[1]); return args[1] === 'status' ? `{"module_hash":"${'c'.repeat(64)}"}` : ''; };
  const r = execute({ targets, manifest, work: '/w', run });
  assert.equal(r.ok, false); assert.equal(r.results.length, 1); assert.equal(calls.filter(c => c === 'install').length, 1);
  const text = summary({ commit: 'abc123', results: r.results });
  assert.match(text, /abc123/); assert.match(text, /g1_club_domain/);
});

test('switched-on preview uses the exact engine host and 32-canister inventory', () => {
  const env = previewEnv(on, 'anon');
  assert.equal(env.IGNITE_LIVE_ICP_HOST, config.apiHost);
  assert.equal(Object.keys(JSON.parse(env.IGNITE_LIVE_OPENCLOUD_IDS_JSON)).length, 32);
  assert.equal(env.IGNITE_LIVE_II_DERIVATION_ORIGIN, `https://${config.shared.frontend}.icp.net`);
});

 test('release reconciliation includes both messaging groups even on unrelated or empty diffs', () => {
  const rows = guard({ config, peer, branch: 'main' });
  for (const files of [[], ['frontend/src/App.tsx'], ['backend/club_domain/src/main.mo'], null]) {
    const p = reconciliationPlan(rows, files);
    assert.equal(p.targets.length, 31);
    assert.equal(new Set(p.targets.map(t => t.id)).size, 31);
    assert.deepEqual(p.targets.filter(t => t.service === 'messaging_domain').map(t => t.name), ['g1_messaging_domain', 'g2_messaging_domain']);
    assert.equal(p.frontend, plan(rows, files).frontend);
  }
  assert.throws(() => reconciliationPlan(rows.filter(t => t.name !== 'g2_messaging_domain'), []));
});
