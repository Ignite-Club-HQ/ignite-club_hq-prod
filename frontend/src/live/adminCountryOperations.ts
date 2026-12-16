import { withFeatureBackend, type FeatureBackendContext } from "./featureRouter";
import type { CountryAvailabilityConfig, CountryStatus } from "@/lib/countryAvailability";

/**
 * App-admin management of country availability. Every backend group keeps its
 * own copy (each registers clubs), so changes go to every group and reads
 * report when the groups disagree. The canister checks app-admin itself.
 */
const unavailable = async (): Promise<never> => { throw new Error("Secure sign-in required"); };
const features = () => import("./features/countryAvailability");

async function contexts(): Promise<FeatureBackendContext[]> {
  // Never treat a partial multi-group reply as the full inventory.
  return withFeatureBackend<FeatureBackendContext[]>("membership", {
    supabase: unavailable, icp: async ctx => [ctx],
  }, { everyGroup: true, requireComplete: true, merge: parts => [...new Map((parts as FeatureBackendContext[][]).flat().map(ctx => [ctx.target.canisterIds.club_domain, ctx])).values()] });
}

async function toEveryGroup(label: string, write: (ctx: FeatureBackendContext) => Promise<unknown>): Promise<void> {
  const all = await contexts();
  let completed = 0;
  try { for (const ctx of all) { await write(ctx); completed++; } }
  catch (error) {
    if (all.length === 1 || completed === 0) throw error;
    throw new Error(`${label} reached ${completed} of ${all.length} backend groups. Refresh and apply it again.`);
  }
}

const stable = (config: CountryAvailabilityConfig) => JSON.stringify([Object.entries(config.overrides).sort(), config.defaultStatus, [...config.defaultAvailable].sort()]);

export async function readAdminCountryAvailability(): Promise<{ config: CountryAvailabilityConfig; mixed: boolean }> {
  const { getLiveCountryAvailability } = await features();
  const configs = await Promise.all((await contexts()).map(ctx => getLiveCountryAvailability(ctx)));
  if (!configs.length) throw new Error("No backend group answered");
  return { config: configs[0], mixed: configs.some(config => stable(config) !== stable(configs[0])) };
}

export async function saveAdminCountryStatus(country: string, status: CountryStatus): Promise<void> {
  const { setLiveCountryAvailability } = await features();
  await toEveryGroup("The change", ctx => setLiveCountryAvailability(ctx, country, status));
}

export type CountryAuditEntry = { action: string; country: string; before: string; after: string; subject: string; actor: string; atMs: number };

export async function readAdminCountryAudit(): Promise<CountryAuditEntry[]> {
  const { listLiveCountryAvailabilityAudit } = await features();
  const parts = await Promise.all((await contexts()).map(ctx => listLiveCountryAvailabilityAudit(ctx)));
  const seen = new Map<string, CountryAuditEntry>();
  for (const row of parts.flat()) {
    const entry: CountryAuditEntry = { action: row.action, country: row.country, before: row.before, after: row.after, subject: row.subject, actor: row.actor.toText(), atMs: Number(row.at_ms) };
    // One admin action is written to each group seconds apart: show it once.
    const key = [entry.action, entry.country, entry.before, entry.after, entry.subject, entry.actor, Math.round(entry.atMs / 120_000)].join("|");
    if (!seen.has(key)) seen.set(key, entry);
  }
  return [...seen.values()].sort((a, b) => b.atMs - a.atMs);
}

export type RegistrationApproval = { account: string; country: string; note: string; approvedBy: string; atMs: number };

export async function readAdminRegistrationApprovals(): Promise<RegistrationApproval[]> {
  const { listLiveClubRegistrationApprovals } = await features();
  const parts = await Promise.all((await contexts()).map(ctx => listLiveClubRegistrationApprovals(ctx)));
  const seen = new Map<string, RegistrationApproval>();
  for (const row of parts.flat()) {
    const approval = { account: row.account.toText(), country: row.country, note: row.note, approvedBy: row.approved_by.toText(), atMs: Number(row.at_ms) };
    if (!seen.has(`${approval.account}|${approval.country}`)) seen.set(`${approval.account}|${approval.country}`, approval);
  }
  return [...seen.values()].sort((a, b) => b.atMs - a.atMs);
}

async function parseAccount(account: string) {
  const { Principal } = await import("@icp-sdk/core/principal");
  try {
    const principal = Principal.fromText(account.trim());
    if (principal.isAnonymous()) throw new Error("anonymous");
    return principal;
  } catch {
    throw new Error("That account ID isn't valid. Ask the person to copy it from the registration screen.");
  }
}

export async function approveAdminClubRegistration(account: string, country: string, note: string): Promise<void> {
  const [principal, { approveLiveClubRegistration }] = await Promise.all([parseAccount(account), features()]);
  await toEveryGroup("The approval", ctx => approveLiveClubRegistration(ctx, principal, country, note.trim().slice(0, 200)));
}

export async function revokeAdminClubRegistration(account: string, country: string): Promise<void> {
  const [principal, { revokeLiveClubRegistrationApproval }] = await Promise.all([parseAccount(account), features()]);
  await toEveryGroup("The removal", ctx => revokeLiveClubRegistrationApproval(ctx, principal, country));
}
