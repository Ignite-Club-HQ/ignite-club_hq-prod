import { getActiveSupabaseTarget } from "./targetRegistry";

/**
 * "Tell me when Ignite reaches my country". A person who cannot register a
 * club yet has no club data anywhere, so this one write goes anonymously
 * (public key only, never a member session) to the interest list. It returns
 * nothing about the list and is the only such write strictIcpTransport admits.
 */
export const COUNTRY_INTEREST_RPC = "register_country_interest";
export const COUNTRY_INTEREST_KEYS = ["_email", "_name", "_country", "_account_ref"] as const;

export type CountryInterest = { email: string; name?: string | null; country: string; accountRef?: string | null };

export async function registerCountryInterest(interest: CountryInterest): Promise<void> {
  const target = getActiveSupabaseTarget();
  const accountRef = interest.accountRef && /^[a-z0-9-]{1,80}$/.test(interest.accountRef) ? interest.accountRef : null;
  const response = await fetch(`${target.url}/rest/v1/rpc/${COUNTRY_INTEREST_RPC}`, {
    method: "POST",
    headers: { apikey: target.anonKey, Authorization: `Bearer ${target.anonKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      _email: interest.email.trim(),
      _name: interest.name?.trim() || null,
      _country: interest.country,
      _account_ref: accountRef,
    }),
  });
  if (!response.ok) throw new Error("Interest registration failed");
}
