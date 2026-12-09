import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const dayMs = 86_400_000;
const phases = ['onboarding', 'steady', 'quiet'];
const platforms = ['android', 'ios'];
const placements = ['home', 'chat-thread', 'media-header', 'schedule'];
const recurringCosts = ['engine', 'vetKeys', 'storage', 'bandwidth', 'otherInfrastructure'];
const counters = ['eligibleVisits', 'visibleSeconds', 'requests', 'matched', 'impressions', 'publisherRevenueAudCents'];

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

function utcDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Use UTC dates in YYYY-MM-DD format');
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw new Error('Invalid UTC date');
  return date.valueOf();
}

function rate(numerator, denominator) {
  return denominator === 0 ? null : numerator / denominator;
}

/** Reconcile a one-team pilot from aggregate exports without network access. */
export function evaluateFreePlanPilot(input) {
  exactObject(input, ['evidence', 'phase', 'startUtc', 'endUtc', 'cohort', 'costAudCents', 'delivery'], 'Pilot export');
  const { evidence, phase, startUtc, endUtc, cohort, costAudCents, delivery } = input;
  if (!['measured', 'rehearsal'].includes(evidence)) throw new Error('Evidence must be measured or rehearsal');
  if (!phases.includes(phase)) throw new Error('Unknown pilot phase');
  if (utcDay(endUtc) - utcDay(startUtc) !== 30 * dayMs) throw new Error('Use an exact 30-day UTC window with an exclusive end');

  exactObject(cohort, ['clubs', 'activeTeams', 'uniqueEligibleAdults'], 'Cohort');
  for (const [key, value] of Object.entries(cohort)) nonnegativeInteger(value, `cohort.${key}`);
  if (cohort.activeTeams > cohort.clubs) throw new Error('The one-team pilot cannot have more active teams than clubs');

  exactObject(costAudCents, [...recurringCosts, 'onboarding'], 'Infrastructure cost');
  for (const [key, value] of Object.entries(costAudCents)) nonnegativeInteger(value, `costAudCents.${key}`);
  const recurringAudCents = total(recurringCosts.map(key => costAudCents[key]), 'Total recurring cost');
  const infrastructureAudCents = total([recurringAudCents, costAudCents.onboarding], 'Total infrastructure cost');
  const targetAudCents = total([infrastructureAudCents, Math.ceil(infrastructureAudCents / 4)], 'Buffered infrastructure target');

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
    for (const field of counters) nonnegativeInteger(row[field], `delivery.${field}`);
    if (row.matched > row.requests || row.impressions > row.matched) throw new Error(`Invalid request funnel for ${key}`);
    if (row.publisherRevenueAudCents > 0 && row.impressions === 0) throw new Error(`Revenue without impressions for ${key}`);
  }

  const totals = Object.fromEntries(counters.map(key => [key, total(delivery.map(row => row[key]), `Total ${key}`)]));
  const { requests, matched, impressions, publisherRevenueAudCents } = totals;
  if (cohort.uniqueEligibleAdults === 0 && requests > 0) throw new Error('Ad requests require an eligible adult cohort');

  return {
    evidence,
    phase,
    startUtc,
    endUtc,
    cohort,
    delivery,
    totals,
    matchRate: rate(matched, requests),
    showRate: rate(impressions, matched),
    impressionsPerEligibleAdult: rate(impressions, cohort.uniqueEligibleAdults),
    publisherEcpmAud: impressions === 0 ? null : (publisherRevenueAudCents / impressions) * 10,
    recurringAudCents,
    onboardingAudCents: costAudCents.onboarding,
    targetAudCents,
    surplusAfterBufferAudCents: publisherRevenueAudCents - targetAudCents,
    meetsMeasuredCostTarget: evidence === 'measured' && cohort.activeTeams > 0 &&
      impressions > 0 && infrastructureAudCents > 0 && publisherRevenueAudCents >= targetAudCents,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node scripts/free-plan-pilot.mjs <aggregate-export.json>');
    const raw = readFileSync(process.argv[2], 'utf8');
    let input;
    try { input = JSON.parse(raw); } catch { throw new Error('Invalid JSON aggregate export'); }
    console.log(JSON.stringify(evaluateFreePlanPilot(input), null, 2));
  } catch (error) {
    console.error(error.code ? 'Could not read the aggregate export' : error.message);
    process.exitCode = 1;
  }
}
