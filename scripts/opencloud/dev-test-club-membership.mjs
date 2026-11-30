import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { identityFromPem } from '../prod-connection-check.mjs';
import { guard } from './dev-auto.mjs';
import { TEST_CLUB, MEMBER_ROLE, buildMembershipPlan, executeMembershipPlan } from './dev-test-club-membership-policy.mjs';
import { idlFactory as identityIdl } from '../../frontend/src/lab/bindings/identity_access/declarations/identity_access.did.js';
import { idlFactory as clubIdl } from '../../frontend/src/lab/bindings/club_domain/declarations/club_domain.did.js';

const mode = process.env.MODE;
assert.ok(['check', 'add'].includes(mode), 'Explicit check/add mode required');
const config = JSON.parse(fs.readFileSync(new URL('../../deploy/opencloud/dev.json', import.meta.url), 'utf8'));
const peer = JSON.parse(fs.readFileSync(new URL('../../deploy/opencloud/prod.json', import.meta.url), 'utf8'));
guard({ config, peer, branch: process.env.GITHUB_REF_NAME });
assert.equal(process.env.CLUB_ID, TEST_CLUB.id, 'Exact reviewed DEV test club required');
const group = config.groups.find(row => row.id === TEST_CLUB.group);
assert.ok(group, 'DEV test-club group missing');
const clubCanisterId = group.canisterIds.club_domain;

const require = createRequire(path.resolve('frontend/package.json'));
const { HttpAgent, Actor } = require('@icp-sdk/core/agent');
const { Principal } = require('@icp-sdk/core/principal');
const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
const identity = identityFromPem(fs.readFileSync(process.env.GOVERNOR_PEM_FILE, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
assert.equal(identity.getPrincipal().toText(), config.controllers.governor, 'Wrong DEV governor');
const agent = await HttpAgent.create({ host: config.apiHost, identity, shouldFetchRootKey: false });
const identityActor = Actor.createActor(identityIdl, { agent, canisterId: config.shared.identity_access });
const clubActor = Actor.createActor(clubIdl, { agent, canisterId: clubCanisterId });

const bounded = async (operation, label, milliseconds = 60_000) => {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(`${label} deadline exceeded; outcome may be unknown`)), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
};
const unwrap = (reply, label) => {
  if ('Err' in reply) throw Error(`${label} refused`);
  return reply.Ok;
};

async function readAccounts() {
  const rows = [], seen = new Set();
  let after = [], pages = 0;
  do {
    if (++pages > 100) throw Error('DEV account directory exceeded the page budget');
    const page = unwrap(await bounded(identityActor.list_admin_accounts('', after, 100), 'Account directory read'), 'Account directory read');
    for (const row of page.items) {
      assert.ok(!seen.has(row.account_id), 'DEV directory repeated an account');
      seen.add(row.account_id);
      rows.push({
        accountId: row.account_id,
        principals: row.principals.map(principal => principal.toText()),
        deleted: row.deleted.length > 0,
        suspended: 'Suspended' in row.status,
      });
    }
    after = page.next;
  } while (after.length);
  return rows;
}

async function readActiveClubs() {
  const found = [];
  for (const candidate of config.groups) {
    const actor = Actor.createActor(clubIdl, { agent, canisterId: candidate.canisterIds.club_domain });
    let after = [], pages = 0;
    do {
      if (++pages > 100) throw Error('DEV club list exceeded the page budget');
      const clubs = unwrap(await bounded(actor.list_clubs(after, 100), 'Club list read'), 'Club list read');
      for (const club of clubs) {
        if (club.is_active && club.deleted_at_ms.length === 0) found.push({ group: candidate.id, id: club.id, name: club.name });
      }
      after = clubs.length === 100 ? [clubs.at(-1).id] : [];
    } while (after.length);
  }
  assert.deepEqual(found, [{ group: TEST_CLUB.group, id: TEST_CLUB.id, name: TEST_CLUB.name }], 'DEV active-club inventory changed; stop before membership writes');
  return found;
}

const readGrants = async () => {
  const rows = unwrap(await bounded(clubActor.read_account_list_role_grants(TEST_CLUB.id), 'Club roster read'), 'Club roster read');
  return rows.map(row => ({ accountId: row.account_id, clubId: row.club[0] ?? null, teamId: row.team[0] ?? null }));
};
const readRemoved = async () => {
  const rows = unwrap(await bounded(clubActor.read_account_list_removed_members(TEST_CLUB.id), 'Removed-member read'), 'Removed-member read');
  return rows.filter(row => row.club === TEST_CLUB.id).map(row => row.user.toText());
};

// Every account, club, roster and removal read completes before plan review or
// the first mutation. No profile, deletion, team or administrator write exists.
const [accounts, clubs] = await Promise.all([readAccounts(), readActiveClubs()]);
const [grants, removed] = await Promise.all([readGrants(), readRemoved()]);
const plan = buildMembershipPlan({ accounts, grants, removed });
const result = await executeMembershipPlan({
  mode,
  confirmation: process.env.CONFIRMATION,
  expectedPlanHash: process.env.PLAN_HASH,
  plan,
  addMember: async target => {
    const reply = await bounded(clubActor.add_role_grant(Principal.fromText(target.principal), TEST_CLUB.id, MEMBER_ROLE, []), 'Membership add');
    unwrap(reply, 'Membership add');
  },
  readGrants,
});
const report = {
  schema: 1,
  environment: config.environment,
  mode,
  status: result.status,
  club: { id: TEST_CLUB.id, name: TEST_CLUB.name, group: TEST_CLUB.group, canister: clubCanisterId },
  role: MEMBER_ROLE,
  planHash: plan.planHash,
  totalAccounts: plan.totalAccounts,
  currentAccounts: plan.currentAccounts,
  deletedAccountsExcluded: plan.deletedAccounts,
  suspendedAccountsIncludedWithoutReactivation: plan.suspendedAccounts,
  existingMembershipsPreserved: plan.alreadyMembers,
  removedAccountsExcluded: plan.preservedRemovals,
  plannedAdditions: plan.targets.length,
  added: result.added,
  activeClubsChecked: clubs.length,
  profilesChanged: false,
  existingRolesRemoved: false,
  accountDeletionChanged: false,
  prodChanged: false,
};
if (process.env.REPORT_FILE) {
  fs.mkdirSync(path.dirname(process.env.REPORT_FILE), { recursive: true });
  fs.writeFileSync(process.env.REPORT_FILE, JSON.stringify(report, null, 2));
}
const summary = [
  `DEV test club: ${TEST_CLUB.name}`,
  `Mode: ${mode}; status: ${result.status}`,
  `Current accounts: ${plan.currentAccounts}; existing memberships: ${plan.alreadyMembers}`,
  `Planned additions: ${plan.targets.length}; added: ${result.added}`,
  `Deleted accounts excluded: ${plan.deletedAccounts}; removed accounts preserved: ${plan.preservedRemovals}`,
  `Checked plan SHA-256: ${plan.planHash}`,
  'Profiles, existing roles, deletion state and PROD were not changed.',
].join('\n') + '\n';
process.stdout.write(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
