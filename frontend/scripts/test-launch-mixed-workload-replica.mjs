// Synthetic traffic on a fresh PocketIC instance. All identities and payloads are generated here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { PocketIc } from '@dfinity/pic';
import { IDL } from '@icp-sdk/core/candid';
import { Principal } from '@icp-sdk/core/principal';
import { idlFactory as clubIdl } from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';
import { idlFactory as eventsIdl } from '../src/lab/bindings/events_domain/declarations/events_domain.did.js';
import { idlFactory as messagingIdl } from '../src/lab/bindings/messaging_domain/declarations/messaging_domain.did.js';
import { idlFactory as queueIdl } from '../src/lab/bindings/notification_queue/declarations/notification_queue.did.js';
import { idlFactory as blobIdl } from '../src/lab/bindings/media_blob_store/declarations/media_blob_store.did.js';
import { bronzeClubSubscription } from './replica-club-subscriptions.mjs';
import { startRemovalLocalServer } from './removal-local-supervisor.mjs';

const definitions = {
  club: [clubIdl, 'CLUB_DOMAIN_WASM'], events: [eventsIdl, 'EVENTS_DOMAIN_WASM'],
  messaging: [messagingIdl, 'MESSAGING_DOMAIN_WASM'], queue: [queueIdl, 'NOTIFICATION_QUEUE_WASM'],
  blob: [blobIdl, 'MEDIA_BLOB_STORE_WASM'],
};
const requested = new Set(process.argv.slice(2));
const configurations = [[50, 1], [50, 3], [50, 5], [50, 10], [50, 20], [100, 20]];
const fixturePlan = { 3: 'usd_v2_small', 5: 'usd_v2_growing', 10: 'usd_v2_starter', 20: 'usd_v2_standard' };
const scenarios = configurations.filter(row => !requested.size || requested.has(row.join(':')));
assert.ok(scenarios.length && (!requested.size || scenarios.length === requested.size), 'Specify supported club:teams-per-club scenarios');
const concurrency = Number(process.env.MIXED_WORKLOAD_CONCURRENCY ?? 4);
assert.ok(Number.isInteger(concurrency) && concurrency > 0 && concurrency <= 32, 'Concurrency must be 1–32');
const membersPerTeam = Number(process.env.MIXED_WORKLOAD_MEMBERS_PER_TEAM ?? 1);
assert.ok(Number.isInteger(membersPerTeam) && membersPerTeam > 0 && membersPerTeam <= 32, 'Members per team must be 1–32');
const sampleLimit = process.env.MIXED_WORKLOAD_SAMPLE_TEAMS === undefined ? null : Number(process.env.MIXED_WORKLOAD_SAMPLE_TEAMS);
assert.ok(sampleLimit === null || (Number.isSafeInteger(sampleLimit) && sampleLimit > 0), 'Sample team limit must be positive');
assert.ok(process.env.MIXED_WORKLOAD_REPORT, 'Set MIXED_WORKLOAD_REPORT to a local JSON path');
const wasmSha256 = Object.fromEntries(Object.entries(definitions).map(([name, [, env]]) =>
  [name, createHash('sha256').update(readFileSync(process.env[env])).digest('hex')]));
const report = { environment: 'isolated-pocketic', concurrency, membersPerTeam, sampleLimit, wasmSha256,
  workloadSha256: createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex'), results: [] };
const save = () => writeFileSync(process.env.MIXED_WORKLOAD_REPORT,
  JSON.stringify(report, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2) + '\n');
const principal = n => Principal.fromUint8Array(Uint8Array.of(n >> 8, n & 255, 1));
const governor = principal(1);
const worker = principal(2);
const ok = result => { assert.ok('Ok' in result, String(result.Err)); return result.Ok; };
const uploadBytes = 32 * 1024;
const emptyTeamFields = Object.fromEntries([
  'division', 'gender', 'age_group', 'description', 'logo_url', 'team_type', 'deleted_at_ms',
  'shell_claim_token', 'shell_claimed_at_ms', 'shell_claimed_by', 'shell_contact_email',
  'shell_contact_name', 'shell_invited_by', 'playhq_team_id', 'playhq_competition_id', 'folder_id',
].map(key => [key, []]));

function summarize(samples) {
  const durations = samples.toSorted((a, b) => a - b);
  const at = percentile => Number(durations[Math.ceil(durations.length * percentile) - 1].toFixed(1));
  return { count: durations.length, p50Ms: at(0.50), p95Ms: at(0.95) };
}

async function scenario(server, clubs, teamsPerClub) {
  const pic = await PocketIc.create(server.url);
  try {
    const services = {};
    for (const [name, [idlFactory, env]] of Object.entries(definitions)) {
      services[name] = await pic.setupCanister({ idlFactory, wasm: process.env[env], sender: governor,
        controllers: [governor], arg: IDL.encode([IDL.Principal], [governor]),
        environmentVariables: name === 'blob' ? [{ name: 'GOVERNOR_PRINCIPAL', value: governor.toText() }] : [] });
      services[name].actor.setPrincipal(governor);
    }
    const { club, events, messaging, queue, blob } = services;
    ok(await events.actor.set_club_domain_canister(club.canisterId));
    ok(await events.actor.set_notification_queue_canister(queue.canisterId));
    ok(await club.actor.set_events_domain_canister(events.canisterId));
    ok(await club.actor.set_notification_queue_canister(queue.canisterId));
    ok(await queue.actor.set_club_domain_canister(club.canisterId));
    ok(await queue.actor.set_messaging_domain_canister(messaging.canisterId));
    ok(await queue.actor.grant_worker(worker));
    ok(await messaging.actor.set_club_domain_canister(club.canisterId));
    ok(await messaging.actor.set_notification_queue_canister(queue.canisterId));
    ok(await blob.actor.set_club_domain_canister(club.canisterId));
    const actorFor = (name, user) => {
      const actor = pic.createActor(definitions[name][0], services[name].canisterId);
      actor.setPrincipal(user);
      return actor;
    };
    const teams = [];
    const seededAt = performance.now();
    for (let c = 0; c < clubs; c++) {
      const clubId = `launch-club-${c}`;
      ok(await club.actor.create_club(clubId, clubId, clubId, [], []));
      if (teamsPerClub > 1) {
        // Only the disposable fixture receives an explicit team allowance.
        ok(await club.actor.save_club_subscription({ ...bronzeClubSubscription(clubId), plan: fixturePlan[teamsPerClub] }));
      }
      for (let t = 0; t < teamsPerClub; t += concurrency) {
        const batch = Math.min(concurrency, teamsPerClub - t);
        const created = await Promise.allSettled(Array.from({ length: batch }, async (_, index) => {
          const teamId = `${clubId}-${t + index}`;
          const firstMember = 3 + (c * teamsPerClub + t + index) * membersPerTeam;
          const roster = membersPerTeam === 1 ? [principal(c + 3)] :
            Array.from({ length: membersPerTeam }, (_, memberIndex) => principal(firstMember + memberIndex));
          const [member] = roster;
          ok(await club.actor.save_team({ ...emptyTeamFields, id: teamId, name: teamId, club_id: clubId,
            is_active: true, is_shell: false, archived: false, playhq_auto_create_events: false }));
          assert.equal(ok(await club.actor.bulk_add_team_members(clubId, teamId, 'player', roster)), BigInt(roster.length));
          const row = ok(await messaging.actor.ensure_conversation(clubId, [teamId], [...roster, governor]));
          return { clubId, teamId, member, conversation: row.id, eventMember: actorFor('events', member),
            chatMember: actorFor('messaging', member), blobMember: actorFor('blob', member) };
        }));
        for (const team of created) {
          if (team.status === 'rejected') throw team.reason;
          teams.push(team.value);
        }
      }
    }
    ok(await club.actor.set_messaging_domain_canister(messaging.canisterId));
    const seedMs = Math.round(performance.now() - seededAt);
    const sample = sampleLimit === null || sampleLimit >= teams.length ? teams :
      Array.from({ length: sampleLimit }, (_, index) => teams[Math.floor(index * teams.length / sampleLimit)]);
    const samples = { eventAndRsvp: [], teamMessage: [], mediaUpload: [], queueEnqueue: [], queueClaim: [], queueSettlement: [] };
    const queueWorker = actorFor('queue', worker);
    const notices = new Set();
    const timed = async (category, operation) => {
      const start = performance.now();
      const result = await operation();
      samples[category].push(performance.now() - start);
      return result;
    };
    const kickoff = BigInt(await pic.getTime()) + 48n * 3_600_000n;
    const payload = new Uint8Array(uploadBytes).fill(17);
    const start = performance.now();
    for (let at = 0; at < sample.length; at += concurrency) {
      const results = await Promise.allSettled(sample.slice(at, at + concurrency).map(team => Promise.allSettled([
        timed('eventAndRsvp', async () => {
          const event = ok(await events.actor.create_event(team.clubId, [team.teamId], 'Launch game', 'Synthetic fixture', 'game',
            [], [], [], [], kickoff, kickoff + 3_600_000n, ['players_only'], false, [], []));
          const rsvp = ok(await team.eventMember.set_rsvp(event.id, team.member.toText(), 'going', ''));
          assert.equal(rsvp.state, 'going');
        }),
        timed('teamMessage', async () => { ok(await team.chatMember.send_message(team.conversation, 'Launch message', `message-${team.teamId}`, [], [])); }),
        timed('mediaUpload', async () => {
          const path = `clubs/${team.clubId}/gallery/${team.teamId}.bin`;
          const id = ok(await team.blobMember.begin_upload(path, 'application/octet-stream', BigInt(payload.length), 1));
          ok(await team.blobMember.put_chunk(id, 0, payload));
          ok(await team.blobMember.finalize_upload(id));
        }),
        timed('queueEnqueue', async () => {
          const key = `notice-${team.teamId}`;
          ok(await queue.actor.enqueue(key, team.member.toText(), team.clubId, 'club_news', 'Launch notice', key));
          notices.add(key);
        }),
      ])));
      const errors = results.flatMap(row => row.status === 'rejected' ? [row.reason] : row.value
        .filter(call => call.status === 'rejected').map(call => call.reason));
      if (errors.length) throw new AggregateError(errors, `Mixed activity failed near team ${at + 1}: ${errors.map(String).join(' / ')}`);
      // The legacy cursor advances through retained rows even on empty claims.
      // Bound a complete pass over the two roster fan-outs and direct notices.
      const scanBudget = 2 + Math.ceil((at + concurrency) * (2 * membersPerTeam + 2) / 100);
      for (let scan = 0; notices.size && scan < scanBudget; scan++) {
        const now = BigInt(await pic.getTime()) + 1000n;
        const leased = await timed('queueClaim', async () => ok(await queueWorker.claim(now, 100)));
        const settled = await Promise.allSettled(leased.map(item => timed('queueSettlement', async () => {
          assert.equal(ok(await queueWorker.authorize_delivery(item.id, item.idempotency_key)), true);
          ok(await queueWorker.acknowledge(item.id, item.idempotency_key));
          notices.delete(item.id);
        })));
        const failures = settled.filter(result => result.status === 'rejected').map(result => result.reason);
        if (failures.length) throw new AggregateError(failures, failures.map(String).join(' / '));
      }
      assert.equal(notices.size, 0, `Unsettled fixture notices after team batch starting at ${at + 1}`);
    }
    const activeMs = Math.round(performance.now() - start);
    const eventCounts = await events.actor.usage_stats();
    const mediaCounts = await blob.actor.get_usage();
    assert.equal(eventCounts.events, BigInt(sample.length));
    assert.equal(eventCounts.rsvps, BigInt(sample.length));
    assert.equal(mediaCounts.total_bytes, BigInt(sample.length * uploadBytes));
    const serviceMemory = Object.fromEntries(await Promise.all(Object.entries(services).map(async ([name, entry]) =>
      [name, await entry.actor.memory_stats()])));
    const distinctMembers = membersPerTeam === 1 ? clubs : teams.length * membersPerTeam;
    return { clubs, teamsPerClub, teams: teams.length, distinctMembers, exercisedTeams: sample.length, seedMs, activeMs, uploadBytes, eventCounts,
      mediaCounts, serviceMemory, operations: Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, summarize(values)])) };
  } finally {
    await pic.tearDown();
  }
}

const server = await startRemovalLocalServer({ binary: process.env.POCKET_IC_BIN, hardTtlSeconds: 900 });
try {
  for (const [clubs, teamsPerClub] of scenarios) {
    try {
      const result = await scenario(server, clubs, teamsPerClub);
      report.results.push(result);
      save();
      console.log(`PASS ${clubs} clubs, ${result.teams} teams, ${result.exercisedTeams} exercised, fixture ${result.seedMs} ms, mixed workload ${result.activeMs} ms`);
    } catch (error) {
      report.failure = { clubs, teamsPerClub, message: error.message };
      save();
      throw error;
    }
  }
} finally {
  await server.stop();
}
