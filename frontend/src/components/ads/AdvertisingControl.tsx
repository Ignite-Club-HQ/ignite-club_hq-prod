import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useIsAppAdmin } from "@/hooks/useIsAppAdmin";
import { Button } from "@/components/ui/button";
import { withFeatureBackend } from "@/live/featureRouter";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { ADVERTISING_KEY, ANDROID_AU_ADVERTISING, isAndroidAuAdvertising } from "./useAdvertisingSwitch";

async function control(value?: boolean) {
  return withFeatureBackend("admin", {
    supabase: async () => { throw new Error("Internet Identity required"); },
    icp: async ctx => {
      const { setLiveAppSetting, getLiveAppSetting } = await import("@/live/features/appSettings");
      if (value === undefined) return isAndroidAuAdvertising(await getLiveAppSetting(ctx, ADVERTISING_KEY));
      await setLiveAppSetting(ctx, ADVERTISING_KEY, value ? ANDROID_AU_ADVERTISING : false);
      return value;
    },
  }, { shared: "app", attempts: 1 });
}

export function AdvertisingControl() {
  const { isAppAdmin } = useIsAppAdmin();
  const permitted = isAppAdmin && resolveAuthBackend() === "icp";
  const [confirm, setConfirm] = useState(false);
  const state = useQuery({
    queryKey: ["admin-commercial-ads"],
    enabled: permitted,
    queryFn: () => control(),
    retry: false,
    refetchInterval: 30_000,
  });
  const change = useMutation({
    mutationFn: (enabled: boolean) => control(enabled),
    retry: false,
    onSettled: () => {
      setConfirm(false);
      void state.refetch();
    },
  });
  if (!isAppAdmin) return null;
  if (!permitted) return <p>Sign in as an Internet Identity app admin to manage commercial advertising.</p>;
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-semibold">Emergency advertising control</h2>
      <p>Allows commercial ads in Australian-registered Free clubs on eligible Android builds. Club sponsors are separate.</p>
      <p role="status">{state.isError || change.isError ? "State unconfirmed. Check again before relying on the change."
        : state.isFetching ? "Checking advertising…" : state.data ? "Commercial ads permitted for Australian clubs on Android" : "Commercial ads stopped"}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" disabled={change.isPending} onClick={() => change.mutate(false)}>Stop all commercial ads</Button>
        <Button variant="outline" disabled={change.isPending} onClick={() => { change.reset(); void state.refetch(); }}>Check again</Button>
        {state.isSuccess && !state.data && !change.isError && !state.isFetching &&
          <Button disabled={change.isPending} variant="outline" onClick={() => confirm ? change.mutate(true) : setConfirm(true)}>
            {confirm ? "Confirm Australia on Android" : "Allow Australia on Android"}
          </Button>}
      </div>
      <p className="text-sm">Updated foreground clients check every 30 seconds. This cannot enable a missing SDK or change store build settings.</p>
    </section>
  );
}
