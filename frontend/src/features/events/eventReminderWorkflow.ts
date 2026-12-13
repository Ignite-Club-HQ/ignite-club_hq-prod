import { rsvpReminderText } from "../../../../supabase/functions/_shared/rsvpReminderText";
import {
  applyReminderCooldown,
  individualReminderKey,
  normalizeRecipientIds,
  resolveReminderRecipients,
} from "./reminderRecipients";
import { resolveEventRecipients, type EventRecipientContext } from "./eventRecipientPolicy";

const reminderRows = (eventId: string, title: string, recipientIds: string[]) =>
  recipientIds.map((userId) => ({
    user_id: userId,
    type: "event_reminder",
    message: rsvpReminderText(title),
    related_id: eventId,
  }));

type ReminderRow = { user_id: string; dedupe_key: string; created_at: string };

/** Managers need the sender's reminder log, rather than access to anyone else's inbox. */
export async function readIndividualEventReminders(client: any, eventId: string, since: string):
  Promise<{ data: ReminderRow[] | null; error: any }> {
  if (typeof client.rpc === "function") {
    const result = await client.rpc("list_individual_rsvp_reminders", { _event_id: eventId });
    if (result.error?.code !== "PGRST202" && result.error?.code !== "42883") return result;
  }
  // During an API rollout, old servers can only return reminders visible to this account.
  return client.from("notifications").select("user_id, dedupe_key, created_at")
    .eq("type", "event_reminder").eq("related_id", eventId).gte("created_at", since);
}

export async function sendBulkEventReminders(
  client: any,
  input: {
    eventId: string;
    title: string;
    recipientContext: EventRecipientContext;
    cooldownSince: string;
  },
): Promise<number> {
  const { data: existingRsvps, error: rsvpError } = await client
    .from("rsvps").select("user_id").eq("event_id", input.eventId);
  if (rsvpError) throw rsvpError;

  const responded = new Set(normalizeRecipientIds((existingRsvps ?? []).map((row: any) => row.user_id)));
  const eligible = await resolveEventRecipients(client, input.recipientContext);
  const nonResponders = eligible.filter((userId) => !responded.has(userId));
  if (nonResponders.length === 0) throw new Error("Everyone has already RSVPed!");

  const { data: existingNotifications, error: cooldownError } = await client
    .from("notifications")
    .select("user_id")
    .eq("type", "event_reminder")
    .eq("related_id", input.eventId)
    .in("user_id", nonResponders)
    .gte("created_at", input.cooldownSince);
  if (cooldownError) throw cooldownError;

  const afterCooldown = applyReminderCooldown({
    recipientIds: nonResponders,
    recentlyRemindedRows: existingNotifications,
  });
  const recipients = afterCooldown.status === "ok" ? afterCooldown.recipientIds : [];
  if (recipients.length === 0) {
    throw new Error("All non-responders were already reminded in the last 24 hours");
  }

  const { error } = await client.from("notifications").insert(reminderRows(input.eventId, input.title, recipients));
  if (error) throw error;
  return recipients.length;
}

export async function sendIndividualEventReminder(
  client: any,
  input: {
    eventId: string;
    title: string;
    displayName: string;
    cooldownSince: string;
    clubId?: string | null;
    userId?: string;
    childId?: string;
  },
) {
  const subjectKey = individualReminderKey(input.eventId, input.userId, input.childId);
  if (!subjectKey) throw new Error("Choose a player to remind");
  let recipientIds = normalizeRecipientIds([input.userId]);
  if (input.childId) {
    const [guardiansRes, childRes] = await Promise.all([
      input.clubId
        ? client.rpc("club_scoped_child_guardians", { p_child_ids: [input.childId], p_club_id: input.clubId })
        : client.from("child_guardians").select("guardian_id").eq("child_id", input.childId),
      client.from("children").select("parent_id").eq("id", input.childId).maybeSingle(),
    ]);
    const resolved = resolveReminderRecipients({
      userId: input.userId,
      guardians: guardiansRes.data,
      guardiansError: guardiansRes.error,
      child: childRes.data,
      childError: childRes.error,
    });
    if (resolved.status === "error") throw new Error(resolved.message);
    recipientIds = resolved.recipientIds;
  }

  if (recipientIds.length === 0) {
    throw new Error(`${input.displayName} has no linked parents to remind`);
  }

  const { data: existing, error: cooldownError } = await readIndividualEventReminders(client, input.eventId, input.cooldownSince);
  const afterCooldown = applyReminderCooldown({
    recipientIds,
    recentlyRemindedRows: existing?.filter(row => row.dedupe_key?.startsWith(subjectKey)),
    cooldownError,
  });
  if (afterCooldown.status === "error") throw new Error(afterCooldown.message);
  if (afterCooldown.recipientIds.length === 0) {
    throw new Error(`${input.displayName}${recipientIds.length > 1 ? "'s parents have" : " has"} been reminded in the last 24 hours`);
  }

  const day = Math.floor(Date.now() / 86_400_000);
  const childMessage = rsvpReminderText(input.title, input.displayName);
  const rows = reminderRows(input.eventId, input.title, afterCooldown.recipientIds).map(row => ({
    ...row,
    message: input.childId ? childMessage : row.message,
    dedupe_key: `${subjectKey}${day}:${row.user_id}`,
  }));
  // The unique delivery key also guards two managers submitting at once.
  const { error } = await client.from("notifications").insert(rows);
  if (error?.code === "23505") throw new Error(`${input.displayName} has already been reminded`);
  if (error) throw error;
  return {
    displayName: input.displayName,
    count: afterCooldown.recipientIds.length,
    isChild: !!input.childId,
    recipientKey: subjectKey,
  };
}
