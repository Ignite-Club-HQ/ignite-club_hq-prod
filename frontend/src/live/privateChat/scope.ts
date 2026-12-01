import { Principal } from '@icp-sdk/core/principal';

/** Encrypted chats run only on these exact deployments; DEV and PROD never mix. */
export const RELEASED_PRIVATE_CHAT_DEPLOYMENTS = {
  'opencloud-dev': { host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', identity: 'h5lly-yyaaa-aaac5-aadqq-cai',
    messaging: ['gzgek-byaaa-aaac5-aadwq-cai', 'f4s7b-4qaaa-aaac5-aad5a-cai'] },
  'opencloud-prod': { host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', identity: 'fyeax-jqaaa-aaac5-aaeaq-cai',
    messaging: ['e4jpf-qqaaa-aaac5-aaegq-cai', 'hz5uo-nyaaa-aaac5-aaena-cai'] },
} as const;
export type PrivateChatEnvironment = keyof typeof RELEASED_PRIVATE_CHAT_DEPLOYMENTS;
export function releasedEnvironmentFor(host: string, identity: string | undefined, messaging: string | undefined): PrivateChatEnvironment | undefined {
  for (const [env, d] of Object.entries(RELEASED_PRIVATE_CHAT_DEPLOYMENTS) as [PrivateChatEnvironment, (typeof RELEASED_PRIVATE_CHAT_DEPLOYMENTS)[PrivateChatEnvironment]][]) {
    if (d.host === host && d.identity === identity && (d.messaging as readonly string[]).includes(messaging ?? '')) return env;
  }
  return undefined;
}

export type PrivateChatScope = Readonly<{
  environment: PrivateChatEnvironment;
  host: string;
  identityCanister: string;
  messagingCanister: string;
  principal: string;
  deviceId: string;
  conversationId: string;
  generation?: string;
}>;

export class PrivateChatError extends Error {
  constructor(public readonly stage: 'scope' | 'link' | 'replaced' | 'replacement' | 'peerChanged' | 'storage' | 'conflict' | 'session' | 'recovery' | 'held' | 'delivery' | 'worker', public readonly operation?: string) {
    const messages = {
      scope: 'This private chat could not be verified. Reopen it from your account.',
      link: 'This device could not be verified. Reopen Ignite on your existing device before trying again.',
      replaced: 'Your encrypted chats moved to a newer browser or phone, so this one no longer receives them. Use Ignite there for encrypted chats. Nothing was sent.',
      replacement: 'Encrypted chats are registered on another browser or phone. Add this device from Settings with approval there, or explicitly confirm replacement. Nothing was sent.',
      peerChanged: 'One of you changed devices. Reconnect encryption to continue in this conversation. Your saved history is kept. Nothing was sent.',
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
  if (releasedEnvironmentFor(scope.host, scope.identityCanister, scope.messagingCanister) !== scope.environment) {
    throw new PrivateChatError('scope');
  }
  const generation = scope.generation ?? '1';
  if (decimal(generation) < 1n || decimal(generation) > 32n) throw new PrivateChatError('scope');
  return JSON.stringify(['ignite-private-chat', 1, scope.environment, scope.host, scope.identityCanister,
    scope.messagingCanister, canonicalPrincipal(scope.principal), boundedId(scope.deviceId), boundedId(scope.conversationId), ...(generation === '1' ? [] : [generation])]);
}

export function bytes(value: Uint8Array): ArrayBuffer {
  return new Uint8Array(value).buffer;
}

// Shared by both participants; never use the account/device-specific storage
// scope as the wire/group scope, or the receiving device cannot verify it.
export function conversationKey(scope: PrivateChatScope): string {
  scopeKey(scope);
  return JSON.stringify(['ignite-private-conversation', 1, scope.environment, scope.host,
    scope.identityCanister, scope.messagingCanister, scope.conversationId, ...((scope.generation ?? '1') === '1' ? [] : [scope.generation])]);
}

// A compile-time hold, deliberately not configurable via URL, localStorage or env.
// No app call site imports this directory. Future integration requires server gates too.
export function requirePrivateChatRelease(): never {
  throw new PrivateChatError('held');
}