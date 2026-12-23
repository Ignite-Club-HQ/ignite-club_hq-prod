/** Token namespaces reserved by club_domain. A format only selects the read
 * transport. The owning canister still validates the invitation and its role. */
export function isIcpInviteToken(token: string): boolean {
  return token.startsWith("pinv-") || /^(?:tok|tinv)-[a-f0-9]{32}$/.test(token);
}
