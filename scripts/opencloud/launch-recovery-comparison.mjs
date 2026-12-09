import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { replayLaunch } from './launch-cost-scenarios.mjs';
import { SCENARIOS, simulate, workload } from './simulate-vetkeys-cost.mjs';

export const targetRecovery = 1.25;
export const clubSizes = [1, 3, 5];
const localKeyDays = 30;
const formats = {
  nativeCache: undefined,
  portableRecovery: { versionedNames: false, versionedPhotoShare: 0 },
  versionedHalfGallery: { versionedNames: true, versionedPhotoShare: 0.5 },
  versionedFullGallery: { versionedNames: true, versionedPhotoShare: 1 },
  nativeThreadCopiesOnly: { versionedNames: false, versionedPhotoShare: 0, portableThreads: true },
  hypotheticalNativeThreadCopies: { versionedNames: true, versionedPhotoShare: 1, portableThreads: true },
};

function replayCombined(trace, recoveryDays, { versionedNames, versionedPhotoShare, portableThreads }) {
  const states = new Map();
  const paid = {
    dmWrappingKey: 0, teamMessage: 0, groupMessage: 0, clubMessage: 0,
    piiRecoveryKey: 0, sharedNames: 0, individualNames: 0, photos: 0,
  };
  for (const event of trace) {
    if (!states.has(event.member)) {
      states.set(event.member, { memory: new Set(), local: new Map(), portableCopies: new Set() });
    }
    const state = states.get(event.member);
    if (event.reset) state.local.clear();
    if (event.reset || event.restart || event.renew) state.memory.clear();

    function cached(feature, days, onMiss) {
      if (state.memory.has(feature)) return;
      state.memory.add(feature);
      if (event.canCache && state.local.get(feature) > event.day) return;
      onMiss();
      if (event.canCache) state.local.set(feature, event.day + days);
    }
    function count(feature) {
      if (event.day >= 0) paid[feature]++;
    }
    function openRoot(feature) {
      cached(feature, recoveryDays, () => count(feature));
    }
    function portableCopy(feature) {
      cached(feature, localKeyDays, () => {
        // The relay must still authorise the stored copy before it is opened.
        if (event.canCache && state.portableCopies.has(feature)) {
          openRoot('piiRecoveryKey');
          return;
        }
        count(feature);
        if (event.canCache) {
          openRoot('piiRecoveryKey');
          state.portableCopies.add(feature);
        }
      });
    }

    if (event.dm) openRoot('dmWrappingKey');
    for (const [activity, feature] of [['team', 'teamMessage'], ['group', 'groupMessage'], ['club', 'clubMessage']]) {
      if (!event[activity]) continue;
      if (portableThreads) portableCopy(feature);
      else cached(feature, localKeyDays, () => count(feature));
    }
    if (event.names) {
      if (versionedNames) openRoot('piiRecoveryKey');
      else portableCopy('sharedNames');
    }
    if (event.photos) {
      // Deterministic mixture of historical and versioned gallery reads.
      const versioned = (event.member * 31 + (event.day + 1000) * 17) % 100 < versionedPhotoShare * 100;
      if (versioned) openRoot('piiRecoveryKey');
      else portableCopy('photos');
    }
    if (event.individualNames) count('individualNames');
  }
  return paid;
}

function createWindows(settings, seed, days, recoveryDays) {
  const onboarding = workload(settings, { seed }).filter(event => event.day >= 0);
  const storageByMember = new Map(onboarding.map(event => [event.member, event.canCache]));
  const warmed = [];
  for (let month = Math.ceil(recoveryDays / days); month > 0; month--) {
    for (const event of workload(settings, { seed: seed - month })) {
      if (event.day >= 0) warmed.push({
        ...event, day: event.day - month * days,
        canCache: storageByMember.get(event.member) ?? event.canCache,
      });
    }
  }
  return { onboarding, steady: [...warmed, ...onboarding] };
}

export function compareRecoveryLaunch({
  engineAud, keyAud, clubs = 50, eligibleAdultsPerTeam = 15, impressionsPerAdult = 120, publisherEcpmAud = 2,
  individualNameHitRate = 0,
}) {
  const { teams, members, seed, days, recoveryDays, modeledCostPerKeyAud } = simulate();
  const tariff = keyAud ?? modeledCostPerKeyAud;
  if (![engineAud, tariff, eligibleAdultsPerTeam, impressionsPerAdult, publisherEcpmAud].every(value => Number.isFinite(value) && value >= 0)
    || !Number.isSafeInteger(clubs) || clubs < 1) throw Error('Supply nonnegative costs and ad inputs, and a positive club count');
  if (!Number.isFinite(individualNameHitRate) || individualNameHitRate < 0 || individualNameHitRate > 1) {
    throw Error('Individual-name hit rate must be between 0 and 1');
  }
  const monthlyRevenuePerTeam = eligibleAdultsPerTeam * impressionsPerAdult * publisherEcpmAud / 1000;
  const scenarios = [];
  for (const [profile, settings] of Object.entries(SCENARIOS)) {
    const windows = createWindows(settings, seed, days, recoveryDays);
    for (const [phase, trace] of Object.entries(windows)) {
      for (const [format, options] of Object.entries(formats)) {
        const derivations = options ? replayCombined(trace, recoveryDays, options) : replayLaunch(trace, true, false);
        // Only the warmed DEV native estimates receive credit for the new roster paths.
        if (phase === 'steady' && options?.portableThreads) derivations.individualNames *= 1 - individualNameHitRate;
        const derivationsPerTeam = Object.values(derivations).reduce((sum, count) => sum + count, 0) / teams;
        const vetKeysAudPerTeam = derivationsPerTeam * tariff;
        const plans = clubSizes.map(teamsPerClub => {
          const rentAndVetKeysAudPerClub = engineAud / clubs + vetKeysAudPerTeam * teamsPerClub;
          const neededPerTeam = rentAndVetKeysAudPerClub * targetRecovery / teamsPerClub;
          const yieldContribution = monthlyRevenuePerTeam - vetKeysAudPerTeam * targetRecovery;
          const adRevenueAudPerClub = monthlyRevenuePerTeam * teamsPerClub;
          return { teamsPerClub, rentAndVetKeysAudPerClub, requiredAdRevenuePerTeamAud: neededPerTeam,
            adRevenueAudPerClub, monthlyContributionAudPerClub: adRevenueAudPerClub - rentAndVetKeysAudPerClub,
            costRecoveryRatio: rentAndVetKeysAudPerClub > 0 ? adRevenueAudPerClub / rentAndVetKeysAudPerClub : null,
            requiredPublisherEcpmAud: eligibleAdultsPerTeam && impressionsPerAdult ?
              neededPerTeam * 1000 / (eligibleAdultsPerTeam * impressionsPerAdult) : null,
            requiredImpressionsPerAdult: eligibleAdultsPerTeam && publisherEcpmAud ?
              Math.ceil(neededPerTeam * 1000 / (eligibleAdultsPerTeam * publisherEcpmAud)) : null,
            minimumClubsAtForecastYield: yieldContribution > 0 ?
              Math.max(1, Math.ceil(engineAud * targetRecovery / (yieldContribution * teamsPerClub))) : null,
          };
        });
        scenarios.push({ profile, phase, format, derivations, derivationsPerTeam, vetKeysAudPerTeam, plans });
      }
    }
  }
  return {
    evidence: 'synthetic-offline', inputs: { engineAud, keyAud: tariff, clubs, eligibleAdultsPerTeam,
      impressionsPerAdult, publisherEcpmAud, monthlyRevenuePerTeam, individualNameHitRate, recoveryDays, referenceTeams: teams, referenceAccounts: members },
    scenarios,
    limitations: [
      'Each case assumes one engine and scales team activity linearly. Storage, bandwidth, proxy overhead and other unpriced infrastructure remain outside the estimates.',
      'Portable recovery models account-wrapped new DMs, native shared-thread keys and existing authenticated copies for legacy shared names and photos. Production rollout and existing DM mix require separate evidence.',
      'Versioned cases assume shared club names have versioned records and specify the share of gallery reads on the new format. Unconverted gallery traffic retains its paid paths.',
      'The optional individual-name hit rate is a sensitivity for the warmed DEV native cases. The workload has no roster record identities, inbox-only visits or recovery-vault contention, so the baseline credits none of those savings.',
      'The native thread rehearsal uses account recovery for shared native threads. The chat-only estimate keeps legacy names and gallery. The full estimate also assumes versioned names and complete gallery coverage. Neither estimate establishes live savings.',
      'Existing copies are assumed available after a local device reset. Audience checks remain required. Real key rotations, historical DM key mix, roster overlap and partial copy coverage can raise costs.',
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    'engine-aud': { type: 'string' }, 'key-aud': { type: 'string' }, clubs: { type: 'string' },
    'eligible-adults': { type: 'string' }, 'ads-per-adult': { type: 'string' }, 'ecpm-aud': { type: 'string' },
    'individual-name-hit-rate': { type: 'string' },
  } });
  const number = name => values[name] === undefined ? undefined : Number(values[name]);
  console.log(JSON.stringify(compareRecoveryLaunch({ engineAud: number('engine-aud'),
    keyAud: number('key-aud'), clubs: number('clubs'), eligibleAdultsPerTeam: number('eligible-adults'),
    impressionsPerAdult: number('ads-per-adult'), publisherEcpmAud: number('ecpm-aud'),
    individualNameHitRate: number('individual-name-hit-rate') }), null, 2));
}
