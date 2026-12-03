DO $$ BEGIN IF (SELECT system_identifier::text FROM pg_control_system()) <> '7581440907192989109' THEN RAISE EXCEPTION 'This execution requires the verified DEV database'; END IF; END $$;
CREATE TABLE public.club_home_banners (
 club_id uuid PRIMARY KEY REFERENCES public.clubs(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 image_url text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT banner_requires_image CHECK (NOT enabled OR image_url IS NOT NULL),
 CONSTRAINT banner_safe_image CHECK (image_url IS NULL OR (length(image_url) <= 2048 AND image_url ~ '^https://'))
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.club_home_banners TO authenticated;
GRANT ALL ON public.club_home_banners TO service_role;
ALTER TABLE public.club_home_banners ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Club members can read Home banners" ON public.club_home_banners FOR SELECT TO authenticated USING (public.is_club_member(auth.uid(),club_id) OR public.is_club_admin(auth.uid(),club_id) OR public.has_role(auth.uid(),'app_admin',NULL,NULL));
CREATE POLICY "Club admins can create Home banners" ON public.club_home_banners FOR INSERT TO authenticated WITH CHECK (public.is_club_admin(auth.uid(),club_id) OR public.has_role(auth.uid(),'app_admin',NULL,NULL));
CREATE POLICY "Club admins can update Home banners" ON public.club_home_banners FOR UPDATE TO authenticated USING (public.is_club_admin(auth.uid(),club_id) OR public.has_role(auth.uid(),'app_admin',NULL,NULL)) WITH CHECK (public.is_club_admin(auth.uid(),club_id) OR public.has_role(auth.uid(),'app_admin',NULL,NULL));
CREATE POLICY "Club admins can remove Home banners" ON public.club_home_banners FOR DELETE TO authenticated USING (public.is_club_admin(auth.uid(),club_id) OR public.has_role(auth.uid(),'app_admin',NULL,NULL));
CREATE FUNCTION public.touch_home_banner_updated_at() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
CREATE TRIGGER touch_home_banner_updated_at BEFORE UPDATE ON public.club_home_banners FOR EACH ROW EXECUTE FUNCTION public.touch_home_banner_updated_at();