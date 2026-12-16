import type { Principal } from "@icp-sdk/core/principal";
import { connectLiveClubDomain } from "../domains";
import type { FeatureBackendContext } from "../featureRouter";
import { unwrapCandid } from "./candid";
import { parseCountryStatus, type CountryAvailabilityConfig, type CountryStatus } from "@/lib/countryAvailability";

/**
 * Country availability for new club registration (club_domain). The canister
 * decides; these are thin calls with no client-side rule of their own.
 */
export async function getLiveCountryAvailability(ctx: FeatureBackendContext): Promise<CountryAvailabilityConfig> {
  const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
  const raw = await actor.list_country_availability();
  return {
    overrides: Object.fromEntries(raw.overrides.map(([code, status]) => [code, parseCountryStatus(status)])),
    defaultStatus: parseCountryStatus(raw.default_status),
    defaultAvailable: [...raw.default_available],
  };
}

export async function checkLiveClubRegistration(ctx: FeatureBackendContext, country: string): Promise<string> {
  const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
  return actor.check_club_registration(country);
}

export async function setLiveCountryAvailability(ctx: FeatureBackendContext, country: string, status: CountryStatus) {
  const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.set_country_availability(country, status), "Set country availability");
}

export async function listLiveCountryAvailabilityAudit(ctx: FeatureBackendContext) {
  const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.list_country_availability_audit(), "List country availability changes");
}

export async function listLiveClubRegistrationApprovals(ctx: FeatureBackendContext) {
  const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.list_club_registration_approvals(), "List registration approvals");
}

export async function approveLiveClubRegistration(ctx: FeatureBackendContext, account: Principal, country: string, note: string) {
  const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.approve_club_registration(account, country, note), "Approve club registration");
}

export async function revokeLiveClubRegistrationApproval(ctx: FeatureBackendContext, account: Principal, country: string) {
  const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.revoke_club_registration_approval(account, country), "Remove registration approval");
}
