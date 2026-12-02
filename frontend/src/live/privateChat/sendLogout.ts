// Memory-only coordination; never retains message text, keys or credentials.
const pending = new Map<string, Set<Promise<boolean>>>();
const draining = new Set<string>();

export class EncryptedSendLogoutError extends Error {}

export function trackEncryptedSend(principal: string, send: () => Promise<boolean>): Promise<boolean> {
  if (draining.has(principal)) return Promise.resolve(false);
  const sends = pending.get(principal) ?? new Set<Promise<boolean>>();
  pending.set(principal, sends);
  // Register before invoking work, including sends waiting for a refresh.
  let finish: (ok: boolean) => void = () => undefined;
  const outcome = new Promise<boolean>(resolve => { finish = resolve; });
  sends.add(outcome);
  const result = (async () => {
    let ok = false;
    try { ok = await send(); return ok; }
    finally {
      finish(ok);
      sends.delete(outcome);
      if (sends.size === 0 && pending.get(principal) === sends) pending.delete(principal);
    }
  })();
  return result;
}

export async function withEncryptedSendLogout<T>(principal: string, logout: () => Promise<T>): Promise<T> {
  if (draining.has(principal)) throw new EncryptedSendLogoutError('Sign-out is already in progress.');
  draining.add(principal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sends = [...(pending.get(principal) ?? [])];
    if (sends.length) {
      const results = await Promise.race([
        Promise.all(sends),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new EncryptedSendLogoutError('Your message is still sending. Please wait before signing out.')), 30_000);
        }),
      ]);
      if (results.some(ok => !ok)) throw new EncryptedSendLogoutError('Your message could not be confirmed as sent. Check the chat before signing out.');
    }
    // Cleanup must not retire pages, workers or identity until sends settle.
    return await logout();
  } finally {
    clearTimeout(timer);
    draining.delete(principal);
  }
}