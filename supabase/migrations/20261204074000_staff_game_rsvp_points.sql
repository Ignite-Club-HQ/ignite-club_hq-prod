-- Award 10 points for an eligible staff member's own game RSVP.
-- A withdrawal before kickoff records a signed reversal and keeps the award history.
CREATE FUNCTION public.award_staff_game_rsvp_points()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  response public.rsvps%ROWTYPE;
  game public.events%ROWTYPE;
  going boolean;
  existing_points bigint;
  adjustment integer;
  new_total integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    response := OLD;
    going := false;
  ELSE
    response := NEW;
    going := NEW.status = 'going';
  END IF;

  IF response.user_id IS NULL OR response.child_id IS NOT NULL
     OR response.mini_league_player_id IS NOT NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO game FROM public.events WHERE id = response.event_id;
  IF NOT FOUND OR game.type::text IS DISTINCT FROM 'game'
     OR game.team_id IS NULL OR game.club_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF going AND NOT EXISTS (
    SELECT 1 FROM public.user_roles AS role
    WHERE role.user_id = response.user_id AND role.team_id = game.team_id
      AND (role.club_id IS NULL OR role.club_id = game.club_id)
      AND role.role IN ('coach', 'team_admin')
  ) THEN
    RETURN NULL;
  END IF;

  IF going AND NOT EXISTS (
    SELECT 1 FROM public.club_subscriptions AS subscription
    WHERE subscription.club_id = game.club_id
      AND (subscription.is_pro OR subscription.is_pro_football OR
           subscription.admin_pro_override OR subscription.admin_pro_football_override)
      AND NOT coalesce(subscription.disable_points_system, false)
  ) THEN
    RETURN NULL;
  END IF;

  IF NOT going AND (game.event_date IS NULL OR game.event_date <= now()) THEN
    RETURN NULL;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    concat_ws(':', 'staff-game-rsvp', game.club_id, response.user_id, game.id), 0
  ));

  IF NOT going AND EXISTS (
    SELECT 1 FROM public.rsvps AS other
    WHERE other.event_id = game.id AND other.user_id = response.user_id
      AND other.child_id IS NULL AND other.mini_league_player_id IS NULL
      AND other.status = 'going'
  ) THEN
    RETURN NULL;
  END IF;

  SELECT coalesce(sum(amount), 0) INTO existing_points
  FROM public.points_history
  WHERE user_id = response.user_id AND club_id = game.club_id AND child_id IS NULL
    AND source_type = 'game_attendance' AND source_id = game.id
    AND description IN ('Game attendance (staff)', 'Game attendance (staff) reversal');

  IF going AND existing_points = 0 THEN
    adjustment := 10;
  ELSIF NOT going AND existing_points = 10 THEN
    adjustment := -10;
  ELSE
    RETURN NULL;
  END IF;

  new_total := public.increment_user_club_points(response.user_id, game.club_id, adjustment);
  INSERT INTO public.points_history(user_id, club_id, amount, balance_after, source_type, source_id, description)
  VALUES (
    response.user_id, game.club_id, adjustment, new_total, 'game_attendance', game.id,
    CASE WHEN going THEN 'Game attendance (staff)' ELSE 'Game attendance (staff) reversal' END
  );

  RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.award_staff_game_rsvp_points() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER award_staff_game_rsvp_points
AFTER INSERT OR UPDATE OF status OR DELETE ON public.rsvps
FOR EACH ROW EXECUTE FUNCTION public.award_staff_game_rsvp_points();
