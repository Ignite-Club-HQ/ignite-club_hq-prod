CREATE OR REPLACE FUNCTION public.manage_coach_attendance_duty()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  ev RECORD;
  v_user uuid;
  v_event uuid;
  is_staff boolean;
  has_pro boolean;
  existing_id uuid;
  new_total integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_user := OLD.user_id; v_event := OLD.event_id;
    IF OLD.child_id IS NOT NULL THEN RETURN OLD; END IF;
  ELSE
    v_user := NEW.user_id; v_event := NEW.event_id;
    IF NEW.child_id IS NOT NULL THEN RETURN NEW; END IF;
  END IF;

  SELECT id, type, team_id, club_id, event_date INTO ev FROM public.events WHERE id = v_event;
  IF ev.id IS NULL OR ev.type::text <> 'game' OR ev.team_id IS NULL OR ev.club_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT id INTO existing_id FROM public.points_history
   WHERE user_id = v_user AND source_type = 'game_attendance' AND source_id = v_event AND amount > 0
   LIMIT 1;

  IF TG_OP <> 'DELETE' AND NEW.status = 'going' THEN
    IF existing_id IS NOT NULL THEN RETURN NEW; END IF;
    SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = v_user AND team_id = ev.team_id
                   AND role IN ('coach','team_admin')) INTO is_staff;
    IF NOT is_staff THEN RETURN NEW; END IF;
    SELECT (COALESCE(is_pro,false) OR COALESCE(is_pro_football,false) OR COALESCE(admin_pro_override,false)
            OR COALESCE(admin_pro_football_override,false)) AND NOT COALESCE(disable_points_system,false)
      INTO has_pro FROM public.club_subscriptions WHERE club_id = ev.club_id;
    IF NOT COALESCE(has_pro,false) THEN RETURN NEW; END IF;
    new_total := public.increment_user_club_points(v_user, ev.club_id, 10);
    INSERT INTO public.points_history(user_id, club_id, amount, balance_after, source_type, source_id, description)
    VALUES (v_user, ev.club_id, 10, COALESCE(new_total,10), 'game_attendance', v_event, 'Game attendance (staff)');
  ELSIF existing_id IS NOT NULL AND ev.event_date > now() THEN
    -- Answer changed away from Going before the game: take the points back.
    new_total := public.increment_user_club_points(v_user, ev.club_id, -10);
    DELETE FROM public.points_history WHERE id = existing_id;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$function$;