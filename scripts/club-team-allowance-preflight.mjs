export const TEAM_ALLOWANCE_FILE = '20261207030000_enforce_club_team_allowance.sql';
const triggerProtection = `SELECT t.tgtype = 21 AND t.tgenabled = 'O' AND f.prosecdef
  AND f.proconfig @> ARRAY['search_path=""'] AND c.relrowsecurity
  FROM pg_catalog.pg_trigger t
  JOIN pg_catalog.pg_proc f ON f.oid = t.tgfoid
  JOIN pg_catalog.pg_class c ON c.oid = pg_catalog.to_regclass('public.club_team_allowance_locks')
  WHERE t.tgrelid = pg_catalog.to_regclass('public.teams') AND t.tgname = 'enforce_club_team_allowance'
    AND f.oid = pg_catalog.to_regprocedure('public.enforce_club_team_allowance()')
    AND NOT EXISTS (
      SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS roles(role_name)
      WHERE pg_catalog.has_table_privilege(role_name, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         OR pg_catalog.has_function_privilege(role_name, f.oid, 'EXECUTE')
    )`;

export const teamAllowanceCatalogSql = `/* club-team-allowance-catalog */ SELECT jsonb_build_object(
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
  'allowanceProtected', (${triggerProtection}) IS TRUE,
  'allowanceObjectsPresent',
    pg_catalog.to_regclass('public.club_team_allowance_locks') IS NOT NULL OR
    pg_catalog.to_regprocedure('public.enforce_club_team_allowance()') IS NOT NULL OR
    EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = pg_catalog.to_regclass('public.teams') AND tgname = 'enforce_club_team_allowance')
) AS evidence`;

export function assertTeamAllowanceCatalog(evidence, installed = false) {
  if (!evidence?.clubIdIsKey || !evidence.subscriptionClubIsKey ||
      !Array.isArray(evidence.missing) || evidence.missing.length ||
      evidence.allowanceObjectsPresent !== installed || evidence.migrationRecorded !== installed ||
      evidence.allowanceProtected !== installed) {
    throw new Error('Club team allowance catalog dependencies did not match');
  }
}
