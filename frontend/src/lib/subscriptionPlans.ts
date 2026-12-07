/** Approved USD catalog. New SKUs are deliberately separate from legacy paid terms. */
export type ClubPlan = "small" | "growing" | "starter" | "standard";
export type PaidTier = "pro" | "pro_football";
export const CLUB_PLAN_ORDER: readonly ClubPlan[] = ["small", "growing", "starter", "standard"];
export const CLUB_PLAN_NAMES: Record<ClubPlan, string> = {
  small: "Bronze", growing: "Silver", starter: "Gold", standard: "Platinum",
};
export const PRODUCT_NAMES: Record<PaidTier, string> = { pro: "Ignite Pro", pro_football: "Ignite Football Pro" };
export const FREE_PLAN_NAME = "Ignite Free";
export const TEAM_PLAN_NAME = "Team";
/** Retired club plans keep their IDs; only the customer-facing names changed. */
const LEGACY_PLAN_NAMES: Record<string, string> = { starter: "Starter (legacy)", standard: "Standard (legacy)", unlimited: "Unlimited (legacy)" };
/** Plan tier label (e.g. "Gold" or "Starter (legacy)") from a stored plan value. */
export function subscriptionPlanLabel(plan?: string | null, pricingVersion?: string | null): string {
  if (!plan) return "";
  const v2 = plan.startsWith("usd_v2_") ? plan.slice(7) : pricingVersion === "usd_v2" ? plan : null;
  if (v2 && v2 in CLUB_PLAN_NAMES) return CLUB_PLAN_NAMES[v2 as ClubPlan];
  if (plan in LEGACY_PLAN_NAMES) return LEGACY_PLAN_NAMES[plan];
  if (plan === "small" || plan === "growing") return CLUB_PLAN_NAMES[plan];
  if (plan === "team_pro" || plan.startsWith("team_")) return TEAM_PLAN_NAME;
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}
/** Full name such as "Ignite Football Pro – Gold". */
export function fullPlanName(tier: PaidTier, plan?: string | null, pricingVersion?: string | null): string {
  const label = subscriptionPlanLabel(plan, pricingVersion);
  return label ? `${PRODUCT_NAMES[tier]} – ${label}` : PRODUCT_NAMES[tier];
}
export const CLUB_PRICING = {
  pro: {
    small: { monthly: 45, annual: 499, teamLimit: 3 },
    growing: { monthly: 65, annual: 699, teamLimit: 5 },
    starter: { monthly: 110, annual: 1199, teamLimit: 10 },
    standard: { monthly: 210, annual: 2299, teamLimit: 20 },
  },
  proFootball: {
    small: { monthly: 60, annual: 649, teamLimit: 3 },
    growing: { monthly: 85, annual: 899, teamLimit: 5 },
    starter: { monthly: 140, annual: 1499, teamLimit: 10 },
    standard: { monthly: 260, annual: 2799, teamLimit: 20 },
  },
} as const;
export const TEAM_PRICING = {
  pro: { monthly: 15, annual: 159 },
  proFootball: { monthly: 20, annual: 219 },
} as const;
export const FREE_MEDIA_BYTES = 250 * 1024 ** 2;
export const CLUB_MEDIA_BYTES = 3 * 1024 ** 3;
export const TEAM_MEDIA_BYTES = 1024 ** 3;
export function recommendedClubPlan(count: number): ClubPlan {
  return CLUB_PLAN_ORDER.find(plan => count <= CLUB_PRICING.pro[plan].teamLimit) ?? "standard";
}
export function clubQuote(tier: PaidTier, plan: ClubPlan, extraTeams: number, annual: boolean) {
  if (!Number.isSafeInteger(extraTeams) || extraTeams < 0 || extraTeams > 99_980 || (extraTeams > 0 && plan !== "standard")) {
    throw new Error("Additional teams require the Platinum plan.");
  }
  const pricing = tier === "pro" ? CLUB_PRICING.pro : CLUB_PRICING.proFootball;
  const extraPrice = tier === "pro" ? (annual ? 120 : 10) : (annual ? 180 : 15);
  return { currency: "USD" as const, amount: pricing[plan][annual ? "annual" : "monthly"] + extraTeams * extraPrice,
    teamLimit: pricing[plan].teamLimit + extraTeams, storageBytes: CLUB_MEDIA_BYTES };
}
export function clubProductId(tier: PaidTier, plan: ClubPlan, annual: boolean, extraTeams = 0): string {
  const quote = clubQuote(tier, plan, extraTeams, annual);
  const extra = extraTeams > 0 ? `_${quote.teamLimit}` : "";
  return `ignite_v2_${tier === "pro" ? "pro" : "football"}_${CLUB_PLAN_NAMES[plan].toLowerCase()}${extra}_${annual ? "annual" : "monthly"}`;
}
export function teamProductId(tier: PaidTier, annual: boolean): string {
  return `ignite_v2_${tier === "pro" ? "pro" : "football"}_team_${annual ? "annual" : "monthly"}`;
}
/** Free permits one team; paid, trial and legacy entitlements retain their own limits. */
export const FREE_TEAM_LIMIT = 1;
export function effectiveTeamLimit(sub: { team_limit?: number | null; is_pro?: boolean; is_pro_football?: boolean;
  admin_pro_override?: boolean; admin_pro_football_override?: boolean; expires_at?: string | null;
  is_trial?: boolean; trial_ends_at?: string | null; plan?: string | null; pricing_version?: string | null } | null | undefined, now = Date.now()): number {
  if (!sub) return FREE_TEAM_LIMIT;
  const override = sub.admin_pro_override || sub.admin_pro_football_override;
  const paid = (sub.is_pro || sub.is_pro_football) && (!sub.expires_at || Date.parse(sub.expires_at) > now);
  const trial = sub.is_trial && !!sub.trial_ends_at && Date.parse(sub.trial_ends_at) > now;
  if (!(override || paid || trial) || (!override && /^(?:usd_v2_)?team(?:_|$)/.test(sub.plan ?? ""))) return FREE_TEAM_LIMIT;
  const plan = sub.pricing_version === "usd_v2" && sub.plan && !sub.plan.startsWith("usd_v2_")
    ? `usd_v2_${sub.plan}` : sub.plan;
  if (plan === "usd_v2_small") return 3;
  if (plan === "usd_v2_growing") return 5;
  if (plan === "usd_v2_starter") return 10;
  if (plan === "usd_v2_standard") {
    if (trial && !paid && !override) return 20;
    return sub.team_limit != null && Number.isSafeInteger(sub.team_limit) && sub.team_limit > 20 ? sub.team_limit : 20;
  }
  if ((override || paid) && sub.plan === "unlimited" && sub.team_limit == null) return 100_000;
  const limit = sub.team_limit;
  if (limit == null || !Number.isSafeInteger(limit) || limit < 1) return 20;
  return trial && !paid && !override ? Math.min(20, limit) : limit;
}
/** A quote is not permission to charge for an unconfigured provider product. */
export function assertPurchaseCatalogReady(productId: string, readyProducts: readonly string[]): void {
  if (productId.startsWith("ignite_v2_") && !readyProducts.includes(productId)) {
    throw new Error("The new plans are not available for purchase yet. Your existing subscription is unchanged.");
  }
}

export type MediaSubscription = Parameters<typeof effectiveTeamLimit>[0] & { storage_purchased_gb?: number | null; pricing_version?: string | null };
export function hasActiveMediaSubscription(sub: MediaSubscription, now = Date.now()): boolean {
  if (!sub) return false;
  return !!(sub.admin_pro_override || sub.admin_pro_football_override ||
    ((sub.is_pro || sub.is_pro_football) && (!sub.expires_at || Date.parse(sub.expires_at) > now)) ||
    (sub.is_trial && sub.trial_ends_at && Date.parse(sub.trial_ends_at) > now));
}
export function mediaAllowance(sub: MediaSubscription, teamSub?: MediaSubscription, now = Date.now()) {
  const premiumClub = hasActiveMediaSubscription(sub, now);
  const premiumTeam = !premiumClub && hasActiveMediaSubscription(teamSub, now);
  const legacyClub = sub?.plan === "unlimited" || (sub?.pricing_version !== "usd_v2" && (sub?.plan === "starter" || sub?.plan === "standard"));
  const baseBytes = premiumClub ? (legacyClub ? 5 * 1024 ** 3 : CLUB_MEDIA_BYTES) : premiumTeam ? TEAM_MEDIA_BYTES : FREE_MEDIA_BYTES;
  const purchased = sub?.storage_purchased_gb ?? 0;
  if (!Number.isSafeInteger(purchased) || purchased < 0) throw new Error("Could not check storage allowance.");
  return { baseBytes, limitBytes: baseBytes + (premiumTeam ? 0 : purchased * 1024 ** 3), teamScoped: premiumTeam, premium: premiumClub || premiumTeam };
}
