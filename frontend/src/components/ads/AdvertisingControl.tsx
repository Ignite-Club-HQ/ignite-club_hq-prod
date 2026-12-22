import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useIsAppAdmin } from "@/hooks/useIsAppAdmin";
import { Button } from "@/components/ui/button";
import { withFeatureBackend } from "@/live/featureRouter";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { ADVERTISING_KEY, ADVERTISING_SCOPE_KEY, ANDROID_AU_ADVERTISING, NATIVE_AU_ADVERTISING,
  isAndroidAuAdvertising, isIosAuAdvertising } from "./useAdvertisingSwitch";

type Action = "stop" | "start-android" | "include-ios" | "stop-ios";

async function control(action?: Action) {
  return withFeatureBackend("admin", {
    supabase: async () => { throw new Error("Internet Identity required"); },
    icp: async ctx => {
      const { setLiveAppSetting, getLiveAppSetting } = await import("@/live/features/appSettings");
      if (!action) {
        const scope = await getLiveAppSetting(ctx, ADVERTISING_SCOPE_KEY);
        const ios = isIosAuAdvertising(scope);
        if (scope === "false" || isAndroidAuAdvertising(scope) || ios) {
          return { android: scope !== "false", ios, supportsIos: true };
        }
        const android = isAndroidAuAdvertising(await getLiveAppSetting(ctx, ADVERTISING_KEY));
        return { android, ios: false, supportsIos: false };
      }
      const onScope = action === "include-ios" || action === "stop-ios";
      const value = action === "stop" ? false : action === "include-ios" ? NATIVE_AU_ADVERTISING : ANDROID_AU_ADVERTISING;
      await setLiveAppSetting(ctx, onScope ? ADVERTISING_SCOPE_KEY : ADVERTISING_KEY, value);
      return null;
    },
  }, { shared: "app", attempts: 1 });
}

export function AdvertisingControl() {
  const { isAppAdmin } = useIsAppAdmin();
  const permitted = isAppAdmin && resolveAuthBackend() === "icp";
  const [confirm, setConfirm] = useState<Action | null>(null);
  const state = useQuery({
    queryKey: ["admin-commercial-ads"],
    enabled: permitted,
    queryFn: () => control(),
    retry: false,
    refetchInterval: 30_000,
  });
  const change = useMutation({
    mutationFn: (action: Action) => control(action),
    retry: false,
    onSettled: () => {
      setConfirm(null);
      void state.refetch();
    },
  });
  if (!isAppAdmin) return null;
  if (!permitted) return <p>Sign in as an Internet Identity app admin to manage commercial advertising.</p>;
  const ready = state.isSuccess && !!state.data && !state.isFetching && !change.isError;
  const android = state.data?.android;
  const ios = state.data?.ios;
  const enableAction = android ? "include-ios" : "start-android";
  const platformLabel = android ? "iPhone" : "Android";
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-semibold">Emergency advertising control</h2>
      <p>Allows commercial ads in Australian-registered Free clubs on eligible Android and iPhone builds. Club sponsors are separate.</p>
      <p role="status">{state.isError || change.isError ? "State unconfirmed. Check again before relying on the change."
        : state.isFetching ? "Checking advertising…" : ios ? "Commercial ads permitted for Australian clubs on Android and iPhone"
          : android ? "Commercial ads permitted for Australian clubs on Android" : "Commercial ads stopped"}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" disabled={change.isPending} onClick={() => change.mutate("stop")}>Stop all commercial ads</Button>
        <Button variant="outline" disabled={change.isPending} onClick={() => { change.reset(); void state.refetch(); }}>Check again</Button>
        {ready && (!android || (state.data?.supportsIos && !ios)) &&
          <Button disabled={change.isPending} variant="outline" onClick={() => confirm === enableAction ? change.mutate(enableAction) : setConfirm(enableAction)}>
            {confirm === enableAction ? `Confirm Australia on ${platformLabel}` : `Allow Australia on ${platformLabel}`}
          </Button>}
        {ready && ios && <Button disabled={change.isPending} variant="outline" onClick={() => change.mutate("stop-ios")}>
          Stop iPhone ads
        </Button>}
      </div>
      <p className="text-sm">Updated foreground clients check every 30 seconds. This cannot enable a missing SDK or change store build settings.</p>
    </section>
  );
}
