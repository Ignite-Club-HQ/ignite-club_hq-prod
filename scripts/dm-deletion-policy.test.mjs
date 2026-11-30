import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('DM deletion is per member unless a participant app admin deletes for everyone', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'dm-deletion-'));
  const env = { PATH: process.env.PATH, HOME: directory, LANG: 'C.UTF-8' };
  const root = process.getuid?.() === 0;
  const command = (program, args) => {
    const result = spawnSync(program, args, { env, encoding: 'utf8', timeout: 60000,
      ...(root ? { uid: 1000, gid: 1000 } : {}) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  let started = false;
  try {
    if (root) assert.equal(spawnSync('chown', ['-R', 'lovable', directory], { env }).status, 0);
    command('initdb', ['-D', path.join(directory, 'data'), '-A', 'trust', '-U', 'rehearsal', '--no-locale']);
    command('pg_ctl', ['-D', path.join(directory, 'data'), '-l', path.join(directory, 'log'), '-o', `-c listen_addresses='' -k ${directory} -p 55448`, '-w', 'start']);
    started = true;
    const args = ['-XAt', '-h', directory, '-p', '55448', '-U', 'rehearsal', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'];
    const query = sql => command('psql', [...args, '-c', sql]).trim();
    const alice = '10000000-0000-0000-0000-000000000001';
    const bob = '20000000-0000-0000-0000-000000000001';
    const chat = '30000000-0000-0000-0000-000000000001';
    query(`CREATE SCHEMA auth; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      GRANT USAGE ON SCHEMA public TO authenticated;
      CREATE TABLE public.direct_conversations(id uuid PRIMARY KEY, participant_1 uuid, participant_2 uuid, created_at timestamptz DEFAULT now());
      CREATE TABLE public.direct_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid REFERENCES public.direct_conversations(id) ON DELETE CASCADE, author_id uuid, created_at timestamptz, text text, image_url text, is_system_message boolean DEFAULT false, deleted_at timestamptz);
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE TYPE public.app_role AS ENUM('app_admin');
      CREATE FUNCTION public.has_role(uuid,public.app_role,uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('test.admin',true)='yes' $$;
      GRANT SELECT ON public.direct_conversations TO authenticated;
      GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
      GRANT EXECUTE ON FUNCTION public.has_role(uuid,public.app_role,uuid,uuid) TO authenticated;
      CREATE POLICY participant_read ON public.direct_conversations FOR SELECT TO authenticated USING (auth.uid() IN (participant_1,participant_2));
      CREATE POLICY "Users can view messages in their conversations" ON public.direct_messages FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.direct_conversations dc WHERE dc.id=conversation_id AND auth.uid() IN (dc.participant_1,dc.participant_2)));
      ALTER TABLE public.direct_conversations ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.direct_messages ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.direct_messages TO authenticated;
      INSERT INTO auth.users VALUES('${alice}'),('${bob}');
      INSERT INTO public.direct_conversations VALUES('${chat}','${alice}','${bob}',now());
      INSERT INTO public.direct_messages(conversation_id,author_id,created_at) VALUES('${chat}','${bob}',now());`);
    const directoryPath = 'supabase/migrations';
    const sources = ['20261130112839_a3dcaa85-212d-4c84-9b80-b4ca75473e46.sql', '20261130112959_42498a7b-0603-46ca-a7c2-c0fee295098a.sql', '20261130113138_3886c60d-3a49-4344-b488-3e2ef46ebfc6.sql', '20261130113842_e6c28c89-6330-4e33-aa66-2254b086d29c.sql']
      .map(file => readFileSync(path.join(directoryPath, file), 'utf8'));
    for (const source of sources) query(source);
    const as = (uid, admin, sql) => query(`SET ROLE authenticated; SET test.uid='${uid}'; SET test.admin='${admin ? 'yes' : 'no'}'; ${sql};`).split('\n').at(-1);
    assert.equal(as(alice, false, `SELECT public.delete_dm_for_me('${chat}')`), 't');
    assert.equal(as(alice, false, `SELECT count(*) FROM public.direct_conversation_deletions WHERE conversation_id='${chat}' AND user_id='${alice}'`), '1');
    assert.equal(query('SELECT count(*) FROM public.direct_messages'), '1', 'peer history must remain');
    assert.equal(as(alice, false, 'SELECT count(*) FROM public.direct_messages'), '0', 'old history is hidden on every read');
    assert.equal(as(bob, false, 'SELECT count(*) FROM public.direct_messages'), '1', 'peer retains their history');
    assert.equal(as(bob, false, `SELECT count(*) FROM public.direct_conversation_deletions`), '0', 'peer cutoff stays private');
    assert.equal(as(bob, false, `SELECT public.delete_dm_for_everyone('${chat}')`), 'f', 'ordinary member cannot erase both');
    assert.equal(query('SELECT count(*) FROM public.direct_conversations'), '1');
    assert.equal(as(alice, true, `SELECT public.delete_dm_for_everyone('${chat}')`), 't');
    assert.equal(query('SELECT count(*) FROM public.direct_conversations'), '0', 'admin deletion removes the exact thread');
    assert.equal(query('SELECT count(*) FROM public.direct_messages'), '0', 'dependent messages are erased');
    assert.equal(query('SELECT count(*) FROM public.direct_conversation_deletions'), '0', 'cutoffs are erased with the thread');
    assert.equal(query("SELECT has_function_privilege('anon','public.delete_dm_for_me(uuid)','EXECUTE')"), 'f');
    assert.equal(query("SELECT has_function_privilege('authenticated','public.delete_dm_for_me(uuid)','EXECUTE')"), 't');
  } finally {
    if (started) command('pg_ctl', ['-D', path.join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
    rmSync(directory, { recursive: true, force: true });
  }
});
