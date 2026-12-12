import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import adMobPlacements from '../frontend/native/admob-placements.json' with { type: 'json' };

const dayMs = 86_400_000;
const phases = ['onboarding', 'steady', 'quiet'];
const platforms = ['android', 'ios'];
const placements = Object.keys(adMobPlacements);
const supportedTeamLimits = [1, 3, 5, 10, 20, 30];
const optionalFields = ['reportType', 'teamLimitPerClub', 'scope', 'vetKeysUsage'];
const openCloudFreeScopes = ['opencloud-dev-free', 'opencloud-prod-free'];
const recurringCosts = ['engine', 'vetKeys', 'storage', 'bandwidth', 'otherInfrastructure'];
const nonEngineCosts = recurringCosts.filter(key => key !== 'engine');
const counters = ['eligibleVisits', 'visibleSeconds', 'requests', 'matched', 'impressions', 'publisherRevenueAudCents'];
const optionalCounters = ['eligibleVisits', 'visibleSeconds'];

function exactObject(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new Error(`${label} must contain exactly ${keys.join(', ')}`);
  }
}

function nonnegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} must be a nonnegative safe integer`);
  return value;
}

function total(values, label) {
  return nonnegativeInteger(values.reduce((sum, value) => sum + value, 0), label);
}

function costTotal(values, label) {
  return values.includes(null) ? null : total(values, label);
}

function utcDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Use UTC dates in YYYY-MM-DD format');
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw new Error('Invalid UTC date');
  return date.valueOf();
}

function rate(numerator, denominator) {
  return numerator === null || denominator === null || denominator === 0 ? null : numerator / denominator;
}

function reconcileVetKeysUsage(usage, { scope, evidence, startUtc, endUtc, settledAudCents }) {
  if (usage === null) return null;
  exactObject(usage, ['scope', 'evidence', 'startUtc', 'endUtc', 'submitted', 'confirmed', 'attributionUnknown'], 'vetKeys usage');
  if (!scope || usage.scope !== scope || usage.evidence !== evidence || usage.startUtc !== startUtc || usage.endUtc !== endUtc) {
    throw new Error('vetKeys usage must match the report scope, evidence and UTC window');
  }
  const { submitted, confirmed, attributionUnknown } = usage;
  for (const field of ['submitted', 'confirmed', 'attributionUnknown']) {
    nonnegativeInteger(usage[field], `vetKeysUsage.${field}`);
  }
  if (confirmed > submitted || attributionUnknown > submitted) throw new Error('Invalid vetKeys usage totals');
  if (submitted === 0 && settledAudCents > 0) throw new Error('Positive settled vetKeys cost cannot match zero submitted requests');
  return {
    ...usage,
    settlementUnknown: submitted - confirmed,
    settledAudCentsPerConfirmedDerivation: confirmed === submitted && attributionUnknown === 0
      ? rate(settledAudCents, confirmed) : null,
  };
}

/** Reconcile aggregate costs and, when available, advertising delivery. */
export function evaluateFreePlanPilot(input) {
  const optional = optionalFields.filter(key => input && Object.hasOwn(input, key));
  exactObject(input, ['evidence', 'phase', 'startUtc', 'endUtc', 'cohort', 'costAudCents', 'delivery', ...optional], 'Cohort export');
  const { evidence, phase, startUtc, endUtc, cohort, costAudCents, delivery,
    reportType = 'ad-performance', teamLimitPerClub = 1, scope = null, vetKeysUsage = null } = input;
  if (!['measured', 'rehearsal'].includes(evidence)) throw new Error('Evidence must be measured or rehearsal');
  if (!phases.includes(phase)) throw new Error('Unknown cohort phase');
  if (!['ad-performance', 'infrastructure-only'].includes(reportType)) throw new Error('Unknown report type');
  const infrastructureOnly = reportType === 'infrastructure-only';
  if (!supportedTeamLimits.includes(teamLimitPerClub)) throw new Error('Unknown team limit per club');
  if (scope !== null && !openCloudFreeScopes.includes(scope)) throw new Error('Unknown OpenCloud Free measurement scope');
  const endDay = utcDay(endUtc);
  if (endDay - utcDay(startUtc) !== 30 * dayMs) throw new Error('Use an exact 30-day UTC window with an exclusive end');
  if (evidence === 'measured' && endDay > Date.now()) throw new Error('Measured reports require a completed UTC window');

  exactObject(cohort, ['clubs', 'activeTeams', 'uniqueEligibleAdults'], 'Cohort');
  for (const [key, value] of Object.entries(cohort)) {
    if (value === null && (infrastructureOnly || key === 'uniqueEligibleAdults')) continue;
    nonnegativeInteger(value, `cohort.${key}`);
  }
  if (cohort.activeTeams !== null && cohort.clubs !== null &&
      BigInt(cohort.activeTeams) > BigInt(cohort.clubs) * BigInt(teamLimitPerClub)) {
    throw new Error(teamLimitPerClub === 1
      ? 'The one-team cohort cannot have more active teams than clubs'
      : 'Aggregate active teams exceed the stated team limit per club');
  }

  const costFields = [...recurringCosts, 'onboarding'];
  exactObject(costAudCents, costFields, 'Infrastructure cost');
  for (const [key, value] of Object.entries(costAudCents)) {
    if (value === null && infrastructureOnly) continue;
    nonnegativeInteger(value, `costAudCents.${key}`);
  }
  const nonEngineRecurringAudCents = costTotal(nonEngineCosts.map(key => costAudCents[key]), 'Total non-engine recurring cost');
  const recurringAudCents = costTotal([costAudCents.engine, nonEngineRecurringAudCents], 'Total recurring cost');
  const infrastructureAudCents = costTotal([recurringAudCents, costAudCents.onboarding], 'Total infrastructure cost');
  const targetAudCents = infrastructureAudCents === null ? null
    : total([infrastructureAudCents, Math.ceil(infrastructureAudCents / 4)], 'Buffered infrastructure target');
  const reconciledVetKeys = reconcileVetKeysUsage(vetKeysUsage, { scope, evidence, startUtc, endUtc, settledAudCents: costAudCents.vetKeys });
  const common = {
    evidence, phase, startUtc, endUtc, cohort, delivery, reportType, teamLimitPerClub, scope,
    costAudCents, recurringAudCents, infrastructureAudCents,
    engineAudCents: costAudCents.engine,
    nonEngineRecurringAudCents,
    recurringAudCentsPerActiveTeam: rate(recurringAudCents, cohort.activeTeams),
    nonEngineRecurringAudCentsPerActiveTeam: rate(nonEngineRecurringAudCents, cohort.activeTeams),
    onboardingAudCents: costAudCents.onboarding,
    targetAudCents,
    eligibleAdultsPerActiveTeam: rate(cohort.uniqueEligibleAdults, cohort.activeTeams),
    recurringAudCentsPerEligibleAdult: rate(recurringAudCents, cohort.uniqueEligibleAdults),
    vetKeysUsage: reconciledVetKeys,
  };

  if (infrastructureOnly) {
    if (!Array.isArray(delivery) || delivery.length !== 0) {
      throw new Error('An infrastructure-only report requires an empty delivery array');
    }
    return {
      ...common,
      missingCosts: costFields.filter(key => costAudCents[key] === null),
      missingCohortCounts: Object.keys(cohort).filter(key => cohort[key] === null),
      totals: null, matchRate: null, showRate: null, impressionsPerEligibleAdult: null,
      publisherEcpmAud: null, surplusAfterBufferAudCents: null, meetsMeasuredCostTarget: false,
      publisherRevenueAudCentsPerEligibleAdult: null, surplusBeforeBufferAudCents: null,
      costRecoveryRatio: null, requiredPublisherEcpmAud: null, additionalImpressionsAtCurrentEcpm: null,
      placementPerformance: [],
    };
  }

  if (!Array.isArray(delivery) || delivery.length === 0 || delivery.length > platforms.length * placements.length) {
    throw new Error('Expected one aggregate delivery row per measured platform and placement');
  }
  const seen = new Set();
  for (const row of delivery) {
    exactObject(row, ['platform', 'placement', ...counters], 'Delivery row');
    if (!platforms.includes(row.platform) || !placements.includes(row.placement)) throw new Error('Unknown delivery platform or placement');
    const key = `${row.platform}/${row.placement}`;
    if (seen.has(key)) throw new Error(`Duplicate delivery row for ${key}`);
    seen.add(key);
    for (const field of counters) {
      if (row[field] === null && optionalCounters.includes(field)) continue;
      nonnegativeInteger(row[field], `delivery.${field}`);
    }
    if (row.matched > row.requests || row.impressions > row.matched) throw new Error(`Invalid request funnel for ${key}`);
    if (row.publisherRevenueAudCents > 0 && row.impressions === 0) throw new Error(`Revenue without impressions for ${key}`);
  }

  const totals = Object.fromEntries(counters.map(key => [key, costTotal(delivery.map(row => row[key]), `Total ${key}`)]));
  const { requests, matched, impressions, publisherRevenueAudCents } = totals;
  if (cohort.uniqueEligibleAdults === 0 && requests > 0) throw new Error('Ad requests require an eligible adult cohort');
  const surplusAfterBufferAudCents = publisherRevenueAudCents - targetAudCents;

  return {
    ...common,
    totals,
    matchRate: rate(matched, requests),
    showRate: rate(impressions, matched),
    impressionsPerEligibleAdult: rate(impressions, cohort.uniqueEligibleAdults),
    publisherRevenueAudCentsPerEligibleAdult: rate(publisherRevenueAudCents, cohort.uniqueEligibleAdults),
    surplusBeforeBufferAudCents: publisherRevenueAudCents - infrastructureAudCents,
    publisherEcpmAud: impressions === 0 ? null : (publisherRevenueAudCents / impressions) * 10,
    costRecoveryRatio: rate(publisherRevenueAudCents, infrastructureAudCents),
    requiredPublisherEcpmAud: impressions === 0 ? null : (targetAudCents / impressions) * 10,
    additionalImpressionsAtCurrentEcpm: publisherRevenueAudCents === 0 ? null
      : Math.ceil(Math.max(0, -surplusAfterBufferAudCents) / publisherRevenueAudCents * impressions),
    placementPerformance: delivery.map(row => ({
      ...row,
      matchRate: rate(row.matched, row.requests),
      showRate: rate(row.impressions, row.matched),
      publisherEcpmAud: row.impressions === 0 ? null : (row.publisherRevenueAudCents / row.impressions) * 10,
    })),
    surplusAfterBufferAudCents,
    meetsMeasuredCostTarget: evidence === 'measured' && cohort.activeTeams > 0 &&
      cohort.uniqueEligibleAdults > 0 && impressions > 0 && infrastructureAudCents > 0 && surplusAfterBufferAudCents >= 0,
  };
}

/** Compare matched reporting windows and distinguish yield from audience growth. */
export function compareAdMobYield(baselineInput, currentInput) {
  const baseline = evaluateFreePlanPilot(baselineInput);
  const current = evaluateFreePlanPilot(currentInput);
  if (!baseline.totals || !current.totals || !baseline.scope ||
      baseline.scope !== current.scope || baseline.evidence !== current.evidence ||
      baseline.phase !== current.phase || baseline.teamLimitPerClub !== current.teamLimitPerClub ||
      baseline.endUtc > current.startUtc) {
    throw new Error('Use non-overlapping ad performance windows with the same scope, evidence, phase and team allowance');
  }
  const uplift = (before, after) => before > 0 && after !== null ? after / before - 1 : null;
  const revenuePerAdultChange = uplift(baseline.publisherRevenueAudCentsPerEligibleAdult, current.publisherRevenueAudCentsPerEligibleAdult);
  const canCompare = revenuePerAdultChange !== null;
  const beforeAdults = baseline.cohort.uniqueEligibleAdults;
  const afterAdults = current.cohort.uniqueEligibleAdults;
  const beforeRevenue = baseline.totals.publisherRevenueAudCents;
  const afterRevenue = current.totals.publisherRevenueAudCents;
  return {
    scope: current.scope,
    evidence: current.evidence,
    target: 0.2,
    totalRevenueChange: uplift(beforeRevenue, afterRevenue),
    revenuePerAdultChange,
    impressionsPerAdultChange: uplift(baseline.impressionsPerEligibleAdult, current.impressionsPerEligibleAdult),
    publisherEcpmChange: uplift(baseline.publisherEcpmAud, current.publisherEcpmAud),
    meetsMeasuredYieldTarget: current.evidence === 'measured' && canCompare &&
      BigInt(afterRevenue) * BigInt(beforeAdults) * 5n >= BigInt(beforeRevenue) * BigInt(afterAdults) * 6n,
    baseline,
    current,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [first, second, ...extra] = process.argv.slice(2);
    if (!first || extra.length) throw new Error('Usage: node scripts/free-plan-pilot.mjs <aggregate-export.json> [current-export.json]');
    const readExport = file => {
      const raw = readFileSync(file, 'utf8');
      try { return JSON.parse(raw); } catch { throw new Error('Invalid JSON aggregate export'); }
    };
    const report = second ? compareAdMobYield(readExport(first), readExport(second)) : evaluateFreePlanPilot(readExport(first));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.code ? 'Could not read the aggregate export' : error.message);
    process.exitCode = 1;
  }
}
