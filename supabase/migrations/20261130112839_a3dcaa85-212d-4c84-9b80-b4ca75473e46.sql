CREATE TABLE public.direct_conversation_deletions (
  conversation_id uuid NOT NULL REFERENCES public.direct_conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  deleted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.direct_conversation_deletions TO authenticated;
GRANT ALL ON public.direct_conversation_deletions TO service_role;
ALTER TABLE public.direct_conversation_deletions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members manage own DM deletion cutoff" ON public.direct_conversation_deletions
FOR ALL TO authenticated
USING (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.direct_conversations c WHERE c.id = conversation_id AND auth.uid() IN (c.participant_1,c.participant_2)))
WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.direct_conversations c WHERE c.id = conversation_id AND auth.uid() IN (c.participant_1,c.participant_2)));
CREATE OR REPLACE FUNCTION public.delete_dm_for_me(p_conversation_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_cutoff timestamptz;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.direct_conversations c WHERE c.id = p_conversation_id AND auth.uid() IN (c.participant_1,c.participant_2)) THEN
    RAISE EXCEPTION 'Direct conversation not found' USING ERRCODE = '42501';
  END IF;
  v_cutoff := now();
  INSERT INTO public.direct_conversation_deletions(conversation_id,user_id,deleted_at)
  VALUES(p_conversation_id,auth.uid(),v_cutoff)
  ON CONFLICT(conversation_id,user_id) DO UPDATE SET deleted_at = EXCLUDED.deleted_at;
  DELETE FROM public.message_reads WHERE user_id = auth.uid() AND message_id IN (SELECT id FROM public.direct_messages WHERE conversation_id = p_conversation_id AND created_at <= v_cutoff);
  DELETE FROM public.typing_indicators WHERE conversation_id = p_conversation_id AND user_id = auth.uid();
  DELETE FROM public.hidden_dm_conversations WHERE conversation_id = p_conversation_id AND user_id = auth.uid();
  RETURN true;
END;
$$;
CREATE OR REPLACE FUNCTION public.delete_dm_for_everyone(p_conversation_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_app_admin() OR NOT EXISTS (SELECT 1 FROM public.direct_conversations c WHERE c.id = p_conversation_id AND auth.uid() IN (c.participant_1,c.participant_2)) THEN
    RETURN false;
  END IF;
  DELETE FROM public.direct_conversations WHERE id = p_conversation_id AND auth.uid() IN (participant_1,participant_2);
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_dm_for_me(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_dm_for_me(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.delete_dm_for_everyone(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_dm_for_everyone(uuid) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.get_inbox_latest_dm_messages(p_user_id uuid)
RETURNS TABLE(conversation_id uuid, id uuid, text text, created_at timestamp with time zone, author_id uuid, image_url text, is_system_message boolean)
LANGUAGE sql STABLE SET search_path = public AS $function$
    SELECT DISTINCT ON (m.conversation_id)
      m.conversation_id, m.id, m.text, m.created_at, m.author_id, m.image_url, m.is_system_message
    FROM direct_messages m
    JOIN direct_conversations c ON c.id = m.conversation_id
    WHERE (c.participant_1 = p_user_id OR c.participant_2 = p_user_id)
      AND m.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.direct_conversation_deletions d
        WHERE d.conversation_id = m.conversation_id AND d.user_id = p_user_id AND m.created_at <= d.deleted_at
      )
    ORDER BY m.conversation_id, m.created_at DESC
$function$;