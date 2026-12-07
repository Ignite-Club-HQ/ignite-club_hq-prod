-- A failed seat allocation rolls back the whole write, including bulk imports
-- and season duplication. Existing teams and edits that add no seat are exempt.
CREATE TABLE public.club_team_allowance_locks (
  club_id uuid PRIMARY KEY REFERENCES public.clubs(id) ON DELETE CASCADE
);

ALTER TABLE public.club_team_allowance_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.club_team_allowance_locks FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.enforce_club_team_allowance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  entitlement public.club_subscriptions%ROWTYPE;
  allowance integer := 1;
  active_paid boolean;
  active_trial boolean;
  checked_at timestamptz;
BEGIN
  IF NEW.club_id IS NULL OR NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.deleted_at IS NULL AND OLD.club_id IS NOT DISTINCT FROM NEW.club_id THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Force a row version change so concurrent allocations serialize even
  -- under repeatable read, where a second writer must restart its snapshot.
  INSERT INTO public.club_team_allowance_locks (club_id)
  VALUES (NEW.club_id)
  ON CONFLICT (club_id) DO UPDATE SET club_id = EXCLUDED.club_id;

  checked_at := pg_catalog.clock_timestamp();
  SELECT * INTO entitlement
  FROM public.club_subscriptions
  WHERE club_id = NEW.club_id;

  IF FOUND THEN
    active_paid := entitlement.admin_pro_override OR entitlement.admin_pro_football_override OR
      ((entitlement.is_pro OR entitlement.is_pro_football) AND
        (entitlement.expires_at IS NULL OR entitlement.expires_at > checked_at));
    active_trial := entitlement.is_trial AND entitlement.trial_ends_at > checked_at;

    IF active_paid OR active_trial THEN
      -- PROD's legacy catalog has no pricing_version column. Preserve its
      -- stored allowances until a subscription carries a versioned plan.
      IF pg_catalog.to_jsonb(entitlement)->>'pricing_version' = 'usd_v2'
        AND entitlement.plan::text IN ('small', 'growing', 'starter', 'standard') THEN
        allowance := CASE entitlement.plan::text
          WHEN 'small' THEN 3
          WHEN 'growing' THEN 5
          WHEN 'starter' THEN 10
          WHEN 'standard' THEN
            CASE WHEN active_paid THEN GREATEST(20, entitlement.team_limit) ELSE 20 END
          ELSE 20
        END;
      ELSIF active_paid AND entitlement.plan::text = 'unlimited' AND entitlement.team_limit IS NULL THEN
        allowance := 100000;
      ELSE
        allowance := CASE WHEN entitlement.team_limit > 0 THEN entitlement.team_limit ELSE 20 END;
        IF NOT active_paid THEN allowance := LEAST(20, allowance); END IF;
      END IF;
    END IF;
  END IF;

  IF (SELECT count(*) FROM public.teams WHERE club_id = NEW.club_id AND deleted_at IS NULL) > allowance THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001',
      MESSAGE = 'TeamLimitReached: Upgrade your club plan or pay for additional teams before adding another team.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_club_team_allowance() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER enforce_club_team_allowance
AFTER INSERT OR UPDATE ON public.teams
FOR EACH ROW EXECUTE FUNCTION public.enforce_club_team_allowance();
