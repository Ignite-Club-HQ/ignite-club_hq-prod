import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DAYS = 30;
const DAY_MS = 86_400_000;
const MEMBERS = 150;
const TEAMS = 10;
const NATIVE_MEMBERS = 149;
const PRICE_AUD = 26_153_846_153 / 1e12 / 0.4951;
const USD_PER_AUD = 0.664;
const ENGINE_BUDGET_USD = [160, 180];
const PHOTO_EGRESS_HIGH_USD = 6 * 0.09;
const ENGINE_BUDGET_AUD = ENGINE_BUDGET_USD.map(usd => usd / USD_PER_AUD);
const PHOTO_EGRESS_HIGH_AUD = PHOTO_EGRESS_HIGH_USD / USD_PER_AUD;
const VOLUME_GB_PER_CLUB_MONTH = 0.30;

export const SCENARIOS = {
  light: { active: 0.40, nativeRestart: 0.12, explicitLogout: 0.001, storageAvailable: 0.99, deviceReset: 0.0003 },
  typical: { active: 0.62, nativeRestart: 0.35, explicitLogout: 0.002, storageAvailable: 0.98, deviceReset: 0.0007 },
  busy: { active: 0.80, nativeRestart: 0.65, explicitLogout: 0.003, storageAvailable: 0.95, deviceReset: 0.0015 },
};

export function nativeDelegationDays() {
  const bridge = readFileSync(new URL('../../frontend/public/native-sign-in.js', import.meta.url), 'utf8');
  const match = /MAX_TTL_NS = BigInt\((\d+) \* 24 \* 60 \* 60\) \* BigInt\(1000000000\)/.exec(bridge);
  if (!match || Number(match[1]) < 1) throw Error('Review the native sign-in delegation lifetime before estimating key costs');
  return Number(match[1]);
}

export function nativeRecoveryDays() {
  const vault = readFileSync(new URL('../../frontend/src/live/devNativeVetKeyCache.ts', import.meta.url), 'utf8');
  const match = /RECOVERY_AGE_MS = (\d+) \* 24 \* 60 \* 60 \* 1000/.exec(vault);
  if (!match || Number(match[1]) < DAYS) throw Error('Review the device recovery key lifetime before estimating costs');
  return Number(match[1]);
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/** Generate synthetic account activity. The warm-up avoids assuming every
 * delegation expires on the first day of the measured month. */
export function workload(scenario, { seed = 20261202, delegationDays = nativeDelegationDays() } = {}) {
  const rand = seededRandom(seed);
  const deviceRandom = seededRandom(seed ^ 0x8a62f41a);
  const warmup = delegationDays;
  const days = [];
  for (let member = 0; member < MEMBERS; member++) {
    const native = member < NATIVE_MEMBERS;
    const canCache = native && rand() < scenario.storageAvailable;
    const lifetime = native ? delegationDays : 8;
    let renewAt = -warmup + 1 + Math.floor(rand() * lifetime);
    let visited = false;
    for (let day = -warmup; day < DAYS; day++) {
      if (rand() >= scenario.active) continue;
      const explicit = visited && rand() < scenario.explicitLogout;
      const renewal = day >= renewAt;
      if (explicit || renewal) renewAt = day + lifetime;
      const restart = !visited || explicit || renewal || rand() < (native ? scenario.nativeRestart : 0.75);
      const reinstall = native && visited && deviceRandom() < scenario.deviceReset;
      visited = true;
      days.push({
        member, day, canCache, restart: restart || reinstall,
        renew: explicit || renewal || reinstall, reset: explicit || reinstall,
        names: rand() < 0.70,
        individualNames: rand() < 0.055,
        photos: rand() < 0.22,
        dm: rand() < 0.15,
        team: rand() < 0.60,
        group: rand() < 0.24,
        club: rand() < 0.48,
      });
    }
  }
  return days;
}

export function replay(trace, { protectNativeKeys = false, preserveNativePii = false, allChats = false } = {}) {
  const states = new Map();
  const paid = { chat: 0, clubNames: 0, individualNames: 0, photos: 0 };
  const observed = { activeMembers: 0, coldStarts: 0, renewedSignIns: 0, deviceVaultResets: 0, nativeCacheHits: 0 };
  const active = new Set();
  for (const event of trace) {
    let state = states.get(event.member);
    if (!state || event.reset) {
      state = { memory: new Set(), sessionKeys: new Map(), piiKeys: new Map() };
      states.set(event.member, state);
    }
    if (event.renew) state.sessionKeys.clear();
    if (event.renew || event.restart) state.memory.clear();

    const inWindow = event.day >= 0;
    if (inWindow) {
      active.add(event.member);
      observed.coldStarts += Number(event.restart);
      observed.renewedSignIns += Number(event.renew);
      observed.deviceVaultResets += Number(!!event.reset);
    }

    function unlock(key, device) {
      if (state.memory.has(key)) return;
      state.memory.add(key);
      const cache = event.canCache ? device : undefined;
      const expiresAt = cache?.get(key);
      if (expiresAt > event.day * DAY_MS) {
        if (inWindow) observed.nativeCacheHits++;
        return;
      }
      if (inWindow) paid[key]++;
      cache?.set(key, (event.day + DAYS) * DAY_MS);
    }

    const session = protectNativeKeys ? state.sessionKeys : undefined;
    if (event.dm || (allChats && (event.team || event.group || event.club))) unlock('chat', session);
    if (event.names) unlock('clubNames', preserveNativePii ? state.piiKeys : session);
    if (event.photos) unlock('photos', preserveNativePii ? state.piiKeys : undefined);
    // Model the existing fresh individual-name path. Real counts depend on
    // encrypted-copy coverage and the mix of restricted name audiences.
    if (inWindow && event.individualNames) paid.individualNames++;
  }
  return { paid, observed: { ...observed, activeMembers: active.size } };
}

function priced(result, clubsPerEngine) {
  const count = Object.values(result.paid).reduce((sum, n) => sum + n, 0);
  const aud = count * PRICE_AUD;
  return {
    ...result,
    paidTotal: count,
    trillionCycles: count * 26_153_846_153 / 1e12,
    vetKeysAud: aud,
    costRangeAud: [aud + ENGINE_BUDGET_AUD[0] / clubsPerEngine, aud + ENGINE_BUDGET_AUD[1] / clubsPerEngine + PHOTO_EGRESS_HIGH_AUD],
  };
}

/** Replay the same sessions with account recovery keys. A steady-state
 * scenario phases already established cache expiries across the device
 * lifetime. A new club begins with neither device keys nor portable copies. */
export function replayRecovery(trace, { seed = 20261202, recoveryDays = nativeRecoveryDays(), newClub = false, allChats = false, versionedPii = false } = {}) {
  const phase = seededRandom(seed ^ 0x6bcb0193);
  const members = new Map();
  const paid = { chatRecovery: 0, piiRecovery: 0, legacyClubNames: 0, legacyPhotos: 0, legacyIndividualNames: 0 };
  const observed = { onboarding: 0, deviceRecovery: 0, sessionOnlyUnlocks: 0 };
  for (const event of trace) {
    if (event.day < 0) continue;
    let state = members.get(event.member);
    if (!state) {
      const expiry = () => Math.floor(phase() * recoveryDays);
      state = {
        roots: new Map(newClub || !event.canCache ? [] : [['chatRecovery', expiry()], ['piiRecovery', expiry()]]),
        memory: new Set(),
        legacy: new Set(!newClub && event.canCache ? ['legacyClubNames', 'legacyPhotos'] : []),
        onboarded: new Set(),
      };
      members.set(event.member, state);
    }
    if (event.reset) state.roots.clear();
    if (event.reset || event.restart || event.renew) state.memory.clear();

    function root(kind) {
      if (state.memory.has(kind)) return;
      state.memory.add(kind);
      const expiry = state.roots.get(kind) ?? -1;
      if (event.canCache && expiry > event.day) return;
      paid[kind]++;
      if (newClub && !state.onboarded.has(kind)) observed.onboarding++;
      else if (!event.canCache) observed.sessionOnlyUnlocks++;
      else observed.deviceRecovery++;
      state.onboarded.add(kind);
      if (event.canCache) state.roots.set(kind, event.day + recoveryDays);
    }

    function legacy(kind) {
      if (state.legacy.has(kind) || state.memory.has(kind)) return;
      paid[kind]++;
      if (event.canCache) state.legacy.add(kind);
      else state.memory.add(kind);
    }

    if (event.dm || (allChats && (event.team || event.group || event.club))) root('chatRecovery');
    if (versionedPii) {
      if (event.names || event.photos || event.individualNames) root('piiRecovery');
    } else {
      if (event.names) legacy('legacyClubNames');
      if (event.photos) legacy('legacyPhotos');
      if (event.canCache && (event.names || event.photos)) root('piiRecovery');
      if (event.individualNames) paid.legacyIndividualNames++;
    }
  }
  return { paid, observed };
}

export function simulate({ clubsPerEngine = 25, seed = 20261202, delegationDays = nativeDelegationDays() } = {}) {
  if (!Number.isSafeInteger(clubsPerEngine) || clubsPerEngine < 1) throw Error('Expected a positive number of clubs per engine');
  const recoveryDays = nativeRecoveryDays();
  const cases = Object.entries(SCENARIOS).map(([name, scenario]) => {
    const trace = workload(scenario, { seed, delegationDays });
    return {
      name,
      currentDmOnly: priced(replay(trace), clubsPerEngine),
      candidateDmOnly: priced(replay(trace, { protectNativeKeys: true }), clubsPerEngine),
      futureAllChats: priced(replay(trace, { protectNativeKeys: true, allChats: true }), clubsPerEngine),
      nativePiiDmOnly: priced(replay(trace, { protectNativeKeys: true, preserveNativePii: true }), clubsPerEngine),
      nativePiiAllChats: priced(replay(trace, { protectNativeKeys: true, preserveNativePii: true, allChats: true }), clubsPerEngine),
      recoveryDmOnlyFirstMonth: priced(replayRecovery(trace, { seed, recoveryDays, newClub: true }), clubsPerEngine),
      recoveryDmOnlySteady: priced(replayRecovery(trace, { seed, recoveryDays }), clubsPerEngine),
      versionedAllChatsFirstMonth: priced(replayRecovery(trace, { seed, recoveryDays, newClub: true, allChats: true, versionedPii: true }), clubsPerEngine),
      versionedAllChatsSteady: priced(replayRecovery(trace, { seed, recoveryDays, allChats: true, versionedPii: true }), clubsPerEngine),
    };
  });
  return {
    days: DAYS, teams: TEAMS, members: MEMBERS, nativeMembers: NATIVE_MEMBERS, seed, delegationDays, recoveryDays, clubsPerEngine,
    modeledCostPerKeyAud: PRICE_AUD, modeledCostPerKeyUsd: PRICE_AUD * USD_PER_AUD,
    engineBudgetUsd: ENGINE_BUDGET_USD, photoEgressHighUsd: PHOTO_EGRESS_HIGH_USD, engineBudgetAud: ENGINE_BUDGET_AUD, photoEgressHighAud: PHOTO_EGRESS_HIGH_AUD,
    retainedPhotoGBPerEngineAfterYear: clubsPerEngine * VOLUME_GB_PER_CLUB_MONTH * 12,
    scenarios: cases,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const clubsPerEngine = process.argv[2] === undefined ? 25 : Number(process.argv[2]);
  console.log(JSON.stringify(simulate({ clubsPerEngine }), null, 2));
}
