import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "@capacitor/app";
import { AdMob, NativeAdPluginEvents } from "@capacitor-community/admob";
import { AdMobPrivacyProvider } from "@/components/ads/AdMobPrivacy";
import { AdMobPlacement } from "@/components/ads/AdMobPlacement";
import { getNativeAdMobBuild } from "@/lib/adMobBuild";
import { setEnabled, setMember } from "./fixture";

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const root = createRoot(document.getElementById("root")!);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const log = (event: string, fields = {}) => console.log(`IGNITE_ANDROID_DEMO ${JSON.stringify({ event, ...fields })}`);
const bridge = (window as unknown as { Capacitor: { nativePromise: (plugin: string, method: string, input: unknown) => Promise<unknown> } }).Capacitor;
const nativePromise = bridge.nativePromise.bind(bridge);
const observed = new Map<string, number>();
let activeCase = "setup";
let demoLoaded = false;
bridge.nativePromise = (plugin, method, input) => {
  if (plugin !== "AdMob" || !/Consent|initialize|startNativeAdFeed|requestNativeAd|loadNativeAd/.test(method)) {
    return nativePromise(plugin, method, input);
  }
  const phase = activeCase;
  observed.set(phase, (observed.get(phase) ?? 0) + 1);
  log("bridge-call", { phase, method });
  return nativePromise(plugin, method, input).then(result => {
    log("bridge-resolved", { phase, method });
    return result;
  }, error => {
    log("bridge-rejected", { phase, method });
    throw error;
  });
};

const build = getNativeAdMobBuild();
async function show(name: string, club: string, age: string, wait = 6500) {
  activeCase = name;
  setMember(name, club);
  if (age) localStorage.setItem(`ignite-ad-privacy-v1:${name}:age`, age);
  root.render(<QueryClientProvider client={client}>
    <p>{name}</p>
    <AdMobPrivacyProvider key={name} config={build} account={name} scope={name}>
      <AdMobPlacement placement="home" clubId={club} />
    </AdMobPrivacyProvider>
  </QueryClientProvider>);
  await delay(wait);
  log("case", { name, bridgeCalls: observed.get(name) ?? 0 });
}

async function run() {
  if (build?.mode !== "test" || build.platform !== "android") { log("invalid-demo-configuration"); return; }
  for (let attempt = 0; attempt < 15 && !(await App.getState()).isActive; attempt++) await delay(1000);
  if (!(await App.getState()).isActive) { log("inactive"); return; }
  await show("unknown-age", "synthetic-au-free", "");
  await show("minor", "synthetic-au-free", "minor");
  await show("paid", "synthetic-au-paid", "adult");
  await show("outside-au", "synthetic-nz-free", "adult");
  await AdMob.addListener(NativeAdPluginEvents.Loaded, () => { demoLoaded = true; log("native-demo-loaded", { phase: activeCase }); });
  await AdMob.addListener(NativeAdPluginEvents.FailedToLoad, () => log("native-demo-failed-to-load", { phase: activeCase }));
  await show("adult-au-free", "synthetic-au-free", "adult", 45_000);
  setEnabled(false);
  await show("emergency-stop", "synthetic-au-free", "adult");
  log("done", { demoLoaded });
}
void run().catch(() => log("fixture-error"));
