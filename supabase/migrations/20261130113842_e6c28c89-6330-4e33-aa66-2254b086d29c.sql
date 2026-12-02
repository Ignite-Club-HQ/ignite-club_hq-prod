DROP POLICY "Users can view messages in their conversations" ON public.direct_messages;
CREATE POLICY "Users can view messages in their conversations" ON public.direct_messages
FOR SELECT TO authenticated
USING (EXISTS (
  SELECT 1 FROM public.direct_conversations dc
  WHERE dc.id = direct_messages.conversation_id
    AND (auth.uid() = dc.participant_1 OR auth.uid() = dc.participant_2)
) AND NOT EXISTS (
  SELECT 1 FROM public.direct_conversation_deletions d
  WHERE d.conversation_id = direct_messages.conversation_id
    AND d.user_id = auth.uid()
    AND direct_messages.created_at <= d.deleted_at
));