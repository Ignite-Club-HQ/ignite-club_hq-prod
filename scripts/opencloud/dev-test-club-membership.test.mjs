import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildMembershipPlan, executeMembershipPlan, membershipReadback, CONFIRMATION, TEST_CLUB } from './dev-test-club-membership-policy.mjs';

const actionSource = readFileSync(new URL('./dev-test-club-membership.mjs', import.meta.url), 'utf8');

const account = (accountId, principal, extra = {}) => ({ accountId, principals: [principal], deleted: false, suspended: false, ...extra });
const grant = (accountId, extra = {}) => ({ accountId, clubId: TEST_CLUB.id, teamId: null, ...extra });
const fixture = () => ({
  accounts: [account('a', 'p-a'), account('b', 'p-b'), account('c', 'p-c'), account('d', 'p-d', { deleted: true }), account('e', 'p-e')],
  grants: [grant('principal:p-b')],
  removed: ['p-e'],
});

test('plans one ordinary club membership per current account and preserves removals', () => {
  const plan = buildMembershipPlan(fixture());
  assert.deepEqual(plan.targets, [{ accountId: 'a', principal: 'p-a', role: 'member' }, { accountId: 'c', principal: 'p-c', role: 'member' }]);
  assert.equal(plan.alreadyMembers, 1);
  assert.equal(plan.preservedRemovals, 1);
  assert.equal(plan.deletedAccounts, 1);
  assert.equal(plan.currentAccounts, 4);
  assert.ok(plan.targets.every(target => target.role === 'member'));
});

test('uses only the first linked sign-in and recognizes actual account IDs', () => {
  const plan = buildMembershipPlan({ accounts: [account('account-a', 'p-a'), { ...account('account-b', 'p-b'), principals: ['p-b', 'p-b-linked'] }], grants: [grant('account-a')], removed: [] });
  assert.deepEqual(plan.targets, [{ accountId: 'account-b', principal: 'p-b', role: 'member' }]);
  assert.equal(membershipReadback({ accountId: 'account-b', principals: ['p-b', 'p-b-linked'] }, [grant('principal:p-b')]), true);
});

test('team-only roles do not count as club membership', () => {
  const plan = buildMembershipPlan({ accounts: [account('a', 'p-a')], grants: [grant('a', { teamId: 'team-1' })], removed: [] });
  assert.equal(plan.targets.length, 1);
});

test('different clubs and deleted accounts never create targets', () => {
  const plan = buildMembershipPlan({ accounts: [account('a', 'p-a'), account('d', 'p-d', { deleted: true })], grants: [grant('a', { clubId: 'another-club' })], removed: [] });
  assert.deepEqual(plan.targets.map(row => row.accountId), ['a']);
  assert.equal(plan.deletedAccounts, 1);
});

test('malformed directories fail before any write', () => {
  assert.throws(() => buildMembershipPlan({ accounts: [account('a', 'p-a'), account('a', 'p-other')], grants: [], removed: [] }));
  assert.throws(() => buildMembershipPlan({ accounts: [account('a', 'p-a'), account('b', 'p-a')], grants: [], removed: [] }));
  assert.throws(() => buildMembershipPlan({ accounts: [{ accountId: 'a', principals: [], deleted: false }], grants: [], removed: [] }));
});

test('the checked source set is bound into the plan hash', () => {
  const before = buildMembershipPlan(fixture());
  assert.notEqual(buildMembershipPlan({ ...fixture(), removed: [] }).planHash, before.planHash);
  assert.notEqual(buildMembershipPlan({ ...fixture(), grants: [] }).planHash, before.planHash);
  assert.notEqual(buildMembershipPlan({ ...fixture(), accounts: [...fixture().accounts, account('new', 'p-new')] }).planHash, before.planHash);
});

test('check mode is read-only', async () => {
  const plan = buildMembershipPlan(fixture());
  let writes = 0;
  const result = await executeMembershipPlan({ mode: 'check', plan, addMember: async () => { writes++; }, readGrants: async () => [] });
  assert.deepEqual(result, { added: 0, status: 'checked' });
  assert.equal(writes, 0);
});

test('add requires the exact confirmation and checked plan', async () => {
  const plan = buildMembershipPlan(fixture());
  for (const input of [{ confirmation: '', expectedPlanHash: plan.planHash }, { confirmation: CONFIRMATION, expectedPlanHash: 'wrong' }]) {
    await assert.rejects(executeMembershipPlan({ mode: 'add', ...input, plan, addMember: async () => { throw Error('must not write'); }, readGrants: async () => [] }));
  }
});

test('add stops on an unknown reply without retrying or advancing', async () => {
  const plan = buildMembershipPlan(fixture());
  const calls = [];
  await assert.rejects(executeMembershipPlan({
    mode: 'add', confirmation: CONFIRMATION, expectedPlanHash: plan.planHash, plan,
    addMember: async target => { calls.push(target.accountId); throw Error('reply unknown'); },
    readGrants: async () => { throw Error('must not read after unknown write'); },
  }));
  assert.deepEqual(calls, ['a']);
});

test('successful additions read back each exact membership before advancing', async () => {
  const plan = buildMembershipPlan(fixture());
  const grants = fixture().grants;
  const calls = [];
  const result = await executeMembershipPlan({
    mode: 'add', confirmation: CONFIRMATION, expectedPlanHash: plan.planHash, plan,
    addMember: async target => { calls.push(target.accountId); grants.push(grant(`principal:${target.principal}`)); },
    readGrants: async () => grants,
  });
  assert.deepEqual(calls, ['a', 'c']);
  assert.deepEqual(result, { added: 2, status: 'completed' });
});

test('missing readback stops before the next account', async () => {
  const plan = buildMembershipPlan(fixture());
  const calls = [];
  await assert.rejects(executeMembershipPlan({
    mode: 'add', confirmation: CONFIRMATION, expectedPlanHash: plan.planHash, plan,
    addMember: async target => { calls.push(target.accountId); },
    readGrants: async () => fixture().grants,
  }));
  assert.deepEqual(calls, ['a']);
});

test('active-club inventory uses the configured group ID', () => {
  assert.match(actionSource, /found\.push\(\{ group: candidate\.id, id: club\.id, name: club\.name \}\)/);
  assert.doesNotMatch(actionSource, /group: candidate\.group/);
});

test('roster and removal reads use protected consensus methods', () => {
  assert.match(actionSource, /clubActor\.read_account_list_role_grants\(TEST_CLUB\.id\)/);
  assert.match(actionSource, /clubActor\.read_account_list_removed_members\(TEST_CLUB\.id\)/);
  assert.doesNotMatch(actionSource, /clubActor\.list_role_grants\(/);
  assert.doesNotMatch(actionSource, /clubActor\.list_removed_members\(/);
});
