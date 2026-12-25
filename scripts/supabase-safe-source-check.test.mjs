import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { validateSafeSources } from './supabase-safe-source-check.mjs';
import { readSafeInputs } from './supabase-safe-staging.mjs';

const root = path.resolve(import.meta.dirname, '..');
const APPROVED = ['20261104031935_1dee9461-4e42-4edf-a3cb-20110c767259.sql',
  '20261105000000_competition_fixture_visibility.sql', '20261105000100_competition_vault_access.sql',
  '20261105000200_competition_role_email_invites.sql', '20261105000300_club_invite_message_defaults.sql',
  '20261105000400_send_welcome_dm.sql', '20261111075407_ba34e1c2-bd8e-48f2-8993-461b53e500a9.sql', '20261111190554_1ec9242a-4756-47e6-b5fd-257ad86a61a5.sql', '20261111223212_c53a8549-4fa2-413a-b6fe-876d561d1d1e.sql',
  '20261130112839_a3dcaa85-212d-4c84-9b80-b4ca75473e46.sql',
  '20261130112959_42498a7b-0603-46ca-a7c2-c0fee295098a.sql',
  '20261130113138_3886c60d-3a49-4344-b488-3e2ef46ebfc6.sql',
  '20261130113842_e6c28c89-6330-4e33-aa66-2254b086d29c.sql',
  '20261203211349_d3fdcfed-d661-4d3d-94a8-a6e6aee07192.sql',
  '20261203211444_1eaa2cbf-67b8-4cdf-be4c-5144505bef07.sql',
  '20261204060000_notify_photo_comment_reactions.sql', '20261204074000_staff_game_rsvp_points.sql',
  '20261207030000_enforce_club_team_allowance.sql',
  '20261212090000_enforce_direct_message_eligibility.sql',
  '20261216205135_d5aa702c-2b90-4c9a-9b32-a0a0e92f1232.sql'];

test('offline validation preserves all originals and the exact previously approved sources without granting deployment authority', () => {
  const r = validateSafeSources(root);
  assert.deepEqual(r.approved, APPROVED);
  assert.equal(r.held.length, 46);
  assert.ok(!r.held.some(({ file }) => file === '20261225033140_ignite_marketplace_jobs.sql'));
  assert.ok(!r.held.some(({ file }) => file === '20261207030000_enforce_club_team_allowance.sql'));
  assert.deepEqual(r.sourceInventory.map(({ file, sha256 }) => ({ file, sha256 })),
    readSafeInputs(root).manifest.sources.map(({ file, sha256 }) => ({ file, sha256 })));
  assert.equal(r.deploymentAuthorized, false);
  assert.equal(r.historyWrites, false);
  assert.equal(r.targetVerified, false);
});

test('edited held SQL fails the complete inventory check', () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'safe-source-test-'));
  try {
    const input = readSafeInputs(root);
    for (const [file, sql] of Object.entries(input.files)) {
      mkdirSync(path.join(temp, 'supabase/migrations'), { recursive: true });
      writeFileSync(path.join(temp, 'supabase/migrations', file), sql);
    }
    for (const file of ['scripts/auth-release-policy.json', 'docs/release-review/safe-release-manifest.json',
      'docs/release-review/safe-apply-approval.json', 'docs/release-review/safe-apply-reviewed-findings.json']) {
      mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      writeFileSync(path.join(temp, file), readFileSync(path.join(root, file)));
    }
    const held = input.manifest.sources.find(s => s.disposition === 'hold');
    assert.ok(held);
    writeFileSync(path.join(temp, 'supabase/migrations', held.file), input.files[held.file] + '\nDELETE FROM public.clubs;');
    assert.throws(() => validateSafeSources(temp), /fingerprint/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('PROD PR source check has no credentials or live executor and leaves runtime promotion separate', () => {
  const workflow = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.match(workflow, /if: github\.base_ref == 'prod'/);
  assert.match(workflow, /node scripts\/supabase-safe-source-check\.mjs/);
  assert.doesNotMatch(workflow, /supabase-structural-release\.mjs|SUPABASE_DB_PASSWORD|SUPABASE_ACCESS_TOKEN/);
  assert.doesNotMatch(workflow, /PROD auth release is blocked pending/);
});
