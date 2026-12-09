import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { SCENARIOS, simulate, workload } from './simulate-vetkeys-cost.mjs';

const clubSizes = [1, 3, 5, 10, 20, 30];
const clubCounts = [25, 50, 100, 250, 500, 1000];
const publisherEcpmAud = [0.50, 1, 1.50, 2, 3, 4];
const displayedPerAdult = [30, 60, 90, 120, 180];
const recovery = 1.25;
const keyLifetimeDays = 30;
const chatFeatures = { dm: 'directMessage', team: 'teamMessage', group: 'groupMessage', club: 'clubMessage' };
const sum = values => values.reduce((total, value) => total + value, 0);

// Use one repeatedly opened scope per feature per account. Current native chat
// copies survive restarts and delegation renewal, and expire after 30 days.
// PII rates model one shared name and photo key and a fresh individual-name
// fallback. They leave adult/child and multi-audience attribution unresolved.
export function replayLaunch(trace, keepChatKeys, teamContextOnly) {
  const states = new Map();
  const paid = { directMessage: 0, teamMessage: 0, groupMessage: 0, clubMessage: 0,
    sharedNames: 0, individualNames: 0, photos: 0 };
  for (const event of trace) {
    if (!states.has(event.member) || event.reset) states.set(event.member, { memory: new Set(), storage: new Map() });
    const state = states.get(event.member);
    if (event.restart || event.renew) state.memory.clear();
    function open(feature, persist) {
      if (state.memory.has(feature)) return;
      state.memory.add(feature);
      const canStore = persist && event.canCache;
      if (canStore && state.storage.get(feature) > event.day) return;
      if (event.day >= 0) paid[feature]++;
      if (canStore) state.storage.set(feature, event.day + keyLifetimeDays);
    }
    for (const [activity, feature] of Object.entries(chatFeatures)) {
      if (teamContextOnly && (activity === 'club' || activity === 'group')) continue;
      if (event[activity]) open(feature, keepChatKeys);
    }
    if (event.names) open('sharedNames', true);
    if (event.photos) open('photos', true);
    if (event.individualNames && event.day >= 0) paid.individualNames++;
  }
  return paid;
}

function projection(trace, referenceTeams, priceAud, keepChatKeys, teamContextOnly) {
  const counts = replayLaunch(trace, keepChatKeys, teamContextOnly);
  const vetKeysAudPerTeam = Object.fromEntries(Object.entries(counts)
    .map(([feature, number]) => [feature, number * priceAud / referenceTeams]));
  return { counts, vetKeysAudPerTeam, totalVetKeysAudPerTeam: sum(Object.values(vetKeysAudPerTeam)) };
}

export function launchCostScenarios({
  engineRentAud, eligibleAdultsPerTeam = 15, otherVariableAudPerTeam = null, teamContextOnly = false,
  keyPriceAud,
}) {
  if (!Array.isArray(engineRentAud) || !engineRentAud.length || engineRentAud.some(value => !(Number.isFinite(value) && value >= 0)) ||
    !(Number.isFinite(eligibleAdultsPerTeam) && eligibleAdultsPerTeam >= 0) ||
    (otherVariableAudPerTeam !== null && !(Number.isFinite(otherVariableAudPerTeam) && otherVariableAudPerTeam >= 0)) ||
    (keyPriceAud !== undefined && !(Number.isFinite(keyPriceAud) && keyPriceAud >= 0))) {
    throw Error('Provide nonnegative engine rentals, eligible adults and any cost estimates');
  }
  const { teams, members, seed, days, modeledCostPerKeyAud } = simulate();
  const tariffAud = keyPriceAud ?? modeledCostPerKeyAud;
  const profiles = Object.entries(SCENARIOS).map(([usage, settings]) => {
    const firstMonth = workload(settings, { seed }).filter(event => event.day >= 0);
    const warmup = workload(settings, { seed: seed - 1 }).filter(event => event.day >= 0)
      .map(event => ({ ...event, day: event.day - days }));
    const steady = [...warmup, ...firstMonth];
    return {
      usage, dailyActivityProbability: settings.active,
      onboarding: projection(firstMonth, teams, tariffAud, true, teamContextOnly),
      steady: projection(steady, teams, tariffAud, true, teamContextOnly),
      steadyWithoutChatReuse: projection(steady, teams, tariffAud, false, teamContextOnly),
    };
  });
  const revenuePerTeam = publisherEcpmAud.flatMap(ecpm => displayedPerAdult.map(impressions => ({
    ecpm, impressions, monthlyAud: ecpm * impressions * eligibleAdultsPerTeam / 1000,
  })));
  const scenarios = profiles.flatMap(profile => ['onboarding', 'steady'].flatMap(phase => clubSizes.map(teamsPerClub => {
    const vetKeysAud = profile[phase].totalVetKeysAudPerTeam;
    const variableAud = vetKeysAud + (otherVariableAudPerTeam ?? 0);
    return {
      profile: profile.usage, phase, teamsPerClub, vetKeysAudPerClub: vetKeysAud * teamsPerClub,
      rentalCases: engineRentAud.map(engineAud => ({
        oneEngineRentAud: engineAud,
        scale: clubCounts.map(clubs => ({ clubs, activeTeams: clubs * teamsPerClub,
          modelledMonthlyCostAud: engineAud + clubs * teamsPerClub * variableAud })),
        thresholdSensitivity: revenuePerTeam.map(({ ecpm, impressions, monthlyAud }) => {
          const contribution = monthlyAud - variableAud * recovery;
          const clubs = contribution > 0 ? Math.max(1, Math.ceil(engineAud * recovery / (contribution * teamsPerClub))) : null;
          return { ecpm, impressions, clubs, teams: clubs === null ? null : clubs * teamsPerClub };
        }),
      })),
    };
  })));
  return {
    evidence: 'synthetic-offline', days, referenceTeams: teams, referenceAccounts: members,
    modelledCostPerKeyAud: tariffAud, eligibleAdultsPerTeam, otherVariableAudPerTeam, teamContextOnly,
    profiles, scenarios,
    limitations: [
      'Each rental case assumes one engine and all allowed teams active. Economic scenarios do not establish capacity.',
      'A null other variable cost makes totals and recovery thresholds optimistic lower bounds. Storage, proxy and bandwidth costs require separate evidence.',
      'Key counts use one scope per feature per account, a synthetic cache mix and linear team scaling. The team context option includes direct and team messages only. Repeated audience generations, more conversations and cross-team overlap can change counts.',
      'Individual-name fallbacks remain combined. Other private records and media are unpriced without evidence.',
      'Revenue uses displayed impressions. Apply match and show rates upstream when deriving impressions from requests.',
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    'engine-aud': { type: 'string', multiple: true }, 'eligible-adults': { type: 'string' },
    'other-per-team-aud': { type: 'string' }, 'team-context-only': { type: 'boolean' },
    'key-price-aud': { type: 'string' },
  } });
  console.log(JSON.stringify(launchCostScenarios({
    engineRentAud: values['engine-aud']?.map(Number),
    eligibleAdultsPerTeam: values['eligible-adults'] === undefined ? undefined : Number(values['eligible-adults']),
    otherVariableAudPerTeam: values['other-per-team-aud'] === undefined ? null : Number(values['other-per-team-aud']),
    teamContextOnly: values['team-context-only'],
    keyPriceAud: values['key-price-aud'] === undefined ? undefined : Number(values['key-price-aud']),
  }), null, 2));
}
