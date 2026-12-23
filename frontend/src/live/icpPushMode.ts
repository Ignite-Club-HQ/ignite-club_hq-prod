import { resolveAuthBackend } from './authBackendMode';
import { getActiveIcpTarget } from './targetRegistry';

// Explicit DEV identities, not the generated table (which is replaced in PROD).
export const DEV_PUSH_QUEUE = 'jfcdq-yiaaa-aaaal-qxloa-cai';
export const DEV_PUSH_IDENTITY = 'mq2sj-fiaaa-aaaal-qxlqa-cai';

// LIVE base queue + identity (the LIVE sender delivers only to its allowlist).
export const LIVE_PUSH_QUEUE = 'w263o-3aaaa-aaaai-ayesq-cai';
export const LIVE_PUSH_IDENTITY = 'wb3hl-byaaa-aaaai-ayeqa-cai';
// LIVE second member group's queue. Phones also register here so that group's
// alerts can find them; the base queue stays the primary registration.
export const LIVE_GROUP_PUSH_QUEUES: readonly string[] = ['zu4gk-vqaaa-aaaal-qxp5a-cai'];
const openCloudHost = "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net";
const openCloudDevIdentity = "h5lly-yyaaa-aaac5-aadqq-cai";
const openCloudDevQueues = ["gxejc-2iaaa-aaac5-aadxq-cai", "fouiy-qaaaa-aaac5-aad6a-cai"];

function isOpenCloudDevPushTarget(target: { host?: string; canisterIds: Record<string, string> }): boolean {
  return target.host === openCloudHost
    && target.canisterIds.identity_access === openCloudDevIdentity
    && openCloudDevQueues.includes(target.canisterIds.notification_queue);
}

const openCloudProdQueues = ["eslcn-laaaa-aaac5-aaehq-cai", "hl3dx-biaaa-aaac5-aaeoa-cai"];

export function isOpenCloudProdPushTarget(target: { host?: string; canisterIds: Record<string, string> }): boolean {
  return target.host === openCloudHost
    && target.canisterIds.identity_access === "fyeax-jqaaa-aaac5-aaeaq-cai"
    && openCloudProdQueues.includes(target.canisterIds.notification_queue);
}

export function groupPushQueues(target: { host?: string; canisterIds: Record<string, string> }): readonly string[] {
  if (isOpenCloudProdPushTarget(target)) return openCloudProdQueues.filter(queue => queue !== target.canisterIds.notification_queue);
  if (isOpenCloudDevPushTarget(target)) return openCloudDevQueues.filter(queue => queue !== target.canisterIds.notification_queue);
  return target.canisterIds.notification_queue === LIVE_PUSH_QUEUE ? LIVE_GROUP_PUSH_QUEUES : [];
}
const PUSH_PAIRS: ReadonlyArray<readonly [string, string]> = [[DEV_PUSH_QUEUE, DEV_PUSH_IDENTITY], [LIVE_PUSH_QUEUE, LIVE_PUSH_IDENTITY]];

/** Native DM push additionally supports the two OpenCloud DEV queue/identity pairs. */
export function isDevIcpPushTarget(target: { host: string; canisterIds: Record<string, string> }, { native = false } = {}): boolean {
  if (native && (isOpenCloudProdPushTarget(target) || isOpenCloudDevPushTarget(target))) return true;
  return target.host === 'https://icp-api.io' && PUSH_PAIRS.some(([queue, identity]) =>
    target.canisterIds.notification_queue === queue && target.canisterIds.identity_access === identity);
}

export function usesDevIcpPush(options?: { native: boolean }): boolean {
  return resolveAuthBackend() === 'icp' && isDevIcpPushTarget(getActiveIcpTarget(), options);
}
