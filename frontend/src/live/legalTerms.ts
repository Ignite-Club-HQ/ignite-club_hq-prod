import type { Identity } from "@icp-sdk/core/agent";
import { connectLiveIdentityAccessClientWithIdentity, isLiveIdentityAccessConfigured } from "./identityAccess";
import { getActiveIcpTarget, type IcpTargetConfig } from "./targetRegistry";
import { readLiveAppConfig } from "./appConfig";
import { icpTermsVersionFromRelease } from "@/lib/legalLinks";

/**
 * Typed wrapper around identity_access's caller-scoped terms-acceptance
 * surface (`set_terms_acceptance` / `my_terms_acceptance` /
 * `get_terms_acceptance`) — the ICP counterpart of the Supabase
 * `profiles.terms_accepted_at` / `privacy_accepted_at` columns consumed by
 * `useLegalReacceptance`. Mirrors identityProfile.ts: this module pulls in
 * the ICP agent SDK, so import it dynamically, never statically.
 */

export interface IcpTermsAcceptance {
  accountId: string;
  termsVersion: number;
  acceptedAtMs: number;
}

export async function fetchInitialInviteTermsVersion(identity: Identity, target: IcpTargetConfig): Promise<number | null> {
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    const [version] = await client.myInitialInviteTermsVersion();
    if (version === undefined) return null;
    const release = await readLiveAppConfig("legal_document_release", target);
    if (icpTermsVersionFromRelease(release) !== version) {
      throw new Error("The current legal documents could not be verified. Please try again.");
    }
    return version;
  } finally {
    client.dispose();
  }
}

/** Public release metadata can be read before an Ignite account exists. */
export async function readIcpProfileLegalRelease(target: IcpTargetConfig) {
  const release = await readLiveAppConfig("legal_document_release", target);
  const version = icpTermsVersionFromRelease(release);
  if (!release || !version) throw new Error("No valid published legal document release is configured.");
  return { release, version };
}

/** The release offered during profile setup and the caller's existing receipt. */
export async function readIcpProfileTerms(identity: Identity, target: IcpTargetConfig) {
  const [published, receipt] = await Promise.all([
    readIcpProfileLegalRelease(target),
    fetchMyIcpTermsAcceptance(identity, target),
  ]);
  return { ...published, alreadyAccepted: (receipt?.termsVersion ?? 0) >= published.version };
}

export async function recordIcpProfileTerms(identity: Identity, version: number, target: IcpTargetConfig) {
  const hasReceipt = async () => ((await fetchMyIcpTermsAcceptance(identity, target))?.termsVersion ?? 0) >= version;
  if (await hasReceipt()) return;
  try {
    await setIcpTermsAcceptance(identity, version, target);
  } catch (error) {
    if (!await hasReceipt()) throw error;
    return;
  }
  if (!await hasReceipt()) throw new Error("Legal acceptance could not be verified.");
}

function mapTermsAcceptance(raw: { account_id: string; terms_version: number; accepted_at_ms: bigint }): IcpTermsAcceptance {
  return {
    accountId: raw.account_id,
    termsVersion: raw.terms_version,
    acceptedAtMs: Number(raw.accepted_at_ms),
  };
}

/**
 * The caller's own terms acceptance, or `null` when they have never accepted
 * (first sign-in, or before the terms-acceptance feature existed for them).
 * Canister/network failures throw so callers don't silently treat an error as
 * "not accepted yet".
 */
export async function fetchMyIcpTermsAcceptance(
  identity: Identity,
  target: IcpTargetConfig = getActiveIcpTarget(),
): Promise<IcpTermsAcceptance | null> {
  if (!isLiveIdentityAccessConfigured(target)) {
    throw new Error(`Identity access canister is not configured for ICP target ${target.alias}.`);
  }
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    const result = await client.myTermsAcceptance();
    return result.length === 0 ? null : mapTermsAcceptance(result[0]);
  } finally {
    client.dispose();
  }
}

/**
 * Records the caller's acceptance of a given terms version. The canister
 * enforces this is caller-scoped and monotonic (rejects a version lower than
 * a previously recorded one), so a stale client retrying an old version
 * fails rather than silently regressing the recorded acceptance.
 */
export async function setIcpTermsAcceptance(
  identity: Identity,
  termsVersion: number,
  target: IcpTargetConfig = getActiveIcpTarget(),
): Promise<IcpTermsAcceptance> {
  if (!isLiveIdentityAccessConfigured(target)) {
    throw new Error(`Identity access canister is not configured for ICP target ${target.alias}.`);
  }
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    const result = await client.setTermsAcceptance(termsVersion);
    return mapTermsAcceptance(result);
  } finally {
    client.dispose();
  }
}

/**
 * Owner/governor-gated lookup of another account's terms acceptance (admin
 * surfaces only — the canister rejects callers who are neither the account
 * owner nor the governor).
 */
export async function fetchIcpTermsAcceptanceFor(
  identity: Identity,
  accountId: string,
  target: IcpTargetConfig = getActiveIcpTarget(),
): Promise<IcpTermsAcceptance | null> {
  if (!isLiveIdentityAccessConfigured(target)) {
    throw new Error(`Identity access canister is not configured for ICP target ${target.alias}.`);
  }
  const { client } = await connectLiveIdentityAccessClientWithIdentity(target, identity);
  try {
    const result = await client.getTermsAcceptance(accountId);
    return result.length === 0 ? null : mapTermsAcceptance(result[0]);
  } finally {
    client.dispose();
  }
}
