import assert from 'node:assert/strict';
import { test } from 'node:test';
import { profitability, reconcileBill } from './opencloud/vetkeys-profitability.mjs';

test('uses current catalog revenue and includes Free, each product and both Platinum extras', () => {
  const { plans } = profitability();
  assert.equal(plans.length, 13);
  const [free, team, football] = plans;
  assert.equal(free.monthly, 0);
  assert.equal(free.seats, 1);
  assert.ok(free.monthlyContributionUsd.every(value => value < 0));
  assert.equal(team.annualMonthlyUsd, 13.25);
  assert.equal(football.monthly, 20);
  assert.equal(team.base.existingDmAndPii.vetKeysUsd, free.base.existingDmAndPii.vetKeysUsd);
  const platinum = plans.find(row => row.name === 'Ignite Football Pro Platinum + 5 seats');
  assert.equal(platinum.monthly, 335);
  assert.equal(platinum.seats, 25);
  assert.ok(platinum.upgraded.existingDmAndPii.directUsd[0] > platinum.base.existingDmAndPii.directUsd[0]);
  assert.ok(platinum.base.devPortableRecoverySteady.vetKeysUsd < platinum.base.existingDmAndPii.vetKeysUsd);
});

test('varies active team use, fixed hosting occupancy and background demand independently', () => {
  const selectGold = inputs => profitability(inputs).plans.find(row => row.name === 'Ignite Pro Gold');
  const full = selectGold({});
  const half = selectGold({ activeShare: 0.5 });
  const fewerClubs = selectGold({ clubsPerEngine: 12 });
  assert.equal(half.activeTeams, 5);
  assert.ok(half.base.existingDmAndPii.vetKeysUsd < full.base.existingDmAndPii.vetKeysUsd);
  assert.equal(fewerClubs.base.existingDmAndPii.vetKeysUsd, full.base.existingDmAndPii.vetKeysUsd);
  assert.ok(fewerClubs.base.existingDmAndPii.directUsd[0] > full.base.existingDmAndPii.directUsd[0]);
  assert.ok(selectGold({ usage: 'busy' }).base.existingDmAndPii.vetKeysUsd > full.base.existingDmAndPii.vetKeysUsd);
  assert.throws(() => profitability({ activeShare: -0.1 }), /valid active-team share/);
});

test('uses an observed rate only on a matching fully settled and attributed fixture', () => {
  const report = { startUtc: '2026-11-01', days: 30, submitted: '10',
    features: [{ feature: 'direct_message', submitted: '10', confirmed: '10', attributionUnknown: '0' }] };
  const bill = { startUtc: report.startUtc, days: 30, currency: 'USD', evidence: 'Synthetic test bill', settledVetKeysUsd: 0.4 };
  assert.equal(reconcileBill(report, bill).observedUsdPerDerivation, 0.04);
  assert.equal(reconcileBill({ ...report, features: [{ ...report.features[0], attributionUnknown: '1' }] }, bill).observedUsdPerDerivation, null);
  assert.equal(reconcileBill({ ...report, features: [{ ...report.features[0], confirmed: '9' }] }, bill).observedUsdPerDerivation, null);
  assert.throws(() => reconcileBill(report, { ...bill, currency: 'AUD' }), /matching 30-day/);
  assert.throws(() => reconcileBill({ ...report, submitted: '11' }, bill), /cannot be reconciled/);
});
