CREATE SCHEMA IF NOT EXISTS home_banner_private;
REVOKE ALL ON SCHEMA home_banner_private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA home_banner_private TO authenticated, service_role;
ALTER FUNCTION public.home_banner_can_manage(text) SET SCHEMA home_banner_private;
REVOKE ALL ON FUNCTION home_banner_private.home_banner_can_manage(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION home_banner_private.home_banner_can_manage(text) TO authenticated, service_role;