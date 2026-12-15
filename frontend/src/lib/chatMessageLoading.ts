// Only the latest-page decryptors publish here. Older pages and preview work
// must not change the opening label, and simultaneous requests can overlap.
const inFlight = new Map<string, number>();
const listeners = new Set<() => void>();

function keyFor(account: string, conversation: string) {
  return JSON.stringify([account.replace(/^principal:/, ""), conversation]);
}

export function subscribeChatMessageLoading(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function isDecryptingChatMessages(account?: string, conversation?: string): boolean {
  return !!account && !!conversation && inFlight.has(keyFor(account, conversation));
}

export async function withChatMessageDecryption<T>(account: string, conversation: string, decrypt: () => Promise<T>): Promise<T> {
  const key = keyFor(account, conversation);
  const count = inFlight.get(key) ?? 0;
  inFlight.set(key, count + 1);
  if (count === 0) listeners.forEach(listener => listener());
  try {
    return await decrypt();
  } finally {
    const remaining = (inFlight.get(key) ?? 1) - 1;
    if (remaining > 0) inFlight.set(key, remaining);
    else {
      inFlight.delete(key);
      listeners.forEach(listener => listener());
    }
  }
}
