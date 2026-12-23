-- Notify the author of the canonical comment when another member adds a reaction.
CREATE FUNCTION public.notify_photo_comment_reaction()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS DISTINCT FROM NEW.user_id THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.notifications (
    user_id, club_id, type, message, related_id, skip_push, dedupe_key
  )
  SELECT comment.user_id,
         photo.club_id,
         'comment_reaction',
         'Someone reacted to your gallery comment.',
         photo.id,
         false,
         'photo-comment-reaction:' || comment.id::text || ':' || NEW.user_id::text
  FROM public.photo_comments AS comment
  JOIN public.photos AS photo ON photo.id = comment.photo_id
  LEFT JOIN public.notification_preferences AS preference ON preference.user_id = comment.user_id
  WHERE comment.id = NEW.comment_id
    AND photo.deleted_at IS NULL
    AND comment.user_id <> NEW.user_id
    AND COALESCE(preference.media_enabled, true)
    AND (public.is_club_member(NEW.user_id, photo.club_id)
      OR public.is_team_member(NEW.user_id, photo.team_id))
    AND (public.is_club_member(comment.user_id, photo.club_id)
      OR public.is_team_member(comment.user_id, photo.team_id))
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_photo_comment_reaction() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER notify_photo_comment_reaction
AFTER INSERT ON public.photo_comment_reactions
FOR EACH ROW EXECUTE FUNCTION public.notify_photo_comment_reaction();
