import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareRecoveryLaunch } from './launch-recovery-comparison.mjs';

const inputs = { engineAud: 144.14, keyAud: 26_153_846_153 / 1e12 / 0.4902 };
const select = (result, format, phase) => result.scenarios.find(row => row.profile === 'typical' && row.format === format && row.phase === phase);

test('uses the same activity window while preserving individual names and legacy gallery traffic', () => {
  const report = compareRecoveryLaunch(inputs);
  const current = select(report, 'nativeCache', 'steady');
  const portable = select(report, 'portableRecovery', 'steady');
  const partial = select(report, 'versionedHalfGallery', 'steady');
  const complete = select(report, 'versionedFullGallery', 'steady');
  const chatOnly = select(report, 'nativeThreadCopiesOnly', 'steady');
  const nativeExtension = select(report, 'hypotheticalNativeThreadCopies', 'steady');
  assert.ok(select(report, 'portableRecovery', 'onboarding').derivationsPerTeam > select(report, 'nativeCache', 'onboarding').derivationsPerTeam);
  assert.ok(portable.derivationsPerTeam < current.derivationsPerTeam);
  assert.equal(portable.derivations.teamMessage, current.derivations.teamMessage);
  assert.ok(partial.derivations.photos > 0);
  assert.equal(complete.derivations.photos, 0);
  assert.equal(complete.derivations.individualNames, current.derivations.individualNames);
  assert.equal(chatOnly.derivations.teamMessage, nativeExtension.derivations.teamMessage);
  assert.equal(chatOnly.derivations.sharedNames, portable.derivations.sharedNames);
  assert.equal(chatOnly.derivations.photos, portable.derivations.photos);
  assert.ok(nativeExtension.derivationsPerTeam < chatOnly.derivationsPerTeam);
  assert.ok(nativeExtension.derivations.teamMessage < complete.derivations.teamMessage);
});

test('calculates required ad yield for one-, three- and five-team clubs and retains uneconomic cases', () => {
  const report = compareRecoveryLaunch(inputs);
  const existing = select(report, 'portableRecovery', 'steady');
  const extension = select(report, 'hypotheticalNativeThreadCopies', 'steady');
  assert.deepEqual(existing.plans.map(row => row.teamsPerClub), [1, 3, 5]);
  assert.ok(existing.plans.every(row => row.minimumClubsAtForecastYield === null));
  const [one, three, five] = extension.plans;
  assert.ok(one.requiredPublisherEcpmAud > three.requiredPublisherEcpmAud);
  assert.ok(three.requiredPublisherEcpmAud > five.requiredPublisherEcpmAud);
  assert.equal(five.requiredImpressionsPerAdult, Math.ceil(five.requiredAdRevenuePerTeamAud * 1000 / (15 * 2)));
  assert.ok(five.minimumClubsAtForecastYield > report.inputs.clubs);
  const largerTariff = select(compareRecoveryLaunch({ ...inputs, keyAud: 30_000_000_000 / 1e12 / 0.4902 }),
    'hypotheticalNativeThreadCopies', 'steady');
  assert.deepEqual(largerTariff.derivations, extension.derivations);
  assert.ok(largerTariff.plans[2].minimumClubsAtForecastYield > five.minimumClubsAtForecastYield);
});

test('shows a roster hit-rate sensitivity at 90 ads without changing unrelated or cold derivations', () => {
  const adInputs = { ...inputs, engineAud: 150, eligibleAdultsPerTeam: 12, impressionsPerAdult: 90 };
  const baseline = compareRecoveryLaunch(adInputs);
  const sensitivity = compareRecoveryLaunch({ ...adInputs, individualNameHitRate: 0.5 });
  const warmed = select(baseline, 'nativeThreadCopiesOnly', 'steady');
  const improved = select(sensitivity, 'nativeThreadCopiesOnly', 'steady');
  assert.equal(improved.derivationsPerTeam, 40);
  assert.equal(improved.derivations.individualNames, warmed.derivations.individualNames / 2);
  assert.equal(improved.derivations.teamMessage, warmed.derivations.teamMessage);
  assert.equal(improved.derivations.piiRecoveryKey, warmed.derivations.piiRecoveryKey);
  assert.deepEqual(select(sensitivity, 'nativeThreadCopiesOnly', 'onboarding'), select(baseline, 'nativeThreadCopiesOnly', 'onboarding'));
  assert.deepEqual(select(sensitivity, 'nativeCache', 'steady'), select(baseline, 'nativeCache', 'steady'));
  assert.equal(improved.plans[2].adRevenueAudPerClub, 10.8);
  assert.equal(improved.plans[2].monthlyContributionAudPerClub,
    improved.plans[2].adRevenueAudPerClub - improved.plans[2].rentAndVetKeysAudPerClub);
  assert.throws(() => compareRecoveryLaunch({ ...adInputs, individualNameHitRate: 1.1 }), /hit rate/);
});
