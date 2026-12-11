import { appStoreLink, publicAppLink } from "./publicAppUrl";

export type StorePlatform = "ios" | "android";

const ANDROID_PACKAGE = "app.lovable.igniteteamhub";
const CUSTOM_SCHEME = "igniteclubhq://";

/** Browsers embedded in other apps (WhatsApp, Messenger, Instagram, ...). */
export function isInAppBrowser(userAgent: string): boolean {
  return /FBAN|FBAV|FB_IAB|Instagram|Line\/|Twitter|Snapchat|WhatsApp|LinkedInApp|Messenger/i.test(userAgent);
}

export function storePlatform(userAgent: string): StorePlatform | null {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  if (/Android/i.test(userAgent)) return "android";
  return null;
}

/** App Store on iPhone/iPad, Play Store on Android, null on computers. */
export function storeLinkFor(userAgent: string): string | null {
  const platform = storePlatform(userAgent);
  return platform ? appStoreLink(platform) : null;
}

/**
 * Addresses that hand an in-app path to the installed phone app. Android gets
 * one intent address (falls back to the Play Store itself); iPhone tries the
 * app's own scheme first, then the public address.
 */
export function openInAppAddresses(userAgent: string, path: string): string[] {
  const platform = storePlatform(userAgent);
  if (platform === "android") {
    return [`intent://igniteclubhq.app${path}#Intent;scheme=https;package=${ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(appStoreLink("android"))};end`];
  }
  if (platform === "ios") return [`${CUSTOM_SCHEME}${path}`, publicAppLink(path)];
  return [];
}
