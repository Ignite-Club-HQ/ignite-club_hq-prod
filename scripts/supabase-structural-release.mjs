import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditAuthMigrationPlan } from './auth-release-preflight.mjs';
import { readSafeInputs, planSafeStaging } from './supabase-safe-staging.mjs';
import { planSafeApply } from './supabase-safe-apply.mjs';
import { assertTeamAllowanceCatalog, FREE_TEAM_ALLOWANCE_FILE, TEAM_ALLOWANCE_FILE, teamAllowanceCatalogSql, teamAllowanceVerificationSql } from './club-team-allowance-preflight.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROD_REF = 'yabcfiuntwqjwvschnji';
export const hash = value => createHash('sha256').update(value).digest('hex');

export const STAFF_GAME_RSVP_POINTS_FILE = '20261204074000_staff_game_rsvp_points.sql';
const staffGameRsvpTrigger = 'award_staff_game_rsvp_points';

// Catalog evidence for the staff RSVP promotion. Never read attendee or points rows.
const STAFF_ATTENDANCE_CATALOG = `/* staff-attendance-catalog */ SELECT json_build_object(
  'rsvpsPresent', to_regclass('public.rsvps') IS NOT NULL,
  'rsvpsRls', (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.rsvps')),
  'pointsIncrementPresent', to_regprocedure('public.increment_user_club_points(uuid,uuid,integer)') IS NOT NULL,
  'triggers', (SELECT coalesce(json_agg(t), '[]'::json) FROM (
    SELECT trigger.tgname AS name, trigger.tgenabled AS enabled, trigger.tgtype AS events,
      ns.nspname AS schema, proc.proname AS function, md5(proc.prosrc) AS checksum,
      proc.prosrc ~* 'game_attendance|Game attendance [(]staff[)]' AS "writesStaffAttendance",
      proc.prosrc ~* 'coach_dut|event_dut|duty_assignment' AS "referencesDuties",
      proc.prosrc ~* 'increment_user_club_points|points_history' AS "referencesPoints"
    FROM pg_trigger AS trigger
    JOIN pg_proc AS proc ON proc.oid = trigger.tgfoid
    JOIN pg_namespace AS ns ON ns.oid = proc.pronamespace
    WHERE trigger.tgrelid = to_regclass('public.rsvps') AND NOT trigger.tgisinternal
    ORDER BY trigger.tgname LIMIT 32
  ) AS t)
);`;

export const COMPETITION_UPLOAD_FILE = '20261111075407_ba34e1c2-bd8e-48f2-8993-461b53e500a9.sql';
const competitionUploadHash = '7f622900b4c53cb3f4dd94edd9b0fdd193ed834946bf977827bc723978496418';
// Fixed source dependencies only: never execute the permission functions or read business rows.
export const competitionUploadDependencies = Object.freeze([
  ['storage schema', "EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'storage')"],
  ['storage.objects', "pg_catalog.to_regclass('storage.objects') IS NOT NULL"],
  ...['bucket_id', 'name'].map(column => [`storage.objects.${column}`, `EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = pg_catalog.to_regclass('storage.objects') AND attname = '${column}' AND attnum > 0 AND NOT attisdropped)`]),
  ['auth.uid()', "pg_catalog.to_regprocedure('auth.uid()') IS NOT NULL"],
  ['pg_catalog.split_part(text,text,integer)', "pg_catalog.to_regprocedure('pg_catalog.split_part(text,text,integer)') IS NOT NULL"],
  ['public.competition_vault_storage_access(text,boolean)', "pg_catalog.to_regprocedure('public.competition_vault_storage_access(text,boolean)') IS NOT NULL"],
  ...['anon', 'authenticated'].map(role => [`${role} role`, `EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${role}')`]),
].map(([object, expression]) => Object.freeze({ object, expression })));

export function competitionUploadPreflightSql(files, pending) {
  if (!pending.some(item => item.file === COMPETITION_UPLOAD_FILE)) return null;
  if (hash(files[COMPETITION_UPLOAD_FILE] || '') !== competitionUploadHash) {
    throw new Error('Competition upload preflight source changed; dependency review required before writes');
  }
  const rows = competitionUploadDependencies.map(({ expression }, index) => `(${index}, (${expression}))`).join(',\n');
  return `/* competition-upload-dependency-preflight */\nSELECT json_agg(json_build_object('id', id, 'exists', present) ORDER BY id) FROM (VALUES ${rows}) AS dependencies(id, present);`;
}

export function readCompetitionUploadPreflight(stdout) {
  let rows;
  try { rows = JSON.parse(stdout); } catch { throw new Error('Competition upload dependency preflight unreadable; release held before writes'); }
  if (!Array.isArray(rows) || rows.length !== competitionUploadDependencies.length
      || rows.some((row, index) => row?.id !== index || typeof row.exists !== 'boolean'
        || Object.keys(row).sort().join(',') !== 'exists,id')) {
    throw new Error('Competition upload dependency preflight incomplete; release held before writes');
  }
  // Output names come exclusively from the fixed inventory, never database diagnostics.
  return rows.flatMap((row, index) => row.exists ? [] : [competitionUploadDependencies[index].object]);
}

export function planRelease(policy, files, ledger, heldSources = {}) {
  if (!Array.isArray(ledger) || ledger.length > 10000) throw new Error('Bounded live migration ledger required');
  if (!heldSources || typeof heldSources !== 'object' || Array.isArray(heldSources) || Object.keys(heldSources).length > 6) throw new Error('Bounded protected-source archive required');
  if (!policy || !Array.isArray(policy.migrations)) throw new Error('Migration policy required');
  // Validate every policy entry with the unchanged auditor before narrowing to
  // executable sources. Ignore its issues here; the live audit below owns them.
  auditAuthMigrationPlan(policy, files, ledger.map(row => row.version), []);
  for (const [name, source] of Object.entries(heldSources)) {
    const entry = policy.migrations.find(item => item.file === name);
    if (!entry || entry.prodStatus !== 'blocked' || typeof source !== 'string' || hash(source) !== entry.sha256) throw new Error('Archive must contain only exact blocked policy sources');
  }
  const versions = ledger.map(row => row.version);
  const pending = Object.keys(files).filter(file => !versions.includes(file.split('_')[0])).sort();
  const plan = pending.map(file => ({ file, sha256: hash(files[file]) }));
  // A policy can refer to future main-only sources absent from this branch AND
  // target ledger. Preserve their bytes outside executable migrations; never
  // use this archive to excuse missing applied or modified executable SQL.
  const archivedIssues = [];
  const activePolicy = { ...policy, migrations: policy.migrations.filter(entry => {
    if (Object.hasOwn(files, entry.file) || versions.includes(entry.file.split('_')[0])) return true;
    const archived = heldSources[entry.file];
    if (entry.prodStatus !== 'blocked' || typeof archived !== 'string' || hash(archived) !== entry.sha256) {
      archivedIssues.push(`${entry.file}: absent future source has no fingerprint-matched held archive`);
    }
    return false;
  }) };
  const issues = [...archivedIssues, ...auditAuthMigrationPlan(activePolicy, files, versions, plan)];
  const localVersions = new Set(Object.keys(files).map(file => file.split('_')[0]));
  for (const row of ledger) {
    if (!localVersions.has(row.version)) issues.push(`${row.version}: target history has no source migration; no repair is authorized`);
  }
  return { plan, issues };
}

export function selectFunctions(changedPaths, available) {
  if (changedPaths.some(file => file === 'supabase/config.toml' || file.startsWith('supabase/functions/_shared/'))) return [...available].sort();
  const names = [...new Set(changedPaths.filter(file => file.startsWith('supabase/functions/')).map(file => file.split('/')[2]))];
  if (names.some(name => !available.includes(name))) throw new Error('Deleted or unknown function requires separate review; no deletion is authorized');
  return names.sort();
}

export const PHOTO_COMMENT_NOTICE_FILE = '20261204060000_notify_photo_comment_reactions.sql';
const emailPushFunctions = ['send-push-notification', 'retry-missed-push-notifications'];

export function approvedEmailPushSource(approval, files, ledger) {
  const release = approval.emailPushRelease;
  const receipt = approval.migrations?.find(item => item.file === PHOTO_COMMENT_NOTICE_FILE);
  if (!release || approval.projectRef !== PROD_REF || typeof release.approvedBy !== 'string' || !release.approvedBy.trim()
      || typeof release.approvedAt !== 'string' || !Number.isFinite(Date.parse(release.approvedAt))
      || !/^[a-f0-9]{40}$/.test(release.sourceCommit ?? '')
      || JSON.stringify(release.functions) !== JSON.stringify(emailPushFunctions)
      || !receipt || receipt.sha256 !== hash(files[PHOTO_COMMENT_NOTICE_FILE] ?? '')) {
    throw new Error('Exact production email push approval required');
  }
  if (!ledger.some(row => row.version === PHOTO_COMMENT_NOTICE_FILE.split('_')[0])) {
    throw new Error('Apply the approved photo-comment reaction migration before publishing its push functions');
  }
  return release.sourceCommit;
}

export async function publishEmailPushFunctions(readFunction, deployFunction, recordFunction) {
  async function readExisting(slug) {
    const state = await readFunction(slug);
    if (state?.slug !== slug || state.status !== 'ACTIVE' || typeof state.verify_jwt !== 'boolean'
        || !Number.isSafeInteger(state.version) || state.version < 1) {
      throw new Error(`Could not verify the current production settings for ${slug}`);
    }
    return state;
  }

  const before = await Promise.all(emailPushFunctions.map(readExisting));
  for (const state of before) {
    await deployFunction(state.slug, `--no-verify-jwt=${!state.verify_jwt}`);
    const after = await readExisting(state.slug);
    if (after.verify_jwt !== state.verify_jwt || after.version <= state.version) {
      throw new Error(`Production function readback did not match for ${state.slug}`);
    }
    recordFunction({ name: state.slug, version: after.version, verifyJwt: after.verify_jwt });
  }
}

export function databaseFailureCategory(result) {
  // Inspect locally, but never publish stderr: it may contain credentials or row values.
  const diagnostic = String(result.stderr || '');
  if (result.error?.code === 'ENOENT') return 'database client unavailable';
  if (/password authentication failed|28P01/i.test(diagnostic)) return 'database authentication refused';
  if (/could not translate host name|name or service not known/i.test(diagnostic)) return 'database address could not be resolved';
  if (/network is unreachable|no route to host/i.test(diagnostic)) return 'database network unreachable';
  if (/connection refused/i.test(diagnostic)) return 'database connection refused';
  if (/connection timed out|timeout expired/i.test(diagnostic)) return 'database connection timed out';
  if (/SSL|certificate verify failed/i.test(diagnostic)) return 'database secure connection failed';
  if (/permission denied|42501/i.test(diagnostic)) return 'database permission refused';
  if (/lock timeout|55P03/i.test(diagnostic)) return 'database lock timeout';
  if (/statement timeout|57014/i.test(diagnostic)) return 'database statement timeout';
  if (/does not exist|42P01|42703|42883/i.test(diagnostic)) return 'required database object missing';
  if (/already exists|42710|42P07/i.test(diagnostic)) return 'database object already exists';
  if (/syntax error|42601/i.test(diagnostic)) return 'database SQL syntax rejected';
  return 'unclassified database command failure (raw details withheld)';
}

function run(command, args, options = {}) {
  const { releaseStage, ...spawnOptions } = options;
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...spawnOptions });
  if (result.error || result.status !== 0) {
    const detail = command === 'psql' ? ` during ${releaseStage || 'database command'}: ${databaseFailureCategory(result)}` : '';
    throw new Error(`${command} failed${detail}; release stopped (no retry or repair)`);
  }
  return result.stdout;
}

function readStaffAttendanceCatalog(connection) {
  return JSON.parse(run('psql', [connection, '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', STAFF_ATTENDANCE_CATALOG], {
    releaseStage: 'read-only staff attendance catalog evidence',
    env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD, PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=30000' },
  }));
}

function readTeamAllowanceCatalog(connection, installed) {
  const catalog = JSON.parse(run('psql', [connection, '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', teamAllowanceCatalogSql], {
    releaseStage: installed ? 'club team allowance readback' : 'read-only club team allowance preflight',
    env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD,
      PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=2000' },
  }));
  assertTeamAllowanceCatalog(catalog, installed);
  return catalog;
}

export function checkStaffAttendanceCatalog(catalog, installed) {
  if (catalog?.rsvpsPresent !== true || catalog.rsvpsRls !== true ||
      catalog.pointsIncrementPresent !== true || !Array.isArray(catalog.triggers) ||
      catalog.triggers.length >= 32 || catalog.triggers.some(trigger => typeof trigger?.writesStaffAttendance !== 'boolean')) {
    throw new Error('Staff attendance release requires the RSVP table with RLS, points function, and a complete trigger inventory');
  }
  const awarding = catalog.triggers.filter(trigger => trigger.writesStaffAttendance || trigger.name === staffGameRsvpTrigger);
  if (!installed && awarding.length) throw new Error('Staff attendance release held because an existing RSVP trigger may already award staff game points');
  if (installed && (awarding.length !== 1 || awarding[0].name !== staffGameRsvpTrigger ||
      awarding[0].schema !== 'public' || awarding[0].function !== staffGameRsvpTrigger ||
      awarding[0].events !== 29 || awarding[0].enabled !== 'O' || !awarding[0].writesStaffAttendance)) {
    throw new Error('Staff attendance trigger readback did not match the approved deployment');
  }
}

function checkCompetitionUpload(connection, files, pending, report, save) {
  const sql = competitionUploadPreflightSql(files, pending);
  if (!sql) return;
  report.competitionUploadPreflight = { status: 'checking', file: COMPETITION_UPLOAD_FILE }; save();
  try {
    const missing = readCompetitionUploadPreflight(run('psql', [connection, '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
      releaseStage: 'competition upload dependency preflight (before all writes)',
      env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD,
        PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=2000' },
    }));
    report.competitionUploadPreflight = { status: missing.length ? 'missing' : 'present', file: COMPETITION_UPLOAD_FILE, missing }; save();
    if (missing.length) throw new Error(`Competition upload preflight missing database objects: ${missing.join('; ')}; release held before ALL writes (no repair)`);
  } catch (error) {
    report.phase = 'dependency-preflight-held'; save();
    throw error;
  }
}

async function main() {
  if (process.env.GITHUB_REF !== 'refs/heads/prod' || process.env.PROJECT_REF !== PROD_REF) throw new Error('Exact PROD branch and database required');
  for (const key of ['SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD', 'GITHUB_SHA']) {
    if (!process.env[key]) throw new Error(`${key} is required`);
  }
  const output = process.env.RELEASE_REPORT_DIR || path.join(process.env.RUNNER_TEMP || '/tmp', 'supabase-structural-release');
  mkdirSync(output, { recursive: true });
  const files = Object.fromEntries(readdirSync(path.join(root, 'supabase/migrations')).filter(file => file.endsWith('.sql')).map(file => [file, readFileSync(path.join(root, 'supabase/migrations', file), 'utf8')]));
  const policy = JSON.parse(readFileSync(path.join(root, 'scripts/auth-release-policy.json'), 'utf8'));
  // This connection is read-only for evidence. No DEV connection exists here.
  const connection = `postgresql://postgres@db.${PROD_REF}.supabase.co:5432/postgres?sslmode=require&connect_timeout=10`;
  const ledger = JSON.parse(run('psql', [connection, '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', "SELECT coalesce(json_agg(x ORDER BY version), '[]'::json) FROM (SELECT version FROM supabase_migrations.schema_migrations ORDER BY version LIMIT 10001) x"], {
    releaseStage: 'migration ledger read (before any writes)',
    env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD, PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=30000' },
  }));
  if (process.env.RELEASE_MODE === 'email-push-functions') {
    if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') throw new Error('Manual production dispatch required');
    const approval = JSON.parse(readFileSync(path.join(root, 'docs/release-review/safe-apply-approval.json'), 'utf8'));
    const source = approvedEmailPushSource(approval, files, ledger);
    run('git', ['merge-base', '--is-ancestor', source, process.env.GITHUB_SHA]);
    run('git', ['diff', '--quiet', source, process.env.GITHUB_SHA, '--', 'supabase/config.toml',
      'supabase/functions/_shared', ...emailPushFunctions.map(name => `supabase/functions/${name}`)]);
    const triggerPresent = run('psql', [connection, '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', `SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger AS t
      WHERE t.tgrelid = pg_catalog.to_regclass('public.photo_comment_reactions')
      AND t.tgname = 'notify_photo_comment_reaction' AND t.tgenabled IN ('O', 'A')
      AND t.tgfoid = pg_catalog.to_regprocedure('public.notify_photo_comment_reaction()')
    )`], {
      releaseStage: 'comment-reaction trigger readback (before function deployment)',
      env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD,
        PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=10000' },
    }).trim();
    if (triggerPresent !== 't') throw new Error('Production photo-comment reaction trigger is unavailable');

    const report = { commit: process.env.GITHUB_SHA, source, project: PROD_REF,
      phase: 'email-push-functions-checked', functions: [], dataCopy: false };
    const save = () => writeFileSync(path.join(output, 'release-report.json'), JSON.stringify(report, null, 2));
    save();
    await publishEmailPushFunctions(async name => {
      try {
        const result = await fetch(`https://api.supabase.com/v1/projects/${PROD_REF}/functions/${name}`, {
          headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}` },
          redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        return result.ok ? await result.json() : null;
      } catch {
        return null;
      }
    }, (name, jwtOption) => {
      run('supabase', ['functions', 'deploy', name, '--project-ref', PROD_REF, '--use-api', jwtOption, '--yes']);
    }, state => {
      report.functions.push(state);
      save();
      console.log(`Verified ${state.name} version ${state.version} with its existing JWT setting`);
    });
    report.phase = 'email-push-functions-complete';
    save();
    return;
  }

  // Safe-apply uses the exact owner-approved SQL and leaves Edge Functions alone.
  if (process.env.RELEASE_MODE === 'safe-apply') {
    const input = readSafeInputs(root);
    const staged = planSafeStaging(input.manifest, input.files, policy, ledger);
    const candidates = Object.fromEntries(staged.candidates.map(entry => [entry.file, input.files[entry.file]]));
    const check = spawnSync('python3', ['scripts/structural-sql-check.py'], { cwd: root, input: JSON.stringify(candidates), encoding: 'utf8' });
    if (check.error || ![0, 1].includes(check.status)) throw new Error('Safe-apply SQL parser unavailable');
    const findings = JSON.parse(check.stdout);
    if (!Array.isArray(findings)) throw new Error('Safe-apply SQL result unreadable');
    const approval = JSON.parse(readFileSync(path.join(root, 'docs/release-review/safe-apply-approval.json'), 'utf8'));
    const reviewedPath = path.join(root, 'docs/release-review/safe-apply-reviewed-findings.json');
    const reviewed = existsSync(reviewedPath) ? JSON.parse(readFileSync(reviewedPath, 'utf8')) : null;
    const { apply, skipped } = planSafeApply(approval, staged, input.files, findings, reviewed);
    const report = { commit: process.env.GITHUB_SHA, project: PROD_REF, phase: 'safe-apply-checked',
      apply: apply.map(x => x.file), alreadyApplied: skipped, held: staged.held.map(x => x.file), dataCopy: false, functions: [] };
    const save = () => writeFileSync(path.join(output, 'release-report.json'), JSON.stringify(report, null, 2));
    save();
    checkCompetitionUpload(connection, input.files, apply, report, save);
    if (apply.some(item => item.file === STAFF_GAME_RSVP_POINTS_FILE)) {
      report.staffAttendancePreflight = readStaffAttendanceCatalog(connection);
      save();
      checkStaffAttendanceCatalog(report.staffAttendancePreflight, false);
    }
    if (apply.some(item => item.file === TEAM_ALLOWANCE_FILE)) {
      report.teamAllowancePreflight = readTeamAllowanceCatalog(connection, false);
      save();
    }
    for (const item of apply) {
      // One transaction per approved file: its exact SQL plus its own truthful ledger row.
      let sql = `${input.files[item.file]}\n;\nINSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('${item.version}', '${item.name}');\n`;
      if (item.file === TEAM_ALLOWANCE_FILE) {
        sql += teamAllowanceVerificationSql();
      } else if (item.file === FREE_TEAM_ALLOWANCE_FILE) {
        sql += teamAllowanceVerificationSql(5);
      }
      run('psql', [connection, '-X', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-q'], {
        releaseStage: `approved migration ${item.file}`,
        input: sql, env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD, PGOPTIONS: '-c statement_timeout=60000 -c lock_timeout=5000' },
      });
      report.applied = [...(report.applied || []), item.file]; save();
      if (item.file === TEAM_ALLOWANCE_FILE) {
        report.teamAllowanceReadback = readTeamAllowanceCatalog(connection, true);
        save();
        console.log('Club team allowance trigger, private locks and migration ledger verified.');
      }
      if (item.file === FREE_TEAM_ALLOWANCE_FILE) {
        console.log('Five-team Free allowance and private allocation trigger verified in the migration transaction.');
      }
      if (item.file === STAFF_GAME_RSVP_POINTS_FILE) {
        report.staffAttendanceReadback = readStaffAttendanceCatalog(connection);
        save();
        checkStaffAttendanceCatalog(report.staffAttendanceReadback, true);
        const existing = report.staffAttendanceReadback.triggers.filter(trigger => trigger.name !== staffGameRsvpTrigger);
        if (JSON.stringify(existing) !== JSON.stringify(report.staffAttendancePreflight.triggers)) {
          throw new Error('An existing RSVP trigger changed during the staff attendance rollout');
        }
      }
    }
    report.phase = 'safe-apply-complete'; save();
    console.log(`Safe-apply complete: ${apply.length} approved migrations applied, ${skipped.length} already present, ${staged.held.length} held untouched; no data copy.`);
    return;
  }
  if (process.env.RELEASE_MODE === 'safe-plan') {
    const input = readSafeInputs(root);
    const staged = planSafeStaging(input.manifest, input.files, policy, ledger);
    const candidates = Object.fromEntries(staged.candidates.map(entry => [entry.file, input.files[entry.file]]));
    const check = spawnSync('python3', ['scripts/structural-sql-check.py'], {
      cwd: root, input: JSON.stringify(candidates), encoding: 'utf8',
    });
    if (check.error || ![0, 1].includes(check.status)) throw new Error('Safe-stage SQL parser unavailable');
    const findings = JSON.parse(check.stdout);
    if (!Array.isArray(findings)) throw new Error('Safe-stage SQL result unreadable');
    staged.issues.push(...findings);
    const staffAttendanceCatalog = readStaffAttendanceCatalog(connection);
    const report = { ...staged, commit: process.env.GITHUB_SHA, project: PROD_REF,
      phase: 'safe-plan-held', dataCopy: false, functions: [], staffAttendanceCatalog };
    writeFileSync(path.join(output, 'release-report.json'), JSON.stringify(report, null, 2));
    console.log(`Safe-only review: ${staged.candidates.length} candidates, ${staged.held.length} held originals. No database or function writes; target acceptance still required.`);
    return;
  }
  if (process.env.RELEASE_MODE && process.env.RELEASE_MODE !== 'full') throw new Error('Unknown release mode');
  const heldSources = JSON.parse(readFileSync(path.join(root, 'scripts/structural-held-sources.json'), 'utf8'));
  const { plan, issues } = planRelease(policy, files, ledger, heldSources);
  const pendingFiles = Object.fromEntries(plan.map(entry => [entry.file, files[entry.file]]));
  const sqlCheck = spawnSync('python3', ['scripts/structural-sql-check.py'], { cwd: root, input: JSON.stringify(pendingFiles), encoding: 'utf8' });
  if (sqlCheck.error || ![0, 1].includes(sqlCheck.status)) issues.push('SQL parser unavailable; release held');
  else {
    try { issues.push(...JSON.parse(sqlCheck.stdout)); } catch { issues.push('SQL inspection result unreadable; release held'); }
  }
  const before = process.env.RELEASE_BEFORE;
  if (!before || !/^[a-f0-9]{40}$/.test(before)) issues.push('Exact function comparison commit required');
  const available = readdirSync(path.join(root, 'supabase/functions')).filter(name => /^[a-z0-9-]+$/.test(name) && existsSync(path.join(root, 'supabase/functions', name, 'index.ts')));
  const changed = before && /^[a-f0-9]{40}$/.test(before) ? run('git', ['diff', '--name-only', before, process.env.GITHUB_SHA, '--', 'supabase/functions', 'supabase/config.toml']).trim().split('\n').filter(Boolean) : [];
  const functions = selectFunctions(changed, available);
  if (functions.includes('ignite-marketplace')) {
    const packaged = spawnSync(process.execPath, ['scripts/marketplace-package.mjs'], {cwd: root});
    if (packaged.status !== 0) issues.push('Marketplace Edge package mismatch');
    if (!ledger.some(row => row.version === '20261225030000')) issues.push('Marketplace migration must be independently released and verified first');
  }
  // These recovered privileged handlers remain held by the existing review.
  for (const name of functions) {
    if (['auto-rsvp-push-cron', 'chat-photo-gallery-reminders'].includes(name)) issues.push(`${name}: recovered privileged handler requires independent authorization review`);
  }
  const report = { commit: process.env.GITHUB_SHA, project: PROD_REF, phase: 'checked', plan, functions, issues, dataCopy: false };
  const save = () => writeFileSync(path.join(output, 'release-report.json'), JSON.stringify(report, null, 2));
  save();
  if (issues.length) {
    console.error(issues.join('\n'));
    throw new Error('Structural-only release held before ALL writes; see release report');
  }
  checkCompetitionUpload(connection, files, plan, report, save);
  run('supabase', ['link', '--project-ref', PROD_REF], { stdio: 'inherit' });
  // Full checked source inventory only: no filtered tree, repair or include-all.
  if (plan.length) run('supabase', ['db', 'push', '--linked', '--yes'], { stdio: 'inherit' });
  report.phase = 'schema-applied'; save();
  for (const name of functions) {
    // Connect uses signed raw events and scheduled calls consume one-use tickets.
    const gateway = name === 'ignite-marketplace' ? ['--no-verify-jwt'] : [];
    run('supabase', ['functions', 'deploy', name, '--project-ref', PROD_REF, ...gateway], { stdio: 'inherit' });
  }
  report.phase = 'complete'; save();
  console.log(`Structural-only release complete: ${plan.length} migrations, ${functions.length} function deployments; no data copy or operational repairs.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
