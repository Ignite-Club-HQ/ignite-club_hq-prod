export function rewardAuthoritySettings(config) {
  if (config.environment !== 'opencloud-dev') throw Error('DEV rewards environment required');
  const settings = new Map();
  for (const { canisterIds: ids } of config.groups) {
    const services = [ids.club_points_domain, ids.club_domain, ids.events_domain, ids.notification_queue];
    if (services.some(id => !id || settings.has(id)) || new Set(services).size !== services.length) {
      throw Error('Distinct rewards authorities required for each DEV group');
    }
    settings.set(ids.club_points_domain, {
      IGNITE_REWARDS_EVENTS_CANISTER: ids.events_domain,
      IGNITE_REWARDS_QUEUE_CANISTER: ids.notification_queue,
    });
    for (const id of [ids.club_domain, ids.events_domain, ids.notification_queue]) {
      settings.set(id, { IGNITE_REWARDS_POINTS_CANISTER: ids.club_points_domain });
    }
  }
  return settings;
}
