"""Exact release SQL on socket-only PostgreSQL; no hosted data or credentials."""
import importlib.util
import os
import pathlib
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('competition_contracts', ROOT/'scripts/competition-functions-rehearsal.test.py')
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
CLUB, ADMIN, MEMBER, APP_ADMIN = base.CLUB, base.OWNER, base.INVITEE, base.OTHER
OTHER_CLUB = '30000000-0000-0000-0000-000000000002'
MIGRATIONS = ['20261203211349_d3fdcfed-d661-4d3d-94a8-a6e6aee07192.sql',
              '20261203211444_1eaa2cbf-67b8-4cdf-be4c-5144505bef07.sql']
RELEASE_SQL = '\n'.join((ROOT/'supabase/migrations'/name).read_text() for name in MIGRATIONS)

class HomeBannerRelease(unittest.TestCase):
    command = classmethod(base.CompetitionContracts.command.__func__)
    sql = classmethod(base.CompetitionContracts.sql.__func__)
    tearDownClass = classmethod(base.CompetitionContracts.tearDownClass.__func__)

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix='ignite-banner-rehearsal-')
        cls.directory = pathlib.Path(cls.tmp.name)
        cls.root = os.geteuid() == 0
        if cls.root: os.chown(cls.directory, 1000, 1000)
        cls.env = {'PATH': os.environ['PATH'], 'HOME': str(cls.directory), 'LANG': 'C.UTF-8'}
        cls.started = False
        try:
            cls.command('initdb','-D',str(cls.directory/'db'),'-U','rehearsal','-A','trust','--no-locale')
            cls.command('pg_ctl','-D',str(cls.directory/'db'),'-l',str(cls.directory/'log'),'-o',f"-c listen_addresses='' -k {cls.directory} -p 55443",'-w','start')
            cls.started = True
            cls.sql("""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA storage;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
CREATE TABLE public.clubs(id uuid PRIMARY KEY);
CREATE TABLE public.user_roles(user_id uuid,club_id uuid,team_id uuid,role text);
CREATE TABLE public.club_subscriptions(club_id uuid PRIMARY KEY,is_pro boolean DEFAULT false,is_pro_football boolean DEFAULT false,admin_pro_override boolean DEFAULT false,admin_pro_football_override boolean DEFAULT false,expires_at timestamptz);
CREATE FUNCTION public.is_club_member(u uuid,c uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=u AND club_id=c) $$;
CREATE FUNCTION public.is_club_admin(u uuid,c uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=u AND club_id=c AND role='club_admin' AND team_id IS NULL) $$;
CREATE FUNCTION public.has_role(u uuid,r text,c uuid,t uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=u AND role=r) $$;
CREATE FUNCTION storage.foldername(n text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(n,'/') $$;
CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(),bucket_id text,name text);
GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE POLICY existing_photo_access ON storage.objects TO authenticated USING(true) WITH CHECK(true);
""")
            cls.sql(RELEASE_SQL)
        except BaseException:
            cls.tearDownClass()
            raise

    def setUp(self):
        self.sql(f"""
TRUNCATE public.club_home_banners,storage.objects,public.user_roles,public.club_subscriptions,public.clubs;
INSERT INTO public.clubs VALUES('{CLUB}'),('{OTHER_CLUB}');
INSERT INTO public.user_roles VALUES('{ADMIN}','{CLUB}',NULL,'club_admin'),('{MEMBER}','{CLUB}',NULL,'parent'),('{APP_ADMIN}',NULL,NULL,'app_admin');
INSERT INTO public.club_subscriptions(club_id,is_pro) VALUES('{CLUB}',true),('{OTHER_CLUB}',true);
""")

    def caller(self, user, query):
        return self.sql(f"BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='{user}'; {query}; COMMIT;")

    def save(self, user=ADMIN, club=CLUB):
        return self.caller(user,f"INSERT INTO public.club_home_banners(club_id,enabled,image_url) VALUES('{club}',true,'https://example.test/photo.jpg') ON CONFLICT(club_id) DO UPDATE SET enabled=EXCLUDED.enabled,image_url=EXCLUDED.image_url RETURNING enabled")

    def upload(self, user=ADMIN, club=CLUB):
        return self.caller(user,f"INSERT INTO storage.objects(bucket_id,name) VALUES('photos','clubs/{club}/home-banners/photo.jpg') RETURNING name")

    def denied(self, user=ADMIN, club=CLUB):
        for action in [self.save,self.upload]:
            with self.assertRaises(AssertionError): action(user,club)

    def test_pro_club_admin_upload_save_and_readback(self):
        self.assertIn('home-banners/photo.jpg',self.upload())
        self.assertEqual(self.save(),'t')
        self.assertEqual(self.caller(MEMBER,'SELECT image_url FROM public.club_home_banners'),'https://example.test/photo.jpg')
        self.assertEqual(self.save(),'t')

    def test_parent_denied(self): self.denied(MEMBER)
    def test_app_admin_alone_denied(self): self.denied(APP_ADMIN)
    def test_wrong_club_denied(self): self.denied(ADMIN,OTHER_CLUB)

    def test_team_scoped_admin_denied(self):
        self.sql(f"UPDATE public.user_roles SET team_id='{base.MATCH}' WHERE user_id='{ADMIN}'")
        self.denied()

    def test_free_club_denied(self):
        self.sql('UPDATE public.club_subscriptions SET is_pro=false')
        self.denied()

    def test_expired_pro_denied(self):
        self.sql("UPDATE public.club_subscriptions SET expires_at=now()-interval '1 day'")
        self.denied()

    def test_override_keeps_pro_after_expiry(self):
        self.sql("UPDATE public.club_subscriptions SET expires_at=now()-interval '1 day',admin_pro_override=true")
        self.assertEqual(self.save(),'t')

    def test_football_pro_allowed(self):
        self.sql('UPDATE public.club_subscriptions SET is_pro=false,is_pro_football=true')
        self.assertEqual(self.save(),'t')

    def test_revoked_admin_cannot_update_or_delete(self):
        self.save(); self.upload()
        self.sql(f"DELETE FROM public.user_roles WHERE user_id='{ADMIN}'")
        for table in ['public.club_home_banners','storage.objects']:
            self.assertEqual(self.caller(ADMIN,f'WITH d AS (DELETE FROM {table} RETURNING *) SELECT count(*) FROM d'),'0')
        with self.assertRaises(AssertionError): self.save()

    def test_unrelated_storage_unchanged(self):
        self.assertEqual(self.caller(MEMBER,"INSERT INTO storage.objects(bucket_id,name) VALUES('photos','other/photo.jpg') RETURNING name"),'other/photo.jpg')
        self.assertEqual(self.sql("SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND policyname='existing_photo_access'"),'1')

    def test_unrelated_and_anonymous_reads_denied(self):
        self.save()
        self.assertEqual(self.caller(base.LEAGUE,'SELECT count(*) FROM public.club_home_banners'),'0')
        self.assertEqual(self.sql("SELECT has_table_privilege('anon','public.club_home_banners','SELECT')"),'f')
        self.assertEqual(self.sql("SELECT has_function_privilege('anon','home_banner_private.home_banner_can_manage(text)','EXECUTE')"),'f')
        self.assertEqual(self.sql("SELECT to_regprocedure('public.home_banner_can_manage(text)') IS NULL"),'t')

    def test_disabled_default_and_image_constraints(self):
        self.assertEqual(self.caller(ADMIN,f"INSERT INTO public.club_home_banners(club_id) VALUES('{CLUB}') RETURNING enabled"),'f')
        for change in ['enabled=true',"image_url='http://example.test/photo.jpg'"]:
            with self.assertRaises(AssertionError): self.caller(ADMIN,f'UPDATE public.club_home_banners SET {change}')

    def test_existing_dev_setup_and_banner_preserved(self):
        # Restore the exact pre-release DEV schema in this disposable fixture.
        self.sql('DROP TABLE public.club_home_banners; DROP FUNCTION home_banner_private.home_banner_can_manage(text) CASCADE; DROP FUNCTION public.touch_home_banner_updated_at();')
        for name in ['20261203091622_801bec81-e9be-4e95-b287-e11da9e9f8a5.sql', '20261203093334_c1e1d98a-cb17-41b6-98b5-1df0df015fd8.sql']:
            self.sql((ROOT/'supabase/migrations'/name).read_text().split('\n',1)[1])
        self.sql(f"INSERT INTO public.club_home_banners(club_id,enabled,image_url) VALUES('{CLUB}',true,'https://example.test/photo.jpg')")
        self.sql(RELEASE_SQL)
        self.assertEqual(self.caller(MEMBER,'SELECT image_url FROM public.club_home_banners'),'https://example.test/photo.jpg')
        self.assertEqual(self.sql("SELECT count(*) FROM pg_policies WHERE tablename='club_home_banners'"),'4')

if __name__ == '__main__': unittest.main()