CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE TABLE public.events (id uuid PRIMARY KEY, type text, team_id uuid, club_id uuid, event_date timestamptz);
CREATE TABLE public.rsvps (
  id integer PRIMARY KEY, user_id uuid, child_id uuid, mini_league_player_id uuid, event_id uuid REFERENCES public.events, status text
);
ALTER TABLE public.rsvps ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.user_roles (user_id uuid, club_id uuid, team_id uuid, role text);
CREATE TABLE public.club_subscriptions (
  club_id uuid, is_pro boolean, is_pro_football boolean, admin_pro_override boolean,
  admin_pro_football_override boolean, disable_points_system boolean
);
CREATE TABLE public.points_history (
  user_id uuid, club_id uuid, child_id uuid, amount integer, balance_after integer NOT NULL,
  source_type text, source_id uuid, description text
);
CREATE TABLE public.balances (user_id uuid, club_id uuid, balance integer, PRIMARY KEY (user_id, club_id));
CREATE FUNCTION public.increment_user_club_points(user_id uuid, club_id uuid, amount integer)
RETURNS integer LANGUAGE sql AS $$
  INSERT INTO public.balances VALUES ($1, $2, $3)
  ON CONFLICT ON CONSTRAINT balances_pkey DO UPDATE SET balance = public.balances.balance + EXCLUDED.balance
  RETURNING balance;
$$;
CREATE FUNCTION public.fixture_existing_rsvp_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER original_rsvp_trigger BEFORE INSERT ON public.rsvps FOR EACH ROW EXECUTE FUNCTION public.fixture_existing_rsvp_trigger();

INSERT INTO public.events VALUES
  ('00000000-0000-0000-0000-000000000100', 'game', '00000000-0000-0000-0000-000000000200',
    '00000000-0000-0000-0000-000000000300', now() + interval '1 day'),
  ('00000000-0000-0000-0000-000000000101', 'training', '00000000-0000-0000-0000-000000000200',
    '00000000-0000-0000-0000-000000000300', now() + interval '1 day');
INSERT INTO public.user_roles VALUES
  ('00000000-0000-0000-0000-000000000400', '00000000-0000-0000-0000-000000000300',
    '00000000-0000-0000-0000-000000000200', 'coach'),
  ('00000000-0000-0000-0000-000000000401', '00000000-0000-0000-0000-000000000301',
    '00000000-0000-0000-0000-000000000200', 'team_admin'),
  ('00000000-0000-0000-0000-000000000402', '00000000-0000-0000-0000-000000000300',
    '00000000-0000-0000-0000-000000000201', 'coach'),
  ('00000000-0000-0000-0000-000000000403', null,
    '00000000-0000-0000-0000-000000000200', 'team_admin');
INSERT INTO public.club_subscriptions VALUES
  ('00000000-0000-0000-0000-000000000300', false, false, true, false, false);
INSERT INTO public.points_history VALUES (
  '00000000-0000-0000-0000-000000000400', '00000000-0000-0000-0000-000000000301', null,
  10, 10, 'game_attendance', '00000000-0000-0000-0000-000000000100', 'Game attendance (staff)'
);
