import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { clubSizes, compareRecoveryLaunch, targetRecovery } from './launch-recovery-comparison.mjs';

const scale = [25, 50, 100, 250, 500, 1000];

export function freePlanEngineSensitivity({ engineAud, keyAud, testedTeamsPerEngine, otherAudPerTeam = 0 }) {
  if (!Number.isSafeInteger(testedTeamsPerEngine) || testedTeamsPerEngine < 7 ||
      !Number.isFinite(otherAudPerTeam) || otherAudPerTeam < 0) {
    throw Error('Provide a tested-limit assumption of at least seven teams and a nonnegative cost per team');
  }
  const replay = compareRecoveryLaunch({ engineAud, keyAud });
  const { monthlyRevenuePerTeam, eligibleAdultsPerTeam, impressionsPerAdult } = replay.inputs;
  const impressionsPerTeam = eligibleAdultsPerTeam * impressionsPerAdult;
  const recoveryModes = replay.scenarios.filter(row => row.profile === 'typical' &&
    ['nativeCache', 'hypotheticalNativeThreadCopies'].includes(row.format));

  const plans = clubSizes.map(teamsPerClub => {
    const prepareAtClubs = Math.ceil(7 * testedTeamsPerEngine / (10 * teamsPerClub));
    const maxClubsPerEngine = Math.floor(4 * testedTeamsPerEngine / (5 * teamsPerClub));
    const stages = scale.map(clubs => {
      const teams = clubs * teamsPerClub;
      const engines = Math.ceil(clubs / maxClubsPerEngine);
      const rentAud = engines * engineAud;
      const revenueAud = teams * monthlyRevenuePerTeam;
      const otherAud = teams * otherAudPerTeam;
      const budgetAtTarget = revenueAud / targetRecovery;
      const scenarios = recoveryModes.map(row => {
        const vetKeysAud = teams * row.vetKeysAudPerTeam;
        const costAud = rentAud + vetKeysAud + otherAud;
        const adRevenueTargetAud = costAud * targetRecovery;
        return {
          format: row.format, phase: row.phase, vetKeysAud, costAud,
          monthlySurplusAud: revenueAud - costAud,
          surplusAtRecoveryTargetAud: revenueAud - adRevenueTargetAud,
          requiredPublisherEcpmAud: adRevenueTargetAud * 1000 / (teams * impressionsPerTeam),
          maximumTotalRentAtTargetAud: budgetAtTarget - vetKeysAud - otherAud,
          maximumKeyTariffAtTargetAud: (budgetAtTarget - rentAud - otherAud) / (teams * row.derivationsPerTeam),
        };
      });
      return { clubs, teams, engines, rentAud, revenueAud, otherAud, scenarios };
    });
    return { teamsPerClub, prepareAtClubs, maxClubsPerEngine, stages };
  });

  return {
    evidence: 'synthetic-offline',
    inputs: { engineAud, keyAud: replay.inputs.keyAud, testedTeamsPerEngine, otherAudPerTeam,
      eligibleAdultsPerTeam, impressionsPerAdult, publisherEcpmAud: replay.inputs.publisherEcpmAud, targetRecovery },
    limitations: [
      'The team limit is a scenario input that assumes equivalent workloads. Live opening and rollover use the tightest verified resource limit.',
      'Clubs fill engines in whole groups. This comparison does not migrate clubs or split teams across engines.',
      'The native prototype scenario assumes full versioned gallery coverage. Returning devices already have recovery copies available.',
      'Costs include rent, modeled vetKeys and any manual allowance supplied for other variable costs. The results do not establish a provider price or tier capacity.',
    ],
    plans,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    'engine-aud': { type: 'string' }, 'key-aud': { type: 'string' }, 'tested-teams-per-engine': { type: 'string' },
    'other-per-team-aud': { type: 'string' },
  } });
  const number = name => values[name] === undefined ? undefined : Number(values[name]);
  const result = freePlanEngineSensitivity({
    engineAud: number('engine-aud'), keyAud: number('key-aud'), testedTeamsPerEngine: number('tested-teams-per-engine'),
    otherAudPerTeam: number('other-per-team-aud'),
  });
  console.log(JSON.stringify(result, null, 2));
}
