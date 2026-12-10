import type { CapacitorConfig } from "@capacitor/cli";
import manifest from "./package.json";
import { readAdMobBuild } from "./native/admob-config.cjs";

const admobPlatform = process.env.IGNITE_ADMOB_PLATFORM;
const androidAdMob = admobPlatform === "ios" ? null : readAdMobBuild(process.env, "android");
const iosAdMob = admobPlatform === "android" ? null : readAdMobBuild(process.env, "ios");
const withoutAdMob = [...Object.keys(manifest.dependencies), ...Object.keys(manifest.devDependencies)]
  .filter((name) => name !== "@capacitor-community/admob");

// Native shell config for the Codemagic Android/iOS builds.
// The app runs the BUNDLED live build (dist-live) so it works fully in-app.
// Internet Identity sign-in hops through the canister-hosted bridge page in
// the system browser and returns via the com.igniteclubhq.app:// scheme, so
// accounts match the website (see src/live/nativeInternetIdentity.ts).
// appId is locked forever once uploaded to Google Play — change before first upload if needed.
const config: CapacitorConfig = {
  appId: "app.lovable.igniteteamhub",
  appName: "Ignite",
  webDir: "dist-live",
  ios: {
    contentInset: "never", // CSS owns safe-area padding; no UIKit duplication.
    includePlugins: iosAdMob ? undefined : withoutAdMob,
  },
  android: {
    // Mixed content off: all traffic is https (Supabase, ICP boundary nodes).
    allowMixedContent: false,
    includePlugins: androidAdMob ? undefined : withoutAdMob,
  },
  plugins: {
    IgniteAdMobBuild: { androidAppId: androidAdMob?.appId, iosAppId: iosAdMob?.appId },
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
    FirebaseMessaging: {
      presentationOptions: [],
    },
    StatusBar: {
      backgroundColor: "#f5f7f6",
      style: "LIGHT",
      overlaysWebView: false,
    },
    SystemBars: {
      style: "LIGHT",
    },
  },
  server: {
    androidScheme: "https",
    cleartext: false,
  },
};

export default config;
