import { spawnSync } from 'node:child_process';
import { databaseFailureCategory, PROD_REF } from './supabase-structural-release.mjs';

const DEV_REF = 'ecsdwrarzfexssxtrymj';
const migrationRef = 'refs/heads/release/club-team-allowance';

const catalog = `SELECT jsonb_build_object(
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
      ('club_subscriptions', 'pricing_version', 'string'),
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
  'allowanceObjectsPresent',
    pg_catalog.to_regclass('public.club_team_allowance_locks') IS NOT NULL OR
    pg_catalog.to_regprocedure('public.enforce_club_team_allowance()') IS NOT NULL OR
    EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = pg_catalog.to_regclass('public.teams') AND tgname = 'enforce_club_team_allowance')
) AS evidence`;

async function main() {
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REF !== migrationRef ||
      process.env.PROJECT_REF !== PROD_REF || !process.env.SUPABASE_DB_PASSWORD || !process.env.SUPABASE_ACCESS_TOKEN) {
    throw new Error('Exact manual release branch and database credentials required');
  }
  const connection = `postgresql://postgres@db.${PROD_REF}.supabase.co:5432/postgres?sslmode=require&connect_timeout=10`;
  const result = spawnSync('psql', [connection, '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', catalog], {
    encoding: 'utf8', timeout: 30000, maxBuffer: 16384,
    env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD,
      PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=2000' },
  });
  if (result.error || result.status !== 0) throw new Error(`PROD catalog inspection failed: ${databaseFailureCategory(result)}`);
  console.log('PROD catalog', JSON.stringify(JSON.parse(result.stdout)));
  const response = await fetch(`https://api.supabase.com/v1/projects/${DEV_REF}/database/query`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: catalog, read_only: true }),
  });
  if (!response.ok) throw new Error(`DEV catalog inspection refused (HTTP ${response.status})`);
  const [row] = await response.json();
  if (!row || !row.evidence) throw new Error('DEV catalog inspection returned no evidence');
  console.log('DEV catalog', JSON.stringify(row.evidence));
}

try { await main(); } catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
