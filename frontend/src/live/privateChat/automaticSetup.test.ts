import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrivateChatError } from './scope';
import { acquireAutomaticDevSetup, isAutomaticDevTarget, startAutomaticDevEncryption } from './automaticSetup';

const fixture = vi.hoisted(() => ({
  principal: 'h5lly-yyaaa-aaac5-aadqq-cai',
  target: { provider: 'icp', networkKind: 'cloud_engine', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
    canisterIds: { identity_access: 'h5lly-yyaaa-aaac5-aadqq-cai', messaging_domain: 'gzgek-byaaa-aaac5-aadwq-cai' } },
  rows: [{ kind: 'direct', conversation_id: 'recent-dm' }],
  bootstrapBlocked: false,
  empty: new Set<string>(),
  instances: [] as { scope: { principal: string; conversationId: string }; close: ReturnType<typeof vi.fn>; refresh: ReturnType<typeof vi.fn>; advance: ReturnType<typeof vi.fn> }[],
  poke: undefined as ((poke: { conversation_id: string; sequence: bigint }) => void) | undefined,
}));

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('../wsRealtime', () => ({ subscribeChatPokes: (listener: typeof fixture.poke) => { fixture.poke = listener; return () => { fixture.poke = undefined; }; }, isChatWsHealthy: () => true }));
vi.mock('../featureRouter', () => ({ withFeatureBackend: async (_feature: string, handlers: { icp(ctx: unknown): unknown }) => handlers.icp({
  target: fixture.target, identity: { getPrincipal: () => ({ toText: () => fixture.principal }) },
}) }));
vi.mock('../domains', () => ({ connectLiveMessagingDomain: async () => ({ actor: {}, canisterId: { toText: () => fixture.target.canisterIds.messaging_domain } }) }));
vi.mock('../features/messaging', () => ({ readMyRecentLiveConversations: async () => fixture.rows }));
vi.mock('./browserSetup', () => ({ DevBrowserChatSetup: class {
  close = vi.fn(); refresh = vi.fn(async () => undefined);
  advance = vi.fn(async () => ({ kind: 'ready', session: { refresh: this.refresh, getSnapshot: () => ({ phase: 'ready', messages: [] }) } }));
  constructor(readonly scope: { principal: string; conversationId: string }) { fixture.instances.push(this); }
  binding() { return this.scope; }
  async initializeDevice() { if (fixture.bootstrapBlocked) throw new PrivateChatError('replacement'); }
  async replenishSpares() { return 3; }
  async inspect() { return { empty: fixture.empty.has(this.scope.conversationId), session: fixture.empty.has(this.scope.conversationId) ? [] : [{}] }; }
} }));
let stop: (() => void) | undefined;
afterEach(() => {
  stop?.(); stop = undefined; fixture.bootstrapBlocked = false; vi.useRealTimers(); fixture.instances.length = 0;
  fixture.rows = [{ kind: 'direct', conversation_id: 'recent-dm' }]; fixture.empty.clear();
  fixture.principal = 'h5lly-yyaaa-aaac5-aadqq-cai';
});
const dev = { provider: 'icp', networkKind: 'cloud_engine', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
  canisterIds: { identity_access: 'h5lly-yyaaa-aaac5-aadqq-cai', messaging_domain: 'gzgek-byaaa-aaac5-aadwq-cai' } };
describe('automatic DEV encryption scope', () => {
  it('resumes background discovery only after the current account confirms a device move', async () => {
    fixture.bootstrapBlocked = true;
    stop = startAutomaticDevEncryption(fixture.principal);
    await vi.waitFor(() => expect(fixture.instances).toHaveLength(1));
    window.dispatchEvent(new CustomEvent('ignite-private-chat-device-ready', { detail: 'another-account' }));
    expect(fixture.instances).toHaveLength(1);
    fixture.bootstrapBlocked = false;
    window.dispatchEvent(new CustomEvent('ignite-private-chat-device-ready', { detail: fixture.principal }));
    await vi.waitFor(() => expect(fixture.instances.find(i => i.scope.conversationId === 'recent-dm')?.advance).toHaveBeenCalledTimes(1));
  });
  it('retains the same setup for foreground and background, decrypts off-screen pokes, and closes at sign-out', async () => {
    stop = startAutomaticDevEncryption(fixture.principal);
    await vi.waitFor(() => expect(fixture.instances.find(instance => instance.scope.conversationId === 'recent-dm')?.refresh).toHaveBeenCalledTimes(1));
    const lease = await acquireAutomaticDevSetup(fixture.principal, 'recent-dm');
    expect(lease).toBeDefined();
    const retained = fixture.instances.find(instance => instance.scope.conversationId === 'recent-dm');
    expect(lease?.setup).toBe(retained); lease?.release();
    fixture.poke?.({ conversation_id: 'recent-dm', sequence: 2n });
    await vi.waitFor(() => expect(retained?.refresh).toHaveBeenCalledTimes(2));
    expect(retained?.close).not.toHaveBeenCalled();
    fixture.poke?.({ conversation_id: 'offscreen-dm', sequence: 1n });
    await vi.waitFor(() => expect(fixture.instances.find(instance => instance.scope.conversationId === 'offscreen-dm')?.refresh).toHaveBeenCalledTimes(1));
    expect(retained?.refresh).toHaveBeenCalledTimes(2); // targeted poke never scans every other DM
    stop(); stop = undefined;
    expect(retained?.close).toHaveBeenCalledTimes(1); expect(fixture.poke).toBeUndefined();
  });

  it('discovers a new empty DM after a missed setup poke without anybody opening the thread', async () => {
    vi.useFakeTimers();
    fixture.rows = [];
    stop = startAutomaticDevEncryption(fixture.principal);
    await vi.advanceTimersByTimeAsync(0); // sign-in enrollment; no DM is open

    fixture.empty.add('new-empty-dm');
    fixture.rows = [{ kind: 'direct', conversation_id: 'new-empty-dm' }];
    await vi.advanceTimersByTimeAsync(60_000); // missed-poke fallback discovery
    await vi.advanceTimersByTimeAsync(0);

    const discovered = fixture.instances.find(instance => instance.scope.conversationId === 'new-empty-dm');
    expect(discovered?.advance).toHaveBeenCalledTimes(1);
    expect(discovered?.refresh).toHaveBeenCalledTimes(1);
  });

  it('refuses another account and does not reuse keys across messaging authorities', async () => {
    stop = startAutomaticDevEncryption(fixture.principal);
    await vi.waitFor(() => expect(fixture.instances.find(instance => instance.scope.conversationId === 'recent-dm')?.refresh).toHaveBeenCalledTimes(1));
    const first = await acquireAutomaticDevSetup(fixture.principal, 'isolated-dm');
    await expect(acquireAutomaticDevSetup('f4s7b-4qaaa-aaac5-aad5a-cai', 'isolated-dm')).rejects.toMatchObject({ stage: 'session' });
    fixture.target.canisterIds.messaging_domain = 'f4s7b-4qaaa-aaac5-aad5a-cai';
    try {
      const second = await acquireAutomaticDevSetup(fixture.principal, 'isolated-dm');
      expect(second?.setup).not.toBe(first?.setup); second?.release();
    } finally { fixture.target.canisterIds.messaging_domain = dev.canisterIds.messaging_domain; first?.release(); }
  });
  it('switches A to B to A on one device without retaining the signed-out account connection', async () => {
    const accountA = fixture.principal;
    const accountB = 'f4s7b-4qaaa-aaac5-aad5a-cai';
    stop = startAutomaticDevEncryption(accountA);
    await vi.waitFor(() => expect(fixture.instances.find(instance => instance.scope.principal === accountA && instance.scope.conversationId === 'recent-dm')?.refresh).toHaveBeenCalledTimes(1));
    const first = await acquireAutomaticDevSetup(accountA, 'one-device-dm');
    expect(first).toBeDefined();
    stop(); stop = undefined;
    expect(first?.setup.close).toHaveBeenCalledTimes(1);

    fixture.principal = accountB;
    stop = startAutomaticDevEncryption(accountB);
    await vi.waitFor(() => expect(fixture.instances.find(instance => instance.scope.principal === accountB && instance.scope.conversationId === 'recent-dm')?.refresh).toHaveBeenCalledTimes(1));
    const second = await acquireAutomaticDevSetup(accountB, 'one-device-dm');
    expect(second).toBeDefined();
    expect(second?.setup.binding().principal).toBe(accountB);
    expect(second?.setup).not.toBe(first?.setup);
    await expect(acquireAutomaticDevSetup(accountA, 'one-device-dm')).rejects.toMatchObject({ stage: 'session' });
    // Late cleanup from A cannot release/discard B's connection.
    first?.release(); first?.discard();
    expect(second?.setup.close).not.toHaveBeenCalled();
    stop(); stop = undefined;
    expect(second?.setup.close).toHaveBeenCalledTimes(1);

    const previousInstances = fixture.instances.length;
    fixture.principal = accountA;
    stop = startAutomaticDevEncryption(accountA);
    await vi.waitFor(() => expect(fixture.instances.slice(previousInstances).find(instance => instance.scope.principal === accountA && instance.scope.conversationId === 'recent-dm')?.refresh).toHaveBeenCalledTimes(1));
    const restored = await acquireAutomaticDevSetup(accountA, 'one-device-dm');
    expect(restored).toBeDefined();
    expect(restored?.setup.binding().principal).toBe(accountA);
    expect(restored?.setup).not.toBe(first?.setup);
    expect(restored?.setup).not.toBe(second?.setup);
    second?.release(); restored?.release();
  });
  it('permits only the two pinned DEV messaging authorities', () => {
    expect(isAutomaticDevTarget(dev)).toBe(true);
    expect(isAutomaticDevTarget({ ...dev, canisterIds: { ...dev.canisterIds, messaging_domain: 'f4s7b-4qaaa-aaac5-aad5a-cai' } })).toBe(true);
  });
  it('activates on the exact PROD deployment, never on a DEV/PROD mix', () => {
    const prod = { ...dev, canisterIds: { identity_access: 'fyeax-jqaaa-aaac5-aaeaq-cai', messaging_domain: 'e4jpf-qqaaa-aaac5-aaegq-cai' } };
    expect(isAutomaticDevTarget(prod)).toBe(true);
    expect(isAutomaticDevTarget({ ...prod, canisterIds: { ...prod.canisterIds, messaging_domain: 'gzgek-byaaa-aaac5-aadwq-cai' } })).toBe(false);
  });
  it('never activates on a mixed deployment, mainnet, email or a partial target', () => {
    for (const target of [
      { ...dev, canisterIds: { ...dev.canisterIds, identity_access: 'fyeax-jqaaa-aaac5-aaeaq-cai' } },
      { ...dev, host: 'https://icp-api.io' }, { ...dev, provider: 'supabase' },
      { ...dev, canisterIds: { identity_access: dev.canisterIds.identity_access } },
      { ...dev, networkKind: 'mainnet' },
    ]) expect(isAutomaticDevTarget(target)).toBe(false);
  });
});