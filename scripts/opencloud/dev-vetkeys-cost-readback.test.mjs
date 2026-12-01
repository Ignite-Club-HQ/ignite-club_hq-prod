import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeDerivations } from './dev-vetkeys-cost-readback.mjs';

const start = 20_800n;
const fixture = (submitted, confirmed, attribution = 'club', feature = 'club_photos') => ({
  pilot: [{ first_day: start, club: 'test-club', authority: { toText: () => 'pinned' } }],
  daily: Array.from({ length: 30 }, (_, i) => ({
    day: start + BigInt(i),
    counts: i === 0 ? [{ feature: { [feature]: null }, attribution: { [attribution]: null }, submitted, confirmed }] : [],
  })),
});

test('adds both canisters and counts unknown attribution or settlement conservatively', () => {
  const reports = [fixture(85n, 81n), fixture(10n, 10n, 'unresolved', 'direct_message')];
  const summary = summarizeDerivations(reports, start);
  assert.equal(summary.withinDerivationCountTarget, false);
  assert.equal(summary.submitted, 95n);
  assert.deepEqual(summary.features, [
    { feature: 'club_photos', submitted: 85n, confirmed: 81n, settlementUnknown: 4n, attributionUnknown: 0n },
    { feature: 'direct_message', submitted: 10n, confirmed: 10n, settlementUnknown: 0n, attributionUnknown: 10n },
  ]);
  reports[0].daily[0].counts[0].submitted--;
  assert.equal(summarizeDerivations(reports, start).withinDerivationCountTarget, true);
});

test('refuses unconfigured, inconsistent, or incomplete measurements', () => {
  const first = fixture(10n, 10n);
  const second = fixture(30n, 20n);
  assert.throws(() => summarizeDerivations([first], start), /Both/);
  assert.throws(() => summarizeDerivations([{ ...first, pilot: [] }, second], start), /inactive/);
  second.pilot[0].club = 'wrong';
  assert.throws(() => summarizeDerivations([first, second], start), /disagree/);
  second.pilot[0].club = first.pilot[0].club;
  second.daily[3].day--;
  assert.throws(() => summarizeDerivations([first, second], start), /disordered/);
});
