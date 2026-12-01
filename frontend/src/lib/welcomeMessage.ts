import { supabase } from "@/integrations/supabase/client";

export const WELCOME_DM_SETTING_KEY = "welcome_dm_message";

export const LEGACY_DEFAULT_WELCOME_DM_MESSAGE =
  "Welcome to Ignite! I'm here if you need a hand getting your club set up — just reply to this message any time.";

/** Same welcome text email-mode members receive (system_messages "welcome"). */
export const DEFAULT_WELCOME_DM_MESSAGE =
  "Welcome to Ignite Club HQ! 🔥\n\nManage your club, teams, schedules, messaging, media and more — all in one place.\n\nTo learn more and see tips on using Ignite, visit:\nhttps://igniteclubhq.com\n\nFor the latest updates, follow us on our [Facebook page](https://www.facebook.com/profile.php?id=61585375267816) and our [X page](https://x.com/IgniteClubHQ).";

/**
 * The welcome text before the X page was added. Kept so members and clubs that
 * already received/saved it still display the current text (see
 * `welcomeMessageForDisplay`).
 */
const PREVIOUS_DEFAULT_WELCOME_DM_MESSAGE =
  "Welcome to Ignite Club HQ! 🔥\n\nManage your club, teams, schedules, messaging, media and more — all in one place.\n\nTo learn more and see tips on using Ignite, visit:\nhttps://igniteclubhq.com\n\nFor the latest updates, follow us on our [Facebook page](https://www.facebook.com/profile.php?id=61585375267816).";

const RETIRED_WELCOME_DM_MESSAGES = new Set([
  LEGACY_DEFAULT_WELCOME_DM_MESSAGE,
  "Welcome to Ignite! Explore the app to get your club set up and connect with your members.",
  PREVIOUS_DEFAULT_WELCOME_DM_MESSAGE,
]);

/** Old built-in welcome texts always display as the current email-mode welcome. */
export function welcomeMessageForDisplay(text: string): string {
  return RETIRED_WELCOME_DM_MESSAGES.has(text.trim()) ? DEFAULT_WELCOME_DM_MESSAGE : text;
}

/**
 * Reads the app-admin-configurable welcome DM text from the global
 * `app_settings` table (key `welcome_dm_message`). This is global app
 * config with no user/club scope, so it is read for both Supabase and
 * Internet Identity sessions (same precedent as the backend-routing
 * overrides). Falls back to the default text on any error or missing
 * value — the welcome DM must never fail because of a settings read.
 */
export async function fetchWelcomeDmMessage(): Promise<string> {
  try {
    // ICP mode: the message lives on club_domain's app_config store (public
    // anonymous query; lazy-imported so the ICP SDK stays out of the entry
    // chunk). Falls back to the default text on any error or missing value.
    const { resolveAuthBackend } = await import("@/live/authBackendMode");
    if (resolveAuthBackend() === "icp") {
      const { readLiveAppConfig } = await import("@/live/appConfig");
      const raw = await readLiveAppConfig(WELCOME_DM_SETTING_KEY);
      if (raw != null) {
        try {
          const parsed: unknown = JSON.parse(raw);
          const text = typeof parsed === "string" ? parsed : String(parsed);
          const trimmed = text.trim();
          if (trimmed.length > 0) return welcomeMessageForDisplay(trimmed);
        } catch {
          /* fall through to default */
        }
      }
      return DEFAULT_WELCOME_DM_MESSAGE;
    }
    const { data: row } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", WELCOME_DM_SETTING_KEY)
      .maybeSingle();
    const raw = row?.value;
    const text =
      typeof raw === "string" ? raw : raw == null ? "" : String(raw);
    const trimmed = text.trim();
    return trimmed.length > 0 ? welcomeMessageForDisplay(trimmed) : DEFAULT_WELCOME_DM_MESSAGE;
  } catch {
    return DEFAULT_WELCOME_DM_MESSAGE;
  }
}
