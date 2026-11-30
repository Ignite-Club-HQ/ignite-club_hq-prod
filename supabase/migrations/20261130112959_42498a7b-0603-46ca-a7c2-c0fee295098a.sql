CREATE OR REPLACE FUNCTION public.delete_dm_for_me(p_conversation_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.direct_conversations c WHERE c.id = p_conversation_id AND auth.uid() IN (c.participant_1,c.participant_2)) THEN
    RAISE EXCEPTION 'Direct conversation not found' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.direct_conversation_deletions(conversation_id,user_id,deleted_at)
  VALUES(p_conversation_id,auth.uid(),now())
  ON CONFLICT(conversation_id,user_id) DO UPDATE SET deleted_at = EXCLUDED.deleted_at;
  RETURN true;
END;
$$;
CREATE OR REPLACE FUNCTION public.delete_dm_for_everyone(p_conversation_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'app_admin'::public.app_role, null, null) OR NOT EXISTS (SELECT 1 FROM public.direct_conversations c WHERE c.id = p_conversation_id AND auth.uid() IN (c.participant_1,c.participant_2)) THEN
    RETURN false;
  END IF;
  DELETE FROM public.direct_conversations WHERE id = p_conversation_id AND auth.uid() IN (participant_1,participant_2);
  RETURN FOUND;
END;
$$;
CREATE POLICY "Participant app admins erase exact DM" ON public.direct_conversations
FOR DELETE TO authenticated
USING (public.has_role(auth.uid(), 'app_admin'::public.app_role, null, null) AND auth.uid() IN (participant_1,participant_2));
CREATE INDEX direct_conversation_deletions_user_idx ON public.direct_conversation_deletions(user_id);