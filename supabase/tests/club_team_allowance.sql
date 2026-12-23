-- Run with psql -X -f against a fresh, disposable PostgreSQL database.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TYPE public.test_club_plan AS ENUM ('small', 'growing', 'starter', 'standard', 'unlimited');
CREATE TABLE public.clubs (id uuid PRIMARY KEY);
CREATE TABLE public.club_subscriptions (
  club_id uuid PRIMARY KEY REFERENCES public.clubs(id),
  is_pro boolean NOT NULL DEFAULT false,
  is_pro_football boolean NOT NULL DEFAULT false,
  is_trial boolean NOT NULL DEFAULT false,
  trial_ends_at timestamptz,
  expires_at timestamptz,
  admin_pro_override boolean NOT NULL DEFAULT false,
  admin_pro_football_override boolean NOT NULL DEFAULT false,
  plan public.test_club_plan,
  pricing_version text NOT NULL DEFAULT 'usd_v2',
  team_limit integer
);
CREATE TABLE public.team_subscriptions (team_id bigint PRIMARY KEY, plan text NOT NULL);
CREATE TABLE public.teams (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  club_id uuid REFERENCES public.clubs(id),
  name text NOT NULL DEFAULT 'Test team',
  deleted_at timestamptz
);
\ir ../migrations/20261207030000_enforce_club_team_allowance.sql
\ir ../migrations/20261211000000_increase_free_club_team_allowance.sql

CREATE FUNCTION pg_temp.assert_team_limit(write_sql text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE write_sql;
  RAISE EXCEPTION 'Expected a team allowance error';
EXCEPTION WHEN SQLSTATE 'P0001' THEN
  IF SQLERRM NOT LIKE 'TeamLimitReached:%' THEN RAISE; END IF;
END;
$$;

DO $$
DECLARE
  free_club uuid := gen_random_uuid();
  overfull_club uuid := gen_random_uuid();
  paid_club uuid := gen_random_uuid();
  bulk_club uuid := gen_random_uuid();
  original bigint;
  retired bigint;
  tier record;
BEGIN
  INSERT INTO public.clubs VALUES (free_club), (overfull_club), (paid_club), (bulk_club);
  INSERT INTO public.teams (club_id) VALUES (free_club) RETURNING id INTO original;
  INSERT INTO public.team_subscriptions VALUES (original, 'team_pro_football');
  INSERT INTO public.teams (club_id) SELECT free_club FROM generate_series(2, 5);
  PERFORM pg_temp.assert_team_limit(format('INSERT INTO public.teams (club_id) VALUES (%L)', free_club));

  UPDATE public.teams SET deleted_at = now() WHERE id = original;
  INSERT INTO public.teams (club_id) VALUES (free_club) RETURNING id INTO retired;
  PERFORM pg_temp.assert_team_limit(format('UPDATE public.teams SET deleted_at = NULL WHERE id = %s', original));
  PERFORM pg_temp.assert_team_limit(format('INSERT INTO public.teams (club_id) SELECT %L FROM generate_series(1, 6)', bulk_club));
  IF EXISTS (SELECT FROM public.teams WHERE club_id = bulk_club) THEN RAISE EXCEPTION 'Bulk write partially applied'; END IF;
  INSERT INTO public.teams (club_id) SELECT bulk_club FROM generate_series(1, 5);

  INSERT INTO public.club_subscriptions (club_id, is_pro, plan) VALUES (overfull_club, true, 'starter');
  INSERT INTO public.teams (club_id) SELECT overfull_club FROM generate_series(1, 6);
  UPDATE public.club_subscriptions SET expires_at = now() - interval '1 day' WHERE club_id = overfull_club;
  UPDATE public.teams SET name = 'Edit retained team' WHERE club_id = overfull_club;
  IF (SELECT count(*) FROM public.teams WHERE club_id = overfull_club AND deleted_at IS NULL) <> 6 THEN
    RAISE EXCEPTION 'Expired club lost existing teams';
  END IF;
  PERFORM pg_temp.assert_team_limit(format('INSERT INTO public.teams (club_id) VALUES (%L)', overfull_club));
  PERFORM pg_temp.assert_team_limit(format('UPDATE public.teams SET club_id = %L WHERE id = %s', overfull_club, retired));
  UPDATE public.teams SET deleted_at = now() WHERE id = original;
  UPDATE public.teams SET deleted_at = now() WHERE id = retired;
  UPDATE public.teams SET deleted_at = NULL WHERE id = original;

  INSERT INTO public.club_subscriptions (club_id, is_pro, plan, team_limit) VALUES (paid_club, true, 'small', 500);
  FOR tier IN SELECT * FROM (VALUES ('small', 3), ('growing', 5), ('starter', 10), ('standard', 23)) AS limits(plan, seats) LOOP
    UPDATE public.club_subscriptions SET plan = tier.plan::public.test_club_plan, team_limit = 23 WHERE club_id = paid_club;
    DELETE FROM public.teams WHERE club_id = paid_club;
    INSERT INTO public.teams (club_id) SELECT paid_club FROM generate_series(1, tier.seats);
    PERFORM pg_temp.assert_team_limit(format('INSERT INTO public.teams (club_id) VALUES (%L)', paid_club));
  END LOOP;

  DELETE FROM public.teams WHERE club_id = paid_club;
  UPDATE public.club_subscriptions SET is_pro = false, is_trial = true, trial_ends_at = now() + interval '1 day' WHERE club_id = paid_club;
  INSERT INTO public.teams (club_id) SELECT paid_club FROM generate_series(1, 20);
  PERFORM pg_temp.assert_team_limit(format('INSERT INTO public.teams (club_id) VALUES (%L)', paid_club));
  UPDATE public.club_subscriptions
    SET trial_ends_at = now() - interval '1 day', admin_pro_football_override = true, pricing_version = 'legacy', team_limit = 21
    WHERE club_id = paid_club;
  INSERT INTO public.teams (club_id) VALUES (paid_club);
  PERFORM pg_temp.assert_team_limit(format('INSERT INTO public.teams (club_id) VALUES (%L)', paid_club));
END;
$$;

-- The older production catalog has the same trigger and no pricing_version column.
ALTER TABLE public.club_subscriptions DROP COLUMN pricing_version;
DO $$
DECLARE
  free_club uuid := gen_random_uuid();
  legacy_club uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.clubs VALUES (free_club), (legacy_club);
  INSERT INTO public.club_subscriptions (club_id, plan, team_limit) VALUES (free_club, 'starter', 1);
  INSERT INTO public.teams (club_id) SELECT free_club FROM generate_series(1, 5);
  PERFORM pg_temp.assert_team_limit(format('INSERT INTO public.teams (club_id) VALUES (%L)', free_club));
  INSERT INTO public.club_subscriptions (club_id, is_pro, plan, team_limit) VALUES (legacy_club, true, 'starter', 7);
  INSERT INTO public.teams (club_id) SELECT legacy_club FROM generate_series(1, 7);
  PERFORM pg_temp.assert_team_limit(format('INSERT INTO public.teams (club_id) VALUES (%L)', legacy_club));
  UPDATE public.club_subscriptions SET expires_at = now() - interval '1 day' WHERE club_id = legacy_club;
  UPDATE public.teams SET name = 'Retained legacy team' WHERE club_id = legacy_club;
  IF (SELECT count(*) FROM public.teams WHERE club_id = legacy_club AND deleted_at IS NULL) <> 7 THEN
    RAISE EXCEPTION 'Expired legacy club lost existing teams';
  END IF;
  PERFORM pg_temp.assert_team_limit(format('INSERT INTO public.teams (club_id) VALUES (%L)', legacy_club));
END;
$$;
ROLLBACK;
