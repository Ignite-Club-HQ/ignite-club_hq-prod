import { useEffect, useReducer } from "react";
import { icpPhotoResolutionScope, parseIcpBlobUrl, storedIcpPrincipal } from "@/live/mediaDecrypt";
import { getActiveIcpTarget } from "@/live/targetRegistry";
import { withReadDeadline } from "@/live/readDeadline";

type Availability = "checking" | "available" | "missing";
type KnownAvailability = Exclude<Availability, "checking">;
const CHECK_INTERVAL_MS = 60_000;
const RETRY_INTERVAL_MS = 10_000;
const entries = new Map<string, { status: KnownAvailability; recheckAt: number }>();
const inFlight = new Map<string, Promise<void>>();

function retainedClubSource(src: string): boolean {
  const blob = parseIcpBlobUrl(src, getActiveIcpTarget(), false);
  if (!blob || !/^clubs\/[^/]+\/.+/.test(blob.path)) return false;
  return !blob.path.split("/").some(segment =>
    ["logos", "sponsors", "rewards", "qr-codes", "points-icon"].includes(segment));
}

function check(key: string, source: string): Promise<void> {
  const current = entries.get(key);
  if (current && current.recheckAt > Date.now()) return Promise.resolve();
  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = import("@/live/mediaDecrypt")
    .then(({ isIcpClubMediaMissing }) => withReadDeadline(isIcpClubMediaMissing(source), "Photo availability", 10_000))
    .then(missing => {
      entries.delete(key);
      entries.set(key, { status: missing ? "missing" : "available", recheckAt: Date.now() + CHECK_INTERVAL_MS });
      if (entries.size > 2_000) {
        const oldest = entries.keys().next().value;
        if (oldest) entries.delete(oldest);
      }
    })
    .catch(() => {
      // Unknown availability never becomes a missing result. A confirmed
      // removal stays hidden while the connection recovers.
      entries.set(key, { status: current?.status ?? "available", recheckAt: Date.now() + RETRY_INTERVAL_MS });
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}

/** Revalidate mounted photo references against the approved store without
 * downloading bytes or trusting a previously decrypted device copy. */
export function useIcpMediaAvailability(
  sources: readonly (string | null | undefined)[],
  active = true,
): (source: string | null | undefined) => Availability {
  const scope = icpPhotoResolutionScope();
  const signedIn = Boolean(storedIcpPrincipal());
  const sourceKey = JSON.stringify([...new Set(sources.filter((src): src is string => Boolean(src)))]);
  const [, refresh] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!active || !signedIn) return;
    const candidates = (JSON.parse(sourceKey) as string[]).filter(retainedClubSource);
    if (!candidates.length) return;
    let cancelled = false;
    let running = false;
    const update = async () => {
      if (running || cancelled || document.visibilityState === "hidden" || navigator.onLine === false) return;
      running = true;
      const remaining = candidates.slice();
      const worker = async () => {
        while (!cancelled && remaining.length) {
          const source = remaining.shift();
          if (!source) return;
          await check(`${scope}:${source}`, source);
          if (!cancelled) refresh();
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, remaining.length) }, worker));
      running = false;
    };
    void update();
    const timer = window.setInterval(update, RETRY_INTERVAL_MS);
    window.addEventListener("online", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("online", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [active, signedIn, scope, sourceKey]);

  return source => {
    if (!source || !signedIn || !retainedClubSource(source)) return "available";
    return entries.get(`${scope}:${source}`)?.status ?? (navigator.onLine === false ? "available" : "checking");
  };
}
