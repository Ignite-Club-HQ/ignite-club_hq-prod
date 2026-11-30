import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const TEST_CLUB = Object.freeze({
  environment: 'opencloud-dev',
  group: 'g1',
  id: 'c843a3de-4f72-49b6-9b15-8c7f43e1d902',
  name: 'OpenCloud DEV Soccer Test',
});
export const MEMBER_ROLE = 'member';
export const CONFIRMATION = 'ADD ALL DEV MEMBERS TO TEST CLUB';

const normalizeAccountId = value => value.startsWith('principal:') ? value.slice('principal:'.length) : value;
const canonicalAccount = row => ({
  accountId: row.accountId,
  principals: [...row.principals],
  deleted: row.deleted === true,
  suspended: row.suspended === true,
});
const canonicalGrant = row => ({ accountId: row.accountId, clubId: row.clubId ?? null, teamId: row.teamId ?? null });
const jsonHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function accountOwnsGrant(account, grant, clubId = TEST_CLUB.id) {
  if (grant.clubId !== clubId || grant.teamId !== null) return false;
  if (grant.accountId === account.accountId) return true;
  const normalized = normalizeAccountId(grant.accountId);
  return account.principals.includes(normalized);
}

export function buildMembershipPlan({ accounts, grants, removed }) {
  assert.ok(Array.isArray(accounts) && Array.isArray(grants) && Array.isArray(removed), 'Complete DEV directory and club roster required');
  const canonicalAccounts = accounts.map(canonicalAccount).sort((a, b) => a.accountId.localeCompare(b.accountId));
  const canonicalGrants = grants.map(canonicalGrant).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const removedPrincipals = [...new Set(removed)].sort();
  assert.equal(new Set(canonicalAccounts.map(row => row.accountId)).size, canonicalAccounts.length, 'DEV directory repeated an account');

  const current = canonicalAccounts.filter(row => !row.deleted);
  const firstPrincipals = current.map(row => {
    assert.ok(row.principals.length > 0, 'Current DEV account has no sign-in principal');
    return row.principals[0];
  });
  assert.equal(new Set(firstPrincipals).size, firstPrincipals.length, 'DEV directory repeated a primary sign-in principal');

  const targets = [], alreadyMembers = [], preservedRemovals = [];
  for (const account of current) {
    const isRemoved = account.principals.some(principal => removedPrincipals.includes(principal));
    if (isRemoved) {
      preservedRemovals.push(account.accountId);
      continue;
    }
    if (canonicalGrants.some(grant => accountOwnsGrant(account, grant))) {
      alreadyMembers.push(account.accountId);
      continue;
    }
    targets.push({ accountId: account.accountId, principal: account.principals[0], role: MEMBER_ROLE });
  }

  const planHash = jsonHash({
    version: 1,
    environment: TEST_CLUB.environment,
    clubId: TEST_CLUB.id,
    role: MEMBER_ROLE,
    accounts: canonicalAccounts,
    grants: canonicalGrants,
    removed: removedPrincipals,
  });
  return {
    planHash,
    targets,
    totalAccounts: canonicalAccounts.length,
    currentAccounts: current.length,
    deletedAccounts: canonicalAccounts.length - current.length,
    suspendedAccounts: current.filter(row => row.suspended).length,
    alreadyMembers: alreadyMembers.length,
    preservedRemovals: preservedRemovals.length,
  };
}

export function membershipReadback(account, grants) {
  return grants.map(canonicalGrant).some(grant => accountOwnsGrant(account, grant));
}

export async function executeMembershipPlan({ mode, confirmation, expectedPlanHash, plan, addMember, readGrants }) {
  assert.ok(['check', 'add'].includes(mode), 'Explicit check/add mode required');
  if (mode === 'check') return { added: 0, status: 'checked' };
  assert.equal(confirmation, CONFIRMATION, 'Exact DEV test-club confirmation required');
  assert.equal(expectedPlanHash, plan.planHash, 'Checked DEV membership plan hash required');

  let added = 0;
  for (const target of plan.targets) {
    // A transport failure has an unknown outcome: stop immediately. A later
    // checked run reconciles the roster before any further write.
    await addMember(target);
    const grants = await readGrants();
    assert.ok(membershipReadback({ accountId: target.accountId, principals: [target.principal] }, grants),
      'Membership readback failed; stopped before the next account');
    added += 1;
  }
  const finalGrants = await readGrants();
  for (const target of plan.targets) {
    assert.ok(membershipReadback({ accountId: target.accountId, principals: [target.principal] }, finalGrants),
      'Final membership readback incomplete');
  }
  return { added, status: 'completed' };
}
