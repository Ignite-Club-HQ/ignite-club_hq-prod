-- Release-safe restatement of the held DEV banner setup. No business-row writes.
CREATE TABLE IF NOT EXISTS public.club_home_banners (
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

-- Exact club-wide role and live Pro entitlement; text avoids unsafe path casts.
CREATE OR REPLACE FUNCTION public.home_banner_can_manage(_club_id text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS (
  SELECT 1 FROM public.user_roles r JOIN public.club_subscriptions s ON s.club_id=r.club_id
  WHERE r.user_id=auth.uid() AND r.club_id::text=_club_id AND r.role='club_admin' AND r.team_id IS NULL
   AND (s.admin_pro_override OR s.admin_pro_football_override
    OR ((s.is_pro OR s.is_pro_football) AND (s.expires_at IS NULL OR s.expires_at>now())))
 )
$$;
REVOKE ALL ON FUNCTION public.home_banner_can_manage(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.home_banner_can_manage(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Club members can read Home banners" ON public.club_home_banners;
CREATE POLICY "Club members can read Home banners" ON public.club_home_banners FOR SELECT TO authenticated
USING (public.is_club_member(auth.uid(),club_id) OR public.is_club_admin(auth.uid(),club_id) OR public.has_role(auth.uid(),'app_admin',NULL,NULL));
DROP POLICY IF EXISTS "Club admins can create Home banners" ON public.club_home_banners;
CREATE POLICY "Club admins can create Home banners" ON public.club_home_banners FOR INSERT TO authenticated WITH CHECK (public.home_banner_can_manage(club_id::text));
DROP POLICY IF EXISTS "Club admins can update Home banners" ON public.club_home_banners;
CREATE POLICY "Club admins can update Home banners" ON public.club_home_banners FOR UPDATE TO authenticated USING (public.home_banner_can_manage(club_id::text)) WITH CHECK (public.home_banner_can_manage(club_id::text));
DROP POLICY IF EXISTS "Club admins can remove Home banners" ON public.club_home_banners;
CREATE POLICY "Club admins can remove Home banners" ON public.club_home_banners FOR DELETE TO authenticated USING (public.home_banner_can_manage(club_id::text));

CREATE OR REPLACE FUNCTION public.touch_home_banner_updated_at() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$ BEGIN NEW.updated_at=now(); RETURN NEW; END $$;
DROP TRIGGER IF EXISTS touch_home_banner_updated_at ON public.club_home_banners;
CREATE TRIGGER touch_home_banner_updated_at BEFORE UPDATE ON public.club_home_banners FOR EACH ROW EXECUTE FUNCTION public.touch_home_banner_updated_at();

-- Restrictive fences retain all existing photo permissions and quota checks.
DROP POLICY IF EXISTS "Club cover uploads require club admin" ON storage.objects;
CREATE POLICY "Club cover uploads require club admin" ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (bucket_id<>'photos' OR name !~ '^clubs/[^/]+/home-banners/' OR public.home_banner_can_manage(split_part(name,'/',2)));
DROP POLICY IF EXISTS "Club cover changes require club admin" ON storage.objects;
CREATE POLICY "Club cover changes require club admin" ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
USING (bucket_id<>'photos' OR name !~ '^clubs/[^/]+/home-banners/' OR public.home_banner_can_manage(split_part(name,'/',2)))
WITH CHECK (bucket_id<>'photos' OR name !~ '^clubs/[^/]+/home-banners/' OR public.home_banner_can_manage(split_part(name,'/',2)));
DROP POLICY IF EXISTS "Club cover deletion requires club admin" ON storage.objects;
CREATE POLICY "Club cover deletion requires club admin" ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
USING (bucket_id<>'photos' OR name !~ '^clubs/[^/]+/home-banners/' OR public.home_banner_can_manage(split_part(name,'/',2)));
