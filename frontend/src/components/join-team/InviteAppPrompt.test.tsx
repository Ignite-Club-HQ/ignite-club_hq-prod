import { describe, expect, it, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { InviteAppPrompt } from "./InviteAppPrompt";
import { isInAppBrowser, openInAppAddresses, storeLinkFor } from "@/lib/appOpenLinks";

const CHROME_ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const WHATSAPP_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/24.20.79";
const MESSENGER_ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/480.0.0.0;]";
const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

beforeEach(() => localStorage.clear());

describe("invitation app prompt", () => {
  it.each([["mobile Chrome", CHROME_ANDROID], ["WhatsApp", WHATSAPP_IOS], ["Messenger", MESSENGER_ANDROID]])(
    "%s shows Open in Ignite and the download prompt", (_, ua) => {
      render(<InviteAppPrompt path="/join/fdPnPKUArKAW36Xg" userAgent={ua} />);
      expect(screen.getByRole("button", { name: "Open in Ignite" })).toBeInTheDocument();
      expect(screen.getByText(/Don't have the app\?/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Download it" })).toBeInTheDocument();
    });

  it("picks the store from the phone: App Store on iPhone, Play Store on Android", () => {
    expect(storeLinkFor(WHATSAPP_IOS)).toBe("https://igniteclubhq.app/get/ios");
    expect(storeLinkFor(CHROME_ANDROID)).toBe("https://igniteclubhq.app/get/android");
    expect(storeLinkFor(MESSENGER_ANDROID)).toBe("https://igniteclubhq.app/get/android");
    expect(storeLinkFor(DESKTOP)).toBeNull();
  });

  it("recognises browsers inside WhatsApp, Messenger and Instagram", () => {
    expect(isInAppBrowser(WHATSAPP_IOS)).toBe(true);
    expect(isInAppBrowser(MESSENGER_ANDROID)).toBe(true);
    expect(isInAppBrowser("Mozilla/5.0 (iPhone) Instagram 350.0")).toBe(true);
    expect(isInAppBrowser(CHROME_ANDROID)).toBe(false);
  });

  it("opens the same invitation in the app, on the public address", () => {
    expect(openInAppAddresses(CHROME_ANDROID, "/join/fdPnPKUArKAW36Xg")[0])
      .toMatch(/^intent:\/\/igniteclubhq\.app\/join\/fdPnPKUArKAW36Xg#Intent;scheme=https;package=app\.lovable\.igniteteamhub;/);
    expect(openInAppAddresses(WHATSAPP_IOS, "/join/fdPnPKUArKAW36Xg"))
      .toEqual(["igniteclubhq:///join/fdPnPKUArKAW36Xg", "https://igniteclubhq.app/join/fdPnPKUArKAW36Xg"]);
  });

  it("on a computer offers both stores instead of Open in Ignite", () => {
    render(<InviteAppPrompt path="/join/fdPnPKUArKAW36Xg" userAgent={DESKTOP} />);
    expect(screen.queryByRole("button", { name: "Open in Ignite" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /iPhone/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Android/ })).toBeInTheDocument();
  });
});
