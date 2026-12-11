import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { planSafeApply } from './supabase-safe-apply.mjs';
import { planSafeStaging, readSafeInputs, SAFE_TARGET } from './supabase-safe-staging.mjs';
import { approvedEmailPushSource, competitionUploadDependencies, PHOTO_COMMENT_NOTICE_FILE,
  publishEmailPushFunctions, STAFF_GAME_RSVP_POINTS_FILE } from './supabase-structural-release.mjs';
import { assertTeamAllowanceCatalog, FREE_TEAM_ALLOWANCE_FILE, TEAM_ALLOWANCE_FILE } from './club-team-allowance-preflight.mjs';

const digest = t => createHash('sha256').update(t).digest('hex');
const a = '20261104000000_safe.sql', b = '20261104000001_held.sql';
const files = { [a]: 'SELECT 1;', [b]: 'SELECT 2;' };
const staged = { candidates: [{ file: a }], held: [{ file: b }] };
const approval = f => ({ schemaVersion: 1, projectRef: SAFE_TARGET, approvedBy: 'Paul Cranwell', migrations: [{ file: f, sha256: digest(files[f]) }] });

test('applies only the approved candidate', () => {
  assert.deepEqual(planSafeApply(approval(a), staged, files, []).apply.map(x => x.file), [a]);
});
test('held original can never be approved', () => {
  assert.throws(() => planSafeApply(approval(b), staged, files, []), /held/);
});
test('edited source or structural finding stops', () => {
  assert.throws(() => planSafeApply(approval(a), staged, { ...files, [a]: 'DELETE FROM x;' }, []), /fingerprint/);
  assert.throws(() => planSafeApply(approval(a), staged, files, [`${a}: data write`]), /structural/);
});
test('already applied approved file is skipped, not rerun', () => {
  const r = planSafeApply(approval(a), { candidates: [], held: [{ file: b }] }, files, []);
  assert.deepEqual([r.apply.length, r.skipped], [0, [a]]);
});

const flagged = `${a}: Function expression public.is_competition_admin: requires separate review`;
const ledger = (entry = {}) => ({
  schemaVersion: 1, projectRef: SAFE_TARGET, reviewedBy: 'Paul Cranwell',
  findings: [{ file: a, sha256: digest(files[a]),
    finding: 'Function expression public.is_competition_admin: requires separate review', occurrences: 1, ...entry }],
});

test('an owner-reviewed finding on the exact fingerprinted file releases the batch', () => {
  assert.deepEqual(planSafeApply(approval(a), staged, files, [flagged], ledger()).apply.map(x => x.file), [a]);
});
test('a finding the ledger does not carry still stops the batch', () => {
  assert.throws(() => planSafeApply(approval(a), staged, files, [flagged, `${a}: data write`], ledger()), /structural/);
  assert.throws(() => planSafeApply(approval(a), staged, files, [flagged], { ...ledger(), findings: [] }), /structural/);
  assert.throws(() => planSafeApply(approval(a), staged, files, [flagged], { ...ledger(), reviewedBy: '  ' }), /ledger/);
});
test('an edited file invalidates its recorded finding review', () => {
  const edited = { ...files, [a]: files[a] + ' -- changed' };
  const ok = { ...approval(a), migrations: [{ file: a, sha256: digest(edited[a]) }] };
  assert.throws(() => planSafeApply(ok, staged, edited, [flagged], ledger()), /structural/);
});
test('a review that undercounts occurrences stops the batch', () => {
  const twice = [flagged, flagged];
  assert.throws(() => planSafeApply(approval(a), staged, files, twice, ledger()), /structural/);
  assert.deepEqual(planSafeApply(approval(a), staged, files, twice, ledger({ occurrences: 2 })).apply.length, 1);
});
test('a review bound to a file nobody approved is rejected', () => {
  assert.throws(() => planSafeApply(approval(a), staged, files, [flagged],
    ledger({ file: b })), /not bound to an approved file/);
});
test('a review for the wrong target is rejected', () => {
  assert.throws(() => planSafeApply(approval(a), staged, files, [flagged],
    { ...ledger(), projectRef: 'other_project' }), /ledger/);
});

const APPROVED_FILES = [
  '20261104031935_1dee9461-4e42-4edf-a3cb-20110c767259.sql',
  '20261105000000_competition_fixture_visibility.sql',
  '20261105000100_competition_vault_access.sql',
  '20261105000200_competition_role_email_invites.sql',
  '20261105000300_club_invite_message_defaults.sql',
  '20261105000400_send_welcome_dm.sql',
  '20261109232052_a578f787-ba4e-4669-8bf0-c6ce2e552389.sql',
  '20261111075407_ba34e1c2-bd8e-48f2-8993-461b53e500a9.sql', '20261111190554_1ec9242a-4756-47e6-b5fd-257ad86a61a5.sql', '20261111223212_c53a8549-4fa2-413a-b6fe-876d561d1d1e.sql',
  '20261130112839_a3dcaa85-212d-4c84-9b80-b4ca75473e46.sql', '20261130112959_42498a7b-0603-46ca-a7c2-c0fee295098a.sql', '20261130113138_3886c60d-3a49-4344-b488-3e2ef46ebfc6.sql', '20261130113842_e6c28c89-6330-4e33-aa66-2254b086d29c.sql',
  '20261203211349_d3fdcfed-d661-4d3d-94a8-a6e6aee07192.sql',
  '20261203211444_1eaa2cbf-67b8-4cdf-be4c-5144505bef07.sql',
  PHOTO_COMMENT_NOTICE_FILE,
  STAFF_GAME_RSVP_POINTS_FILE,
  TEAM_ALLOWANCE_FILE,
  '20261211000000_increase_free_club_team_allowance.sql',
].sort();

function realRelease() {
  const input = readSafeInputs(process.cwd());
  const policy = JSON.parse(readFileSync('scripts/auth-release-policy.json', 'utf8'));
  const staged = planSafeStaging(input.manifest, input.files, policy, []);
  const candidates = Object.fromEntries(staged.candidates.map(entry => [entry.file, input.files[entry.file]]));
  const check = spawnSync('python3', ['scripts/structural-sql-check.py'],
    { input: JSON.stringify(candidates), encoding: 'utf8' });
  assert.equal(check.error, undefined, 'structural parser must be available');
  return { input, staged, findings: JSON.parse(check.stdout),
    approval: JSON.parse(readFileSync('docs/release-review/safe-apply-approval.json', 'utf8')),
    reviewed: JSON.parse(readFileSync('docs/release-review/safe-apply-reviewed-findings.json', 'utf8')) };
}

test('repository approval selects exactly the existing owner-approved structural batches', () => {
  const { input, staged, findings, approval: ok, reviewed } = realRelease();
  const { apply } = planSafeApply(ok, staged, input.files, findings, reviewed);
  assert.deepEqual(apply.map(x => x.file), APPROVED_FILES);
});
test('without the reviewed-findings ledger the flagged batches stop the release', () => {
  const { input, staged, findings, approval: ok } = realRelease();
  assert.throws(() => planSafeApply(ok, staged, input.files, findings, null), /structural check failed/);
});
test('every recorded finding matches the live parser output byte for byte', () => {
  const { input, approval: ok, reviewed } = realRelease();
  const live = new Set();
  for (const entry of reviewed.findings) {
    const sql = input.files[entry.file];
    assert.equal(digest(sql), entry.sha256, `${entry.file} fingerprint drifted`);
    const check = spawnSync('python3', ['scripts/structural-sql-check.py'],
      { input: JSON.stringify({ [entry.file]: sql }), encoding: 'utf8' });
    const found = JSON.parse(check.stdout).map(f => f.slice(entry.file.length + 2));
    assert.equal(found.filter(f => f === entry.finding).length, entry.occurrences, `${entry.file}: ${entry.finding}`);
    live.add(`${entry.file}\u0000${entry.finding}`);
  }
  for (const f of reviewed.findings) assert.ok(live.has(`${f.file}\u0000${f.finding}`));
});

test('the five batch files are the reviewed candidates split without edits', () => {
  const strip = name => readFileSync(`supabase/migrations/${name}`, 'utf8').split('\n').slice(1).join('\n');
  const competition = ['20261105000000_competition_fixture_visibility.sql',
    '20261105000100_competition_vault_access.sql', '20261105000200_competition_role_email_invites.sql']
    .map(strip).join('\n');
  const invitation = ['20261105000300_club_invite_message_defaults.sql', '20261105000400_send_welcome_dm.sql']
    .map(strip).join('\n');
  assert.equal(competition, readFileSync('docs/release-review/competition-functions-prod-candidate.sql', 'utf8'));
  assert.equal(invitation, readFileSync('docs/release-review/invitation-welcome-prod-candidate.sql', 'utf8'));
});

test('the safe-apply runner applies exactly the existing approved batches, one transaction each', () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'safe-apply-runner-'));
  const log = path.join(temp, 'commands');
  const catalog = { rsvpsPresent: true, rsvpsRls: true, pointsIncrementPresent: true, triggers: [] };
  const readback = { ...catalog, triggers: [{ name: 'award_staff_game_rsvp_points',
    schema: 'public', function: 'award_staff_game_rsvp_points', enabled: 'O', events: 29, writesStaffAttendance: true }] };
  const seats = { missing: [], clubIdIsKey: true, subscriptionClubIsKey: true, pricingVersionPresent: false,
    allowanceObjectsPresent: false, migrationRecorded: false, allowanceProtected: false };
  const appliedSeats = { ...seats, allowanceObjectsPresent: true, migrationRecorded: true, allowanceProtected: true };
  try {
    writeFileSync(path.join(temp, 'psql'), [
      '#!/bin/sh',
      'for a in "$@"; do',
      `  case "$a" in *competition-upload-dependency-preflight*) printf '%s' '${JSON.stringify(competitionUploadDependencies.map((_, id) => ({ id, exists: true })))}'; exit 0;; esac`,
      `  case "$a" in *staff-attendance-catalog*) if [ -f "$SAFE_TEST_LOG.attendance" ]; then printf '%s' '${JSON.stringify(readback)}'; else printf '%s' '${JSON.stringify(catalog)}'; fi; exit 0;; esac`,
      `  case "$a" in *club-team-allowance-catalog*) if [ -f "$SAFE_TEST_LOG.seats" ]; then printf '%s' '${JSON.stringify(appliedSeats)}'; else printf '%s' '${JSON.stringify(seats)}'; fi; exit 0;; esac`,
      '  if [ "$a" = "--single-transaction" ]; then',
      '    printf "\\n=== WRITE ===\\n" >> "$SAFE_TEST_LOG"',
      '    cat >> "$SAFE_TEST_LOG"',
      '    if grep -q "CREATE TRIGGER award_staff_game_rsvp_points" "$SAFE_TEST_LOG"; then touch "$SAFE_TEST_LOG.attendance"; fi',
      '    if grep -q "DO \\$check_team_allowance" "$SAFE_TEST_LOG"; then touch "$SAFE_TEST_LOG.seats"; fi',
      '    exit 0',
      '  fi',
      'done',
      'printf "[]"',
      '',
    ].join('\n'), { mode: 0o755 });
    const result = spawnSync(process.execPath, ['scripts/supabase-structural-release.mjs'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${temp}:${process.env.PATH}`, SAFE_TEST_LOG: log,
        GITHUB_REF: 'refs/heads/prod', PROJECT_REF: SAFE_TARGET,
        SUPABASE_ACCESS_TOKEN: 'fixture-only', SUPABASE_DB_PASSWORD: 'fixture-only',
        GITHUB_SHA: 'a'.repeat(40), RELEASE_MODE: 'safe-apply', RELEASE_REPORT_DIR: temp },
    });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(readFileSync(path.join(temp, 'release-report.json'), 'utf8'));
    assert.equal(report.phase, 'safe-apply-complete');
    assert.deepEqual(report.apply, APPROVED_FILES);
    assert.deepEqual(report.applied, APPROVED_FILES);
    assert.deepEqual(report.alreadyApplied, []);
    assert.deepEqual(report.teamAllowancePreflight, seats);
    assert.deepEqual(report.teamAllowanceReadback, appliedSeats);
    assert.equal(report.dataCopy, false);
    const input = readSafeInputs(process.cwd());
    assert.deepEqual(report.held, input.manifest.sources
      .filter(row => row.disposition === 'hold').map(row => row.file));
    const written = readFileSync(log, 'utf8').split('\n=== WRITE ===\n').slice(1);
    assert.equal(written.length, APPROVED_FILES.length, 'one transaction per approved file');
    for (const file of APPROVED_FILES) {
      const version = file.split('_')[0];
      const name = file.slice(15, -4);
      const chunk = written.find(part => part.startsWith(input.files[file]));
      assert.ok(chunk, `${file}: its exact SQL was not submitted`);
      assert.equal(chunk.match(/INSERT INTO supabase_migrations\.schema_migrations/g)?.length, 1,
        `${file}: exactly one truthful ledger row`);
      assert.match(chunk, new RegExp(`VALUES \\('${version}', '${name}'\\)`));
    }
    const freeAllowanceWrite = written.find(part => part.startsWith(input.files[FREE_TEAM_ALLOWANCE_FILE]));
    assert.match(freeAllowanceWrite, /allowanceProtected[\s\S]+freeTeamAllowance'\) IS DISTINCT FROM '5'/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

for (const file of [
  '20261116085314_683fa371-acd8-47b9-b075-dfb0ab364037.sql',
  '20261116085410_2513732e-4dfa-47f6-95c3-2286246d2fbf.sql',
  '20261116085524_4b841888-bc21-4ad7-a0a7-46a281a453f5.sql',
  '20261116085655_e85f1309-b328-4abb-a5d8-08714960627e.sql',
  '20261121225522_160f9101-5bfe-46cc-9f5d-f8de60ed0cac.sql',
  '20261203091622_801bec81-e9be-4e95-b287-e11da9e9f8a5.sql',
  '20261203093334_c1e1d98a-cb17-41b6-98b5-1df0df015fd8.sql',
]) {
  test(`DEV migration remains fingerprinted and held, even with an attempted approval: ${file}`, () => {
    const input = readSafeInputs(process.cwd());
    const stage = planSafeStaging(input.manifest, input.files, { migrations: [] }, []);
    assert.equal(stage.held.find(entry => entry.file === file)?.sha256, digest(input.files[file]));
    assert.equal(stage.deploymentAuthorized, false);
    assert.throws(() => planSafeApply({ schemaVersion: 1, projectRef: SAFE_TARGET,
      approvedBy: 'test-only attempted approval', migrations: [{ file, sha256: digest(input.files[file]) }] },
      stage, input.files, []), /held original cannot be approved/);
  });
}

test('seat rollout accepts the legacy production schema and requires verified protections after install', () => {
  const catalog = { missing: [], clubIdIsKey: true, subscriptionClubIsKey: true, pricingVersionPresent: false,
    allowanceObjectsPresent: false, migrationRecorded: false, allowanceProtected: false };
  assert.doesNotThrow(() => assertTeamAllowanceCatalog(catalog));
  assert.throws(() => assertTeamAllowanceCatalog({ ...catalog, missing: ['teams.deleted_at'] }), /dependencies/);
  const installed = { ...catalog, allowanceObjectsPresent: true, migrationRecorded: true };
  assert.throws(() => assertTeamAllowanceCatalog(installed, true), /dependencies/);
  assert.doesNotThrow(() => assertTeamAllowanceCatalog({ ...installed, allowanceProtected: true }, true));
});

test('email push deployment is bound to the approved source and requires the exact migration on PROD', () => {
  const { files: sources } = readSafeInputs(process.cwd());
  const ownerApproval = JSON.parse(readFileSync('docs/release-review/safe-apply-approval.json', 'utf8'));
  const installed = [{ version: PHOTO_COMMENT_NOTICE_FILE.split('_')[0] }];
  assert.equal(approvedEmailPushSource(ownerApproval, sources, installed), ownerApproval.emailPushRelease.sourceCommit);
  assert.throws(() => approvedEmailPushSource(ownerApproval, sources, []), /before publishing/);
  const changed = { ...sources, [PHOTO_COMMENT_NOTICE_FILE]: sources[PHOTO_COMMENT_NOTICE_FILE] + '\n' };
  assert.throws(() => approvedEmailPushSource(ownerApproval, changed, installed), /approval required/);
  const expanded = structuredClone(ownerApproval);
  expanded.emailPushRelease.functions.push('another-function');
  assert.throws(() => approvedEmailPushSource(expanded, sources, installed), /approval required/);
});

test('email push deploys the two existing functions with their live JWT settings', async () => {
  const sender = 'send-push-notification';
  const retry = 'retry-missed-push-notifications';
  const versions = new Map([[sender, 4], [retry, 8]]);
  const read = async slug => ({ slug, status: 'ACTIVE', version: versions.get(slug), verify_jwt: slug === sender });
  const deploys = [];
  const receipts = [];
  await publishEmailPushFunctions(read, (slug, jwtFlag) => {
    deploys.push([slug, jwtFlag]);
    versions.set(slug, versions.get(slug) + 1);
  }, state => receipts.push(state));
  assert.deepEqual(deploys, [[sender, '--no-verify-jwt=false'], [retry, '--no-verify-jwt=true']]);
  assert.deepEqual(receipts, [{ name: sender, version: 5, verifyJwt: true }, { name: retry, version: 9, verifyJwt: false }]);
});

test('missing function metadata blocks the whole release and bad readback stops the second deployment', async () => {
  const sender = 'send-push-notification';
  const ready = slug => ({ slug, status: 'ACTIVE', version: 4, verify_jwt: true });
  const deploys = [];
  await assert.rejects(publishEmailPushFunctions(async slug => slug === sender ? ready(slug) : null,
    slug => deploys.push(slug), () => assert.fail('unexpected receipt')), /Could not verify/);
  assert.deepEqual(deploys, []);
  await assert.rejects(publishEmailPushFunctions(async slug => ready(slug),
    slug => deploys.push(slug), () => assert.fail('unexpected receipt')), /readback did not match/);
  assert.deepEqual(deploys, [sender]);
});
