import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Principal } from '@icp-sdk/core/principal';
import { GROUP_DOMAINS } from './groupRouting';
import type { FeatureBackendContext } from './featureRouter';
import { groupApprovalConfiguration, approvalConfigurationSha256 } from './groupApproval';
import { createAdminNameAuthorityResolver } from './adminNameAuthority';
import type { ShardGroup } from '../lab/bindings/shard_router/declarations/shard_router.did';
import opencloud from '../../../deploy/opencloud/dev.json';

const mocks = vi.hoisted(() => ({ page: vi.fn(), approval: vi.fn(), dev: vi.fn(), warm: vi.fn() }));
vi.mock('./domains', () => ({ connectLiveShardRouter: async () => ({ actor: { read_group_registry_page: mocks.page, read_routing_approval: mocks.approval } }) }));
vi.mock('./devCrossGroupTeamNameRoute', () => ({ createDevCrossGroupTeamNameResolver: (...args: unknown[]) => mocks.dev(...args) }));
vi.mock('./piiVetKeys', () => ({ prewarmPiiVerificationKey: mocks.warm }));
vi.mock('./generated/routingGates', () => ({ ROUTING_GATES_SNAPSHOT: { approved: true, host: 'https://icp-api.io', routerCanisterId: 'jcdfe-vqaaa-aaaal-qxloq-cai', targetAlias: 'mainnet' } }));
const p = (n: number) => Principal.fromUint8Array(Uint8Array.from([n, 1]));
async function setup() {
  const subnet = p(120);
  const groups = ['base', 'g2', 'g3'].map((id, n): ShardGroup => ({ id, target_alias: 'mainnet', accepting: true, max_clubs: 100,
    heap_budget_bytes: 10000n, min_cycles: 0n, photo_store: [], observed_at_ns: 0n, cycles: 0n, heap_bytes: 0n, assigned_clubs: 0,
    domains: GROUP_DOMAINS.map((domain, i) => ({ domain, canister: p(1 + n * 25 + i) })) }));
  const placements = groups.map(g => ({ group_id: g.id, deployment_id: 'mainnet', deployment_revision: 1n,
    host: 'https://icp-api.io', network_kind: 'public_mainnet', primary_subnet: subnet, approved_subnets: [subnet], additional_subnets_enabled: false,
    domains: g.domains.map(d => ({ ...d, subnet })) }));
  const registry = { revision: 12n, configuration_revision: [3n], groups, placements, next_cursor: [] };
  mocks.page.mockImplementation(async () => ({ Ok: registry }));
  const approved = { target_alias: 'mainnet', configuration_revision: 3n, removal_wiring_group_ids: groups.map(g => g.id),
    approved_configuration_sha256: await approvalConfigurationSha256(groupApprovalConfiguration(groups, placements)) };
  mocks.approval.mockImplementation(async () => ({ Ok: [approved] }));
  const ctx = { identity: { getPrincipal: () => p(110) }, target: { provider: 'icp', alias: 'icp-public-mainnet', host: 'https://icp-api.io', networkKind: 'public_mainnet',
    canisterIds: { identity_access: p(111).toText(), shard_router: 'jcdfe-vqaaa-aaaal-qxloq-cai', pii_access_control: groups[0].domains.find(d => d.domain === 'pii_access_control')?.canister.toText() } } } as unknown as FeatureBackendContext;
  const authorities = groups.map(g => g.domains.find(d => d.domain === 'pii_access_control')?.canister.toText() ?? '');
  return { ctx, registry, approved, authorities, resolve: createAdminNameAuthorityResolver(ctx) };
}
beforeEach(async () => {
  vi.clearAllMocks(); mocks.dev.mockReturnValue(undefined);
  // Preload the mocked dynamic transport before parallel imports start.
  await import('./domains');
});
afterEach(() => vi.unstubAllEnvs());
describe('app-admin original names across every registered group', () => {
  it('keeps non-OpenCloud closing reads fresh', async () => {
    const f = await setup();
    const leases = [await f.resolve(f.authorities[0]), await f.resolve(f.authorities[1])];
    mocks.page.mockClear();
    for (const lease of leases) await lease.confirm();
    expect(mocks.page).toHaveBeenCalledTimes(2);
    expect(mocks.warm).not.toHaveBeenCalled();
  });
  it('routes base, group two and group three without changing name ownership or shared identity', async () => {
    const f = await setup();
    for (const authority of f.authorities) {
      const lease = await f.resolve(authority);
      expect(lease.context.target.canisterIds.pii_access_control).toBe(authority);
      expect(lease.context.target.canisterIds.identity_access).toBe(f.ctx.target.canisterIds.identity_access);
      expect(lease.context.identity).toBe(f.ctx.identity);
      await lease.confirm();
    }
    expect(f.ctx.target.canisterIds.pii_access_control).toBe(f.authorities[0]);
  });
  it('does not contact a browser-selected unregistered name store', async () => {
    const f = await setup();
    await expect(f.resolve(p(115).toText())).rejects.toThrow('verified deployment');
  });
  it('rejects a missing group in governor approval', async () => {
    const f = await setup(); f.approved.removal_wiring_group_ids.pop();
    await expect(f.resolve(f.authorities[2])).rejects.toThrow('not been approved');
  });
  it('rejects replaced name stores even when the claimed configuration revision is unchanged', async () => {
    const f = await setup(); f.registry.groups[1].domains[0].canister = p(116);
    await expect(f.resolve(f.authorities[1])).rejects.toThrow('not been approved');
  });
  it('rejects registry changes after key reads instead of attaching stale names', async () => {
    const f = await setup(); const lease = await f.resolve(f.authorities[1]); f.registry.revision++;
    await expect(lease.confirm()).rejects.toThrow('stale');
  });
  it('rejects a sign-in replacement during readback', async () => {
    const f = await setup(); const lease = await f.resolve(f.authorities[1]);
    f.ctx.identity = { getPrincipal: () => p(112) } as FeatureBackendContext['identity'];
    await expect(lease.confirm()).rejects.toThrow('sign-in');
  });
  it('keeps the separately pinned legacy DEV source resolver rather than inventing a registry entry', async () => {
    const f = await setup();
    const confirm = vi.fn(); const dev = vi.fn(async () => ({ context: f.ctx, confirm })); mocks.dev.mockReturnValue(dev);
    const lease = await createAdminNameAuthorityResolver(f.ctx)('iui5p-aaaaa-aaaal-qxllq-cai');
    await lease.confirm();
    expect(dev).toHaveBeenCalledWith('iui5p-aaaaa-aaaal-qxllq-cai');
    expect(confirm).toHaveBeenCalledOnce();
    expect(mocks.page).not.toHaveBeenCalled();
  });
  it('opens both DEV name sources when the admin page starts on the original shared group', async () => {
    const f = await setup();
    Object.assign(f.ctx.target.canisterIds, { identity_access: 'mq2sj-fiaaa-aaaal-qxlqa-cai', shard_router: 'jcdfe-vqaaa-aaaal-qxloq-cai', club_domain: 'mzzzv-taaaa-aaaal-qxlrq-cai', pii_access_control: 'iui5p-aaaaa-aaaal-qxllq-cai' });
    const dev = vi.fn(async (authority: string) => ({ context: { ...f.ctx, target: { ...f.ctx.target, canisterIds: { ...f.ctx.target.canisterIds, pii_access_control: authority } } }, confirm: vi.fn() }));
    mocks.dev.mockReturnValue(dev);
    const resolve = createAdminNameAuthorityResolver(f.ctx);
    for (const authority of ['iui5p-aaaaa-aaaal-qxllq-cai', 'zt5a6-yiaaa-aaaal-qxp5q-cai']) {
      expect((await resolve(authority)).context.target.canisterIds.pii_access_control).toBe(authority);
    }
    expect(mocks.dev).toHaveBeenLastCalledWith(expect.objectContaining({ target: expect.objectContaining({ canisterIds: expect.objectContaining({ club_domain: 'yfwyv-nyaaa-aaaal-qxpyq-cai', pii_access_control: 'zt5a6-yiaaa-aaaal-qxp5q-cai' }) }) }));
    expect(f.ctx.target.canisterIds.pii_access_control).toBe('iui5p-aaaaa-aaaal-qxllq-cai');
  });
});

async function setupOpenCloud() {
  const full = { ...opencloud.shared, ...Object.fromEntries(opencloud.groups.flatMap(group =>
    Object.entries(group.canisterIds).map(([name, id]) => [`${group.id}_${name}`, id]))) };
  vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', opencloud.environment);
  vi.stubEnv('IGNITE_LIVE_OPENCLOUD_IDS_JSON', JSON.stringify(full));
  vi.stubEnv('IGNITE_LIVE_ICP_HOST', opencloud.apiHost);
  const subnet = Principal.fromText(opencloud.subnetId);
  const groups = opencloud.groups.map((configured, index): ShardGroup => {
    const domains = [...Object.entries(configured.canisterIds).filter(([name]) => name !== 'media_blob_store'),
      ['secret_workload_identity', opencloud.shared.secret_workload_identity] as const]
      .map(([domain, canister]) => ({ domain, canister: Principal.fromText(canister) }));
    return { id: index === 0 ? 'base' : 'g2', target_alias: opencloud.environment, accepting: index === 0,
      max_clubs: configured.maxClubs, heap_budget_bytes: BigInt(configured.heapBudgetBytes), min_cycles: 0n,
      photo_store: [Principal.fromText(configured.canisterIds.media_blob_store)], observed_at_ns: 0n,
      cycles: 0n, heap_bytes: 0n, assigned_clubs: 0, domains };
  });
  const placements = groups.map(group => ({ group_id: group.id, deployment_id: opencloud.environment,
    deployment_revision: 1n, host: opencloud.apiHost, network_kind: 'cloud_engine', primary_subnet: subnet,
    approved_subnets: [subnet], additional_subnets_enabled: false,
    domains: group.domains.map(domain => ({ ...domain, subnet })) }));
  const registry = { revision: 4n, configuration_revision: [2n], groups, placements, next_cursor: [] };
  mocks.page.mockImplementation(async () => ({ Ok: registry }));
  const approved = { target_alias: opencloud.environment, configuration_revision: 2n,
    removal_wiring_group_ids: groups.map(group => group.id),
    approved_configuration_sha256: await approvalConfigurationSha256(groupApprovalConfiguration(groups, placements)) };
  mocks.approval.mockImplementation(async () => ({ Ok: [approved] }));
  const { frontend: _frontend, ...shared } = opencloud.shared;
  const canisterIds = { ...shared, ...opencloud.groups[0].canisterIds };
  const ctx = { identity: { getPrincipal: () => p(110) }, target: { provider: 'icp', alias: opencloud.environment,
    host: opencloud.apiHost, networkKind: 'cloud_engine', canisterIds } } as unknown as FeatureBackendContext;
  return { ctx, registry, approved, resolve: createAdminNameAuthorityResolver(ctx) };
}

describe('OpenCloud app-admin names', () => {
  it('finishes independent 7s registry and 9s approval reads in 9s rather than 16s', async () => {
    const f = await setupOpenCloud();
    vi.useFakeTimers();
    try {
      mocks.page.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({ Ok: f.registry }), 7000)));
      mocks.approval.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({ Ok: [f.approved] }), 9000)));
      let finished = false;
      const pending = f.resolve(opencloud.groups[0].canisterIds.pii_access_control).then(lease => { finished = true; return lease; });
      await vi.waitFor(() => {
        expect(mocks.page).toHaveBeenCalledOnce();
        expect(mocks.approval).toHaveBeenCalledOnce();
      });
      await vi.advanceTimersByTimeAsync(9000);
      await pending;
      expect(finished).toBe(true);
      expect(mocks.page).toHaveBeenCalledOnce();
      expect(mocks.approval).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it('starts public-key warming and live approval before a stalled opening registry completes', async () => {
    const f = await setupOpenCloud();
    let release: (value: unknown) => void = () => {};
    mocks.page.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const authority = opencloud.groups[1].canisterIds.pii_access_control;
    const pending = f.resolve(authority);
    await vi.waitFor(() => {
      expect(mocks.page).toHaveBeenCalledOnce();
      expect(mocks.approval).toHaveBeenCalledOnce();
      expect(mocks.warm).toHaveBeenCalledWith(expect.objectContaining({
        identity: f.ctx.identity,
        target: expect.objectContaining({ host: opencloud.apiHost, canisterIds: expect.objectContaining({ pii_access_control: authority }) }),
      }));
    });
    release({ Ok: f.registry });
    expect((await pending).context.target.canisterIds.pii_access_control).toBe(authority);
  });
  it('never warms an arbitrary name-store reference', async () => {
    const f = await setupOpenCloud();
    await expect(f.resolve(p(115).toText())).rejects.toThrow('verified deployment');
    expect(mocks.warm).not.toHaveBeenCalled();
  });
  it('coalesces only overlapping complete closing checks and rereads after settlement', async () => {
    const f = await setupOpenCloud();
    const leases = await Promise.all(opencloud.groups.map(group => f.resolve(group.canisterIds.pii_access_control)));
    mocks.page.mockClear(); mocks.approval.mockClear();
    let release: (value: unknown) => void = () => {};
    mocks.page.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const pending = Promise.all(leases.map(lease => lease.confirm()));
    await vi.waitFor(() => expect(mocks.page).toHaveBeenCalledOnce());
    expect(mocks.approval).toHaveBeenCalledOnce();
    release({ Ok: f.registry });
    await pending;
    await leases[0].confirm();
    expect(mocks.page).toHaveBeenCalledTimes(2);
    expect(mocks.approval).toHaveBeenCalledTimes(2);
  });
  it('refuses all overlapping closers if live approval is revoked, then permits a fresh reviewed read', async () => {
    const f = await setupOpenCloud();
    const leases = await Promise.all(opencloud.groups.map(group => f.resolve(group.canisterIds.pii_access_control)));
    mocks.approval.mockResolvedValueOnce({ Ok: [] });
    const outcomes = await Promise.allSettled(leases.map(lease => lease.confirm()));
    expect(outcomes.every(result => result.status === 'rejected')).toBe(true);
    await expect(leases[0].confirm()).resolves.toBeUndefined();
  });
  it('refuses mismatched independently collected approval even if the registry itself is complete', async () => {
    const f = await setupOpenCloud();
    f.approved.configuration_revision += 1n;
    await expect(f.resolve(opencloud.groups[0].canisterIds.pii_access_control)).rejects.toThrow('not been approved');
  });
  it('uses the pinned OpenCloud registry and live approval for both groups', async () => {
    const f = await setupOpenCloud();
    for (const configured of opencloud.groups) {
      const authority = configured.canisterIds.pii_access_control;
      const lease = await f.resolve(authority);
      expect(lease.context.target.canisterIds.pii_access_control).toBe(authority);
      expect(lease.context.target.canisterIds.identity_access).toBe(opencloud.shared.identity_access);
      expect(lease.context.identity).toBe(f.ctx.identity);
      await lease.confirm();
    }
    expect(mocks.approval).toHaveBeenCalledWith(opencloud.environment);
  });
  it('does not substitute the build pin for current governor approval', async () => {
    const f = await setupOpenCloud();
    mocks.approval.mockResolvedValue({ Ok: [] });
    await expect(f.resolve(opencloud.groups[0].canisterIds.pii_access_control)).rejects.toThrow('not been approved');
  });
  it('rejects a router inventory outside the pinned OpenCloud canisters even with matching approval', async () => {
    const f = await setupOpenCloud();
    const replacement = p(116);
    f.registry.groups[1].domains[0].canister = replacement;
    f.registry.placements[1].domains[0].canister = replacement;
    f.approved.approved_configuration_sha256 = await approvalConfigurationSha256(
      groupApprovalConfiguration(f.registry.groups, f.registry.placements));
    await expect(f.resolve(opencloud.groups[1].canisterIds.pii_access_control)).rejects.toThrow('outside the OpenCloud inventory');
  });
});
