-- Apply the same email-mode eligibility check to writes from all app entry
-- points, including older clients and existing conversations.
CREATE POLICY "Direct message recipient must be eligible"
ON public.direct_messages AS RESTRICTIVE
FOR INSERT TO authenticated
WITH CHECK (
  author_id = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1
    FROM public.direct_conversations AS conversation
    WHERE conversation.id = direct_messages.conversation_id
      AND (SELECT auth.uid()) IN (conversation.participant_1, conversation.participant_2)
      AND public.can_dm_user(
        CASE
          WHEN conversation.participant_1 = (SELECT auth.uid()) THEN conversation.participant_2
          ELSE conversation.participant_1
        END
      )
  )
);
