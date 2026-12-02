import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { identityFromPem } from '../prod-connection-check.mjs';
import { guard } from './dev-auto.mjs';
import { idlFactory } from '../../frontend/src/lab/bindings/pii_access_control/declarations/pii_access_control.did.js';

const DAY_MS = 86_400_000;
const DAYS = 30;

export function summarizeDerivations(readbacks, firstDay) {
  if (readbacks.length !== 2) throw new Error('Both DEV PII canister reports are required');
  const [first] = readbacks;
  const [pilot] = first.pilot;
  if (!pilot) throw new Error('Cost pilot is inactive');
  const grouped = new Map();
  for (const report of readbacks) {
    const [match] = report.pilot;
    if (!match || match.club !== pilot.club || match.first_day !== pilot.first_day ||
        match.authority.toText() !== pilot.authority.toText() || report.daily.length !== DAYS) {
      throw new Error('DEV PII reports disagree on the measurement window or cohort');
    }
    for (const [index, day] of report.daily.entries()) {
      if (day.day !== firstDay + BigInt(index)) throw new Error('Missing or disordered UTC measurement day');
      for (const entry of day.counts) {
        const [feature] = Object.keys(entry.feature);
        const row = grouped.get(feature) ?? { feature, submitted: 0n, confirmed: 0n, attributionUnknown: 0n };
        if (entry.confirmed > entry.submitted) throw new Error('Invalid metered totals');
        row.submitted += entry.submitted;
        row.confirmed += entry.confirmed;
        if ('unresolved' in entry.attribution) row.attributionUnknown += entry.submitted;
        grouped.set(feature, row);
      }
    }
  }
  const features = [...grouped.values()].sort((a, b) => a.feature.localeCompare(b.feature)).map(row => ({
    ...row, settlementUnknown: row.submitted - row.confirmed,
  }));
  const submitted = features.reduce((sum, row) => sum + row.submitted, 0n);
  return { days: DAYS, features, submitted, withinDerivationCountTarget: submitted <= 94n };
}

async function readback() {
  const [date, ...other] = process.argv.slice(2);
  const start = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
  if (!Number.isFinite(start) || other.length || new Date(start).toISOString().slice(0, 10) !== date || Date.now() < start + DAYS * DAY_MS) {
    throw new Error('Provide the first UTC date (YYYY-MM-DD) of a completed 30-day window');
  }
  const load = file => JSON.parse(readFileSync(new URL(`../../deploy/opencloud/${file}.json`, import.meta.url), 'utf8'));
  const config = load('dev');
  guard({ config, peer: load('prod'), branch: process.env.GITHUB_REF_NAME });
  const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
  const { HttpAgent, Actor } = require('@icp-sdk/core/agent');
  const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
  const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
  const identity = identityFromPem(readFileSync(process.env.GOVERNOR_PEM_FILE, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
  if (identity.getPrincipal().toText() !== config.controllers.governor) throw new Error('Wrong DEV governor');
  const agent = await HttpAgent.create({ host: config.apiHost, identity, shouldFetchRootKey: false, retryTimes: 0 });
  const firstDay = BigInt(start / DAY_MS);
  const reports = await Promise.all(config.groups.map(async group => {
    const canisterId = group.canisterIds.pii_access_control;
    const actor = Actor.createActor(idlFactory, { agent, canisterId });
    const response = await actor.read_vetkeys_cost_pilot(firstDay, BigInt(DAYS));
    if ('Err' in response) throw new Error('A DEV PII authority refused the cost read');
    if (!config.groups.some(source => source.canisterIds.club_domain === response.Ok.pilot[0]?.authority.toText())) {
      throw new Error('A DEV PII report lacks a pinned cohort');
    }
    return response.Ok;
  }));
  console.log(JSON.stringify({ startUtc: date, ...summarizeDerivations(reports, firstDay) }, (_, value) =>
    typeof value === 'bigint' ? value.toString() : value, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  readback().catch(() => {
    console.error('DEV vetKeys cost readback failed. Check the completed UTC window, DEV governor, cohort and both deployments.');
    process.exitCode = 1;
  });
}
