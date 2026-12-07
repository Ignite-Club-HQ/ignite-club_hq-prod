export const PAUL_PROD_PRINCIPAL = 'uuq6o-np4vy-sv6o7-ongim-26u3l-uje3n-abouz-7fi33-fwbkk-np27z-rae';
export const ADMIN_TARGETS = Object.freeze({ identity: 'wb3hl-byaaa-aaaai-ayeqa-cai', insights: ['wiymx-xqaaa-aaaai-ayerq-cai', 'vylgr-lqaaa-aaaai-ayezq-cai'], club: 'tbeh7-5qaaa-aaaai-ayenq-cai' });
// App-wide grants on club_domain use this scope label; isAppAdmin ignores the club.
export const APP_ADMIN_SCOPE = 'app';

export const WEBSITE_ADS_PUBLISHER_PROD_PRINCIPAL = 'plco5-k62zc-mmlzx-colat-yfchd-jzxpf-cf4up-dikww-zwl76-7pu56-3qe';
export const WEBSITE_ADS_PUBLISHER_INSIGHTS = Object.freeze([
  'ejo6i-ryaaa-aaac5-aaefa-cai',
  'g2r5i-zaaaa-aaac5-aaelq-cai',
]);
const OPENCLOUD_ADMIN_PRINCIPALS = Object.freeze({
  dev: Object.freeze({ paul: 'ixboh-zq5lj-7t6yy-4m27e-qbj6a-fjjwu-jcmo6-ajjyh-jigrx-vyu2g-oae' }),
  prod: Object.freeze({
    paul: '7mjx5-fakc7-3ue3o-ef4tt-4txr6-pavps-rvfxc-z57pr-475k7-2wm4x-lae',
    website_ads_publisher: WEBSITE_ADS_PUBLISHER_PROD_PRINCIPAL,
  }),
});

export function resolveOpenCloudAdminPrincipal(environment, subject = 'paul') {
  const principal = OPENCLOUD_ADMIN_PRINCIPALS[environment]?.[subject];
  if (!principal) throw Error('Approved OpenCloud admin subject and target required');
  return principal;
}

export function selectExactActiveAccount(rows, principal) {
  const matches = rows.filter(row => row.principals.some(p => p.toText() === principal));
  if (matches.length !== 1 || !('Active' in matches[0].status)) throw Error('Exactly one active existing account required');
  return matches[0];
}

export function selectPaulAccount(rows, principal) {
  if (principal !== PAUL_PROD_PRINCIPAL) throw Error('Only the owner-approved production login is supported');
  return selectExactActiveAccount(rows, principal);
}
export function hasGlobalAdmin(row) {
  return row.roles.some(r => r.role === 'app_admin' && r.club.length === 0 && r.team.length === 0 && r.site_id.length === 0);
}
export async function alignAdmin({ principal, action, confirmation, readAccount, readAdmins, grantIdentity, grantInsights, readClubAdmin, grantClub }) {
  if (!['check', 'grant'].includes(action)) throw Error('Only check or grant supported');
  if (action === 'grant' && confirmation !== 'GRANT PAUL PROD APP ADMIN') throw Error('Exact owner confirmation required');
  const account = selectPaulAccount(await readAccount(principal), principal);
  const before = await Promise.all(ADMIN_TARGETS.insights.map(readAdmins));
  if (action === 'grant') {
    if (!hasGlobalAdmin(account)) await grantIdentity(account.account_id);
    for (let i = 0; i < before.length; i++) {
      if (!before[i].includes(principal)) await grantInsights(ADMIN_TARGETS.insights[i], principal);
    }
    if (!(await readClubAdmin(principal))) await grantClub(principal);
  }
  const final = selectPaulAccount(await readAccount(principal), principal);
  if (final.account_id !== account.account_id) throw Error('Account association changed; stop');
  const admins = await Promise.all(ADMIN_TARGETS.insights.map(readAdmins));
  const result = { accountId: final.account_id, identityAdmin: hasGlobalAdmin(final), insightsAdmins: admins.map(list => list.includes(principal)), clubAdmin: await readClubAdmin(principal), action };
  if (action === 'grant' && (!result.identityAdmin || result.insightsAdmins.some(x => !x) || !result.clubAdmin)) throw Error('Admin grant readback incomplete; inspect before retry');
  return result;
}

// The website publisher is an ad-management-only recipient. This path has no
// club or messaging adapters, so it cannot widen those permissions by accident.
export async function alignWebsiteAdsPublisher({ action, insightIds, readAccount, registerAccount, readAdmins, grantIdentity, grantInsights }) {
  if (!['check', 'grant'].includes(action)) throw Error('Only check or grant supported');
  if (JSON.stringify(insightIds) !== JSON.stringify(WEBSITE_ADS_PUBLISHER_INSIGHTS)) {
    throw Error('Exact PROD website-ads insights inventory required');
  }
  const principal = WEBSITE_ADS_PUBLISHER_PROD_PRINCIPAL;
  let rows = await readAccount(principal);
  if (action === 'grant' && !rows.some(row => row.principals.some(p => p.toText() === principal))) {
    // register_account is caller-only, so the fixed publisher must sign this
    // first admission itself. The governor performs only the later role grants.
    await registerAccount();
    rows = await readAccount(principal);
  }
  const account = selectExactActiveAccount(rows, principal);
  const before = await Promise.all(insightIds.map(readAdmins));
  if (action === 'grant') {
    // Identity admission must exist before either insights service checks it.
    if (!hasGlobalAdmin(account)) await grantIdentity(account.account_id);
    for (let i = 0; i < before.length; i++) {
      if (!before[i].includes(principal)) await grantInsights(insightIds[i], principal);
    }
  }
  const final = selectExactActiveAccount(await readAccount(principal), principal);
  if (final.account_id !== account.account_id) throw Error('Account association changed; stop');
  const admins = await Promise.all(insightIds.map(readAdmins));
  const result = {
    subject: 'website_ads_publisher',
    accountId: final.account_id,
    identityAdmin: hasGlobalAdmin(final),
    insightsAdmins: admins.map(list => list.includes(principal)),
    adManagementOnly: true,
    action,
  };
  if (action === 'grant' && (!result.identityAdmin || result.insightsAdmins.some(x => !x))) {
    throw Error('Publisher admin grant readback incomplete; inspect before retry');
  }
  return result;
}
