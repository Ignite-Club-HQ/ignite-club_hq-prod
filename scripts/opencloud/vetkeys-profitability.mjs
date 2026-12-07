import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  CLUB_PLAN_NAMES, CLUB_PLAN_ORDER, CLUB_PRICING, FREE_PLAN_NAME, PRODUCT_NAMES, TEAM_PRICING,
  clubQuote, mediaAllowance,
} from '../../frontend/src/lib/subscriptionPlans.ts';
import { simulate } from './simulate-vetkeys-cost.mjs';

const usd = number => Number(number.toFixed(2));
const priceRange = (cost, bills) => bills.map(bill => usd(cost + bill));
const revenueAfter = (revenue, costs) => costs.toReversed().map(cost => usd(revenue - cost));

function catalog(extraTeams) {
  const plans = [{ name: FREE_PLAN_NAME, seats: 1, monthly: 0, annual: 0, mediaBytes: mediaAllowance(null).limitBytes }];
  for (const [tier, price] of [['pro', TEAM_PRICING.pro], ['pro_football', TEAM_PRICING.proFootball]]) {
    plans.push({ name: tier === 'pro' ? 'Team Pro' : 'Team Football Pro', seats: 1, ...price,
      mediaBytes: mediaAllowance(null, { is_pro: true }).limitBytes });
  }
  for (const [tier, pricing] of [['pro', CLUB_PRICING.pro], ['pro_football', CLUB_PRICING.proFootball]]) {
    for (const plan of CLUB_PLAN_ORDER) {
      const shared = { name: `${PRODUCT_NAMES[tier]} ${CLUB_PLAN_NAMES[plan]}`,
        mediaBytes: mediaAllowance({ is_pro: true }).limitBytes };
      plans.push({ ...shared, seats: pricing[plan].teamLimit, monthly: pricing[plan].monthly, annual: pricing[plan].annual });
      if (plan === 'standard' && extraTeams > 0) {
        const monthly = clubQuote(tier, plan, extraTeams, false);
        plans.push({ ...shared, name: `${shared.name} + ${extraTeams} seats`, seats: monthly.teamLimit,
          monthly: monthly.amount, annual: clubQuote(tier, plan, extraTeams, true).amount });
      }
    }
  }
  return plans;
}

function scenarioCosts(stages, factor, price, hosting) {
  return Object.fromEntries(Object.entries(stages).map(([stage, bins]) => {
    const counts = Object.fromEntries(Object.entries(bins).map(([k, v]) => [k, Number((v * factor).toFixed(1))]));
    const total = Object.values(bins).reduce((sum, n) => sum + n, 0) * factor;
    return [stage, {
      extrapolatedDerivations: counts,
      vetKeysUsd: usd(total * price),
      directUsd: priceRange(total * price, hosting),
    }];
  }));
}

export function profitability({ clubsPerEngine = 25, activeShare = 1, engineMultiplier = 2, extraTeams = 5, usage = 'typical' } = {}) {
  if (!(activeShare > 0 && activeShare <= 1) || !Number.isFinite(engineMultiplier) || engineMultiplier < 1 ||
      !Number.isSafeInteger(extraTeams) || extraTeams < 0 || extraTeams > 99_980) {
    throw new Error('Provide a valid active-team share, engine cost multiplier and Platinum seat count');
  }
  const replay = simulate({ clubsPerEngine });
  const trace = replay.scenarios.find(row => row.name === usage);
  if (!trace) throw new Error('Usage must be light, typical or busy');
  const costPerKey = replay.modeledCostPerKeyUsd;
  const cases = {
    existingDmAndPii: trace.currentDmOnly.paid,
    devPortableRecoveryFirstMonth: trace.recoveryDmOnlyFirstMonth.paid,
    devPortableRecoverySteady: trace.recoveryDmOnlySteady.paid,
    migratedAllChatSteady: trace.versionedAllChatsSteady.paid,
  };
  const hosting = (multiplier, factor) => replay.engineBudgetUsd.map((bill, index) =>
    bill * multiplier / clubsPerEngine + (index === 1 ? replay.photoEgressHighUsd * factor : 0));
  const plans = catalog(extraTeams).map(plan => {
    const activeTeams = Math.max(1, Math.ceil(plan.seats * activeShare));
    const factor = activeTeams / replay.teams;
    const base = scenarioCosts(cases, factor, costPerKey, hosting(1, factor));
    const upgraded = scenarioCosts(cases, factor, costPerKey, hosting(engineMultiplier, factor));
    return {
      ...plan, annualMonthlyUsd: usd(plan.annual / 12), activeTeams, base, upgraded,
      monthlyContributionUsd: revenueAfter(plan.monthly, base.existingDmAndPii.directUsd),
      annualContributionPerMonthUsd: revenueAfter(plan.annual / 12, base.existingDmAndPii.directUsd),
      upgradedMonthlyContributionUsd: revenueAfter(plan.monthly, upgraded.existingDmAndPii.directUsd),
    };
  });
  return {
    evidence: 'Synthetic replay with linear activity scaling; observed provider charges unavailable in the replay',
    usage, clubsPerEngine, activeShare, engineMultiplier, days: replay.days, sourceActiveTeams: replay.teams,
    accountsPerActiveTeam: replay.members / replay.teams, costPerKeyUsd: costPerKey, engineBudgetUsd: replay.engineBudgetUsd,
    estimatedBins: {
      directMessages: 'chat in existing replay; chatRecovery during DEV recovery',
      teamChat: null, clubAndGroupChat: null,
      photo: 'photos or legacyPhotos; shared PII recovery remains in piiRecovery',
      adultNames: null, childNames: null,
      namesCombined: 'clubNames and individualNames, or legacyClubNames and legacyIndividualNames',
      otherPrivateRecordsAndMedia: null,
    },
    plans,
  };
}

function count(value) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid derivation count');
  return n;
}

export function reconcileBill(report, bill) {
  if (report.days !== 30 || !/^\d{4}-\d{2}-\d{2}$/.test(report.startUtc) ||
      bill.startUtc !== report.startUtc || bill.days !== report.days || bill.currency !== 'USD' ||
      typeof bill.evidence !== 'string' || !bill.evidence.trim() ||
      !Number.isFinite(bill.settledVetKeysUsd) || bill.settledVetKeysUsd < 0) {
    throw new Error('Provide matching 30-day meter and isolated settled USD debit evidence');
  }
  const features = report.features.map(row => {
    const submitted = count(row.submitted);
    const confirmed = count(row.confirmed);
    const attributionUnknown = count(row.attributionUnknown);
    if (confirmed > submitted || attributionUnknown > submitted) throw new Error('Invalid feature totals');
    return { feature: row.feature, submitted, confirmed, attributionUnknown };
  });
  const submitted = features.reduce((sum, row) => sum + row.submitted, 0);
  const confirmed = features.reduce((sum, row) => sum + row.confirmed, 0);
  const attributionUnknown = features.reduce((sum, row) => sum + row.attributionUnknown, 0);
  if (submitted !== count(report.submitted) || (!confirmed && bill.settledVetKeysUsd > 0 && !submitted)) {
    throw new Error('The settled debit cannot be reconciled with these totals');
  }
  const fullyAttributed = submitted === confirmed && attributionUnknown === 0;
  return {
    startUtc: report.startUtc, days: report.days, evidence: bill.evidence, settledVetKeysUsd: bill.settledVetKeysUsd,
    submitted, confirmed, attributionUnknown, settlementUnknown: submitted - confirmed,
    observedUsdPerDerivation: fullyAttributed && confirmed ? bill.settledVetKeysUsd / confirmed : null,
    features,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    'clubs-per-engine': { type: 'string' }, 'active-share': { type: 'string' }, 'engine-multiplier': { type: 'string' },
    'extra-teams': { type: 'string' }, usage: { type: 'string' }, meter: { type: 'string' }, bill: { type: 'string' },
  } });
  const number = key => values[key] === undefined ? undefined : Number(values[key]);
  const model = profitability({
    clubsPerEngine: number('clubs-per-engine'), activeShare: number('active-share'), engineMultiplier: number('engine-multiplier'),
    extraTeams: number('extra-teams'), usage: values.usage,
  });
  if (values.meter || values.bill) {
    if (!values.meter || !values.bill) throw new Error('Supply both --meter and --bill');
    model.reconciliation = reconcileBill(JSON.parse(readFileSync(values.meter, 'utf8')), JSON.parse(readFileSync(values.bill, 'utf8')));
  }
  console.log(JSON.stringify(model, null, 2));
}
