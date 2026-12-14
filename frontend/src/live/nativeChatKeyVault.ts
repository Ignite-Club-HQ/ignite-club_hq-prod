import { Capacitor } from '@capacitor/core';
import { opencloudEnvironment } from './opencloudEnvironment';

let cacheGeneration = 0;
let vaultWork: Promise<unknown> = Promise.resolve();
const vaultBudgetMs = 1_500;
// A protected canister read can take longer than an OS vault lookup.
const portableChatKeyBudgetMs = 3_000;

export function serializeChatVault<T>(work: () => Promise<T>): Promise<T> {
  const next = vaultWork.then(work);
  vaultWork = next.catch(() => undefined);
  return next;
}

export function withinChatVaultBudget<T>(work: Promise<T>): Promise<T | undefined> {
  return withinBudget(work, vaultBudgetMs);
}

export function withinPortableChatKeyBudget<T>(work: Promise<T>): Promise<T | undefined> {
  return withinBudget(work, portableChatKeyBudgetMs);
}

async function withinBudget<T>(work: Promise<T>, budgetMs: number): Promise<T | undefined> {
  let timer: number | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>(resolve => {
      timer = window.setTimeout(resolve, budgetMs);
    })]);
  } finally { window.clearTimeout(timer); }
}

export function nativeChatVaultScope() {
  const environment = opencloudEnvironment();
  if (!environment || !Capacitor.isNativePlatform() || !['android', 'ios'].includes(Capacitor.getPlatform())) return;
  const prefix = `ignite.${environment}.device-chat-keys.v1`;
  return { environment, wraps: `${prefix}.wraps`, root: `${prefix}.root` };
}

export function nativeInboxVaultScope() {
  const chat = nativeChatVaultScope();
  if (!chat) return;
  const storage = `ignite.${chat.environment}.inbox-snapshot.v1`;
  return { storage, vault: `${storage}.key` };
}

export async function clearNativeChatKeyCache(): Promise<void> {
  cacheGeneration++;
  const current = nativeChatVaultScope();
  if (!current) return;
  const inbox = nativeInboxVaultScope();
  for (const key of [current.wraps, inbox?.storage]) {
    try { if (key) localStorage.removeItem(key); } catch { /* Still clear device keys. */ }
  }
  await withinChatVaultBudget(serializeChatVault(async () => {
    const { SecureStorage } = await import('@aparajita/capacitor-secure-storage');
    await Promise.allSettled([
      SecureStorage.remove(current.root, false),
      inbox && SecureStorage.remove(inbox.vault, false),
    ]);
  }).catch(() => undefined));
}

export function nativeChatCacheGeneration() { return cacheGeneration; }
