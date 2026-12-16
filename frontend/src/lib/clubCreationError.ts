/** Classify the failure without treating access refusal as empty membership. */
export function clubCreationFailureKind(error: unknown): 'country' | 'admission' | 'placement' | 'technical' | 'ordinary' {
  const message = error instanceof Error ? error.message : String((error as { message?: unknown } | null)?.message ?? error ?? '');
  if (/Club registration is not open in this country|Invalid country code|Choose your club's country/i.test(message)) return 'country';
  if (/No healthy group with capacity|Original creator placement required|Club placement unavailable|New club placement limit reached/i.test(message)) return 'placement';
  if (/Account admission denied or unavailable|Account removal fenced|Cross-group eligibility not released|Configured (service reader|authority) required/i.test(message)) return 'admission';
  return /replica returned|IC0\d{3}|Call context:|HTTP details:|Request ID:/i.test(message) ? 'technical' : 'ordinary';
}

export function clubCreationErrorMessage(error: unknown): string {
  const kind = clubCreationFailureKind(error);
  if (kind === 'country') return "Ignite Club HQ isn't open for new clubs in that country yet. Nothing was created. Check the club's country and try again.";
  if (kind === 'admission') return "We couldn't confirm your account's access to the new club group. An administrator needs to check the group's account connection before you try again.";
  if (kind === 'placement') return "New clubs can't be created right now because no club space is open. Nothing was created. Please try again later or contact Ignite support.";
  if (kind === 'technical') return "We couldn't create your club right now. Please try again later; if it keeps happening, let an administrator know.";
  const message = error instanceof Error ? error.message : (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : "We couldn't create your club. Please try again.";
}