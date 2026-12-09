import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateFreePlanPilot } from './free-plan-pilot.mjs';

function sample() {
  return {
    evidence: 'measured',
    phase: 'steady',
    startUtc: '2026-11-01',
    endUtc: '2026-12-01',
    cohort: { clubs: 25, activeTeams: 24, uniqueEligibleAdults: 75 },
    costAudCents: { engine: 500, vetKeys: 200, storage: 50, bandwidth: 51, otherInfrastructure: 100, onboarding: 100 },
    delivery: [
      { platform: 'android', placement: 'home', eligibleVisits: 450, visibleSeconds: 27000, requests: 1000,
        matched: 800, impressions: 600, publisherRevenueAudCents: 1400 },
      { platform: 'ios', placement: 'home', eligibleVisits: 200, visibleSeconds: 12000, requests: 500,
        matched: 400, impressions: 300, publisherRevenueAudCents: 600 },
    ],
  };
}

test('reconciles the funnel and buffer against one deduplicated cohort', () => {
  const report = evaluateFreePlanPilot(sample());
  assert.equal(report.recurringAudCents, 901);
  assert.equal(report.onboardingAudCents, 100);
  assert.equal(report.targetAudCents, 1252);
  assert.equal(report.surplusAfterBufferAudCents, 748);
  assert.equal(report.matchRate, 0.8);
  assert.equal(report.showRate, 0.75);
  assert.equal(report.impressionsPerEligibleAdult, 12);
  assert.equal(report.publisherEcpmAud, 2000 / 900 * 10);
  assert.equal(report.eligibleAdultsPerActiveTeam, 75 / 24);
  assert.equal(report.costRecoveryRatio, 2000 / 1001);
  assert.equal(report.requiredPublisherEcpmAud, 1252 / 900 * 10);
  assert.equal(report.additionalImpressionsAtCurrentEcpm, 0);
  assert.equal(report.placementPerformance[0].publisherEcpmAud, 1400 / 600 * 10);
  assert.equal(report.meetsMeasuredCostTarget, true);
});

test('leaves unobserved rates blank and separates rehearsal from measured break-even', () => {
  const rehearsal = sample();
  rehearsal.evidence = 'rehearsal';
  assert.equal(evaluateFreePlanPilot(rehearsal).meetsMeasuredCostTarget, false);

  const quiet = sample();
  quiet.phase = 'quiet';
  quiet.cohort.uniqueEligibleAdults = 0;
  quiet.delivery = [{ platform: 'ios', placement: 'home', eligibleVisits: 0, visibleSeconds: 0, requests: 0,
    matched: 0, impressions: 0, publisherRevenueAudCents: 0 }];
  const report = evaluateFreePlanPilot(quiet);
  assert.equal(report.matchRate, null);
  assert.equal(report.showRate, null);
  assert.equal(report.publisherEcpmAud, null);
  assert.equal(report.impressionsPerEligibleAdult, null);
  assert.equal(report.meetsMeasuredCostTarget, false);
});

test('rejects identifying fields, missing costs and invalid one-team populations', () => {
  const identifying = sample();
  identifying.delivery[0].accountId = 'example-account';
  assert.throws(() => evaluateFreePlanPilot(identifying), /Delivery row must contain exactly/);
  const incomplete = sample();
  delete incomplete.costAudCents.vetKeys;
  assert.throws(() => evaluateFreePlanPilot(incomplete), /Infrastructure cost must contain exactly/);
  const invalidTeams = sample();
  invalidTeams.cohort.activeTeams = 26;
  assert.throws(() => evaluateFreePlanPilot(invalidTeams), /more active teams than clubs/);
});

test('rejects duplicate delivery segments, impossible funnels and incomplete periods', () => {
  const duplicate = sample();
  duplicate.delivery[1].platform = 'android';
  assert.throws(() => evaluateFreePlanPilot(duplicate), /Duplicate delivery row/);
  const funnel = sample();
  funnel.delivery[1].impressions = 401;
  assert.throws(() => evaluateFreePlanPilot(funnel), /Invalid request funnel/);
  const noAudience = sample();
  noAudience.cohort.uniqueEligibleAdults = 0;
  assert.throws(() => evaluateFreePlanPilot(noAudience), /eligible adult cohort/);
  const short = sample();
  short.endUtc = '2026-11-30';
  assert.throws(() => evaluateFreePlanPilot(short), /exact 30-day UTC window/);
  const future = { ...sample(), startUtc: '2999-01-01', endUtc: '2999-01-31' };
  assert.throws(() => evaluateFreePlanPilot(future), /completed UTC window/);
  assert.equal(evaluateFreePlanPilot({ ...future, evidence: 'rehearsal' }).meetsMeasuredCostTarget, false);
});

test('reconciles infrastructure costs before ad usage is available', () => {
  const input = sample();
  input.reportType = 'infrastructure-only';
  input.teamLimitPerClub = 5;
  input.cohort.activeTeams = 100;
  input.cohort.uniqueEligibleAdults = null;
  input.delivery = [];
  const report = evaluateFreePlanPilot(input);
  assert.equal(report.recurringAudCents, 901);
  assert.equal(report.engineAudCents, 500);
  assert.equal(report.nonEngineRecurringAudCents, 401);
  assert.equal(report.recurringAudCentsPerActiveTeam, 9.01);
  assert.equal(report.nonEngineRecurringAudCentsPerActiveTeam, 4.01);
  assert.equal(report.targetAudCents, 1252);
  assert.equal(report.totals, null);
  assert.equal(report.surplusAfterBufferAudCents, null);
  assert.equal(report.meetsMeasuredCostTarget, false);
  assert.throws(() => evaluateFreePlanPilot({ ...input, delivery: sample().delivery }), /empty delivery array/);
  assert.throws(() => evaluateFreePlanPilot({ ...input, reportType: 'ad-performance' }), /aggregate delivery row/);
});

test('reports the revenue gap from delivery and settled costs with unknown audience or visibility', () => {
  const input = sample();
  input.cohort.uniqueEligibleAdults = null;
  input.delivery[0].visibleSeconds = null;
  input.delivery[0].eligibleVisits = null;
  input.delivery[0].publisherRevenueAudCents = 300;
  const report = evaluateFreePlanPilot(input);
  assert.equal(report.totals.visibleSeconds, null);
  assert.equal(report.totals.eligibleVisits, null);
  assert.equal(report.eligibleAdultsPerActiveTeam, null);
  assert.equal(report.impressionsPerEligibleAdult, null);
  assert.equal(report.surplusAfterBufferAudCents, -352);
  assert.equal(report.additionalImpressionsAtCurrentEcpm, 352);
  assert.equal(report.meetsMeasuredCostTarget, false);
  input.delivery[0].publisherRevenueAudCents = 1400;
  assert.equal(evaluateFreePlanPilot(input).meetsMeasuredCostTarget, false);
});

test('accepts larger stated team limits and current placement labels', () => {
  const input = sample();
  input.teamLimitPerClub = 30;
  input.cohort.activeTeams = 750;
  input.delivery[0].placement = 'media-feed';
  input.delivery[1].placement = 'event-detail';
  assert.equal(evaluateFreePlanPilot(input).meetsMeasuredCostTarget, true);
  assert.throws(() => evaluateFreePlanPilot({ ...input, teamLimitPerClub: 20 }), /exceed the stated team limit/);
  assert.throws(() => evaluateFreePlanPilot({ ...input, teamLimitPerClub: 99 }), /Unknown team limit/);
});

test('reports a partial infrastructure close without treating unknown costs or teams as zero', () => {
  const input = { ...sample(), reportType: 'infrastructure-only', delivery: [] };
  input.costAudCents.engine = null;
  input.costAudCents.storage = 0;
  input.cohort.activeTeams = null;
  const report = evaluateFreePlanPilot(input);
  assert.deepEqual(report.missingCosts, ['engine']);
  assert.deepEqual(report.missingCohortCounts, ['activeTeams']);
  assert.equal(report.costAudCents.storage, 0);
  assert.equal(report.nonEngineRecurringAudCents, 351);
  assert.equal(report.recurringAudCents, null);
  assert.equal(report.nonEngineRecurringAudCentsPerActiveTeam, null);
  assert.equal(report.recurringAudCentsPerActiveTeam, null);
  assert.equal(report.targetAudCents, null);
  assert.equal(report.meetsMeasuredCostTarget, false);
  input.cohort.activeTeams = 24;
  assert.equal(evaluateFreePlanPilot(input).nonEngineRecurringAudCentsPerActiveTeam, 351 / 24);
  assert.throws(() => evaluateFreePlanPilot({
    ...input, reportType: 'ad-performance', delivery: sample().delivery,
  }), /costAudCents.engine/);
});
