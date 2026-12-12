-- Resolve roles against live clubs and teams. Global platform roles are
-- considered separately and cannot supply the shared membership.
CREATE FUNCTION public.pro_dm_memberships(subject uuid)
RETURNS TABLE (club_id uuid, team_id uuid, role_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH memberships AS (
    SELECT coalesce(t.club_id, r.club_id) AS club_id, r.team_id, r.role::text AS role_name
    FROM public.user_roles r
    LEFT JOIN public.teams t ON t.id = r.team_id AND t.deleted_at IS NULL
    WHERE r.user_id = subject
      AND (r.team_id IS NULL OR (t.club_id IS NOT NULL AND (r.club_id IS NULL OR r.club_id = t.club_id)))
    UNION
    SELECT t.club_id, t.id, 'parent'
    FROM public.child_team_assignments a
    JOIN public.teams t ON t.id = a.team_id AND t.deleted_at IS NULL
    JOIN public.children child ON child.id = a.child_id
    WHERE child.parent_id = subject OR EXISTS (
      SELECT 1 FROM public.child_guardians g WHERE g.child_id = child.id AND g.guardian_id = subject
    )
    UNION
    SELECT l.club_id, NULL::uuid, 'parent'
    FROM public.mini_league_players p
    JOIN public.mini_leagues l ON l.id = p.mini_league_id
    WHERE p.parent_user_id = subject
  )
  SELECT m.club_id, m.team_id, m.role_name
  FROM memberships m
  JOIN public.clubs c ON c.id = m.club_id AND c.deleted_at IS NULL
  WHERE NOT EXISTS (
    SELECT 1 FROM public.club_member_exclusions e WHERE e.club_id = m.club_id AND e.user_id = subject
  )
$$;
REVOKE ALL ON FUNCTION public.pro_dm_memberships(uuid) FROM PUBLIC, anon, authenticated;

-- The picker and the write gate use the same caller-scoped entitlement.
CREATE FUNCTION public.pro_dm_scopes(subject uuid)
RETURNS TABLE (club_id uuid, team_id uuid, can_send boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH member_roles AS MATERIALIZED (
    SELECT * FROM public.pro_dm_memberships(subject)
  ), active_scopes AS (
    SELECT DISTINCT s.club_id, NULL::uuid AS team_id
    FROM public.club_subscriptions s
    JOIN member_roles m ON m.club_id = s.club_id
    WHERE (s.admin_pro_override OR s.admin_pro_football_override)
      OR (s.plan::text !~ '^(usd_v2_)?team(_|$)' AND (
        ((s.is_pro OR s.is_pro_football) AND (s.expires_at IS NULL OR s.expires_at > now()))
        OR (s.is_trial AND s.trial_ends_at > now())
      ))
    UNION
    SELECT DISTINCT m.club_id, s.team_id
    FROM public.team_subscriptions s
    JOIN member_roles m ON m.team_id = s.team_id
    WHERE s.admin_pro_override OR s.admin_pro_football_override
      OR ((s.is_pro OR s.is_pro_football) AND (s.expires_at IS NULL OR s.expires_at > now()))
      OR (s.is_trial AND s.trial_ends_at > now())
  )
  SELECT s.club_id, s.team_id, coalesce(settings.dm_enabled, true) AND (
    EXISTS (
      SELECT 1 FROM member_roles m
      WHERE m.club_id = s.club_id
        AND (s.team_id IS NULL OR m.team_id IS NULL OR m.team_id = s.team_id)
        AND m.role_name = ANY(coalesce(settings.allowed_roles, ARRAY['app_admin', 'club_admin', 'team_admin']))
    ) OR (
      'app_admin' = ANY(coalesce(settings.allowed_roles, ARRAY['app_admin', 'club_admin', 'team_admin']))
      AND EXISTS (SELECT 1 FROM public.user_roles r
        WHERE r.user_id = subject AND r.role = 'app_admin' AND r.club_id IS NULL AND r.team_id IS NULL)
    )
  )
  FROM active_scopes s
  LEFT JOIN public.club_dm_settings settings ON settings.club_id = s.club_id
$$;
REVOKE ALL ON FUNCTION public.pro_dm_scopes(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.read_my_pro_dm_scopes()
RETURNS TABLE (club_id uuid, team_id uuid, can_send boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT * FROM public.pro_dm_scopes(auth.uid())
$$;
REVOKE ALL ON FUNCTION public.read_my_pro_dm_scopes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.read_my_pro_dm_scopes() TO authenticated;

CREATE FUNCTION public.pro_dm_pair_can_send(sender uuid, peer uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT sender IS NOT NULL AND peer IS NOT NULL AND sender <> peer
    AND NOT EXISTS (
      SELECT 1 FROM public.blocked_users b
      WHERE (b.blocker_id = sender AND b.blocked_id = peer)
         OR (b.blocker_id = peer AND b.blocked_id = sender)
    )
    AND EXISTS (
      SELECT 1
      FROM public.pro_dm_scopes(sender) s
      JOIN public.pro_dm_memberships(peer) p ON p.club_id = s.club_id
        AND (s.team_id IS NULL OR s.team_id = p.team_id)
      WHERE s.can_send
    )
$$;
REVOKE ALL ON FUNCTION public.pro_dm_pair_can_send(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.can_dm_user(other_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.pro_dm_pair_can_send(auth.uid(), other_user_id)
$$;
REVOKE ALL ON FUNCTION public.can_dm_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_dm_user(uuid) TO authenticated;

-- Check inserts even when the scheduled delivery worker uses a privileged DB
-- role. The dedicated system sender can still deliver its welcome message.
CREATE FUNCTION public.enforce_direct_message_eligibility()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  peer uuid;
BEGIN
  SELECT CASE WHEN c.participant_1 = NEW.author_id THEN c.participant_2 ELSE c.participant_1 END
    INTO peer
    FROM public.direct_conversations c
    WHERE c.id = NEW.conversation_id AND NEW.author_id IN (c.participant_1, c.participant_2);

  IF peer IS NULL THEN
    RAISE EXCEPTION 'Direct message sender is not a participant' USING ERRCODE = '42501';
  END IF;
  IF NEW.is_system_message AND NEW.author_id = '00000000-0000-0000-0000-000000000001'::uuid THEN
    RETURN NEW;
  END IF;
  IF NOT public.pro_dm_pair_can_send(NEW.author_id, peer) THEN
    RAISE EXCEPTION 'Direct messages require a shared Pro club or Pro team and permission from the club' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.enforce_direct_message_eligibility() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER enforce_direct_message_eligibility
BEFORE INSERT ON public.direct_messages
FOR EACH ROW EXECUTE FUNCTION public.enforce_direct_message_eligibility();

CREATE POLICY "Direct message sender must be the signed-in user"
ON public.direct_messages AS RESTRICTIVE
FOR INSERT TO authenticated
WITH CHECK (author_id = (SELECT auth.uid()));
