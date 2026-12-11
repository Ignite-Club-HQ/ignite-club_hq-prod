import { getActiveSupabaseTarget } from "./targetRegistry";

/**
 * Public bearer previews of email-club invitations. These are the only reads a
 * visitor makes before the app knows which sign-in system an invitation
 * belongs to, so they always travel anonymously (public key only, never a
 * member session) and are the one data read strictIcpTransport lets through.
 */
export const PUBLIC_INVITE_RPC_ARG = {
  get_team_invite_by_token: "_token",
  get_pending_invite_by_token: "_token",
  resolve_invite_short_code: "_code",
} as const;
export type PublicInviteRpc = keyof typeof PUBLIC_INVITE_RPC_ARG;

export async function publicEmailInviteRpc<T = unknown>(name: PublicInviteRpc, value: string): Promise<T> {
  const target = getActiveSupabaseTarget();
  const response = await fetch(`${target.url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: target.anonKey,
      Authorization: `Bearer ${target.anonKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ [PUBLIC_INVITE_RPC_ARG[name]]: value }),
  });
  if (!response.ok) throw new Error("Invitation lookup failed");
  return await response.json() as T;
}
