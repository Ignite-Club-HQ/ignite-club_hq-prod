CREATE INDEX country_interest_created_at_idx ON public.country_interest_registrations (created_at DESC);
CREATE OR REPLACE FUNCTION public.register_country_interest(_email text, _name text, _country text, _account_ref text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
 v_email text := lower(btrim(coalesce(_email, '')));
 v_name text := NULLIF(btrim(coalesce(_name, '')), '');
 v_country text := upper(btrim(coalesce(_country, '')));
 v_ref text := NULLIF(btrim(coalesce(_account_ref, '')), '');
BEGIN
 IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR char_length(v_email) > 254 THEN RAISE EXCEPTION 'invalid_email' USING ERRCODE='22023'; END IF;
 IF v_country !~ '^[A-Z]{2}$' THEN RAISE EXCEPTION 'invalid_country' USING ERRCODE='22023'; END IF;
 IF v_name IS NOT NULL AND char_length(v_name) > 80 THEN RAISE EXCEPTION 'invalid_name' USING ERRCODE='22023'; END IF;
 IF v_ref IS NOT NULL AND (char_length(v_ref) > 80 OR v_ref !~ '^[a-z0-9-]+$') THEN RAISE EXCEPTION 'invalid_account_ref' USING ERRCODE='22023'; END IF;
 IF (SELECT count(*) FROM public.country_interest_registrations) >= 100000 THEN RAISE EXCEPTION 'interest_list_full'; END IF;
 INSERT INTO public.country_interest_registrations (email, contact_name, country_code, account_ref)
 VALUES (v_email, v_name, v_country, v_ref) ON CONFLICT (lower(email), country_code) DO NOTHING;
 RETURN true;
END;
$$;
COMMENT ON FUNCTION public.register_country_interest(text,text,text,text) IS 'Intentionally public narrow insert-only interest form. Validates bounded inputs; returns constant success including duplicates, never list contents. Table reads/deletes require app_admin via RLS; no direct public table grants.';