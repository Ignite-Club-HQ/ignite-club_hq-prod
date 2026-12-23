INSERT INTO public.rsvps VALUES
  (1,'00000000-0000-0000-0000-000000000400',null,null,'00000000-0000-0000-0000-000000000100','going'),
  (2,'00000000-0000-0000-0000-000000000401',null,null,'00000000-0000-0000-0000-000000000100','going'),
  (3,'00000000-0000-0000-0000-000000000402',null,null,'00000000-0000-0000-0000-000000000100','going'),
  (4,'00000000-0000-0000-0000-000000000400','00000000-0000-0000-0000-000000000500',null,'00000000-0000-0000-0000-000000000100','going'),
  (5,'00000000-0000-0000-0000-000000000400',null,null,'00000000-0000-0000-0000-000000000101','going'),
  (6,'00000000-0000-0000-0000-000000000403',null,'00000000-0000-0000-0000-000000000501','00000000-0000-0000-0000-000000000100','going'),
  (7,'00000000-0000-0000-0000-000000000400',null,null,'00000000-0000-0000-0000-000000000100','going');
UPDATE public.rsvps SET status = 'going' WHERE id = 1;
DELETE FROM public.rsvps WHERE id = 7;
DO $$ BEGIN
  IF (SELECT array_agg(amount) FROM public.points_history WHERE club_id = '00000000-0000-0000-0000-000000000300')
    IS DISTINCT FROM ARRAY[10] THEN RAISE EXCEPTION 'Expected one staff award'; END IF;
END $$;
UPDATE public.rsvps SET status = 'maybe' WHERE id = 1;
UPDATE public.rsvps SET status = 'not_going' WHERE id = 1;
DO $$ BEGIN
  IF (SELECT array_agg(amount ORDER BY amount) FROM public.points_history WHERE club_id = '00000000-0000-0000-0000-000000000300')
    IS DISTINCT FROM ARRAY[-10,10] OR (SELECT balance FROM public.balances)
    IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Withdrawal must preserve the original award'; END IF;
END $$;
UPDATE public.club_subscriptions SET disable_points_system = true;
INSERT INTO public.rsvps VALUES
  (8,'00000000-0000-0000-0000-000000000403',null,null,'00000000-0000-0000-0000-000000000100','going');
UPDATE public.club_subscriptions SET disable_points_system = false;
UPDATE public.rsvps SET status = 'going' WHERE id = 1;
UPDATE public.events SET event_date = now() - interval '1 hour' WHERE id = '00000000-0000-0000-0000-000000000100';
UPDATE public.rsvps SET status = 'not_going' WHERE id = 1;
DO $$ BEGIN
  IF (SELECT array_agg(amount ORDER BY amount) FROM public.points_history WHERE club_id = '00000000-0000-0000-0000-000000000300')
    IS DISTINCT FROM ARRAY[-10,10,10] OR (SELECT balance FROM public.balances)
    IS DISTINCT FROM 10 THEN RAISE EXCEPTION 'Rejoining must restore the net award and kickoff must finalize it'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'original_rsvp_trigger' AND tgrelid = 'public.rsvps'::regclass)
    THEN RAISE EXCEPTION 'Existing RSVP trigger changed'; END IF;
  IF has_function_privilege('authenticated','public.award_staff_game_rsvp_points()','EXECUTE')
    OR has_function_privilege('anon','public.award_staff_game_rsvp_points()','EXECUTE')
    THEN RAISE EXCEPTION 'Trigger function is exposed'; END IF;
END $$;
SELECT 'PASS: staff attendance eligibility, retry, withdrawal, rejoin, cutoff and existing trigger';
