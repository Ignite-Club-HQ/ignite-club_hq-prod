import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "@capacitor/app";
import { AdMob, NativeAdPluginEvents } from "@capacitor-community/admob";
import { AdMobPrivacyProvider } from "@/components/ads/AdMobPrivacy";
import { AdMobPlacement } from "@/components/ads/AdMobPlacement";
import { getNativeAdMobBuild } from "@/lib/adMobBuild";
import { setIcpSession, setScope, setMember } from "./fixture";

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const root = createRoot(document.getElementById("root")!);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const log = (event: string, fields = {}) => console.log(`IGNITE_IOS_DEMO ${JSON.stringify({ event, ...fields })}`);
const status = document.createElement("p");
document.body.append(status);
const bridge = (window as unknown as { Capacitor: { nativePromise: (plugin: string, method: string, input: unknown) => Promise<unknown> } }).Capacitor;
const nativePromise = bridge.nativePromise.bind(bridge);
const observed = new Map<string, number>();
let activeCase = "setup";
let demoLoaded = false;
let loadFailures = 0;
let trackingAuthorized = false;
let googleCalledWithoutAuthorization = false;
let trackingPrompted = false;
let googleConsentResolved = false;
bridge.nativePromise = (plugin, method, input) => {
  const tracking = /^(trackingAuthorizationStatus|requestTrackingAuthorization)$/.test(method);
  const google = /Consent|initialize|startNativeAdFeed|requestNativeAd|loadNativeAd/.test(method);
  if (plugin !== "AdMob" || !(tracking || google)) {
    return nativePromise(plugin, method, input);
  }
  const phase = activeCase;
  observed.set(phase, (observed.get(phase) ?? 0) + 1);
  if (method === "requestTrackingAuthorization") trackingPrompted = true;
  if (google && !trackingAuthorized) googleCalledWithoutAuthorization = true;
  log("bridge-call", { phase, method });
  return nativePromise(plugin, method, input).then(result => {
    if (method === "trackingAuthorizationStatus") trackingAuthorized = (result as { status?: string })?.status === "authorized";
    if (method === "requestConsentInfo") googleConsentResolved = true;
    log("bridge-resolved", { phase, method });
    return result;
  }, error => {
    log("bridge-rejected", { phase, method });
    throw error;
  });
};

const build = getNativeAdMobBuild();
function show(name: string, club: string, age: string, attempt = 1) {
  activeCase = name;
  setMember(name, club);
  if (age) localStorage.setItem(`ignite-ad-privacy-v1:${name}:age`, age);
  root.render(<QueryClientProvider client={client}>
    <p>{name}</p>
    <AdMobPrivacyProvider key={`${name}:${attempt}`} config={build} account={name} scope={name}>
      <AdMobPlacement placement="home" clubId={club} />
    </AdMobPrivacyProvider>
  </QueryClientProvider>);
}

async function checkBlocked(name: string, club: string, age = "") {
  show(name, club, age);
  await delay(6500);
  log("case", { name, bridgeCalls: observed.get(name) ?? 0 });
  if (observed.get(name)) throw new Error(`${name} reached the ATT or Google bridge`);
}

function summarizeAdError(code: number, message: string) {
  const reason = /template.*video/i.test(message) ? "video-in-small-template"
    : /network|resolve host|timeout/i.test(message) ? "network"
    : /no fill/i.test(message) ? "no-fill"
    : /invalid|app id/i.test(message) ? "invalid-request"
    : "other";
  const detail = message.replace(/https?:\/\/[^\s]+/gi, "[URL]")
    .replace(/[A-Za-z0-9_+/=-]{24,}/g, "[redacted]")
    .replace(/[{}\r\n]/g, " ").slice(0, 220);
  log("native-demo-failed-to-load", { phase: activeCase, code, reason, detail });
}

async function run() {
  if (build?.mode !== "test" || build.platform !== "ios") throw new Error("Invalid demo configuration");
  for (let attempt = 0; attempt < 15 && !(await App.getState()).isActive; attempt++) await delay(1000);
  if (!(await App.getState()).isActive) throw new Error("Demo app did not become active");
  await checkBlocked("unknown-age", "synthetic-au-free");
  await checkBlocked("minor", "synthetic-au-free", "minor");
  await checkBlocked("paid", "synthetic-au-paid", "adult");
  await checkBlocked("outside-au", "synthetic-nz-free", "adult");
  setIcpSession(false);
  await checkBlocked("legacy-email", "synthetic-au-free", "adult");
  setIcpSession(true);
  setScope('"android-au"');
  await checkBlocked("android-only", "synthetic-au-free", "adult");
  setScope('"android-ios-au"');
  await AdMob.addListener(NativeAdPluginEvents.Loaded, () => { demoLoaded = true; log("native-demo-loaded", { phase: activeCase }); });
  await AdMob.addListener(NativeAdPluginEvents.FailedToLoad, ({ code, message }) => {
    loadFailures++;
    summarizeAdError(code, message ?? "");
  });
  // Keep the eligible account mounted while the system prompt is visible.
  // A slow simulator can take longer to answer than an ad load normally takes.
  show("adult-au-free", "synthetic-au-free", "adult");
  for (let second = 0; second < 120 && !trackingAuthorized; second++) await delay(1000);
  if (!trackingAuthorized) throw new Error("The eligible account did not observe Apple authorization");
  for (let attempt = 1; attempt <= 2 && !demoLoaded; attempt++) {
    const failuresBefore = loadFailures;
    if (attempt === 2) show("adult-au-free", "synthetic-au-free", "adult", attempt);
    for (let second = 0; second < 50 && !demoLoaded && loadFailures === failuresBefore; second++) await delay(1000);
    if (!demoLoaded && attempt === 1) await delay(5000);
  }
  log("case", { name: "adult-au-free", bridgeCalls: observed.get("adult-au-free") ?? 0 });
  setScope("false");
  await checkBlocked("emergency-stop", "synthetic-au-free", "adult");
  if (!trackingPrompted || !trackingAuthorized || googleCalledWithoutAuthorization || !googleConsentResolved || !demoLoaded) {
    throw new Error(`ATT ${trackingPrompted}/${trackingAuthorized}, early Google ${googleCalledWithoutAuthorization}, consent ${googleConsentResolved}, demo ${demoLoaded}`);
  }
  log("done", { demoLoaded });
  status.textContent = "ATT and Google demo checks passed";
}
void run().catch((error: Error) => {
  log("fixture-error", { message: error.message });
  status.textContent = `Demo failed. ${error.message}`;
});
