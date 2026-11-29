import { Principal } from '@icp-sdk/core/principal';

export type PrivateChatScope = Readonly<{
  environment: 'opencloud-dev';
  host: string;
  identityCanister: string;
  messagingCanister: string;
  principal: string;
  deviceId: string;
  conversationId: string;
}>;

export class PrivateChatError extends Error {
  constructor(public readonly stage: 'scope' | 'link' | 'storage' | 'conflict' | 'session' | 'recovery' | 'held' | 'delivery' | 'worker') {
    const messages = {
      scope: 'This private chat could not be verified. Reopen it from your account.',
      link: 'This device could not be verified. Reopen Ignite on your existing device before trying again.',
      storage: 'Your private chat could not be saved securely. Free some device space and try again.',
      conflict: 'This private chat changed on another tab. Reopen it before sending.',
      session: 'This private-chat session has ended. Sign in again before continuing.',
      recovery: 'This backup could not be unlocked. Check your personal recovery secret.',
      held: 'Private-chat encryption is not available yet. No encrypted pilot has been enabled.',
      delivery: 'Your encrypted message has not been confirmed. Reopen the chat to check it before sending again.',
      worker: 'Encryption could not start in this browser. Refresh Ignite and reopen the chat. Nothing was sent.',
    };
    super(messages[stage]);
    this.name = 'PrivateChatError';
  }
}

export function canonicalPrincipal(value: string): string {
  try {
    const principal = Principal.fromText(value);
    if (principal.isAnonymous() || principal.toText() !== value || value === 'aaaaa-aa') throw new Error();
    return value;
  } catch { throw new PrivateChatError('scope'); }
}

export function decimal(value: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) throw new PrivateChatError('scope');
  const result = BigInt(value);
  if (result > 18446744073709551615n) throw new PrivateChatError('scope');
  return result;
}

export function boundedId(value: string): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new PrivateChatError('scope');
  return value;
}

export function scopeKey(scope: PrivateChatScope): string {
  if (scope.environment !== 'opencloud-dev' || scope.host !== 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net' ||
      scope.identityCanister !== 'h5lly-yyaaa-aaac5-aadqq-cai' ||
      !['gzgek-byaaa-aaac5-aadwq-cai', 'f4s7b-4qaaa-aaac5-aad5a-cai'].includes(scope.messagingCanister)) {
    throw new PrivateChatError('scope');
  }
  return JSON.stringify(['ignite-private-chat', 1, scope.environment, scope.host, scope.identityCanister,
    scope.messagingCanister, canonicalPrincipal(scope.principal), boundedId(scope.deviceId), boundedId(scope.conversationId)]);
}

export function bytes(value: Uint8Array): ArrayBuffer {
  return new Uint8Array(value).buffer;
}

// Shared by both participants; never use the account/device-specific storage
// scope as the wire/group scope, or the receiving device cannot verify it.
export function conversationKey(scope: PrivateChatScope): string {
  scopeKey(scope);
  return JSON.stringify(['ignite-private-conversation', 1, scope.environment, scope.host,
    scope.identityCanister, scope.messagingCanister, scope.conversationId]);
}

// A compile-time hold, deliberately not configurable via URL, localStorage or env.
// No app call site imports this directory. Future integration requires server gates too.
export function requirePrivateChatRelease(): never {
  throw new PrivateChatError('held');
}