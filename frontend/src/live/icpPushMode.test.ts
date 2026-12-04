import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ mode: 'icp', target: { host: 'https://icp-api.io', canisterIds: {} as Record<string, string> } }));
vi.mock('./authBackendMode', () => ({ resolveAuthBackend: () => state.mode }));
vi.mock('./targetRegistry', () => ({ getActiveIcpTarget: () => state.target }));
import { DEV_PUSH_IDENTITY, DEV_PUSH_QUEUE, isDevIcpPushTarget, usesDevIcpPush } from './icpPushMode';

describe('DEV ICP push boundary', () => {
  beforeEach(() => { state.mode = 'icp'; state.target = { host: 'https://icp-api.io', canisterIds: { identity_access: DEV_PUSH_IDENTITY, notification_queue: DEV_PUSH_QUEUE } }; });
  it('allows only the explicit DEV identity and device directory together', () => { expect(usesDevIcpPush()).toBe(true); });
  it('never selects ICP push for email/Supabase mode', () => { state.mode = 'supabase'; expect(usesDevIcpPush()).toBe(false); });
  it('allows the exact LIVE pair so open-app alerts run on the live app', () => {
    state.target.canisterIds.notification_queue = 'w263o-3aaaa-aaaai-ayesq-cai'; state.target.canisterIds.identity_access = 'wb3hl-byaaa-aaaai-ayeqa-cai'; expect(usesDevIcpPush()).toBe(true);
  });
  it('rejects mixed DEV/PROD pairs', () => {
    state.target.canisterIds.notification_queue = 'w263o-3aaaa-aaaai-ayesq-cai'; expect(usesDevIcpPush()).toBe(false);
    state.target.canisterIds.notification_queue = DEV_PUSH_QUEUE; state.target.canisterIds.identity_access = 'other'; expect(usesDevIcpPush()).toBe(false);
  });
  it('rejects cloud engines and alternate hosts rather than falling back', () => {
    expect(isDevIcpPushTarget({ ...state.target, host: 'https://engine.example' })).toBe(false);
  });
});
import { groupPushQueues as __groupPushQueues } from './icpPushMode';
describe('second member group alert registration', () => {
  it('LIVE phones also register on the second group queue; TEST does not', () => {
    expect(__groupPushQueues({ canisterIds: { notification_queue: 'w263o-3aaaa-aaaai-ayesq-cai' } })).toEqual(['zu4gk-vqaaa-aaaal-qxp5a-cai']);
    expect(__groupPushQueues({ canisterIds: { notification_queue: 'jfcdq-yiaaa-aaaal-qxloa-cai' } })).toEqual([]);
  });
});

describe("OpenCloud DEV DM recipient device registration", () => {
  const target = { host: "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net", canisterIds: {
    identity_access: "h5lly-yyaaa-aaac5-aadqq-cai",
    notification_queue: "gxejc-2iaaa-aaac5-aadxq-cai",
  } };
  it("uses the paired OpenCloud DEV queue and also registers its DEV sibling", () => {
    expect(isDevIcpPushTarget(target, { native: true })).toBe(true);
    expect(__groupPushQueues(target)).toEqual(["fouiy-qaaaa-aaac5-aad6a-cai"]);
  });
  it("preserves existing browser push and ordinary chat wake-up routing", () => {
    expect(isDevIcpPushTarget(target)).toBe(false);
  });
  it("refuses a different host, the PROD identity, or a mixed queue", () => {
    expect(isDevIcpPushTarget({ ...target, host: "https://icp-api.io" }, { native: true })).toBe(false);
    expect(isDevIcpPushTarget({ ...target, canisterIds: { ...target.canisterIds, identity_access: "fyeax-jqaaa-aaac5-aaeaq-cai" } }, { native: true })).toBe(false);
    expect(isDevIcpPushTarget({ ...target, canisterIds: { ...target.canisterIds, notification_queue: "w263o-3aaaa-aaaai-ayesq-cai" } }, { native: true })).toBe(false);
  });
});

describe('OpenCloud PROD mobile notifications', () => {
  const prod = {
    host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
    canisterIds: { identity_access: 'fyeax-jqaaa-aaac5-aaeaq-cai', notification_queue: 'eslcn-laaaa-aaac5-aaehq-cai' },
  };
  it('registers both production groups on native only', () => {
    expect(isDevIcpPushTarget(prod, { native: true })).toBe(true);
    expect(__groupPushQueues(prod)).toEqual(['hl3dx-biaaa-aaac5-aaeoa-cai']);
    const second = { ...prod, canisterIds: { ...prod.canisterIds, notification_queue: 'hl3dx-biaaa-aaac5-aaeoa-cai' } };
    expect(isDevIcpPushTarget(second, { native: true })).toBe(true);
    expect(__groupPushQueues(second)).toEqual(['eslcn-laaaa-aaac5-aaehq-cai']);
    expect(isDevIcpPushTarget(prod)).toBe(false);
  });
  it('rejects DEV queues on PROD and email mode on the same device', () => {
    expect(isDevIcpPushTarget({ ...prod, canisterIds: { ...prod.canisterIds, notification_queue: 'gxejc-2iaaa-aaac5-aadxq-cai' } }, { native: true })).toBe(false);
    state.mode = 'supabase';
    state.target = prod;
    expect(usesDevIcpPush({ native: true })).toBe(false);
  });
});
