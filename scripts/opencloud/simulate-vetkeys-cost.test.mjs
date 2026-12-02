import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeDelegationDays, nativeRecoveryDays, replay, replayRecovery, simulate } from './simulate-vetkeys-cost.mjs';

test('projections use the configured native delegation lifetime and are repeatable', () => {
  const report = simulate();
  assert.equal(report.delegationDays, nativeDelegationDays());
  assert.equal(report.recoveryDays, nativeRecoveryDays());
  assert.deepEqual(report, simulate());
  assert.equal(report.teams, 10);
  assert.equal(report.nativeMembers, 149);
  for (const scenario of report.scenarios) {
    assert.ok(scenario.candidateDmOnly.paidTotal < scenario.currentDmOnly.paidTotal);
    assert.ok(scenario.futureAllChats.paid.chat >= scenario.candidateDmOnly.paid.chat);
    assert.equal(scenario.candidateDmOnly.paid.individualNames, scenario.currentDmOnly.paid.individualNames);
    assert.equal(scenario.candidateDmOnly.paid.photos, scenario.currentDmOnly.paid.photos);
    assert.ok(scenario.nativePiiDmOnly.paidTotal < scenario.candidateDmOnly.paidTotal);
    assert.equal(scenario.nativePiiDmOnly.paid.chat, scenario.candidateDmOnly.paid.chat);
    assert.equal(scenario.nativePiiAllChats.paid.chat, scenario.futureAllChats.paid.chat);
    assert.equal(scenario.nativePiiDmOnly.paid.individualNames, scenario.candidateDmOnly.paid.individualNames);
    assert.equal(scenario.recoveryDmOnlySteady.paid.legacyIndividualNames, scenario.nativePiiDmOnly.paid.individualNames);
    assert.ok(scenario.recoveryDmOnlySteady.paidTotal < scenario.nativePiiDmOnly.paidTotal);
    assert.ok(scenario.versionedAllChatsSteady.paidTotal < scenario.versionedAllChatsFirstMonth.paidTotal);
  }
});

test('separate recovery roots are charged on first use and reset, not routine renewal', () => {
  const regular = { member: 0, canCache: true, restart: true, renew: false, names: true, photos: true, dm: true };
  const trace = [
    { ...regular, day: 0 },
    { ...regular, day: 8, renew: true },
    { ...regular, day: 16, renew: true, reset: true },
    { ...regular, day: 22, renew: true, individualNames: true },
  ];
  const legacy = replayRecovery(trace, { newClub: true });
  const versioned = replayRecovery(trace, { newClub: true, versionedPii: true });
  assert.deepEqual(legacy.paid, { chatRecovery: 2, piiRecovery: 2, legacyClubNames: 1, legacyPhotos: 1, legacyIndividualNames: 1 });
  assert.deepEqual(versioned.paid, { chatRecovery: 2, piiRecovery: 2, legacyClubNames: 0, legacyPhotos: 0, legacyIndividualNames: 0 });
  assert.deepEqual(versioned.observed, { onboarding: 2, deviceRecovery: 2, sessionOnlyUnlocks: 0 });
});

test('native PII survives renewal; logout, reinstall and expiry require the authenticated relay again', () => {
  const regular = { member: 1, canCache: true, restart: true, renew: false, names: true, dm: true, photos: true };
  const trace = [
    { ...regular, day: 0 },
    { ...regular, day: 8, renew: true },
    { ...regular, day: 29 },
    { ...regular, day: 30 },
    { ...regular, day: 40, renew: true, reset: true },
  ];
  const result = replay(trace, { protectNativeKeys: true, preserveNativePii: true });
  assert.deepEqual(result.paid, { chat: 3, clubNames: 3, individualNames: 0, photos: 3 });
  assert.equal(result.observed.deviceVaultResets, 1);
  assert.equal(result.observed.nativeCacheHits, 6);
});

test('a native restart can reuse the same session key but a sign-in renewal cannot', () => {
  const normal = { member: 1, canCache: true, restart: true, renew: false, names: true, dm: true, team: true };
  const trace = [{ ...normal, day: 0 }, { ...normal, day: 1 }, { ...normal, day: 8, renew: true }];
  const memory = replay(trace, { allChats: true });
  const native = replay(trace, { protectNativeKeys: true, allChats: true });
  assert.deepEqual(memory.paid, { chat: 3, clubNames: 3, individualNames: 0, photos: 0 });
  assert.deepEqual(native.paid, { chat: 2, clubNames: 2, individualNames: 0, photos: 0 });
  assert.equal(native.observed.nativeCacheHits, 2);
});

test('the storage projection counts all clubs sharing one engine', () => {
  assert.equal(simulate({ clubsPerEngine: 40 }).retainedPhotoGBPerEngineAfterYear, 144);
  assert.throws(() => simulate({ clubsPerEngine: 0 }), /positive/);
});
