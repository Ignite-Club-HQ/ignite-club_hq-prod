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

export function threadCutoverSettings(config) {
  const dm = dmCutoverSettings(config);
  if (config.activation?.threadVetKeys !== true) return new Map();
  const queues = [['g1', 'gxejc-2iaaa-aaac5-aadxq-cai'], ['g2', 'fouiy-qaaaa-aaac5-aad6a-cai']];
  for (const [group, queue] of queues) {
    if (config.groups.find(row => row.id === group)?.canisterIds.notification_queue !== queue) throw Error('Pinned DEV thread notification queue required');
  }
  return new Map([...dm.keys(), ...queues.map(([, queue]) => queue)].map(id => [id, { IGNITE_CHAT_VETKEYS_DEV: '1' }]));
}
