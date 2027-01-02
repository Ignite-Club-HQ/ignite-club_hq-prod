import { placementRows } from "@/live/features/placementCutover";
import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { withFeatureBackend } from "@/live/featureRouter";
import { myLiveRoleGrants, isLiveClubPro } from "@/live/features/club";
import {
  market, serviceFee, type FeePolicy,
  businessId,
  active,
  canDisplay,
  type Listing,
  type Placement,
  type PackageAction,
} from "@/live/features/marketplace";
import {
  TIER_ORDER,
  TIER_CONFIG,
  selectWeightedSponsor,
} from "@/lib/sponsorTiers";
import { Button } from "@/components/ui/button";

const money = (n: bigint) =>
  new Intl.NumberFormat("en-AU", { currency: "AUD", style: "currency" }).format(
    Number(n) / 100,
  );
const field = "block w-full rounded-md bg-background border p-2";
const unavailable = (): never => {
  throw Error("ICP marketplace required");
};
export function MarketplaceSponsors({
  club,
  manage = false,
}: {
  club: string;
  manage?: boolean;
}) {
  if (!businessId || resolveAuthBackend() !== "icp" || !club) return null;
  return <Placements key={club} club={club} manage={manage} />;
}
function Placements({ club, manage }: { club: string; manage: boolean }) {
  const { user } = useAuth();
  const [editing, setEditing] = useState<Listing>();
  const [step, tick] = useState(0);
  const q = useQuery({
    queryKey: ["paid-placements", businessId, club, user?.id, manage],
    enabled: !!user?.id,
    retry: false,
    refetchInterval: 60000,
    refetchOnWindowFocus: "always",
    queryFn: () =>
      withFeatureBackend<{
        ads: Placement[];
        catalog: Listing[];
        eligible: boolean;
        policy?: FeePolicy;
        denied?: boolean;
      }>(
        "membership",
        {
          supabase: unavailable,
          icp: async (ctx) => {
            const grants = await myLiveRoleGrants(ctx);
            const eligible = await isLiveClubPro(ctx, club);
            if (!manage && (!eligible || !canDisplay(grants, club)))
              return { ads: [], catalog: [], eligible: false };
            const service = await market(ctx);
            if (businessId === "cqb7g-hyaaa-aaac5-aaera-cai") {
              const status = await service.marketplace_status();
              if (!status.production || !status.open)
                return { ads: [], catalog: [], eligible: false, denied: true };
            }
            if (!(await service.can_enter()))
              return { ads: [], catalog: [], eligible: false, denied: true };
            const ads = await placementRows(service, club, eligible, businessId);
            const catalog = manage ? await service.package_catalog(club) : [];
            return { ads, catalog, eligible, policy:manage ? await service.sponsorship_fees() : undefined };
          },
        },
        { clubId: club },
      ),
  });
  useEffect(() => {
    const timer = setInterval(() => tick((x) => x + 1), 10000);
    return () => clearInterval(timer);
  }, []);
  const mutation = useMutation({
    mutationFn: ({ item, action }: { item?: Listing; action: PackageAction }) =>
      withFeatureBackend<Listing>(
        "membership",
        {
          supabase: unavailable,
          icp: async (ctx) =>
            (await market(ctx)).club_package_net(
              club,
              item?.id ?? 0n,
              item?.revision ?? 0n,
              action, q.data?.policy ? [q.data.policy.version] : [],
            ),
        },
        { clubId: club },
      ),
    onSuccess: () => {
      setEditing(undefined);
      void q.refetch();
    },
  });
  const rows =
    q.data && !q.isError && Date.now() - q.dataUpdatedAt < 90000
      ? active(q.data.ads, club)
      : [];
  const [picked, pick] = useState<Placement | null>(null);
  useEffect(() => {
    pick(selectWeightedSponsor(active(q.data?.ads ?? [], club)));
  }, [step, q.data, club]);
  if (q.data?.denied || (!q.data && !q.isError)) return null;
  if (!manage) {
    const ad = rows.find((r) => r.id === picked?.id) ?? rows[0];
    if (!ad || !user?.id) return null;
    return (
      <aside
        className="rounded-xl border p-4 space-y-1"
        aria-label="Club sponsor"
      >
        <span
          className={"text-xs font-semibold " + TIER_CONFIG[ad.tier].textColor}
        >
          {TIER_CONFIG[ad.tier].label} sponsor
        </span>
        <p className="font-semibold break-words">{ad.name}</p>
      </aside>
    );
  }
  return (
    <details className="rounded-xl border p-4 text-sm">
      <summary className="cursor-pointer font-semibold">
        Marketplace sponsorships
      </summary>
      {q.isError ? (
        <p role="alert">
          Marketplace unavailable. Check access and the club connection.
        </p>
      ) : !q.data ? (
        <p>Checking marketplace…</p>
      ) : (
        <>
          {!q.data.eligible && (
            <p>Home sponsor placements require an eligible Pro subscription.</p>
          )}
          <h4 className="mt-4 font-semibold">Paid sponsors</h4>
          {!rows.length && <p>No active marketplace sponsors.</p>}
          {rows.map((r) => (
            <p key={String(r.id)}>
              {r.name} · {TIER_CONFIG[r.tier].label} · ends{" "}
              {new Date(Number(r.ends / 1000000n)).toLocaleDateString()}
            </p>
          ))}
          <h4 className="mt-4 font-semibold">Club packages</h4>
          {q.data.catalog
            .filter((l) => l.club === club && !l.offer.title.startsWith("Club · "))
            .map((l) => (
              <div key={String(l.id)} className="border-b py-2">
                {l.offer.title} · Club {money(l.offer.gross - l.fee)} · Sponsor {money(l.offer.gross)} ·{" "}
                {String(l.offer.days)} days · {l.state}
                {["Review", "Available"].includes(l.state) && (
                  <div className="flex gap-4">
                    <button
                      type="button"
                      disabled={mutation.isPending}
                      onClick={() => setEditing(l)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={mutation.isPending}
                      onClick={() => {
                        if (window.confirm("Withdraw this package?"))
                          mutation.mutate({
                            item: l,
                            action: { withdraw: null },
                          });
                      }}
                    >
                      Withdraw
                    </button>
                  </div>
                )}
              </div>
            ))}
          {q.data.eligible && (
            <form
              key={String(editing?.id ?? "new")}
              className="grid gap-2 mt-3"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const value = (key: string) =>
                  String(data.get(key) ?? "").trim();
                const [whole, cents = ""] = value("price").split(".");
                const offer = {
                  title: value("tier"),
                  sport: value("sport"),
                  region: value("region"),
                  benefits: value("benefits"),
                  days: BigInt(value("days")),
                  gross: BigInt(whole) * 100n + BigInt(cents.padEnd(2, "0")),
                };
                mutation.mutate({
                  item: editing,
                  action: editing ? { edit: offer } : { create: offer },
                });
              }}
            >
              <label>
                Tier
                <select
                  className={field}
                  name="tier"
                  defaultValue={editing?.offer.title}
                >
                  {TIER_ORDER.map((k) => (
                    <option key={k}>{TIER_CONFIG[k].label}</option>
                  ))}
                </select>
              </label>
              {(["sport", "region", "benefits"] as const).map((k) => (
                <label key={k} className="capitalize">
                  {k}
                  <input
                    name={k}
                    className={field}
                    required
                    maxLength={k === "benefits" ? 1200 : 80}
                    defaultValue={editing?.offer[k]}
                  />
                </label>
              ))}
              <ClubPrice policy={q.data?.policy} editing={editing} />
              <label>
                Days
                <input
                  name="days"
                  className={field}
                  type="number"
                  min="1"
                  max="730"
                  required
                  defaultValue={Number(editing?.offer.days ?? 365)}
                />
              </label>
              <p>
                After review and payment, the approved business name rotates on
                the club home page for eligible adult viewers. Existing direct
                sponsors are unchanged.
              </p>
              <Button disabled={mutation.isPending}>Submit for review</Button>
              {editing && (
                <button type="button" onClick={() => setEditing(undefined)}>
                  Cancel edit
                </button>
              )}
            </form>
          )}
          {mutation.isError && (
            <p role="alert">
              Package change failed. Check for a duplicate tier, access or a
              stale version.
            </p>
          )}
          {mutation.isSuccess && <p role="status">Package updated.</p>}
        </>
      )}
    </details>
  );
}

function ClubPrice({ editing, policy }: { editing?: Listing; policy?:FeePolicy }) {
  const [price, setPrice] = useState(editing
    ? (Number(editing.offer.gross - editing.fee) / 100).toFixed(2)
    : "");
  const [whole, fraction = ""] = price.split(".");
  const cents = /^[0-9]{1,6}([.][0-9]{1,2})?$/.test(price)
    ? BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0")) : 0n;
  const fee = policy ? serviceFee(cents, policy) : 0n;
  const valid = !!policy && cents >= 100n && cents + fee <= 99999999n;
  return <>
    <label>Club amount (AUD)
      <input className={field} required name="price" inputMode="decimal"
        pattern="[0-9]{1,6}([.][0-9]{1,2})?" value={price}
        onChange={e => setPrice(e.target.value)}
        ref={input => { input?.setCustomValidity(valid ? "" : "Enter at least A$1 and keep the total below A$1 million"); }} />
    </label>
    <p aria-live="polite">{valid
      ? "Sponsor pays " + money(cents + fee) + " · Club receives " + money(cents) +
        " · Ignite fee " + money(fee) + ". Ignite covers Stripe processing."
      : "Enter at least A$1 and keep the total below A$1 million to see the sponsor total."}</p>
  </>;
}
