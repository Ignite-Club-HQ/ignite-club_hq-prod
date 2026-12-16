CREATE TABLE public.country_interest_registrations (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  email text NOT NULL,
  contact_name text,
  country_code text NOT NULL,
  account_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT country_interest_country_iso CHECK (country_code ~ '^[A-Z]{2}$'),
  CONSTRAINT country_interest_email_len CHECK (char_length(email) BETWEEN 3 AND 254),
  CONSTRAINT country_interest_name_len CHECK (contact_name IS NULL OR char_length(contact_name) <= 80),
  CONSTRAINT country_interest_ref_len CHECK (account_ref IS NULL OR char_length(account_ref) <= 80)
);
CREATE UNIQUE INDEX country_interest_email_country_idx
  ON public.country_interest_registrations (lower(email), country_code);

GRANT SELECT, DELETE ON public.country_interest_registrations TO authenticated;
GRANT ALL ON public.country_interest_registrations TO service_role;

ALTER TABLE public.country_interest_registrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "App admins can view country interest"
  ON public.country_interest_registrations FOR SELECT TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'app_admin'::public.app_role, NULL::uuid, NULL::uuid));
CREATE POLICY "App admins can remove country interest"
  ON public.country_interest_registrations FOR DELETE TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'app_admin'::public.app_role, NULL::uuid, NULL::uuid));

CREATE OR REPLACE FUNCTION public.register_country_interest(_email text, _name text, _country text, _account_ref text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(btrim(coalesce(_email, '')));
  v_name text := NULLIF(btrim(coalesce(_name, '')), '');
  v_country text := upper(btrim(coalesce(_country, '')));
  v_ref text := NULLIF(btrim(coalesce(_account_ref, '')), '');
BEGIN
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR char_length(v_email) > 254 THEN
    RAISE EXCEPTION 'invalid_email' USING ERRCODE = '22023';
  END IF;
  IF v_country !~ '^[A-Z]{2}$' THEN
    RAISE EXCEPTION 'invalid_country' USING ERRCODE = '22023';
  END IF;
  IF v_name IS NOT NULL AND char_length(v_name) > 80 THEN
    RAISE EXCEPTION 'invalid_name' USING ERRCODE = '22023';
  END IF;
  IF v_ref IS NOT NULL AND (char_length(v_ref) > 80 OR v_ref !~ '^[a-z0-9-]+$') THEN
    RAISE EXCEPTION 'invalid_account_ref' USING ERRCODE = '22023';
  END IF;
  -- Bounded public list: stop accepting rather than grow without limit.
  IF (SELECT count(*) FROM public.country_interest_registrations) >= 100000 THEN
    RETURN true;
  END IF;
  INSERT INTO public.country_interest_registrations (email, contact_name, country_code, account_ref)
  VALUES (v_email, v_name, v_country, v_ref)
  ON CONFLICT (lower(email), country_code) DO NOTHING;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.register_country_interest(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_country_interest(text, text, text, text) TO anon, authenticated, service_role;