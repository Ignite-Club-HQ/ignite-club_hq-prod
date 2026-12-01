const identity = 'h5lly-yyaaa-aaac5-aadqq-cai';
const pairs = [
  ['g1', 'gzgek-byaaa-aaac5-aadwq-cai', 'ekzhk-jaaaa-aaac5-aadya-cai'],
  ['g2', 'f4s7b-4qaaa-aaac5-aad5a-cai', 'fjvom-5yaaa-aaac5-aad6q-cai'],
];

export function dmCutoverSettings(config) {
  if (config.environment !== 'opencloud-dev' || config.shared.identity_access !== identity) {
    throw Error('Pinned DEV DM identity required');
  }
  const settings = new Map();
  for (const [group, messaging, pii] of pairs) {
    const canisters = config.groups.find(row => row.id === group)?.canisterIds;
    if (canisters?.messaging_domain !== messaging || canisters.pii_access_control !== pii) {
      throw Error('Pinned DEV DM canister pair required');
    }
    settings.set(messaging, { IGNITE_DM_VETKEYS_DEV: '1', IGNITE_DM_PII_AUTHORITY: pii });
    settings.set(pii, { IGNITE_DM_VETKEYS_DEV: '1', IGNITE_DM_MESSAGING_AUTHORITY: messaging });
  }
  return settings;
}
