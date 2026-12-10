CREATE OR REPLACE FUNCTION public.list_individual_rsvp_reminders(_event_id uuid)
RETURNS TABLE (user_id uuid, dedupe_key text, created_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT n.user_id, n.dedupe_key, n.created_at
  FROM public.notifications AS n
  JOIN public.events AS e ON e.id = n.related_id
  WHERE e.id = _event_id
    AND n.type = 'event_reminder'
    AND n.dedupe_key LIKE ('rsvp-reminder:' || e.id::text || ':%')
    AND n.created_at >= now() - interval '24 hours'
    AND (SELECT auth.uid()) IS NOT NULL
    AND (
      public.has_role((SELECT auth.uid()), 'app_admin'::public.app_role)
      OR EXISTS (
        SELECT 1
        FROM public.user_roles AS ur
        WHERE ur.user_id = (SELECT auth.uid())
          AND (
            (ur.club_id = e.club_id AND (
              ur.role::text IN ('club_admin', 'committee_member', 'league_admin')
              OR (ur.team_id IS NULL AND ur.role::text IN ('coach', 'team_admin'))
              OR e.created_by = ur.user_id
            ))
            OR (ur.team_id = e.team_id AND ur.role::text IN ('coach', 'team_admin'))
          )
      )
    )
  ORDER BY n.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.list_individual_rsvp_reminders(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_individual_rsvp_reminders(uuid) TO authenticated;
