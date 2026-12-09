import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchCostScenarios } from './launch-cost-scenarios.mjs';

const inputs = { engineRentAud: [120, 250] };

test('keeps chat scopes separate and treats native key reuse as a conditional saving', () => {
  const full = launchCostScenarios(inputs).profiles.find(row => row.usage === 'typical');
  const team = launchCostScenarios({ ...inputs, teamContextOnly: true }).profiles.find(row => row.usage === 'typical');
  const saved = full.steadyWithoutChatReuse.totalVetKeysAudPerTeam - full.steady.totalVetKeysAudPerTeam;
  assert.ok(saved > 0);
  assert.ok(full.steady.counts.directMessage > 0 && full.steady.counts.teamMessage > 0);
  assert.ok(full.steady.counts.groupMessage > 0 && full.steady.counts.clubMessage > 0);
  assert.equal(team.steady.counts.groupMessage, 0);
  assert.equal(team.steady.counts.clubMessage, 0);
  assert.equal(team.steady.counts.photos, full.steady.counts.photos);
  assert.equal(team.steady.counts.sharedNames, full.steady.counts.sharedNames);
  const freeDerivation = launchCostScenarios({ ...inputs, keyPriceAud: 0 }).profiles.find(row => row.usage === 'typical');
  assert.deepEqual(freeDerivation.steady.counts, full.steady.counts);
  assert.equal(freeDerivation.steady.totalVetKeysAudPerTeam, 0);
});

test('separates single-engine cost from activity, rounds by clubs and preserves uneconomic cases', () => {
  const report = launchCostScenarios(inputs);
  assert.deepEqual([...new Set(report.scenarios.map(row => row.teamsPerClub))], [1, 3, 5, 10, 20, 30]);
  const row = report.scenarios.find(entry => entry.profile === 'typical' && entry.phase === 'steady' && entry.teamsPerClub === 5);
  const [lower, higher] = row.rentalCases;
  assert.equal(lower.scale.at(-1).activeTeams, 5000);
  assert.equal(higher.scale[0].modelledMonthlyCostAud - lower.scale[0].modelledMonthlyCostAud, 130);
  const threshold = (rent, ecpm, impressions) => rent.thresholdSensitivity.find(entry => entry.ecpm === ecpm && entry.impressions === impressions);
  assert.equal(threshold(lower, 2, 120).clubs, null);
  const highYield = threshold(lower, 4, 180);
  assert.equal(highYield.teams, highYield.clubs * 5);
  assert.ok(threshold(higher, 4, 180).clubs >= highYield.clubs);
});
