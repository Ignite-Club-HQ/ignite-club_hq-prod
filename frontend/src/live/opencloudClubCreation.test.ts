import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureBackendContext } from './featureRouter';
import { createOpenCloudClub } from './opencloudClubCreation';

const f = vi.hoisted(() => ({
  connect: vi.fn(), registry: vi.fn(), approval: vi.fn(), place: vi.fn(),
  open: vi.fn(), createInGroup: vi.fn(), dispose: vi.fn(), assertCanister: vi.fn(),
}));
const target = { alias: 'opencloud-dev', host: 'https://dev.example', networkKind: 'cloud_engine',
  canisterIds: { shard_router: 'dev-router', club_domain: 'dev-clubs' } };
vi.mock('./opencloudEnvironment', () => ({ opencloudEnvironment: () => target.alias,
  opencloudPinnedTarget: () => target, assertOpenCloudGroupCanister: f.assertCanister }));
vi.mock('./domains', () => ({ connectLiveShardRouter: f.connect }));
vi.mock('./generalActivation', () => ({ liveApprovalStatus: f.approval }));
vi.mock('./groupSessionLive', () => ({ openLiveGroupReadSession: f.open }));

const ctx = { target } as unknown as FeatureBackendContext;
const clubId = '2ed79b64-3005-4554-8490-1a5299acf244';
const group = (id: string, accepting: boolean) => ({ id, accepting, domains: [],
  photo_store: [{ toText: () => `${id}-photos` }] });
const registry = (acceptG2 = false) => ({ Ok: { revision: 12n, configuration_revision: [5n],
  groups: [group('base', true), group('g2', acceptG2)], placements: [{ group_id: 'base' }, { group_id: 'g2' }], next_cursor: [] } });

beforeEach(() => {
  vi.resetAllMocks();
  f.connect.mockResolvedValue({ actor: { read_group_registry_page: f.registry, place_my_new_club: f.place } });
  f.registry.mockResolvedValue(registry());
  f.approval.mockResolvedValue({ active: true });
  f.place.mockResolvedValue({ Ok: { club_id: clubId, group_id: 'base', revision: 13n } });
  f.createInGroup.mockImplementation((_receipt, _domain, create) => create(ctx));
  f.open.mockResolvedValue({ createInGroup: f.createInGroup, dispose: f.dispose });
});

describe('isolated OpenCloud DEV club creation', () => {
  it('uses the DEV router approval and passes the original receipt to a fresh session for one create', async () => {
    const create = vi.fn().mockResolvedValue({ id: clubId });
    await expect(createOpenCloudClub(ctx, clubId, create)).resolves.toEqual({ id: clubId });
    expect(f.approval).toHaveBeenCalledWith(expect.anything(), 'opencloud-dev', expect.objectContaining({ configurationRevision: 5n }));
    expect(f.place).toHaveBeenCalledExactlyOnceWith(clubId, 'opencloud-dev');
    expect(f.place.mock.invocationCallOrder[0]).toBeLessThan(f.open.mock.invocationCallOrder[0]);
    expect(f.createInGroup).toHaveBeenCalledExactlyOnceWith({ clubId, groupId: 'base', revision: 13n }, 'club_domain', create);
    expect(create).toHaveBeenCalledExactlyOnceWith(ctx);
    expect(f.dispose).toHaveBeenCalledTimes(1);
  });

  it('does not contact a non-pinned target', async () => {
    const foreign = { ...ctx, target: { ...ctx.target, host: 'https://other.example' } };
    await expect(createOpenCloudClub(foreign, clubId, vi.fn())).rejects.toThrow('outside');
    expect(f.connect).not.toHaveBeenCalled();
  });

  it('does not reserve if approval is stale or another group is accepting', async () => {
    f.approval.mockRejectedValueOnce(new Error('configuration changed'));
    await expect(createOpenCloudClub(ctx, clubId, vi.fn())).rejects.toThrow('configuration changed');
    f.registry.mockResolvedValue(registry(true));
    await expect(createOpenCloudClub(ctx, clubId, vi.fn())).rejects.toThrow('No approved base group');
    expect(f.place).not.toHaveBeenCalled();
  });

  it('refuses a foreign placement and never falls back to a direct create', async () => {
    f.place.mockResolvedValue({ Ok: { club_id: clubId, group_id: 'g2', revision: 13n } });
    const create = vi.fn();
    await expect(createOpenCloudClub(ctx, clubId, create)).rejects.toThrow('Unexpected OpenCloud club placement');
    expect(f.open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('OpenCloud production placement', () => {
  it('reads the production approval and places exactly once on base', async () => {
    const prod = { ...target, alias: 'opencloud-prod' };
    const env = await import('./opencloudEnvironment');
    const alias = vi.spyOn(env, 'opencloudEnvironment').mockReturnValue('opencloud-prod');
    const pin = vi.spyOn(env, 'opencloudPinnedTarget').mockReturnValue(prod);
    try {
      await expect(createOpenCloudClub(ctx, clubId, vi.fn())).rejects.toThrow('outside');
      expect(f.connect).not.toHaveBeenCalled();
      const prodCtx = { target: prod } as unknown as FeatureBackendContext;
      const closed = registry();
      closed.Ok.groups[0].accepting = false;
      f.registry.mockResolvedValueOnce(closed);
      await expect(createOpenCloudClub(prodCtx, clubId, vi.fn())).rejects.toThrow('No approved base group');
      expect(f.place).not.toHaveBeenCalled();
      await createOpenCloudClub(prodCtx, clubId, vi.fn());
      expect(f.approval).toHaveBeenCalledWith(expect.anything(), 'opencloud-prod', expect.anything());
      expect(f.place).toHaveBeenCalledExactlyOnceWith(clubId, 'opencloud-prod');
      expect(f.createInGroup).toHaveBeenCalledExactlyOnceWith({clubId, groupId:'base',revision:13n}, 'club_domain', expect.any(Function));
    } finally { pin.mockRestore(); alias.mockRestore(); }
  });
});
