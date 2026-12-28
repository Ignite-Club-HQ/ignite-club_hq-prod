import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DAY_MS = 86_400_000;
const FEATURES = [
  'direct_message', 'thread', 'club_names', 'individual_names', 'scoped_names',
  'admin_names', 'club_photos', 'private_media', 'private_record', 'account_unlock',
];

export function summarizeUsage({ environment, firstDay, reports }) {
  if (environment !== 'dev' && environment !== 'prod') throw new Error('Invalid OpenCloud environment');
  if (!Number.isSafeInteger(firstDay) || firstDay < 0) throw new Error('Invalid first UTC day');
  const { groups } = JSON.parse(readFileSync(new URL(`../../deploy/opencloud/${environment}.json`, import.meta.url)));
  const missingShards = new Set(groups.map(group => group.canisterIds.pii_access_control));
  if (reports.length !== missingShards.size) throw new Error('Usage reports are required from every configured PII shard');
  const features = FEATURES.map(feature => ({ feature, submitted: 0n, confirmed: 0n }));
  for (const { canister, daily } of reports) {
    if (!missingShards.delete(canister)) throw new Error('Unknown or duplicate PII shard');
    if (daily.length !== 30) throw new Error('Each report must include 30 complete UTC days');
    for (const [offset, day] of daily.entries()) {
      if (day.day !== String(firstDay + offset)) throw new Error('Missing or disordered UTC usage day');
      const seen = new Set();
      for (const row of day.counts) {
        const [feature] = Object.keys(row.feature);
        const total = features.find(item => item.feature === feature);
        if (!total || Object.keys(row.feature).length !== 1 || seen.has(feature) ||
            Object.keys(row.attribution).length !== 1 || row.attribution.unresolved !== null) {
          throw new Error('Invalid feature or attribution in aggregate usage');
        }
        if (![row.submitted, row.confirmed].every(value => typeof value === 'string' && /^\d+$/.test(value))) {
          throw new Error('Usage counts must be decimal strings');
        }
        const submitted = BigInt(row.submitted);
        const confirmed = BigInt(row.confirmed);
        if (confirmed > submitted) throw new Error('Confirmed usage exceeds submitted usage');
        seen.add(feature);
        total.submitted += submitted;
        total.confirmed += confirmed;
      }
    }
  }
  const submitted = features.reduce((sum, row) => sum + row.submitted, 0n);
  const confirmed = features.reduce((sum, row) => sum + row.confirmed, 0n);
  return {
    scope: `opencloud-${environment}`,
    startUtc: new Date(firstDay * DAY_MS).toISOString().slice(0, 10),
    endUtcExclusive: new Date((firstDay + 30) * DAY_MS).toISOString().slice(0, 10),
    submitted, confirmed, attributionUnknown: submitted,
    features: features.map(row => ({ ...row, confirmationUnknown: row.submitted - row.confirmed })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const file = process.argv[2];
    if (!file || process.argv.length !== 3) throw new Error('Provide one local usage export JSON file');
    const report = summarizeUsage(JSON.parse(readFileSync(file, 'utf8')));
    console.log(JSON.stringify(report, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
