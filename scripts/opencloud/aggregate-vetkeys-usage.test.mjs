import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { summarizeUsage } from './aggregate-vetkeys-usage.mjs';

const firstDay = 20_800;
const day = i => ({ day: String(firstDay + i), counts: [] });
function fixture() {
  const config = JSON.parse(readFileSync(new URL('../../deploy/opencloud/prod.json', import.meta.url)));
  return { environment: 'prod', firstDay, reports: config.groups.map(({ canisterIds }) => ({
    canister: canisterIds.pii_access_control, daily: Array.from({ length: 30 }, (_, i) => day(i)),
  })) };
}
const row = (submitted, confirmed) => ({
  feature: { individual_names: null }, attribution: { unresolved: null }, submitted, confirmed,
});

test('joins both shards without assigning any usage to a Free cohort', () => {
  const input = fixture();
  input.reports[0].daily[12].counts.push(row('6', '5'));
  input.reports[1].daily[12].counts.push(row('9', '9'));
  const result = summarizeUsage(input);
  assert.equal(result.scope, 'opencloud-prod');
  assert.equal(result.submitted, 15n);
  assert.equal(result.confirmed, 14n);
  assert.equal(result.attributionUnknown, 15n);
  assert.deepEqual(result.features.find(feature => feature.feature === 'individual_names'), {
    feature: 'individual_names', submitted: 15n, confirmed: 14n, confirmationUnknown: 1n,
  });
  assert.equal(summarizeUsage(fixture()).submitted, 0n);
});

test('rejects incomplete, cross-environment and internally inconsistent data', () => {
  const withoutShard = fixture();
  withoutShard.reports.pop();
  assert.throws(() => summarizeUsage(withoutShard), /every configured/);
  assert.throws(() => summarizeUsage({ ...fixture(), environment: 'dev' }), /Unknown or duplicate/);

  const input = fixture();
  input.reports[0].daily[0] = day(1);
  assert.throws(() => summarizeUsage(input), /disordered/);
  input.reports[0].daily[0] = day(0);
  input.reports[0].daily[0].counts.push(row('0', '1'));
  assert.throws(() => summarizeUsage(input), /exceeds/);
});
