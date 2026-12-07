import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { databaseFailureCategory, PROD_REF } from './supabase-structural-release.mjs';

const DEV_REF = 'ecsdwrarzfexssxtrymj';
const migrationRef = 'refs/heads/release/club-team-allowance';

export const TEAM_ALLOWANCE_FILE = '20261207030000_enforce_club_team_allowance.sql';
export const teamAllowanceCatalogSql = `SELECT jsonb_build_object(
  'missing', ARRAY(
    SELECT relation || '.' || column_name || ' (' || required_type || ')'
    FROM (VALUES
      ('clubs', 'id', 'uuid'),
      ('teams', 'club_id', 'uuid'),
      ('teams', 'deleted_at', 'timestamp with time zone'),
      ('club_subscriptions', 'club_id', 'uuid'),
      ('club_subscriptions', 'is_pro', 'boolean'),
      ('club_subscriptions', 'is_pro_football', 'boolean'),
      ('club_subscriptions', 'admin_pro_override', 'boolean'),
      ('club_subscriptions', 'admin_pro_football_override', 'boolean'),
      ('club_subscriptions', 'is_trial', 'boolean'),
      ('club_subscriptions', 'trial_ends_at', 'timestamp with time zone'),
      ('club_subscriptions', 'expires_at', 'timestamp with time zone'),
      ('club_subscriptions', 'team_limit', 'integer'),
      ('club_subscriptions', 'plan', 'string')
    ) AS required(relation, column_name, required_type)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
      WHERE a.attrelid = pg_catalog.to_regclass('public.' || relation)
        AND a.attname = column_name AND a.attnum > 0 AND NOT a.attisdropped
        AND (pg_catalog.format_type(a.atttypid, NULL) = required_type OR
          (required_type = 'string' AND t.typcategory IN ('S','E')))
    )
  ),
  'clubIdIsKey', EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attname = 'id'
    WHERE c.conrelid = pg_catalog.to_regclass('public.clubs') AND c.contype IN ('p','u')
      AND c.conkey = ARRAY[a.attnum]
  ),
  'subscriptionClubIsKey', EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attname = 'club_id'
    WHERE c.conrelid = pg_catalog.to_regclass('public.club_subscriptions') AND c.contype IN ('p','u')
      AND c.conkey = ARRAY[a.attnum]
  ),
  'pricingVersionPresent', EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = pg_catalog.to_regclass('public.club_subscriptions')
      AND attname = 'pricing_version' AND NOT attisdropped
  ),
  'migrationRecorded', EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261207030000'
  ),
  'allowanceObjectsPresent',
    pg_catalog.to_regclass('public.club_team_allowance_locks') IS NOT NULL OR
    pg_catalog.to_regprocedure('public.enforce_club_team_allowance()') IS NOT NULL OR
    EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = pg_catalog.to_regclass('public.teams') AND tgname = 'enforce_club_team_allowance')
) AS evidence`;

export function assertTeamAllowanceCatalog(evidence, installed = false) {
  if (!evidence?.clubIdIsKey || !evidence.subscriptionClubIsKey ||
      !Array.isArray(evidence.missing) || evidence.missing.length ||
      evidence.allowanceObjectsPresent !== installed || evidence.migrationRecorded !== installed) {
    throw new Error('Club team allowance catalog dependencies did not match');
  }
}

export function devTeamAllowanceRehearsal(migration, fixture) {
  const schema = 'ignite_team_allowance_rehearsal';
  const sections = fixture.split(`\\ir ../migrations/${TEAM_ALLOWANCE_FILE}`);
  if (sections.length !== 2 || !/\nROLLBACK;\s*$/.test(sections[1])) {
    throw new Error('Unexpected isolated fixture structure');
  }
  const setup = sections[0].split('\n').filter(line => !/^(?:\\set |BEGIN;|CREATE ROLE )/.test(line)).join('\n');
  const assertions = sections[1].replace(/\nROLLBACK;\s*$/, '');
  const rehearsal = [setup, migration, assertions].join('\n')
    .replaceAll('public.', `${schema}.`).replaceAll('pg_temp.', `${schema}.`);
  return `DO $dev_team_rehearsal$
  BEGIN
    PERFORM pg_catalog.set_config('lock_timeout', '2s', true);
    BEGIN
      EXECUTE $exact_team_migration$${migration}$exact_team_migration$;
      IF (
        SELECT t.tgtype = 21 AND t.tgenabled = 'O' AND f.prosecdef AND c.relrowsecurity
        FROM pg_catalog.pg_trigger t
        JOIN pg_catalog.pg_proc f ON f.oid = t.tgfoid
        JOIN pg_catalog.pg_class c ON c.oid = 'public.club_team_allowance_locks'::regclass
        WHERE t.tgrelid = 'public.teams'::regclass AND t.tgname = 'enforce_club_team_allowance'
          AND f.oid = 'public.enforce_club_team_allowance()'::regprocedure
          AND NOT EXISTS (
            SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS roles(role_name)
            WHERE pg_catalog.has_table_privilege(role_name, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               OR pg_catalog.has_function_privilege(role_name, f.oid, 'EXECUTE')
          )
      ) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Installed allowance protections did not match';
      END IF;
      CREATE SCHEMA ${schema};
      EXECUTE $team_fixtures$${rehearsal}$team_fixtures$;
      RAISE SQLSTATE 'ZA001' USING MESSAGE = 'Completed team allowance rehearsal';
    EXCEPTION WHEN SQLSTATE 'ZA001' THEN
      IF SQLERRM <> 'Completed team allowance rehearsal' THEN RAISE; END IF;
    END;
  END $dev_team_rehearsal$`;
}

async function queryDev(query, readOnly, stage) {
  const response = await fetch(`https://api.supabase.com/v1/projects/${DEV_REF}/database/query`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, read_only: readOnly }),
  });
  if (!response.ok) throw new Error(`DEV ${stage} refused (HTTP ${response.status})`);
  return response.json();
}

async function main() {
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REF !== migrationRef ||
      process.env.PROJECT_REF !== PROD_REF || !process.env.SUPABASE_DB_PASSWORD || !process.env.SUPABASE_ACCESS_TOKEN) {
    throw new Error('Exact manual release branch and database credentials required');
  }
  const connection = `postgresql://postgres@db.${PROD_REF}.supabase.co:5432/postgres?sslmode=require&connect_timeout=10`;
  const result = spawnSync('psql', [connection, '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', teamAllowanceCatalogSql], {
    encoding: 'utf8', timeout: 30000, maxBuffer: 16384,
    env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD,
      PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=2000' },
  });
  if (result.error || result.status !== 0) throw new Error(`PROD catalog inspection failed: ${databaseFailureCategory(result)}`);
  const prod = JSON.parse(result.stdout);
  const [dev] = await queryDev(teamAllowanceCatalogSql, true, 'catalog inspection');
  console.log('PROD catalog', JSON.stringify(prod));
  console.log('DEV catalog', JSON.stringify(dev?.evidence));
  assertTeamAllowanceCatalog(prod);
  assertTeamAllowanceCatalog(dev?.evidence);
  const migration = readFileSync(new URL(`../supabase/migrations/${TEAM_ALLOWANCE_FILE}`, import.meta.url), 'utf8');
  const fixtures = readFileSync(new URL('../supabase/tests/club_team_allowance.sql', import.meta.url), 'utf8');
  await queryDev(devTeamAllowanceRehearsal(migration, fixtures), false, 'transactional rehearsal');
  const [after] = await queryDev(teamAllowanceCatalogSql, true, 'rollback verification');
  assertTeamAllowanceCatalog(after?.evidence);
  console.log('DEV exact DDL, permission checks and seat scenarios passed. Rollback verified by catalog.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
