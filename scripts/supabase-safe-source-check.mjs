import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSafeInputs, planSafeStaging } from './supabase-safe-staging.mjs';
import { planSafeApply } from './supabase-safe-apply.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPROVED_FILES = [
  '20261104031935_1dee9461-4e42-4edf-a3cb-20110c767259.sql',
  '20261105000000_competition_fixture_visibility.sql',
  '20261105000100_competition_vault_access.sql',
  '20261105000200_competition_role_email_invites.sql',
  '20261105000300_club_invite_message_defaults.sql',
  '20261105000400_send_welcome_dm.sql',
  '20261109232052_a578f787-ba4e-4669-8bf0-c6ce2e552389.sql',
  '20261111075407_ba34e1c2-bd8e-48f2-8993-461b53e500a9.sql', '20261111190554_1ec9242a-4756-47e6-b5fd-257ad86a61a5.sql', '20261111223212_c53a8549-4fa2-413a-b6fe-876d561d1d1e.sql',
  '20261130112839_a3dcaa85-212d-4c84-9b80-b4ca75473e46.sql',
  '20261130112959_42498a7b-0603-46ca-a7c2-c0fee295098a.sql',
  '20261130113138_3886c60d-3a49-4344-b488-3e2ef46ebfc6.sql',
  '20261130113842_e6c28c89-6330-4e33-aa66-2254b086d29c.sql',
  '20261203211349_d3fdcfed-d661-4d3d-94a8-a6e6aee07192.sql',
  '20261203211444_1eaa2cbf-67b8-4cdf-be4c-5144505bef07.sql',
  '20261204060000_notify_photo_comment_reactions.sql',
  '20261204074000_staff_game_rsvp_points.sql',
  '20261207030000_enforce_club_team_allowance.sql',
  '20261212090000_enforce_direct_message_eligibility.sql',
];

/** Offline consistency only. An empty ledger makes no claim about target history. */
export function validateSafeSources(root = ROOT) {
  const json = relative => JSON.parse(readFileSync(path.join(root, relative), 'utf8'));
  const { files, manifest } = readSafeInputs(root);
  const staged = planSafeStaging(manifest, files, json('scripts/auth-release-policy.json'), []);
  const approval = json('docs/release-review/safe-apply-approval.json');
  const reviewed = json('docs/release-review/safe-apply-reviewed-findings.json');
  const candidates = Object.fromEntries(staged.candidates.map(({ file }) => [file, files[file]]));
  const check = spawnSync('python3', [path.join(ROOT, 'scripts/structural-sql-check.py')], {
    input: JSON.stringify(candidates), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 30000,
  });
  if (check.error || ![0, 1].includes(check.status)) throw new Error('Offline SQL parser unavailable');
  const findings = JSON.parse(check.stdout);
  if (!Array.isArray(findings) || findings.some(f => typeof f !== 'string')) throw new Error('Invalid SQL parser findings');
  assert.deepEqual(approval.migrations.map(({ file }) => file).sort(), APPROVED_FILES, 'Existing exact owner-approved migration inventory required');
  const { apply, skipped } = planSafeApply(approval, staged, files, findings, reviewed);
  assert.deepEqual(skipped, [], 'Every offline approval must be a candidate');
  assert.deepEqual(apply.map(({ file }) => file), approval.migrations.map(({ file }) => file).sort());
  return { sourceInventory: staged.sourceInventory, approved: apply.map(({ file }) => file), held: staged.held,
    deploymentAuthorized: false, historyWrites: false, targetVerified: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const r = validateSafeSources();
    console.log(`Offline sources valid: ${r.sourceInventory.length} originals, ${r.approved.length} approved, ${r.held.length} held. No target verification or deployment authorization.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
