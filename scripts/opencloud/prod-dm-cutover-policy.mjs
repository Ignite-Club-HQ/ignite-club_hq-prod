import { PROPOSED_ROUTING } from '../prod-sign-in-routing-policy.mjs';

export const prodDatabase = 'https://yabcfiuntwqjwvschnji.supabase.co';

export function prodCutoverSettings(row, config) {
  const identity = config.shared.identity_access;
  const group = config.groups.find(group => group.id === row.scope);
  const display = { IGNITE_PRIVATE_CLUB_NAME_DISPLAY_RELEASE: '1' };
  const sharedChat = config.activation?.threadVetKeys === true ? { IGNITE_CHAT_VETKEYS_PROD: '1' } : {};
  const recovery = config.activation?.threadVetKeys === true && config.activation?.chatKeyReuse === true &&
    config.activation?.vetKeyRecovery === true ? { IGNITE_PII_RECOVERY_PROD: '1' } : {};
  switch (row.service) {
    case 'identity_access':
      return { ...display, IGNITE_SECURE_ADULT_NAME_SAVE_RELEASE: '1',
        IGNITE_SECURE_ADULT_NAME_PII: config.groups.find(group => group.id === 'g1').canisterIds.pii_access_control };
    case 'club_domain':
      return display;
    case 'messaging_domain':
      return { ...sharedChat, IGNITE_DM_VETKEYS_PROD: '1', IGNITE_DM_PII_AUTHORITY: group.canisterIds.pii_access_control };
    case 'pii_access_control':
      return { ...sharedChat, ...recovery, ...display, IGNITE_PRIVATE_PROFILE_IDENTITY: identity, IGNITE_SHARED_CLUB_NAME_ENFORCEMENT_RELEASE: '1',
        IGNITE_SECURE_ADULT_NAME_SAVE_RELEASE: '1', IGNITE_SECURE_ADULT_NAME_IDENTITY: identity,
        IGNITE_DM_VETKEYS_PROD: '1', IGNITE_DM_MESSAGING_AUTHORITY: group.canisterIds.messaging_domain };
    case 'notification_queue':
      return sharedChat;
    default:
      return {};
  }
}

export function verifyProdThreadBindings(rows, links) {
  for (const [service, expected] of Object.entries(links)) {
    const values = rows.filter(([field]) => field === service);
    if (!expected || values.length !== 1 || values[0][1] !== expected) throw Error('Missing or foreign PROD thread binding for ' + service);
  }
}

export function missingProdCutoverSettings(row, config, vars) {
  const dmService = ['messaging_domain', 'pii_access_control'].includes(row.service);
  if (dmService && (vars.get('IGNITE_ACCOUNT_ADMISSION_RELEASE') !== '1' ||
    vars.get('IGNITE_ACCOUNT_SERVICE_IDENTITY') !== config.shared.identity_access || vars.get('IGNITE_CLOUD_ENGINE') !== '1')) {
    throw Error('Missing PROD admission or engine binding for ' + row.name);
  }
  if (row.service === 'pii_access_control' && vars.get('VETKD_KEY_NAME') !== 'key_1') {
    throw Error('Unexpected PROD PII key setting for ' + row.name);
  }
  const missing = Object.entries(prodCutoverSettings(row, config)).filter(([key, value]) => {
    if (!vars.has(key)) return true;
    if (vars.get(key) !== value) throw Error('Conflicting PROD setting ' + row.name + ' ' + key);
    return false;
  });
  return Object.fromEntries(missing);
}

export function clubIdentityBinding(rows, identity) {
  const values = rows.filter(([field]) => field === 'identity_access');
  if (values.length !== 1) throw Error('Missing or duplicate PROD club identity readback');
  const current = values[0][1];
  if (current !== '' && current !== identity) throw Error('Foreign PROD club identity binding');
  return current === identity;
}

export async function verifyProdEmailRouting(database, publicKey, fetcher = fetch) {
  if (database !== prodDatabase || !publicKey) throw Error('Expected the PROD Supabase URL and public key');
  if (!publicKey.startsWith('sb_publishable_')) {
    const claims = JSON.parse(Buffer.from(publicKey.split('.')[1] ?? '', 'base64url').toString());
    if (claims.role !== 'anon' || claims.ref !== new URL(database).hostname.split('.')[0]) throw Error('Expected the PROD anonymous key');
  }
  const get = async path => {
    const response = await fetcher(database + path, { headers: { apikey: publicKey }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw Error('PROD email preflight failed with HTTP ' + response.status);
    return response.json();
  };
  const [auth, rows] = await Promise.all([
    get('/auth/v1/settings'),
    get('/rest/v1/app_settings?select=value&key=eq.backend_routing_config'),
  ]);
  if (auth?.external?.email !== true || !Array.isArray(rows) || rows.length !== 1) throw Error('PROD email settings unavailable');
  const value = typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value;
  if (!Array.isArray(value?.emailAuthClubs) || !PROPOSED_ROUTING.emailAuthClubs.every(
    club => value.emailAuthClubs.some(entry => entry?.id === club.id),
  )) throw Error('Bridgewater and Basket Range must both be routed to PROD email');
}
