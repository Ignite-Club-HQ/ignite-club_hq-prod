import { marketplaceTarget } from "./marketplaceTarget";
import type { IDL } from "@icp-sdk/core/candid";
import type { Principal } from "@icp-sdk/core/principal";
import { createLiveActor } from "../icpAgent";
import type { FeatureBackendContext } from "../featureRouter";
import { TIER_ORDER, type SponsorTier } from "@/lib/sponsorTiers";

export type Offer = {
  title: string;
  region: string;
  sport: string;
  benefits: string;
  gross: bigint;
  days: bigint;
};
export type Listing = {
  id: bigint;
  revision: bigint;
  state: string;
  club: string;
  offer: Offer;
  fee: bigint;
};
export type Placement = {
  id: bigint;
  revision: bigint;
  club: string;
  name: string;
  tier: SponsorTier;
  ends: bigint;
};
export type PackageAction =
  { create: Offer } | { edit: Offer } | { withdraw: null };
export type FeePolicy = { bps:bigint; minimum:bigint; maximum:[] | [bigint]; payments:boolean; version:bigint };
export function serviceFee(amount:bigint, policy:FeePolicy) {
  const rounded = (amount * policy.bps + 5000n) / 10000n;
  const fee = rounded < policy.minimum ? policy.minimum : rounded;
  const cap = policy.maximum[0];
  return cap !== undefined && fee > cap ? cap : fee;
}
interface Service {
  sponsorship_fees(): Promise<FeePolicy>;
  fee_history(): Promise<{policy:FeePolicy; by:Principal; at:bigint}[]>;
  update_fees(input:FeePolicy): Promise<FeePolicy>;
  marketplace_status(): Promise<{production: boolean; open: boolean}>;
  can_enter(): Promise<boolean>;
  deployment_status(): Promise<{
    identityService: Principal;
    clubs: Principal[];
  }>;
  package_catalog(club: string): Promise<Listing[]>;
  club_package_net(
    club: string,
    id: bigint,
    revision: bigint,
    action: PackageAction,
    expected: [] | [bigint],
  ): Promise<Listing>;
  club_placements(club: string): Promise<Placement[]>;
  active_placements(club: string): Promise<Placement[]>;
}
export const marketplaceIdl: IDL.InterfaceFactory = ({ IDL: I }) => {
  const t = I.Text,
    n = I.Nat;
  const offer = I.Record({
    title: t,
    region: t,
    sport: t,
    benefits: t,
    gross: n,
    days: n,
  });
  const listing = I.Record({ id: n, revision: n, state: t, club: t, offer, fee:n });
  const ad = I.Record({
    id: n,
    revision: n,
    club: t,
    name: t,
    tier: t,
    ends: I.Int,
  });
  const policy = I.Record({bps:I.Nat, minimum:I.Nat, maximum:I.Opt(I.Nat), payments:I.Bool, version:I.Nat});
  return I.Service({
    sponsorship_fees:I.Func([], [policy], []),
    fee_history:I.Func([], [I.Vec(I.Record({policy,by:I.Principal,at:I.Int}))], []),
    update_fees:I.Func([policy],[policy],[]),
    marketplace_status: I.Func([], [I.Record({production:I.Bool,open:I.Bool})], []),
    can_enter: I.Func([], [I.Bool], []),
    deployment_status: I.Func(
      [],
      [I.Record({ identityService: I.Principal, clubs: I.Vec(I.Principal) })],
      ["query"],
    ),
    package_catalog: I.Func([t], [I.Vec(listing)], []),
    club_package_net: I.Func(
      [t, n, n, I.Variant({ create: offer, edit: offer, withdraw: I.Null }), I.Opt(I.Nat)],
      [listing],
      [],
    ),
    club_placements: I.Func([t], [I.Vec(ad)], ["query"]),
    active_placements: I.Func([t], [I.Vec(ad)], []),
  });
}
export const businessId = marketplaceTarget(
  import.meta.env.IGNITE_LIVE_OPENCLOUD_ENV,
  import.meta.env.IGNITE_LIVE_BUSINESS_DOMAIN_CANISTER_ID,
);
export async function market(ctx: FeatureBackendContext) {
  const ids = ctx.target.canisterIds;
  if (
    !businessId ||
    ctx.identity.getPrincipal().isAnonymous() ||
    !ids.identity_access ||
    !ids.club_domain
  )
    throw Error("Marketplace unavailable");
  if (
    (businessId === "cxazs-kaaaa-aaac5-aaerq-cai" &&
      ids.identity_access !== "h5lly-yyaaa-aaac5-aadqq-cai") ||
    (businessId === "cqb7g-hyaaa-aaac5-aaera-cai") !==
    (ids.identity_access === "fyeax-jqaaa-aaac5-aaeaq-cai")
  )
    throw Error("Marketplace environment mismatch");
  const { actor } = await createLiveActor<Service>(
    { ...ctx.target, canisterIds: { ...ids, business_domain: businessId } },
    ctx.identity,
    "business_domain",
    "Marketplace",
    marketplaceIdl,
  );
  const status = await actor.deployment_status();
  if (
    status.identityService.toText() !== ids.identity_access ||
    !status.clubs.some((p) => p.toText() === ids.club_domain)
  )
    throw Error("Marketplace target mismatch");
  return actor;
}
export function active(rows: Placement[], club: string, now = Date.now()) {
  const seen = new Set<bigint>();
  return rows.filter((r) => {
    if (
      r.club !== club ||
      seen.has(r.id) ||
      !TIER_ORDER.includes(r.tier) ||
      r.ends <= BigInt(now) * 1000000n ||
      !r.name.trim()
    )
      return false;
    seen.add(r.id);
    return true;
  });
}
export function canDisplay(
  grants: readonly {
    club: readonly string[] | readonly (string | undefined)[];
    role: string;
  }[],
  club: string,
) {
  return grants.some(
    (g) => g.club[0] === club && ["parent", "club_admin"].includes(g.role),
  );
}
