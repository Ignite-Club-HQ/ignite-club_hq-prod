import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAUL_PROD_PRINCIPAL as principal,
  ADMIN_TARGETS,
  WEBSITE_ADS_PUBLISHER_PROD_PRINCIPAL as publisher,
  WEBSITE_ADS_PUBLISHER_INSIGHTS,
  selectPaulAccount,
  selectExactActiveAccount,
  resolveOpenCloudAdminPrincipal,
  alignAdmin,
  alignWebsiteAdsPublisher,
} from './prod-app-admin-policy.mjs';
const row = () => ({ account_id: 'existing-paul-account', status: { Active: null }, principals: [{ toText: () => principal }], roles: [] });
test('only the exact authorised production login is accepted', () => {
  assert.equal(selectPaulAccount([row()], principal).account_id, 'existing-paul-account');
  assert.throws(() => selectPaulAccount([row()], 'another-login'));
});
test('missing duplicate and suspended accounts cannot receive grants', () => {
  assert.throws(() => selectPaulAccount([], principal));
  assert.throws(() => selectPaulAccount([row(), row()], principal));
  assert.throws(() => selectPaulAccount([{ ...row(), status: { Suspended: null } }], principal));
});
function setup() {
  let club = false; const account = row(), admins = new Map(ADMIN_TARGETS.insights.map(id => [id, []])), writes = [];
  return { writes, principal, confirmation: 'GRANT PAUL PROD APP ADMIN', readAccount: async () => [account], readAdmins: async id => admins.get(id),
    grantIdentity: async id => { writes.push(['identity', id]); account.roles.push({ role: 'app_admin', club: [], team: [], site_id: [] }); },
    grantInsights: async (id, p) => { writes.push([id, p]); admins.get(id).push(p); },
    readClubAdmin: async () => club, grantClub: async p => { writes.push(['club', p]); club = true; } };
}
test('check performs no permission writes', async () => {
  const s = setup(); const r = await alignAdmin({ ...s, action: 'check' });
  assert.equal(r.identityAdmin, false); assert.deepEqual(s.writes, []);
});
test('grant changes only existing account and both production admin lists; repeat is a no-op', async () => {
  const s = setup(); const r = await alignAdmin({ ...s, action: 'grant' });
  assert.equal(r.identityAdmin, true); assert.deepEqual(r.insightsAdmins, [true, true]);
  assert.deepEqual(s.writes, [['identity', 'existing-paul-account'], ...ADMIN_TARGETS.insights.map(id => [id, principal]), ['club', principal]]);
  assert.equal(r.clubAdmin, true);
  await alignAdmin({ ...s, action: 'grant' }); assert.equal(s.writes.length, 4);
});
test('grant requires exact confirmation and verifies readback', async () => {
  const s = setup(); await assert.rejects(alignAdmin({ ...s, action: 'grant', confirmation: '' })); assert.equal(s.writes.length, 0);
  await assert.rejects(alignAdmin({ ...s, action: 'grant', grantIdentity: async () => {} }), /readback incomplete/);
});
test('grant fails when the club service readback stays negative', async () => {
  const s = setup(); await assert.rejects(alignAdmin({ ...s, action: 'grant', grantClub: async () => {} }), /readback incomplete/);
});

test('OpenCloud recipients are fixed and the publisher is PROD-only', () => {
  assert.equal(resolveOpenCloudAdminPrincipal('dev'), 'ixboh-zq5lj-7t6yy-4m27e-qbj6a-fjjwu-jcmo6-ajjyh-jigrx-vyu2g-oae');
  assert.equal(resolveOpenCloudAdminPrincipal('prod'), '7mjx5-fakc7-3ue3o-ef4tt-4txr6-pavps-rvfxc-z57pr-475k7-2wm4x-lae');
  assert.equal(resolveOpenCloudAdminPrincipal('prod', 'website_ads_publisher'), publisher);
  assert.throws(() => resolveOpenCloudAdminPrincipal('dev', 'website_ads_publisher'));
  assert.throws(() => resolveOpenCloudAdminPrincipal('prod', 'arbitrary_principal'));
});

function publisherSetup({ fresh = false } = {}) {
  const account = { account_id: 'publisher-account', status: { Active: null }, principals: [{ toText: () => publisher }], roles: [] };
  const rows = fresh ? [] : [account];
  const admins = new Map(WEBSITE_ADS_PUBLISHER_INSIGHTS.map(id => [id, []]));
  const writes = [];
  return {
    writes,
    insightIds: [...WEBSITE_ADS_PUBLISHER_INSIGHTS],
    readAccount: async () => rows,
    registerAccount: async () => { writes.push(['register', publisher]); rows.push(account); },
    readAdmins: async id => admins.get(id),
    grantIdentity: async id => {
      writes.push(['identity', id]);
      account.roles.push({ role: 'app_admin', club: [], team: [], site_id: [] });
    },
    grantInsights: async (id, p) => { writes.push([id, p]); admins.get(id).push(p); },
    readClubAdmin: async () => { throw Error('Publisher must not read club admin access'); },
    grantClub: async () => { throw Error('Publisher must not receive club access'); },
    grantMessaging: async () => { throw Error('Publisher must not receive messaging access'); },
  };
}

test('publisher check is read-only and grant admits identity before both ad services', async () => {
  const s = publisherSetup();
  const checked = await alignWebsiteAdsPublisher({ ...s, action: 'check' });
  assert.equal(checked.identityAdmin, false);
  assert.equal(checked.adManagementOnly, true);
  assert.deepEqual(s.writes, []);

  const granted = await alignWebsiteAdsPublisher({ ...s, action: 'grant' });
  assert.equal(granted.identityAdmin, true);
  assert.deepEqual(granted.insightsAdmins, [true, true]);
  assert.deepEqual(s.writes, [
    ['identity', 'publisher-account'],
    [WEBSITE_ADS_PUBLISHER_INSIGHTS[0], publisher],
    [WEBSITE_ADS_PUBLISHER_INSIGHTS[1], publisher],
  ]);
  await alignWebsiteAdsPublisher({ ...s, action: 'grant' });
  assert.equal(s.writes.length, 3);
});

test('fresh publisher registers itself before identity and ad-service grants', async () => {
  const s = publisherSetup({ fresh: true });
  const granted = await alignWebsiteAdsPublisher({ ...s, action: 'grant' });
  assert.equal(granted.identityAdmin, true);
  assert.deepEqual(s.writes, [
    ['register', publisher],
    ['identity', 'publisher-account'],
    [WEBSITE_ADS_PUBLISHER_INSIGHTS[0], publisher],
    [WEBSITE_ADS_PUBLISHER_INSIGHTS[1], publisher],
  ]);
});

test('publisher grant refuses a changed insights inventory', async () => {
  const s = publisherSetup();
  await assert.rejects(alignWebsiteAdsPublisher({ ...s, action: 'grant', insightIds: [WEBSITE_ADS_PUBLISHER_INSIGHTS[0]] }), /exact PROD website-ads insights inventory/i);
  assert.deepEqual(s.writes, []);
});

test('publisher grant requires one active account and verifies both ad-service readbacks', async () => {
  for (const rows of [[], [{ account_id: 'a', status: { Active: null }, principals: [{ toText: () => publisher }], roles: [] }, { account_id: 'b', status: { Active: null }, principals: [{ toText: () => publisher }], roles: [] }]]) {
    assert.throws(() => selectExactActiveAccount(rows, publisher));
  }
  const s = publisherSetup();
  await assert.rejects(alignWebsiteAdsPublisher({ ...s, action: 'grant', grantInsights: async () => {} }), /readback incomplete/);
});
