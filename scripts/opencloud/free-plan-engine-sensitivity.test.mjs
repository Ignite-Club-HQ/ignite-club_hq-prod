import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freePlanEngineSensitivity } from './free-plan-engine-sensitivity.mjs';

const inputs = { engineAud: 144.14, keyAud: 0.0533534193247654 };
const fiveTeamPlan = report => report.plans.find(plan => plan.teamsPerClub === 5);
const atFifty = plan => plan.stages.find(stage => stage.clubs === 50);
const returningDevices = stage => stage.scenarios.find(row => row.format === 'hypotheticalNativeThreadCopies' && row.phase === 'steady');
const cents = value => Math.round(value * 100);

test('rounds capacity thresholds in whole clubs and allocates additional engine rent when needed', () => {
  const one = freePlanEngineSensitivity({ ...inputs, testedTeamsPerEngine: 313 });
  const two = freePlanEngineSensitivity({ ...inputs, testedTeamsPerEngine: 250 });
  assert.deepEqual(one.plans.map(plan => plan.teamsPerClub), [1, 3, 5]);
  const highCapacity = fiveTeamPlan(one);
  const lowCapacity = fiveTeamPlan(two);
  assert.deepEqual([highCapacity.prepareAtClubs, highCapacity.maxClubsPerEngine], [44, 50]);
  assert.deepEqual([lowCapacity.prepareAtClubs, lowCapacity.maxClubsPerEngine], [35, 40]);
  assert.equal(atFifty(highCapacity).engines, 1);
  assert.equal(atFifty(lowCapacity).engines, 2);
  assert.equal(atFifty(lowCapacity).revenueAud, 900);
  assert.equal(cents(returningDevices(atFifty(highCapacity)).monthlySurplusAud), 13_963);
  assert.equal(cents(returningDevices(atFifty(lowCapacity)).monthlySurplusAud), -451);
});

test('adds an explicit recurring cost allowance to both break-even and the recovery buffer', () => {
  const base = { ...inputs, testedTeamsPerEngine: 313 };
  const existing = returningDevices(atFifty(fiveTeamPlan(freePlanEngineSensitivity(base))));
  const adjusted = returningDevices(atFifty(fiveTeamPlan(freePlanEngineSensitivity({ ...base, otherAudPerTeam: 0.25 }))));
  assert.equal(cents(adjusted.costAud - existing.costAud), 6250);
  assert.equal(cents(existing.surplusAtRecoveryTargetAud - adjusted.surplusAtRecoveryTargetAud), 7813);
  assert.ok(adjusted.maximumKeyTariffAtTargetAud < existing.maximumKeyTariffAtTargetAud);
  assert.throws(() => freePlanEngineSensitivity({ ...base, testedTeamsPerEngine: 5 }), /tested-limit assumption/);
});
