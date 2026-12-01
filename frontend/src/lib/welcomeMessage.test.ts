import { describe, expect, it } from "vitest";
import {
  DEFAULT_WELCOME_DM_MESSAGE,
  welcomeMessageForDisplay,
} from "./welcomeMessage";

const X_URL = "https://x.com/IgniteClubHQ";
const FACEBOOK_URL = "https://www.facebook.com/profile.php?id=61585375267816";
const WEBSITE_URL = "https://igniteclubhq.com";

/** The welcome text before the X page was added. */
const PREVIOUS_WELCOME_TEXT =
  "Welcome to Ignite Club HQ! 🔥\n\nManage your club, teams, schedules, messaging, media and more — all in one place.\n\nTo learn more and see tips on using Ignite, visit:\nhttps://igniteclubhq.com\n\nFor the latest updates, follow us on our [Facebook page](https://www.facebook.com/profile.php?id=61585375267816).";

describe("Ignite Support welcome message", () => {
  it("tells members to follow the X page", () => {
    expect(DEFAULT_WELCOME_DM_MESSAGE).toContain(`[X page](${X_URL})`);
  });

  it("keeps the website and Facebook links", () => {
    expect(DEFAULT_WELCOME_DM_MESSAGE).toContain(WEBSITE_URL);
    expect(DEFAULT_WELCOME_DM_MESSAGE).toContain(`[Facebook page](${FACEBOOK_URL})`);
  });

  it("shows the current text to members who received the previous welcome", () => {
    expect(welcomeMessageForDisplay(PREVIOUS_WELCOME_TEXT)).toBe(
      DEFAULT_WELCOME_DM_MESSAGE,
    );
  });

  it("leaves an app-admin's custom welcome untouched", () => {
    const custom = "Welcome to Riverside Rovers!";
    expect(welcomeMessageForDisplay(custom)).toBe(custom);
  });
});
