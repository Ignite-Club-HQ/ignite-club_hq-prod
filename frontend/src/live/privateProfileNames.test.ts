import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Principal } from "@icp-sdk/core/principal";
import devInventory from '../../../deploy/opencloud/dev.json';
import prodInventory from '../../../deploy/opencloud/prod.json';
import type { FeatureBackendContext } from "./featureRouter";
import { opencloudPinnedTarget } from './opencloudEnvironment';

const mocks = vi.hoisted(() => ({ register: vi.fn(), read: vi.fn(), scopedRead: vi.fn(), keys: vi.fn(), clubKey: vi.fn(), adminKey: vi.fn(), encrypt: vi.fn(), decrypt: vi.fn(), rehearsal: vi.fn(), displays: vi.fn(), grants: vi.fn(), refresh: vi.fn(), lifecycleRead: vi.fn(), adminRead: vi.fn(), adminRefresh: vi.fn(), versionedRows: vi.fn(), versionedKey: vi.fn() }));
vi.mock('./privateProfileSearchMode', () => ({ privateProfileSearchRehearsalEnabled: mocks.rehearsal }));
vi.mock("./domains", () => ({ connectLivePiiAccessControl: vi.fn(async () => ({ actor: { register_pii: mocks.register, get_encrypted_pii_batch: mocks.read, get_private_profile_names_batch: mocks.scopedRead, refresh_private_club_name_lifecycle: mocks.refresh, read_private_club_name_lifecycle: mocks.lifecycleRead, read_private_app_admin_name_lifecycle: mocks.adminRead, refresh_private_app_admin_name_lifecycle: mocks.adminRefresh, read_versioned_club_names: mocks.versionedRows } })) }));
vi.mock('./versionedClubAudience', async importOriginal => ({
  ...await importOriginal<typeof import('./versionedClubAudience')>(),
  connectVersionedClubAudience: async () => ({ open: mocks.versionedKey }),
}));
vi.mock("./piiVetKeys", () => ({ encryptPiiText: mocks.encrypt, fetchPiiVetKeys: mocks.keys, fetchClubNameVetKey: mocks.clubKey, fetchAppAdminNameVetKey: mocks.adminKey, prewarmPiiVerificationKey: vi.fn(), clubNamePiiId: (id: string) => `clubnames:${id}`, appAdminNamePiiId: (generation: bigint) => `appadminnames:${generation}`, appAdminNameGeneration: (scheme: string) => scheme.startsWith('vetkey-app-admin-names-v1:') ? BigInt(scheme.slice('vetkey-app-admin-names-v1:'.length)) : null, CLUB_NAME_SCHEME_PREFIX: 'vetkey-club-names-v1:', APP_ADMIN_NAME_SCHEME_PREFIX: 'vetkey-app-admin-names-v1:' }));
vi.mock('./privateClubNameDisplayMode', () => ({ privateClubNameDisplaysEnabled: () => !!(mocks.displays() || mocks.rehearsal()) }));
vi.mock('./features/membership', () => ({ getLiveMyRoleGrants: mocks.grants }));
vi.mock('./crossGroupClubs', () => ({ grantClubId: (g: { club?: string[] }) => g.club?.[0] ?? null }));
vi.mock("@icp-sdk/vetkeys", () => ({ IbeCiphertext: { deserialize: () => ({ decrypt: mocks.decrypt }) } }));

import { hydratePrivateProfileNames, readPrivateOwnProfileName, preparePrivateOwnProfileName, privateProfileNameReference, refreshPrivateOwnClubNames, refreshPrivateOwnAdminName, schedulePrivateOwnClubNameBackfill, OWN_CLUB_NAME_RETRY_MS, OWN_CLUB_NAME_IN_PLACE_RETRY_MS } from "./privateProfileNames";
import { retirePrivateProfileSession } from './privateProfileSession';

const subject = "mbrvi-lvde7-gdspi-hamp3-nxj43-p4tt6-at6q5-jlbit-eehve-7xqwc-wqe";
const authority = "rrkah-fqaaa-aaaaa-aaaaq-cai";
// @ts-expect-error -- test fixture intentionally narrower than the generated service type
const ctx = { identity: { getPrincipal: () => Principal.fromText(subject) }, target: { host: "https://icp-api.io", canisterIds: { pii_access_control: authority } } } as FeatureBackendContext;
const reference = privateProfileNameReference(authority, subject);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.encrypt.mockResolvedValue(new Uint8Array([9, 8]));
  mocks.register.mockResolvedValue({ Ok: {} });
  mocks.read.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: "display_name", ciphertext: [9, 8] }] });
  mocks.keys.mockResolvedValue(new Map([[subject, "authorized-key"]]));
  mocks.decrypt.mockImplementation(() => new TextEncoder().encode("Paul Cranwell"));
  mocks.rehearsal.mockReturnValue(false);
  mocks.refresh.mockResolvedValue({ Ok: null });
  mocks.adminKey.mockResolvedValue({ generation: 1n, key: 'admin-key' });
  mocks.adminRead.mockResolvedValue({ Ok: { generation: 1n, copy: [] } });
  mocks.adminRefresh.mockImplementation(async (_owner, _original, ciphertext) => ({ Ok: { generation: 1n, copy: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: Array.from(ciphertext) }] } }));
  // The owner has no copy until a create-only refresh succeeds. A returning
  // session can therefore distinguish existing from missing without replay.
  mocks.lifecycleRead.mockImplementation(async (_, club) => {
    const refresh = mocks.refresh.mock.calls.find(call => call[1] === club);
    return { Ok: refresh ? [{
      pii_id: subject, field_id: 'display_name',
      master_key_id: `vetkey-club-names-v1:${club}`,
      ciphertext: Array.from(refresh[3]),
    }] : [] };
  });
});

describe('essential own-name copy maintenance', () => {
  // @ts-expect-error -- test fixture intentionally narrower than the generated service type
  const ctx = { identity: { getPrincipal: () => Principal.fromText(subject) }, target: { host: 'http://localhost:4943', canisterIds: { pii_access_control: authority } } } as FeatureBackendContext;
  const discover = () => Promise.resolve(['club-1', 'club-1', 'club-2']);
  const enable = () => {
    mocks.rehearsal.mockReturnValue(true);
    mocks.read.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9, 8], master_key_id: 'vetkey-ibe-v1' }] });
  };
  it('keeps production unchanged without even starting club discovery', async () => {
    const clubs = vi.fn(discover);
    await refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', clubs);
    expect(clubs).not.toHaveBeenCalled();expect(mocks.read).not.toHaveBeenCalled();expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('refreshes each club once against exact original bytes and verifies all copies', async () => {
    enable();await refreshPrivateOwnClubNames(ctx, ' Paul Cranwell ', discover);
    expect(mocks.refresh.mock.calls).toEqual([
      [Principal.fromText(subject), 'club-1', new Uint8Array([9, 8]), new Uint8Array([9, 8])],
      [Principal.fromText(subject), 'club-2', new Uint8Array([9, 8]), new Uint8Array([9, 8])],
    ]);
    expect(mocks.lifecycleRead).toHaveBeenCalledTimes(4); // discovery and closing readback
    expect(mocks.lifecycleRead).toHaveBeenCalledWith(Principal.fromText(subject), 'club-1', [new Uint8Array([9, 8])]);
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.register).not.toHaveBeenCalled();
  });
  it('does not re-encrypt existing copies or derive a paid personal key on repeat logins', async () => {
    enable();
    mocks.lifecycleRead.mockImplementation(async (_, club) => ({ Ok: [{
      pii_id: subject, field_id:'display_name',
      master_key_id:`vetkey-club-names-v1:${club}`, ciphertext:[12,34,56],
    }] }));
    await refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover);
    expect(mocks.lifecycleRead).toHaveBeenCalledTimes(2);
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.encrypt).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('derives one personal key on first owner repair, then zero on the next sign-in', async () => {
    enable();
    const saved = new Map<string, number[]>();
    mocks.refresh.mockImplementation(async (_owner, club, _original, bytes) => {
      saved.set(club, Array.from(bytes));
      return { Ok: null };
    });
    mocks.lifecycleRead.mockImplementation(async (_owner, club) => {
      const bytes = saved.get(club);
      return { Ok: bytes ? [{
        pii_id: subject, field_id:'display_name',
        master_key_id:`vetkey-club-names-v1:${club}`,
        ciphertext: bytes,
      }] : [] };
    });
    await refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover);
    await refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover);
    expect(saved.size).toBe(2);
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    expect(mocks.encrypt).toHaveBeenCalledTimes(2);
    expect(mocks.lifecycleRead).toHaveBeenCalledTimes(6);
  });
  it('fills only the missing club while retaining an existing random ciphertext', async () => {
    enable();
    mocks.lifecycleRead.mockImplementation(async (_, club) => ({ Ok:
      club === 'club-1' ? [{
        pii_id: subject, field_id:'display_name',
        master_key_id:'vetkey-club-names-v1:club-1', ciphertext:[22,33,44],
      }] : mocks.refresh.mock.calls.some(call => call[1] === 'club-2')
        ? [{pii_id:subject,field_id:'display_name',master_key_id:'vetkey-club-names-v1:club-2',ciphertext:[9,8]}]
        : [],
    }));
    await refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.refresh.mock.calls[0][1]).toBe('club-2');
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.encrypt).toHaveBeenCalledOnce();
    expect(mocks.lifecycleRead).toHaveBeenCalledTimes(4);
  });
  it('starts an independent club copy while another write waits and can reuse the unlocked owner key', async () => {
    enable();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const saved = new Set<string>();
    mocks.refresh.mockImplementation(async (_: unknown, club: string) => {
      if (club === 'club-1') await held;
      saved.add(club);
      return { Ok: null };
    });
    mocks.lifecycleRead.mockImplementation(async (_, club) => ({ Ok: saved.has(club)
      ? [{ pii_id: subject, field_id: 'display_name', master_key_id: `vetkey-club-names-v1:${club}`, ciphertext: [9, 8] }]
      : [] }));
    const run = refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover);
    try {
      await vi.waitFor(() => expect(saved.has('club-2')).toBe(true));
      expect(saved.has('club-1')).toBe(false);
      expect(mocks.keys).toHaveBeenCalledWith(ctx, [subject], 'display_name', {
        fresh: true, retainOwnKey: true, assertActive: expect.any(Function),
      });
    } finally { release(); await run; }
    expect(saved.size).toBe(2);
  });
  it('fails closed on an existing club copy with wrong owner/scheme', async () => {
    enable();
    mocks.lifecycleRead.mockResolvedValue({Ok:[{
      pii_id:subject,field_id:'display_name',
      master_key_id:'vetkey-ibe-v1',ciphertext:[9,8],
    }]});
    await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover)).rejects.toThrow('binding changed');
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.encrypt).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('does not interpret denied owner read as an absent copy to overwrite', async () => {
    enable();mocks.lifecycleRead.mockResolvedValue({Err:'Name owner required'});
    await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover)).rejects.toThrow('Name owner required');
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.keys).not.toHaveBeenCalled();
  });
  it('stops before replica writes when original plaintext differs', async () => {
    enable();mocks.decrypt.mockReturnValue(new TextEncoder().encode('Newer name'));
    await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover)).rejects.toThrow('Original private name changed');expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('propagates unavailable club discovery without original or replica writes', async () => {
    enable();await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', async () => { throw Error('Membership unavailable'); })).rejects.toThrow('Membership unavailable');expect(mocks.read).not.toHaveBeenCalled();expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('rejects target drift during discovery before writes', async () => {
    enable();const changed = { ...ctx, target: { ...ctx.target, canisterIds: { ...ctx.target.canisterIds } } };
    await expect(refreshPrivateOwnClubNames(changed, 'Paul Cranwell', async () => { changed.target.canisterIds.pii_access_control = 'ryjl3-tyaaa-aaaaa-aaaba-cai';return ['club-1']; })).rejects.toThrow('maintenance changed');expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('stops on session retirement during discovery', async () => {
    enable();await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', async () => { retirePrivateProfileSession();return ['club-1']; })).rejects.toThrow('session retired');expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('repeats a write with an unknown outcome using the identical bytes, so the copy still lands', async () => {
    vi.useFakeTimers();
    try {
      enable();mocks.refresh.mockRejectedValueOnce(Error('Unknown commit'));
      mocks.lifecycleRead.mockImplementation(async (_, club) => ({ Ok: mocks.refresh.mock.calls.filter(call => call[1] === club).length > (club === 'club-1' ? 1 : 0) ? [{ pii_id: subject, field_id: 'display_name', master_key_id: `vetkey-club-names-v1:${club}`, ciphertext: Array.from(mocks.refresh.mock.calls.find(call => call[1] === club)![3] as Uint8Array) }] : [] }));
      const run = refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover);
      await vi.advanceTimersByTimeAsync(OWN_CLUB_NAME_IN_PLACE_RETRY_MS[0]);
      await run;
      const club1 = mocks.refresh.mock.calls.filter(call => call[1] === 'club-1');
      expect(club1).toHaveLength(2);
      expect(Array.from(club1[1][3] as Uint8Array)).toEqual(Array.from(club1[0][3] as Uint8Array));
    } finally { vi.useRealTimers(); }
  });
  it.each(['Original name changed', 'Names not released'])('does not replay a club after %s but still shares the name with the other clubs', async message => {
    enable();mocks.refresh.mockRejectedValueOnce(Error(message));await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover)).rejects.toThrow(message);
    expect(mocks.refresh.mock.calls.map(call => call[1])).toEqual(['club-1', 'club-2']);
    expect(mocks.lifecycleRead).toHaveBeenCalledTimes(3); // two checks, closing readback for club-2 only
  });
  it('one club refusing never stops the name reaching the person\'s other clubs', async () => {
    enable();
    mocks.lifecycleRead.mockImplementation(async (_, club) => club === 'club-1' ? { Err: 'Club moved' } : { Ok: mocks.refresh.mock.calls.some(call => call[1] === club) ? [{ pii_id: subject, field_id: 'display_name', master_key_id: `vetkey-club-names-v1:${club}`, ciphertext: [9, 8] }] : [] });
    await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover)).rejects.toThrow('1 of 2 club');
    expect(mocks.refresh.mock.calls.map(call => call[1])).toEqual(['club-2']);
  });
  it('refuses missing or changed closing readback after writes', async () => {
    enable();mocks.lifecycleRead.mockImplementation(async (_, club) => ({
      Ok: mocks.refresh.mock.calls.some(call => call[1] === club) ? [] : [],
    }));await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover)).rejects.toThrow('readback mismatch');expect(mocks.refresh).toHaveBeenCalledTimes(2);
  });
  it('bounds destinations before any crypto or replica mutation', async () => {
    enable();await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', async () => Array(101).fill('club'))).rejects.toThrow('Bounded exact');expect(mocks.encrypt).not.toHaveBeenCalled();expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('refuses remote writes even when the frontend rehearsal switch is enabled', async () => {
    enable();const discover = vi.fn(async () => ['club-1']);
    await expect(refreshPrivateOwnClubNames({ ...ctx, target: { ...ctx.target, host: 'https://icp-api.io' } }, 'Paul Cranwell', discover)).rejects.toThrow('loopback rehearsal target');expect(discover).not.toHaveBeenCalled();expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('retains the save session across preparation and maintenance entry', async () => {
    enable();const { capturePrivateProfileSession } = await import('./privateProfileSession');const saveActive = capturePrivateProfileSession();retirePrivateProfileSession();const discover = vi.fn(async () => ['club-1']);
    await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', discover, saveActive)).rejects.toThrow('session retired');expect(discover).not.toHaveBeenCalled();expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it('stops before verification when session retires during final write', async () => {
    enable();mocks.refresh.mockImplementationOnce(async () => { retirePrivateProfileSession();return { Ok: null }; });await expect(refreshPrivateOwnClubNames(ctx, 'Paul Cranwell', async () => ['club-1'])).rejects.toThrow('session retired');expect(mocks.lifecycleRead).toHaveBeenCalledOnce();
  });
});

describe("private profile name preparation", () => {
  it("encrypts only the caller's own name and confirms decrypted readback", async () => {
    expect(await preparePrivateOwnProfileName(ctx, " Paul Cranwell ")).toBe(reference);
    expect(mocks.encrypt).toHaveBeenCalledWith(ctx, subject, "display_name", "Paul Cranwell");
    expect(mocks.register).toHaveBeenCalledWith(subject, "display_name", new Uint8Array([9, 8]), Principal.fromText(subject));
  });
  it("does not acknowledge or replay an unknown private write", async () => {
    mocks.register.mockRejectedValue(new Error("Unknown reply"));
    await expect(preparePrivateOwnProfileName(ctx, "Paul Cranwell")).rejects.toThrow("Unknown reply");
    expect(mocks.register).toHaveBeenCalledOnce();
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("refuses preparation without exact readback", async () => {
    mocks.decrypt.mockReturnValue(new TextEncoder().encode("Different name"));
    await expect(preparePrivateOwnProfileName(ctx, "Paul Cranwell")).rejects.toThrow("readback");
  });
  it("rejects anonymous ownership before encryption", async () => {
    await expect(preparePrivateOwnProfileName({ ...ctx, identity: { getPrincipal: () => Principal.anonymous() } } as FeatureBackendContext, "Paul")).rejects.toThrow("identity");
    expect(mocks.encrypt).not.toHaveBeenCalled();
  });
  it("does not register ciphertext if the key authority changes during encryption", async () => {
    const changed = { ...ctx, target: { ...ctx.target, canisterIds: { ...ctx.target.canisterIds } } };
    mocks.encrypt.mockImplementation(async () => { changed.target.canisterIds.pii_access_control = "ryjl3-tyaaa-aaaaa-aaaba-cai"; return new Uint8Array([1]); });
    await expect(preparePrivateOwnProfileName(changed, "Paul")).rejects.toThrow("authority changed");
    expect(mocks.register).not.toHaveBeenCalled();
  });
});

describe("authorized name display", () => {
  it('allows a cold own-name key unlock beyond the six-second enrichment deadline', async () => {
    vi.useFakeTimers();
    try {
      mocks.keys.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(new Map([[subject, 'authorized-key']])), 7000)));
      const pending = readPrivateOwnProfileName(ctx, reference);
      await vi.advanceTimersByTimeAsync(7000);
      expect(await pending).toBe('Paul Cranwell');
      expect(mocks.keys).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it('reports an own-name denial without replacing the saved reference or retrying writes', async () => {
    mocks.read.mockResolvedValue({ Err: 'Access denied' });
    await expect(readPrivateOwnProfileName(ctx, reference)).rejects.toThrow('Access denied');
    expect(mocks.keys).not.toHaveBeenCalled(); expect(mocks.register).not.toHaveBeenCalled();
  });
  it('never guesses a different original authority for an own-name unlock', async () => {
    await expect(readPrivateOwnProfileName(ctx, privateProfileNameReference('ryjl3-tyaaa-aaaaa-aaaba-cai', subject))).rejects.toThrow('authority');
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it('retires a stalled own-name read at thirty seconds and prevents late key derivation', async () => {
    vi.useFakeTimers();
    try {
      let release: (value: unknown) => void = () => {};
      mocks.read.mockImplementation(() => new Promise(resolve => { release = resolve; }));
      const pending = readPrivateOwnProfileName(ctx, reference);
      const rejected = expect(pending).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(30000); await rejected;
      release({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9] }] });
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.keys).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('uses one shared key for club rows with a single membership-checked read', async () => {
    const audience = { kind: 'club' as const, authority: Principal.fromText(authority), resource: 'club-1', profile_revision: 0n };
    mocks.scopedRead.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9], master_key_id: 'vetkey-club-names-v1:club-1' }] });
    mocks.clubKey.mockResolvedValue('club-key');
    expect((await hydratePrivateProfileNames(ctx, [{ display_name: reference }], { audience }))[0].display_name).toBe('Paul Cranwell');
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.clubKey).toHaveBeenCalledWith(ctx, [subject], audience, expect.any(Function));
    expect(mocks.scopedRead).toHaveBeenCalledTimes(1);
  });
  it('refuses a removed member on their next unlock even with a saved club key', async () => {
    const audience = { kind: 'club' as const, authority: Principal.fromText(authority), resource: 'club-1', profile_revision: 0n };
    mocks.scopedRead.mockResolvedValueOnce({ Err: 'Membership removed' });
    mocks.clubKey.mockResolvedValue('cached-club-key');
    await expect(hydratePrivateProfileNames(ctx, [{ display_name: reference }], { audience })).rejects.toThrow('Membership removed');
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });
  it.each(['family', 'competition', 'guardian_search'] as const)('rejects a shared club ciphertext in a %s audience', async kind => {
    mocks.scopedRead.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9], master_key_id: 'vetkey-club-names-v1:club-1' }] });
    await expect(hydratePrivateProfileNames(ctx, [{ display_name: reference }], { audience: { kind, authority: Principal.fromText(authority), resource: 'club-1', profile_revision: 0n } })).rejects.toThrow('key scope');
    expect(mocks.clubKey).not.toHaveBeenCalled();
  });
  it('rejects a held read when the global session retires with its old context unchanged', async () => {
    let release: (value: unknown) => void = () => {};
    mocks.read.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const pending = hydratePrivateProfileNames(ctx, [{ display_name: reference }]);
    await vi.waitFor(() => expect(mocks.read).toHaveBeenCalled());
    retirePrivateProfileSession();
    release({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9] }] });
    await expect(pending).rejects.toThrow('session retired');
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });
  it.each(['club', 'family', 'competition', 'league', 'guardian_search'] as const)('withholds %s names when final authority confirmation changes after decryption', async kind => {
    const audience = { kind, authority: Principal.fromText(authority), resource: 'exact-resource', profile_revision: 7n };
    mocks.scopedRead.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9] }] });
    let release: (() => void) | undefined;
    let drifted = false;
    const confirm = vi.fn(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      if (drifted) throw new Error('Original authority inventory changed');
    });
    const pending = hydratePrivateProfileNames(ctx, [{ display_name: reference }], {
      audience, resolveAuthority: async () => ({ context: ctx, confirm }),
    });
    const rejected = expect(pending).rejects.toThrow('Original authority inventory changed');
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(mocks.decrypt).toHaveBeenCalled();
    drifted = true;
    release?.();
    await rejected;
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it.each(['club', 'family', 'competition', 'league', 'guardian_search'] as const)('carries exact %s audience to ciphertext and fresh-key reads without generic fallback', async kind => {
    const audience = {kind,authority:Principal.fromText(authority),resource:'child-1',profile_revision:7n};
    mocks.scopedRead.mockResolvedValue({Ok:[{pii_id:subject,field_id:'display_name',ciphertext:[9,8]}]});
    expect((await hydratePrivateProfileNames(ctx,[{display_name:reference}],{audience}))[0].display_name).toBe('Paul Cranwell');
    expect(mocks.scopedRead).toHaveBeenCalledWith([subject],audience);
    expect(mocks.keys).toHaveBeenCalledWith(ctx,[subject],'display_name',{fresh:true,assertActive:expect.any(Function),audience});
    expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.register).not.toHaveBeenCalled();
  });
  it('refuses denied audience reads rather than reporting an empty successful search', async()=>{
    mocks.scopedRead.mockResolvedValue({Err:'Guardian removed'});
    await expect(hydratePrivateProfileNames(ctx,[{display_name:reference}],{audience:{kind:'guardian_search',authority:Principal.fromText(authority),resource:'child-1',profile_revision:7n}})).rejects.toThrow('Guardian removed');
    expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.keys).not.toHaveBeenCalled();
  });
  it('refuses missing original-authority evidence in scoped search',async()=>{
    const foreign=privateProfileNameReference('ryjl3-tyaaa-aaaaa-aaaba-cai',subject);
    await expect(hydratePrivateProfileNames(ctx,[{display_name:foreign}],{audience:{kind:'club',authority:Principal.fromText(authority),resource:'club-1',profile_revision:0n}})).rejects.toThrow('unverified');
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("does not display a private reference belonging to a different returned principal", async () => {
    expect(await hydratePrivateProfileNames(ctx, [{ principal: Principal.fromText(authority), display_name: reference }])).toEqual([{principal:Principal.fromText(authority),display_name:null}]);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it.each([
    [{pii_id:authority,field_id:"display_name",ciphertext:[9]}],
    [{pii_id:subject,field_id:"email",ciphertext:[9]}],
    [{pii_id:subject,field_id:"display_name",ciphertext:[9]},{pii_id:subject,field_id:"display_name",ciphertext:[9]}],
  ])("refuses foreign, wrong-field and duplicated encrypted records", async rows => {
    mocks.read.mockResolvedValue({Ok:rows});
    expect(await hydratePrivateProfileNames(ctx,[{display_name:reference}])).toEqual([{display_name:null}]);
    expect(mocks.keys).not.toHaveBeenCalled();
  });
  it("leaves legacy names and avatars intact without network work", async () => {
    const row = { display_name: "Paul Cranwell", avatar_ref: ["avatar"] };
    expect(await hydratePrivateProfileNames(ctx, [row])).toEqual([row]);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("deduplicates private names and preserves each row's metadata", async () => {
    expect(await hydratePrivateProfileNames(ctx, [{ id: "one", display_name: reference }, { id: "two", display_name: reference }])).toEqual([
      { id: "one", display_name: "Paul Cranwell" }, { id: "two", display_name: "Paul Cranwell" },
    ]);
    expect(mocks.read).toHaveBeenCalledOnce();
    expect(mocks.read.mock.calls[0][0]).toEqual([subject]);
    expect(mocks.keys).toHaveBeenCalledWith(ctx, [subject], "display_name", { fresh: true, assertActive: expect.any(Function) });
  });
  it("never substitutes another group's PII authority", async () => {
    const foreign = privateProfileNameReference("ryjl3-tyaaa-aaaaa-aaaba-cai", subject);
    expect(await hydratePrivateProfileNames(ctx, [{ display_name: foreign }])).toEqual([{ display_name: null }]);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("keeps unreadable private names neutral without exposing their reference", async () => {
    mocks.keys.mockResolvedValue(new Map());
    expect(await hydratePrivateProfileNames(ctx, [{ display_name: reference }])).toEqual([{ display_name: null }]);
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });
  it("does not reuse another account's decrypted results", async () => {
    await hydratePrivateProfileNames(ctx, [{ display_name: reference }]);
    mocks.read.mockResolvedValue({ Ok: [] });
    const other = { ...ctx, identity: { getPrincipal: () => Principal.fromText(authority) } } as FeatureBackendContext;
    expect(await hydratePrivateProfileNames(other, [{ display_name: reference }])).toEqual([{ display_name: null }]);
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });
  it("bounds stalled reads and discards late decryption without caching", async () => {
    vi.useFakeTimers();
    try {
      mocks.read.mockReturnValue(new Promise(() => {}));
      const pending = hydratePrivateProfileNames(ctx, [{ display_name: reference }]);
      await vi.advanceTimersByTimeAsync(6000);
      expect(await pending).toEqual([{ display_name: null }]);
    } finally { vi.useRealTimers(); }
  });
  it("never renders a malformed or future-version private reference", async () => {
    expect(await hydratePrivateProfileNames(ctx, [{ display_name: "pii-display-name:v2:secret" }])).toEqual([{ display_name: null }]);
    expect(mocks.read).not.toHaveBeenCalled();
  });
});



afterEach(() => {
  // Owner copy repairs are scheduled in the background. Retire them before
  // the next test reuses the actor mocks.
  retirePrivateProfileSession();
  vi.unstubAllEnvs();
});
describe('shared-club names with original-name fallback for missing copies', () => {
  const g2Club = 'yfwyv-nyaaa-aaaal-qxpyq-cai';
  const g1Original = 'iui5p-aaaaa-aaaal-qxllq-cai';
  const g1Reference = privateProfileNameReference(g1Original, subject);
  const makeCtx = () => ({ ...ctx, target: { ...ctx.target, provider: 'icp' as const, canisterIds: {
    ...ctx.target.canisterIds,
    identity_access: 'mq2sj-fiaaa-aaaal-qxlqa-cai', club_domain: g2Club,
    pii_access_control: g1Original,
  } } } as FeatureBackendContext);
  const clubScope = {kind: 'club' as const,
    authority: Principal.fromText(g2Club), resource: '177f8c01-3617-402a-aedd-5c5c17ccfde1', profile_revision: 0n};
  it('decrypts the club ciphertext with one shared club key and no personal key derivations', async () => {
    vi.stubEnv('IGNITE_LIVE_SHARED_CLUB_NAMES','1');
    const row = {pii_id: subject, field_id:'display_name', master_key_id:'vetkey-club-names-v1:177f8c01-3617-402a-aedd-5c5c17ccfde1',ciphertext:[9,8]};
    mocks.scopedRead.mockResolvedValue({Ok:[row]});
    mocks.clubKey.mockResolvedValue('one-club-key');
    const result=await hydratePrivateProfileNames(makeCtx(),[{display_name:g1Reference}],{audience:clubScope});
    expect(result[0].display_name).toBe('Paul Cranwell');
    expect(mocks.clubKey).toHaveBeenCalledOnce();
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.scopedRead).toHaveBeenCalledTimes(1); // one membership-checked read
    expect(mocks.decrypt).toHaveBeenCalledWith('one-club-key');
  });
  it.each(['opencloud-dev', 'opencloud-prod'])('waits for an authorised shared copy before requesting a paid key on %s', async environment => {
    vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', environment);
    vi.stubEnv('IGNITE_LIVE_SHARED_CLUB_NAMES', '1');
    let finish!: (value: unknown) => void;
    const ciphertext = new Promise(resolve => { finish = resolve; });
    mocks.scopedRead.mockReturnValue(ciphertext);
    mocks.clubKey.mockResolvedValue('one-club-key');
    try {
      const pending = hydratePrivateProfileNames(makeCtx(), [{ display_name: g1Reference }], { audience: clubScope });
      await vi.waitFor(() => expect(mocks.scopedRead).toHaveBeenCalledOnce());
      expect(mocks.clubKey).not.toHaveBeenCalled();
      finish({ Ok: [{
        pii_id: subject, field_id: 'display_name',
        master_key_id: `vetkey-club-names-v1:${clubScope.resource}`, ciphertext: [9, 8],
      }] });
      expect((await pending)[0].display_name).toBe('Paul Cranwell');
      expect(mocks.clubKey).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('shows the original encrypted name to a regular club member when its shared copy is missing', async () => {
    vi.stubEnv('IGNITE_LIVE_SHARED_CLUB_NAMES','1');
    mocks.scopedRead.mockResolvedValue({Ok:[{
      pii_id:subject,field_id:'display_name',master_key_id:'vetkey-ibe-v1',ciphertext:[9],
    }]});
    const rows = await hydratePrivateProfileNames(makeCtx(),[{display_name:g1Reference}],{audience:clubScope});
    expect(rows[0].display_name).toBe('Paul Cranwell');
    expect(mocks.keys).toHaveBeenCalledWith(expect.anything(), [subject], 'display_name', {
      fresh: true, assertActive: expect.any(Function), audience: clubScope,
    });
    expect(mocks.decrypt).toHaveBeenCalled();
    expect(mocks.clubKey).not.toHaveBeenCalled();
  });
  it('allows any enforced ICP club a 60s ciphertext deadline, not the legacy 6s limit', async () => {
    vi.useFakeTimers();
    try {
      vi.stubEnv('IGNITE_LIVE_SHARED_CLUB_NAMES','1');
      mocks.scopedRead.mockImplementation(() => new Promise(() => {}));
      const pending=hydratePrivateProfileNames(makeCtx(),[{display_name:g1Reference}],{audience:clubScope});
      const rejection=expect(pending).rejects.toThrow('Private team-name ciphertext timed out.');
      await vi.advanceTimersByTimeAsync(20_000);
      // The reader is still waiting at 6s; no keys are ever derived from a
      // stalled ciphertext read.
      expect(mocks.keys).not.toHaveBeenCalled();
      expect(mocks.clubKey).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(101_000);
      await rejection;
      expect(mocks.keys).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('uses the original name only under the second club’s own exact authorization', async () => {
    vi.stubEnv('IGNITE_LIVE_SHARED_CLUB_NAMES','1');
    const alternate={...clubScope,resource:'another-club'};
    mocks.scopedRead.mockResolvedValue({Ok:[{
      pii_id:subject,field_id:'display_name',master_key_id:'vetkey-ibe-v1',ciphertext:[9],
    }]});
    const rows = await hydratePrivateProfileNames(makeCtx(),[{display_name:g1Reference}],{audience:alternate});
    expect(rows[0].display_name).toBe('Paul Cranwell');
    expect(mocks.scopedRead).toHaveBeenCalledWith([subject], alternate);
    expect(mocks.keys).toHaveBeenCalledWith(expect.anything(), [subject], 'display_name', {
      fresh: true, assertActive: expect.any(Function), audience: alternate,
    });
  });
  it('refuses a team-individual key fallback under universal club-key enforcement', async () => {
    vi.stubEnv('IGNITE_LIVE_SHARED_CLUB_NAMES','1');
    mocks.scopedRead.mockResolvedValue({Ok:[{
      pii_id:subject,field_id:'display_name',master_key_id:'vetkey-ibe-v1',ciphertext:[9],
    }]});
    await expect(hydratePrivateProfileNames(makeCtx(),[{display_name:g1Reference}],
      {audience:{...clubScope,kind:'team',resource:'team-from-club'}}))
      .rejects.toThrow('owning club key');
    expect(mocks.keys).not.toHaveBeenCalled();
  });
  it('pinned DEV and PROD can read a missing copy through the original name even with the build flag off', async () => {
    vi.stubEnv('IGNITE_LIVE_SHARED_CLUB_NAMES','0');
    mocks.scopedRead.mockResolvedValue({Ok:[{
      pii_id:subject,field_id:'display_name',master_key_id:'vetkey-ibe-v1',ciphertext:[9],
    }]});
    const rows = await hydratePrivateProfileNames(makeCtx(),[{display_name:g1Reference}],{audience:clubScope});
    expect(rows[0].display_name).toBe('Paul Cranwell');
    expect(mocks.keys).toHaveBeenCalledOnce();
  });
  it('partial roster mode also resolves a member whose club copy is missing', async () => {
    mocks.scopedRead.mockResolvedValue({Ok:[{
      pii_id:subject,field_id:'display_name',master_key_id:'vetkey-ibe-v1',ciphertext:[9],
    }]});
    const rows = await hydratePrivateProfileNames(makeCtx(),[{display_name:g1Reference}],{audience:clubScope, partialNames:true});
    expect(rows[0].display_name).toBe('Paul Cranwell');
    expect(rows[0].name_error).toBeUndefined();
    expect(mocks.keys).toHaveBeenCalledOnce();
  });
  it('roster partial mode reports a server refusal per member', async () => {
    mocks.scopedRead.mockResolvedValue({Err:'Configured private-name service required'});
    const rows = await hydratePrivateProfileNames(makeCtx(),[{display_name:g1Reference}],{audience:clubScope, partialNames:true});
    expect(rows[0].display_name).toBeNull();
    expect(rows[0].name_error).toContain('Configured private-name service required');
  });
});

describe('recent OpenCloud club names', () => {
  function setup(inventory: typeof devInventory | typeof prodInventory = devInventory) {
    const ids = { ...inventory.shared } as Record<string, string>;
    for (const group of inventory.groups) {
      for (const [service, id] of Object.entries(group.canisterIds)) ids[`${group.id}_${service}`] = id;
    }
    vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', inventory.environment);
    vi.stubEnv('IGNITE_LIVE_OPENCLOUD_IDS_JSON', JSON.stringify(ids));
    vi.stubEnv('IGNITE_LIVE_ICP_HOST', inventory.apiHost);
    const target = { ...ctx.target, ...opencloudPinnedTarget()!, provider: 'icp' as const, networkKind: 'cloud_engine' as const };
    const reader = { ...ctx, target };
    const profiles = [{ display_name: privateProfileNameReference(ids.g1_pii_access_control, subject) }];
    const audience = { kind: 'club' as const, resource: 'club-1', authority: Principal.fromText(ids.g1_club_domain), profile_revision: 0n };
    const row = { pii_id: subject, field_id: 'display_name', ciphertext: [9], master_key_id: 'vetkey-ibe-v1' };
    mocks.scopedRead.mockResolvedValue({ Ok: [row] });
    return { reader, profiles, audience, row };
  }

  it.each([devInventory, prodInventory])('repairs a missing roster copy and reuses the shared key in $environment', async inventory => {
    const { reader, profiles, audience, row } = setup(inventory);
    const localCopy = { ...row, master_key_id: 'vetkey-club-names-v1:club-1', ciphertext: [9, 8] };
    let saved = false;
    mocks.read.mockResolvedValue({ Ok: [row] });
    mocks.grants.mockResolvedValue([{ club: ['club-1'] }, { club: ['other-club'] }]);
    mocks.lifecycleRead.mockImplementation(async () => ({ Ok: saved ? [localCopy] : [] }));
    mocks.refresh.mockImplementation(async () => { saved = true; return { Ok: null }; });
    mocks.scopedRead.mockImplementation(async () => ({ Ok: [saved ? localCopy : row] }));

    await Promise.all([
      hydratePrivateProfileNames(reader, profiles, { audience }),
      hydratePrivateProfileNames(reader, profiles, { audience }),
    ]);
    await vi.waitFor(() => expect(mocks.lifecycleRead).toHaveBeenCalledTimes(2));
    expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith(
      Principal.fromText(subject), 'club-1', new Uint8Array([9]), new Uint8Array([9, 8]),
    );
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.grants).toHaveBeenCalledOnce();

    const peer = { ...reader, identity: { ...reader.identity, getPrincipal: () => Principal.fromText(authority) } };
    mocks.clubKey.mockResolvedValue('shared-key');
    expect((await hydratePrivateProfileNames(peer, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');
    expect(mocks.clubKey).toHaveBeenCalledOnce();
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it('reuses the exact name already unlocked at sign-in to create club copies', async () => {
    const { reader, profiles, row } = setup();
    // An already-ready admin copy keeps this test focused on club writes.
    mocks.adminRead.mockResolvedValue({ Ok: { generation: 1n, copy: [{
      ...row, master_key_id: 'vetkey-app-admin-names-v1:1',
    }] } });
    mocks.read.mockResolvedValue({ Ok: [row] });
    mocks.grants.mockResolvedValue([{ club: ['club-1'] }]);
    expect(await readPrivateOwnProfileName(reader, profiles[0].display_name)).toBe('Paul Cranwell');
    await vi.waitFor(() => expect(mocks.lifecycleRead).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(mocks.keys).toHaveBeenCalledOnce();
  });

  it('retires roster copy repair when the owner signs out during discovery', async () => {
    const { reader, profiles, audience, row } = setup();
    let reply!: (value: { club: string[] }[]) => void;
    mocks.grants.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
    mocks.read.mockResolvedValue({ Ok: [row] });
    await hydratePrivateProfileNames(reader, profiles, { audience });
    await vi.waitFor(() => expect(mocks.grants).toHaveBeenCalledOnce());
    retirePrivateProfileSession();
    reply([{ club: ['club-1'] }]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mocks.lifecycleRead).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it.each(['other member', 'removed membership', 'new original name', 'different club authority'] as const)(
    'does not automatically write a roster copy for %s', async testCase => {
      const { reader, profiles, audience, row } = setup();
      const identity = testCase === 'other member'
        ? { ...reader.identity, getPrincipal: () => Principal.fromText(authority) }
        : reader.identity;
      mocks.grants.mockResolvedValue(testCase === 'removed membership' ? [] : [{ club: ['club-1'] }]);
      mocks.read.mockResolvedValue({ Ok: [{ ...row, ciphertext: [99] }] });
      const scope = testCase === 'different club authority'
        ? { ...audience, authority: Principal.fromText(devInventory.groups[1].canisterIds.club_domain) }
        : audience;
      await hydratePrivateProfileNames({ ...reader, identity }, profiles, { audience: scope });
      if (testCase === 'removed membership' || testCase === 'new original name') {
        await vi.waitFor(() => expect(mocks.grants).toHaveBeenCalledOnce());
      }
      if (testCase === 'new original name') {
        await vi.waitFor(() => expect(mocks.lifecycleRead).toHaveBeenCalledOnce());
      }
      expect(mocks.refresh).not.toHaveBeenCalled();
      expect(mocks.keys).toHaveBeenCalledOnce();
    },
  );

  it.each([devInventory, prodInventory])('repairs a missing roster copy and reuses the shared key in $environment', async inventory => {
    const { reader, profiles, audience, row } = setup(inventory);
    const localCopy = { ...row, master_key_id: 'vetkey-club-names-v1:club-1', ciphertext: [9, 8] };
    let saved = false;
    mocks.read.mockResolvedValue({ Ok: [row] });
    mocks.grants.mockResolvedValue([{ club: ['club-1'] }, { club: ['other-club'] }]);
    mocks.lifecycleRead.mockImplementation(async () => ({ Ok: saved ? [localCopy] : [] }));
    mocks.refresh.mockImplementation(async () => { saved = true; return { Ok: null }; });
    mocks.scopedRead.mockImplementation(async () => ({ Ok: [saved ? localCopy : row] }));

    await Promise.all([
      hydratePrivateProfileNames(reader, profiles, { audience }),
      hydratePrivateProfileNames(reader, profiles, { audience }),
    ]);
    await vi.waitFor(() => expect(mocks.lifecycleRead).toHaveBeenCalledTimes(2));
    expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith(
      Principal.fromText(subject), 'club-1', new Uint8Array([9]), new Uint8Array([9, 8]),
    );
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.grants).toHaveBeenCalledOnce();

    const peer = { ...reader, identity: { ...reader.identity, getPrincipal: () => Principal.fromText(authority) } };
    mocks.clubKey.mockResolvedValue('shared-key');
    expect((await hydratePrivateProfileNames(peer, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');
    expect(mocks.clubKey).toHaveBeenCalledOnce();
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it('reuses the exact name already unlocked at sign-in to create club copies', async () => {
    const { reader, profiles, row } = setup();
    // An already-ready admin copy keeps this test focused on club writes.
    mocks.adminRead.mockResolvedValue({ Ok: { generation: 1n, copy: [{
      ...row, master_key_id: 'vetkey-app-admin-names-v1:1',
    }] } });
    mocks.read.mockResolvedValue({ Ok: [row] });
    mocks.grants.mockResolvedValue([{ club: ['club-1'] }]);
    expect(await readPrivateOwnProfileName(reader, profiles[0].display_name)).toBe('Paul Cranwell');
    await vi.waitFor(() => expect(mocks.lifecycleRead).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(mocks.keys).toHaveBeenCalledOnce();
  });

  it('retires roster copy repair when the owner signs out during discovery', async () => {
    const { reader, profiles, audience, row } = setup();
    let reply!: (value: { club: string[] }[]) => void;
    mocks.grants.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
    mocks.read.mockResolvedValue({ Ok: [row] });
    await hydratePrivateProfileNames(reader, profiles, { audience });
    await vi.waitFor(() => expect(mocks.grants).toHaveBeenCalledOnce());
    retirePrivateProfileSession();
    reply([{ club: ['club-1'] }]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mocks.lifecycleRead).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it.each(['other member', 'removed membership', 'new original name', 'different club authority'] as const)(
    'does not automatically write a roster copy for %s', async testCase => {
      const { reader, profiles, audience, row } = setup();
      const identity = testCase === 'other member'
        ? { ...reader.identity, getPrincipal: () => Principal.fromText(authority) }
        : reader.identity;
      mocks.grants.mockResolvedValue(testCase === 'removed membership' ? [] : [{ club: ['club-1'] }]);
      mocks.read.mockResolvedValue({ Ok: [{ ...row, ciphertext: [99] }] });
      const scope = testCase === 'different club authority'
        ? { ...audience, authority: Principal.fromText(devInventory.groups[1].canisterIds.club_domain) }
        : audience;
      await hydratePrivateProfileNames({ ...reader, identity }, profiles, { audience: scope });
      if (testCase === 'removed membership' || testCase === 'new original name') {
        await vi.waitFor(() => expect(mocks.grants).toHaveBeenCalledOnce());
      }
      if (testCase === 'new original name') {
        await vi.waitFor(() => expect(mocks.lifecycleRead).toHaveBeenCalledOnce());
      }
      expect(mocks.refresh).not.toHaveBeenCalled();
      expect(mocks.keys).toHaveBeenCalledOnce();
    },
  );

  it.each([devInventory, prodInventory])('reuses a missing-copy name in $environment only after re-reading its authorised ciphertext', async inventory => {
    const { reader, profiles, audience } = setup(inventory);
    for (let count = 0; count < 3; count++) {
      expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');
    }
    expect(mocks.scopedRead).toHaveBeenCalledTimes(3);
    expect(mocks.keys).toHaveBeenCalledOnce();
    mocks.scopedRead.mockResolvedValue({ Err: 'Club membership required' });
    await expect(hydratePrivateProfileNames(reader, profiles, { audience })).rejects.toThrow('Club membership required');
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.decrypt).toHaveBeenCalledOnce();
  });

  it('reuses an authorised fallback during a short return visit and expires it after one hour', async () => {
    const { reader, profiles, audience, row } = setup();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');

      clock.mockReturnValue(start + 45 * 60_000);
      expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');
      expect(mocks.scopedRead).toHaveBeenCalledTimes(2);
      const requestsOnReturn = mocks.keys.mock.calls.length;

      clock.mockReturnValue(start + 50 * 60_000);
      mocks.scopedRead.mockResolvedValueOnce({ Err: 'Club membership required' });
      await expect(hydratePrivateProfileNames(reader, profiles, { audience })).rejects.toThrow('Club membership required');
      expect(mocks.keys).toHaveBeenCalledTimes(requestsOnReturn);

      clock.mockReturnValue(start + 61 * 60_000);
      mocks.scopedRead.mockResolvedValue({ Ok: [row] });
      expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');
      expect(mocks.keys.mock.calls.length - requestsOnReturn).toBe(1);
      expect(requestsOnReturn).toBe(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('switches to a newly published shared copy without a second individual request', async () => {
    const { reader, profiles, audience, row } = setup();
    mocks.scopedRead.mockResolvedValueOnce({ Ok: [row] });
    mocks.scopedRead.mockResolvedValueOnce({ Ok: [{ ...row, master_key_id: 'vetkey-club-names-v1:club-1' }] });
    mocks.keys.mockRejectedValueOnce(new Error('Existing club name copy requires shared-key relay'));
    mocks.clubKey.mockResolvedValueOnce('shared-key');

    expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');
    expect(mocks.scopedRead).toHaveBeenCalledTimes(2);
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.clubKey).toHaveBeenCalledOnce();
  });

  it('uses the verified own name for a missing club copy only after the exact authorised ciphertext is returned', async () => {
    const { reader, profiles, audience, row } = setup();
    mocks.read.mockResolvedValue({ Ok: [row] });
    await readPrivateOwnProfileName(reader, profiles[0].display_name, { scheduleBackfill: false });
    await readPrivateOwnProfileName(reader, profiles[0].display_name, { scheduleBackfill: false });
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.keys).toHaveBeenCalledOnce();

    expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');
    expect(mocks.scopedRead).toHaveBeenCalledOnce();
    expect(mocks.keys).toHaveBeenCalledOnce();

    mocks.scopedRead.mockResolvedValueOnce({ Err: 'Club membership required' });
    await expect(hydratePrivateProfileNames(reader, profiles, { audience })).rejects.toThrow('Club membership required');
    expect(mocks.keys).toHaveBeenCalledOnce();

    mocks.scopedRead.mockResolvedValueOnce({ Ok: [{ ...row, ciphertext: [99] }] });
    await hydratePrivateProfileNames(reader, profiles, { audience });
    expect(mocks.keys).toHaveBeenCalledTimes(2);
  });

  it('shares a simultaneous fallback key request only after each club reader is authorised', async () => {
    const { reader, profiles, audience, row } = setup();
    let deliver!: (value: Map<string, string>) => void;
    mocks.keys.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    const first = hydratePrivateProfileNames(reader, profiles, { audience });
    await vi.waitFor(() => expect(mocks.keys).toHaveBeenCalledOnce());
    const second = hydratePrivateProfileNames(reader, profiles, { audience });
    await vi.waitFor(() => expect(mocks.scopedRead).toHaveBeenCalledTimes(2));
    expect(mocks.keys).toHaveBeenCalledOnce();

    mocks.scopedRead.mockResolvedValueOnce({ Err: 'Club membership required' });
    await expect(hydratePrivateProfileNames(reader, profiles, { audience })).rejects.toThrow('Club membership required');
    expect(mocks.keys).toHaveBeenCalledOnce();
    deliver(new Map([[row.pii_id, 'shared-in-flight-key']]));
    for (const result of await Promise.all([first, second])) expect(result[0].display_name).toBe('Paul Cranwell');
    expect(mocks.keys).toHaveBeenCalledOnce();
  });

  it.each([false, true])('shares overlapping roster derivations and isolates a failed batch (fails: %s)', async fails => {
    const { reader, audience, row } = setup();
    const ids = [row.pii_id, ...[61, 62].map(value => Principal.fromUint8Array(Uint8Array.of(value, 1)).toText())];
    const profile = (id: string) => ({ display_name: privateProfileNameReference(reader.target.canisterIds.pii_access_control, id) });
    mocks.scopedRead.mockImplementation(async (subjects: string[]) => ({ Ok: subjects.map(id => ({ ...row, pii_id: id })) }));
    let deliver!: () => void;
    mocks.keys.mockImplementationOnce((_ctx, subjects: string[]) => new Promise((resolve, reject) => {
      deliver = () => {
        if (fails) reject(new Error('Club name copy changed in the first roster'));
        else resolve(new Map(subjects.map(id => [id, 'fixture-key'])));
      };
    })).mockImplementation(async (_ctx, subjects: string[]) => new Map(subjects.map(id => [id, 'fixture-key'])));

    const first = hydratePrivateProfileNames(reader, ids.slice(0, 2).map(profile), { audience });
    const firstResult = fails ? expect(first).rejects.toThrow('Club name copy changed') : first.then(result => {
      expect(result.map(item => item.display_name)).toEqual(['Paul Cranwell', 'Paul Cranwell']);
    });
    await vi.waitFor(() => expect(mocks.keys).toHaveBeenCalledOnce());
    const second = hydratePrivateProfileNames(reader, ids.slice(1).map(profile), { audience });
    await vi.waitFor(() => expect(mocks.keys).toHaveBeenCalledTimes(2));
    expect(mocks.scopedRead).toHaveBeenCalledTimes(2);
    expect(mocks.keys.mock.calls.map(call => call[1])).toEqual([ids.slice(0, 2), ids.slice(2)]);
    deliver();
    await firstResult;
    expect((await second).map(item => item.display_name)).toEqual(['Paul Cranwell', 'Paul Cranwell']);
    expect(mocks.keys.mock.calls.map(call => call[1])).toEqual(fails
      ? [ids.slice(0, 2), ids.slice(2), ids.slice(1, 2)]
      : [ids.slice(0, 2), ids.slice(2)]);
  });

  it('isolates the cached display by club, account, ciphertext revision and sign-in', async () => {
    const { reader, profiles, audience, row } = setup();
    await hydratePrivateProfileNames(reader, profiles, { audience });
    await hydratePrivateProfileNames(reader, profiles, { audience: { ...audience, resource: 'club-2' } });
    const nextReader = { ...reader, identity: { ...reader.identity, getPrincipal: () => Principal.fromUint8Array(Uint8Array.of(41, 1)) } };
    await hydratePrivateProfileNames(nextReader, profiles, { audience });
    expect(mocks.keys).toHaveBeenCalledTimes(3);
    mocks.scopedRead.mockResolvedValue({ Ok: [{ ...row, ciphertext: [10] }] });
    mocks.decrypt.mockReturnValue(new TextEncoder().encode('Updated name'));
    expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Updated name');
    expect(mocks.keys).toHaveBeenCalledTimes(4);
    retirePrivateProfileSession();
    await hydratePrivateProfileNames(reader, profiles, { audience });
    expect(mocks.keys).toHaveBeenCalledTimes(5);
  });

  it('switches to the encrypted club copy when the owner fills it', async () => {
    const { reader, profiles, audience, row } = setup();
    await hydratePrivateProfileNames(reader, profiles, { audience });
    mocks.scopedRead.mockResolvedValue({ Ok: [{ ...row, master_key_id: 'vetkey-club-names-v1:club-1' }] });
    mocks.clubKey.mockResolvedValue('shared-club-key');
    expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.decrypt).toHaveBeenLastCalledWith('shared-club-key');
  });

  it('skips the legacy read when current club copies cover every sender', async () => {
    const { reader, profiles, audience } = setup();
    vi.stubEnv('IGNITE_LIVE_DEV_VERSIONED_NAMES', '1');
    mocks.versionedRows.mockResolvedValue({ Ok: [{ subject: Principal.fromText(subject), epoch: 1n, ciphertext: [7] }] });
    mocks.versionedKey.mockResolvedValue({ decrypt: async () => new TextEncoder().encode('Current name') });
    expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Current name');
    expect(mocks.versionedRows).toHaveBeenCalledWith([subject], audience);
    expect(mocks.scopedRead).not.toHaveBeenCalled();
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.clubKey).not.toHaveBeenCalled();
  });

  it('reads legacy ciphertext only for senders without a readable current copy', async () => {
    const { reader, profiles, audience, row } = setup();
    const other = Principal.fromUint8Array(Uint8Array.of(41, 1)).toText();
    const otherProfile = { display_name: privateProfileNameReference(reader.target.canisterIds.pii_access_control, other) };
    vi.stubEnv('IGNITE_LIVE_DEV_VERSIONED_NAMES', '1');
    mocks.versionedRows.mockResolvedValue({ Ok: [{ subject: Principal.fromText(subject), epoch: 1n, ciphertext: [7] }] });
    mocks.versionedKey.mockResolvedValue({ decrypt: async () => new TextEncoder().encode('Current name') });
    mocks.scopedRead.mockResolvedValue({ Ok: [{ ...row, pii_id: other, master_key_id: 'vetkey-club-names-v1:club-1' }] });
    mocks.clubKey.mockResolvedValue('shared-club-key');
    const result = await hydratePrivateProfileNames(reader, [...profiles, otherProfile], { audience });
    expect(result.map(profile => profile.display_name)).toEqual(['Current name', 'Paul Cranwell']);
    expect(mocks.versionedRows).toHaveBeenCalledWith([subject, other], audience);
    expect(mocks.scopedRead).toHaveBeenCalledExactlyOnceWith([other], audience);
    expect(mocks.keys).not.toHaveBeenCalled();
  });

  it('does not read or display legacy names after a versioned membership refusal', async () => {
    const { reader, profiles, audience } = setup();
    vi.stubEnv('IGNITE_LIVE_DEV_VERSIONED_NAMES', '1');
    mocks.versionedRows.mockResolvedValue({ Err: 'Club membership required' });
    await expect(hydratePrivateProfileNames(reader, profiles, { audience })).rejects.toThrow('Club membership required');
    expect(mocks.scopedRead).not.toHaveBeenCalled();
    expect(mocks.versionedKey).not.toHaveBeenCalled();
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });

  it('shows an authorised name to a new member with no wrap for an older staged generation', async () => {
    const { reader, profiles, audience, row } = setup();
    vi.stubEnv('IGNITE_LIVE_DEV_VERSIONED_NAMES', '1');
    mocks.versionedRows.mockResolvedValue({ Ok: [{ subject: Principal.fromText(subject), epoch: 1n, ciphertext: [7] }] });
    mocks.versionedKey.mockResolvedValue(null);
    mocks.scopedRead.mockResolvedValue({ Ok: [{ ...row, master_key_id: 'vetkey-club-names-v1:club-1' }] });
    mocks.clubKey.mockResolvedValue('shared-club-key');
    expect((await hydratePrivateProfileNames(reader, profiles, { audience }))[0].display_name).toBe('Paul Cranwell');
    expect(mocks.versionedKey).toHaveBeenCalledWith(1n);
    expect(mocks.keys).not.toHaveBeenCalled();
  });

  it('reuses only the owner key to repair a missing club copy', async () => {
    const { reader, row } = setup();
    mocks.read.mockResolvedValue({ Ok: [row] });
    await refreshPrivateOwnClubNames(reader, 'Paul Cranwell', async () => ['club-1']);
    expect(mocks.keys).toHaveBeenCalledWith(reader, [subject], 'display_name', {
      fresh: true, assertActive: expect.any(Function), retainOwnKey: true,
    });
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
});

describe("original-authority display rehearsal", () => {
  const foreignAuthority = "ryjl3-tyaaa-aaaaa-aaaba-cai";
  const foreignReference = privateProfileNameReference(foreignAuthority, subject);
  const lease = (confirm = vi.fn(async () => {})) => ({ context: { ...ctx, target: { ...ctx.target, canisterIds: { ...ctx.target.canisterIds, pii_access_control: foreignAuthority } } }, confirm });

  it('does not attach an authorized name to a row mutated during the read', async () => {
    const rows = [{ principal: Principal.fromText(subject), display_name: reference }];
    mocks.read.mockImplementation(async () => {
      rows[0].principal = Principal.fromText(authority);
      rows[0].display_name = 'Replaced row';
      return { Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9] }] };
    });
    const result = await hydratePrivateProfileNames(ctx, rows);
    expect(result[0].principal.toText()).toBe(subject);
    expect(result[0].display_name).toBe('Paul Cranwell');
    expect(rows[0].principal.toText()).toBe(authority);
  });

  it('withholds decrypted names if the resolver route mutates during closing confirmation', async () => {
    const route = lease();
    // @ts-expect-error -- test fixture intentionally narrower than the generated service type
    route.confirm = async () => { route.context.target.canisterIds.pii_access_control = authority; };
    expect(await hydratePrivateProfileNames(ctx, [{ display_name: foreignReference }], { resolveAuthority: async () => route })).toEqual([{ display_name: null }]);
    expect(mocks.decrypt).toHaveBeenCalled();
  });

  it('shares one pending original-authority lease across concurrent subject batches', async () => {
    const rows = Array.from({ length: 26 }, (_, i) => ({ display_name: privateProfileNameReference(foreignAuthority, Principal.fromUint8Array(new Uint8Array([i + 1, 2])).toText()) }));
    const route = lease();
    const resolveAuthority = vi.fn(async () => { await new Promise(resolve => setTimeout(resolve, 1)); return route; });
    mocks.scopedRead.mockImplementation(async ids => ({ Ok: ids.map(id => ({ pii_id: id, field_id: 'display_name', ciphertext: [9] })) }));
    mocks.keys.mockImplementation(async (_, ids) => new Map(ids.map(id => [id, 'key'])));
    const result = await hydratePrivateProfileNames(ctx, rows, { resolveAuthority, audience: { kind: 'club', authority: Principal.fromText(authority), resource: 'club-1', profile_revision: 0n } });
    expect(result).toHaveLength(26);
    expect(resolveAuthority).toHaveBeenCalledOnce();
    expect(route.confirm).toHaveBeenCalledOnce();
  });
  it('starts both closing checks together and withholds names until both succeed', async () => {
    let finish: (() => void) | undefined;
    const firstConfirm = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const secondConfirm = vi.fn(async () => {});
    const secondRoute = lease(secondConfirm);
    const pending = hydratePrivateProfileNames(ctx, [
      { display_name: reference }, { display_name: foreignReference },
    ], { resolveAuthority: async id => id === authority ? { context: ctx, confirm: firstConfirm } : secondRoute });
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.waitFor(() => expect(secondConfirm).toHaveBeenCalledOnce());
    expect(firstConfirm).toHaveBeenCalledOnce();
    expect(settled).toBe(false);
    finish?.();
    expect((await pending).map(row => row.display_name)).toEqual(['Paul Cranwell', 'Paul Cranwell']);
  });

  it('retires sibling ciphertext work when one scoped batch is refused', async () => {
    const rows = Array.from({ length: 26 }, (_, i) => ({ display_name: privateProfileNameReference(authority, Principal.fromUint8Array(new Uint8Array([i + 1, 2])).toText()) }));
    let release: (value: unknown) => void = () => {};
    mocks.scopedRead.mockResolvedValueOnce({ Err: 'Membership revoked' }).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await expect(hydratePrivateProfileNames(ctx, rows, { audience: { kind: 'club', authority: Principal.fromText(authority), resource: 'club-1', profile_revision: 0n } })).rejects.toThrow('Membership revoked');
    release({ Ok: [{ pii_id: Principal.fromUint8Array(new Uint8Array([26, 2])).toText(), field_id: 'display_name', ciphertext: [9] }] });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });

  it("decrypts through the verified original authority and confirms it after unlocking", async () => {
    const route = lease(); const resolveAuthority = vi.fn(async () => route);
    expect(await hydratePrivateProfileNames(ctx, [{ display_name: foreignReference }], { resolveAuthority })).toEqual([{ display_name: "Paul Cranwell" }]);
    expect(resolveAuthority).toHaveBeenCalledWith(foreignAuthority);
    expect(mocks.keys).toHaveBeenCalledWith(route.context, [subject], "display_name", { fresh: true, assertActive: expect.any(Function) });
    expect(route.confirm).toHaveBeenCalledOnce();
  });
  it("keeps names isolated by original authority even when subject identifiers match", async () => {
    const resolveAuthority = vi.fn(async id => id === authority ? { context: ctx, confirm: async () => {} } : lease());
    mocks.keys.mockImplementation(async route => new Map([[subject, route.target.canisterIds.pii_access_control]]));
    mocks.decrypt.mockImplementation(key => new TextEncoder().encode(key === authority ? "Original name" : "Other name"));
    expect(await hydratePrivateProfileNames(ctx, [{ display_name: reference }, { display_name: foreignReference }], { resolveAuthority })).toEqual([{ display_name: "Original name" }, { display_name: "Other name" }]);
  });
  it("withholds already decrypted names when the closing inventory check refuses", async () => {
    const route = lease(vi.fn(async () => { throw new Error("drift"); }));
    expect(await hydratePrivateProfileNames(ctx, [{ display_name: foreignReference }], { resolveAuthority: async () => route })).toEqual([{ display_name: null }]);
    expect(mocks.decrypt).toHaveBeenCalled();
  });
  it("does not start private reads when original-authority resolution is refused", async () => {
    expect(await hydratePrivateProfileNames(ctx, [{ display_name: foreignReference }], { resolveAuthority: async () => { throw new Error("unregistered"); } })).toEqual([{ display_name: null }]);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("rejects a resolver that substitutes a different key authority", async () => {
    expect(await hydratePrivateProfileNames(ctx, [{ display_name: foreignReference }], { resolveAuthority: async () => ({ context: ctx, confirm: async () => {} }) })).toEqual([{ display_name: null }]);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("bounds stalled original-authority discovery without starting private reads", async () => {
    vi.useFakeTimers();
    try {
      const pending = hydratePrivateProfileNames(ctx, [{ display_name: foreignReference }], { resolveAuthority: () => new Promise(() => {}) });
      await vi.advanceTimersByTimeAsync(6000);
      expect(await pending).toEqual([{ display_name: null }]);
      expect(mocks.read).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("withholds decrypted names if closing authority confirmation stalls", async () => {
    vi.useFakeTimers();
    try {
      const route = lease(vi.fn(() => new Promise<void>(() => {})));
      const pending = hydratePrivateProfileNames(ctx, [{ display_name: foreignReference }], { resolveAuthority: async () => route });
      await vi.advanceTimersByTimeAsync(6000);
      expect(await pending).toEqual([{ display_name: null }]);
      expect(mocks.decrypt).toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('reports a timed-out pinned DEV team-name read instead of an incomplete private name', async () => {
    vi.useFakeTimers();
    try {
      const devCtx = { ...ctx, target: { ...ctx.target, canisterIds: {
        ...ctx.target.canisterIds, identity_access: 'mq2sj-fiaaa-aaaal-qxlqa-cai',
      } } } as FeatureBackendContext;
      const team = { kind: 'team' as const, authority: Principal.fromText(authority),
        resource: 'exact-u10', profile_revision: 0n };
      let reply: (value: unknown) => void = () => {};
      mocks.scopedRead.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
      const pending = hydratePrivateProfileNames(devCtx, [{ display_name: reference }], { audience: team });
      const denied = expect(pending).rejects.toThrow('Private team-name ciphertext timed out.');
      await vi.advanceTimersByTimeAsync(120_000);
      await denied;
      reply({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9] }] });
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.keys).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('identifies a slow pinned DEV authority opening without requesting PII', async () => {
    vi.useFakeTimers();
    try {
      const devCtx = { ...ctx, target: { ...ctx.target, canisterIds: {
        ...ctx.target.canisterIds, identity_access: 'mq2sj-fiaaa-aaaal-qxlqa-cai',
      } } } as FeatureBackendContext;
      const team = { kind: 'team' as const, authority: Principal.fromText(authority),
        resource: 'exact-u10', profile_revision: 0n };
      const pending = hydratePrivateProfileNames(devCtx, [{ display_name: reference }], {
        audience: team, resolveAuthority: () => new Promise(() => {}),
      });
      const denied = expect(pending).rejects.toThrow('Private team-name route opening timed out.');
      await vi.advanceTimersByTimeAsync(20_000);
      await denied;
      expect(mocks.scopedRead).not.toHaveBeenCalled();
      expect(mocks.keys).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('identifies a slow DEV vetKey read only after authorised ciphertext arrives', async () => {
    vi.useFakeTimers();
    try {
      const devCtx = { ...ctx, target: { ...ctx.target, canisterIds: {
        ...ctx.target.canisterIds, identity_access: 'mq2sj-fiaaa-aaaal-qxlqa-cai',
      } } } as FeatureBackendContext;
      const team = { kind: 'team' as const, authority: Principal.fromText(authority),
        resource: 'exact-u10', profile_revision: 0n };
      mocks.scopedRead.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9], master_key_id: 'vetkey-ibe-v1' }] });
      mocks.keys.mockImplementation(() => new Promise(() => {}));
      const pending = hydratePrivateProfileNames(devCtx, [{ display_name: reference }], { audience: team });
      const denied = expect(pending).rejects.toThrow('Private team-name vetkey timed out.');
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.keys).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(120_000);
      await denied;
      expect(mocks.decrypt).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('identifies a slow pinned DEV authority closing after decryption', async () => {
    vi.useFakeTimers();
    try {
      const devCtx = { ...ctx, target: { ...ctx.target, canisterIds: {
        ...ctx.target.canisterIds, identity_access: 'mq2sj-fiaaa-aaaal-qxlqa-cai',
      } } } as FeatureBackendContext;
      const team = { kind: 'team' as const, authority: Principal.fromText(authority),
        resource: 'exact-u10', profile_revision: 0n };
      mocks.scopedRead.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9], master_key_id: 'vetkey-ibe-v1' }] });
      const confirm = vi.fn(() => new Promise<void>(() => {}));
      const pending = hydratePrivateProfileNames(devCtx, [{ display_name: reference }], {
        audience: team, resolveAuthority: async () => ({ context: devCtx, confirm }),
      });
      const denied = expect(pending).rejects.toThrow('Private team-name route closing timed out.');
      await vi.advanceTimersByTimeAsync(0);
      expect(confirm).toHaveBeenCalledOnce();
      expect(mocks.decrypt).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(20_000);
      await denied;
    } finally { vi.useRealTimers(); }
  });
  it('does not change ordinary private-name timeout handling', async () => {
    vi.useFakeTimers();
    try {
      mocks.read.mockImplementation(() => new Promise(() => {}));
      const pending = hydratePrivateProfileNames(ctx, [{ display_name: reference }]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await pending).toEqual([{ display_name: null }]);
    } finally { vi.useRealTimers(); }
  });
  it("does not fetch keys after a timed-out ciphertext read eventually returns", async () => {
    vi.useFakeTimers();
    try {
      let release: (value: unknown) => void = () => {};
      mocks.read.mockImplementation(() => new Promise(resolve => { release = resolve; }));
      const pending = hydratePrivateProfileNames(ctx, [{ display_name: reference }]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await pending).toEqual([{ display_name: null }]);
      release({ Ok: [{ pii_id: subject, field_id: "display_name", ciphertext: [9] }] });
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.keys).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("discards an unlock when the request is cancelled while keys are pending", async () => {
    const controller = new AbortController();
    let release: (value: Map<string, string>) => void = () => {};
    mocks.keys.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const pending = hydratePrivateProfileNames(ctx, [{ display_name: reference }], { signal: controller.signal });
    await vi.waitFor(() => expect(mocks.keys).toHaveBeenCalled());
    controller.abort(); release(new Map([[subject, "key"]]));
    await expect(pending).rejects.toThrow("cancelled");
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });
  it("globally bounds ciphertext batches to 100 subjects and four concurrent requests", async () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({ display_name: privateProfileNameReference(authority, Principal.fromUint8Array(new Uint8Array([i + 1, 2])).toText()) }));
    let inFlight = 0; let peak = 0;
    mocks.read.mockImplementation(async ids => {
      inFlight++; peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      inFlight--;
      return { Ok: ids.map(id => ({ pii_id: id, field_id: "display_name", ciphertext: [9] })) };
    });
    mocks.keys.mockImplementation(async (_, ids) => new Map(ids.map(id => [id, "key"])));
    const result = await hydratePrivateProfileNames(ctx, rows);
    expect(result.every(row => row.display_name === "Paul Cranwell")).toBe(true);
    expect(mocks.read.mock.calls.map(call => call[0].length)).toEqual([100, 100, 1]);
    expect(peak).toBe(3);
  });
});
describe('partial name lists survive one refused member', () => {
  const other = "rdmx6-jaaaa-aaaaa-aaadq-cai";
  const adminScope = { kind: 'app_admin' as const, authority: Principal.fromText(authority), resource: 'all', profile_revision: 0n };
  it('re-asks per member when the server refuses the whole batch, so readable names still show', async () => {
    mocks.scopedRead.mockImplementation(async (ids: string[]) => ids.length > 1 || ids[0] === other
      ? { Err: 'Private profile not found' }
      : { Ok: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-ibe-v1', ciphertext: [9] }] });
    const rows = await hydratePrivateProfileNames(ctx, [
      { principal: Principal.fromText(subject), display_name: reference },
      { principal: Principal.fromText(other), display_name: privateProfileNameReference(authority, other) },
    ], { audience: adminScope, partialNames: true });
    expect(rows[0].display_name).toBe('Paul Cranwell');
    expect(rows[1].display_name).toBeNull();
    expect(rows[1].name_error).toContain('Private profile not found');
  });
  it('without partial mode one refusal still refuses the whole list', async () => {
    mocks.scopedRead.mockResolvedValue({ Err: 'Private profile not found' });
    await expect(hydratePrivateProfileNames(ctx, [
      { principal: Principal.fromText(subject), display_name: reference },
      { principal: Principal.fromText(other), display_name: privateProfileNameReference(authority, other) },
    ], { audience: adminScope })).rejects.toThrow('Private profile not found');
    expect(mocks.scopedRead).toHaveBeenCalledTimes(1);
  });
});

describe('shared app-admin encrypted name copies', () => {
  const other = 'rdmx6-jaaaa-aaaaa-aaadq-cai';
  const adminScope = { kind: 'app_admin' as const, authority: Principal.fromText(authority), resource: 'all', profile_revision: 0n };
  const cloudCtx = { ...ctx, target: { ...ctx.target, networkKind: 'cloud_engine', host: 'https://engine.example' } } as FeatureBackendContext;

  it('decrypts a completed directory page with one shared key and no personal derivations', async () => {
    mocks.scopedRead.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: [9] }] });
    const rows = await hydratePrivateProfileNames(ctx, [{ display_name: reference }], { audience: adminScope });
    expect(rows[0].display_name).toBe('Paul Cranwell');
    expect(mocks.adminKey).toHaveBeenCalledOnce();
    expect(mocks.keys).not.toHaveBeenCalled();
  });

  it('shares the current copy while retaining personal fallback for an unbackfilled account', async () => {
    mocks.scopedRead.mockResolvedValue({ Ok: [
      { pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: [9] },
      { pii_id: other, field_id: 'display_name', master_key_id: 'vetkey-ibe-v1', ciphertext: [9] },
    ] });
    mocks.keys.mockResolvedValue(new Map([[other, 'personal-key']]));
    const rows = await hydratePrivateProfileNames(ctx, [
      { principal: Principal.fromText(subject), display_name: reference },
      { principal: Principal.fromText(other), display_name: privateProfileNameReference(authority, other) },
    ], { audience: adminScope });
    expect(rows.every(row => row.display_name === 'Paul Cranwell')).toBe(true);
    expect(mocks.adminKey).toHaveBeenCalledOnce();
    expect(mocks.adminKey).toHaveBeenCalledWith(ctx, [subject], adminScope, expect.any(Function), 1n);
    expect(mocks.keys).toHaveBeenCalledWith(ctx, [other], 'display_name', expect.objectContaining({ audience: adminScope }));
  });

  it('does not request a shared key for a directory containing only unbackfilled originals', async () => {
    mocks.scopedRead.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-ibe-v1', ciphertext: [9] }] });
    const rows = await hydratePrivateProfileNames(ctx, [{ display_name: reference }], { audience: adminScope });
    expect(rows[0].display_name).toBe('Paul Cranwell');
    expect(mocks.adminKey).not.toHaveBeenCalled();
    expect(mocks.keys).toHaveBeenCalledOnce();
  });

  it('allows a cold shared derivation beyond thirty seconds without deriving personal keys', async () => {
    vi.useFakeTimers();
    try {
      mocks.scopedRead.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: [9] }] });
      mocks.adminKey.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ generation: 1n, key: 'admin-key' }), 35_000)));
      const pending = hydratePrivateProfileNames(ctx, [{ display_name: reference }], { audience: adminScope, partialNames: true });
      await vi.advanceTimersByTimeAsync(35_000);
      expect((await pending)[0].display_name).toBe('Paul Cranwell');
      expect(mocks.adminKey).toHaveBeenCalledOnce();
      expect(mocks.keys).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('retains current shared names when an unrelated personal fallback is refused', async () => {
    mocks.scopedRead.mockResolvedValue({ Ok: [
      { pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: [9] },
      { pii_id: other, field_id: 'display_name', master_key_id: 'vetkey-ibe-v1', ciphertext: [9] },
    ] });
    mocks.keys.mockRejectedValue(new Error('Personal fallback refused'));
    const rows = await hydratePrivateProfileNames(ctx, [
      { display_name: reference },
      { display_name: privateProfileNameReference(authority, other) },
    ], { audience: adminScope, partialNames: true });
    expect(rows[0].display_name).toBe('Paul Cranwell');
    expect(rows[1].display_name).toBeNull();
    expect(rows[1].name_error).toBe('Personal fallback refused');
    expect(mocks.adminKey).toHaveBeenCalledOnce();
    expect(mocks.scopedRead).toHaveBeenCalledOnce();
  });

  it('overlaps shared derivation with a stalled personal fallback and retires that fallback at its deadline', async () => {
    vi.useFakeTimers();
    try {
      mocks.scopedRead.mockResolvedValue({ Ok: [
        { pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: [9] },
        { pii_id: other, field_id: 'display_name', master_key_id: 'vetkey-ibe-v1', ciphertext: [9] },
      ] });
      mocks.keys.mockImplementation(() => new Promise(() => {}));
      const pending = hydratePrivateProfileNames(ctx, [
        { display_name: reference },
        { display_name: privateProfileNameReference(authority, other) },
      ], { audience: adminScope, partialNames: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.adminKey).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(20_000);
      const rows = await pending;
      expect(rows[0].display_name).toBe('Paul Cranwell');
      expect(rows[1].name_error).toBe('Personal-name fallback stage timed out.');
      const guard = mocks.keys.mock.calls[0][3].assertActive;
      expect(() => guard()).toThrow('retired');
      expect(mocks.scopedRead).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('never derives any admin key after a cancelled ciphertext request returns late', async () => {
    const controller = new AbortController();
    let release: (value: unknown) => void = () => {};
    mocks.scopedRead.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const pending = hydratePrivateProfileNames(ctx, [{ display_name: reference }], { audience: adminScope, signal: controller.signal });
    const rejected = expect(pending).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(mocks.scopedRead).toHaveBeenCalledOnce());
    controller.abort();
    release({ Ok: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: [9] }] });
    await rejected;
    expect(mocks.adminKey).not.toHaveBeenCalled();
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });

  it('backfills automatically without manual name entry and skips a current copy on the next sign-in', async () => {
    mocks.read.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-ibe-v1', ciphertext: [9, 8] }] });
    await refreshPrivateOwnAdminName(cloudCtx, ' Paul Cranwell ');
    expect(mocks.encrypt).toHaveBeenCalledWith(cloudCtx, 'appadminnames:1', 'display_name', 'Paul Cranwell');
    expect(mocks.adminRefresh).toHaveBeenCalledOnce();
    expect(mocks.keys).toHaveBeenCalledOnce();
    mocks.adminRead.mockResolvedValue({ Ok: { generation: 1n, copy: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: [9, 8] }] } });
    await refreshPrivateOwnAdminName(cloudCtx, 'Paul Cranwell');
    expect(mocks.keys).toHaveBeenCalledOnce();
    expect(mocks.adminRefresh).toHaveBeenCalledOnce();
  });

  it('re-encrypts a stale copy after rotation against the unchanged original', async () => {
    mocks.read.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-ibe-v1', ciphertext: [9, 8] }] });
    mocks.adminRead.mockResolvedValue({ Ok: { generation: 2n, copy: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: [1] }] } });
    mocks.adminRefresh.mockResolvedValue({ Ok: { generation: 2n, copy: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:2', ciphertext: [9, 8] }] } });
    await refreshPrivateOwnAdminName(cloudCtx, 'Paul Cranwell');
    expect(mocks.encrypt).toHaveBeenCalledWith(cloudCtx, 'appadminnames:2', 'display_name', 'Paul Cranwell');
  });

  it('maintains the admin copy during original-name registration', async () => {
    mocks.read.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-ibe-v1', ciphertext: [9, 8] }] });
    expect(await preparePrivateOwnProfileName(cloudCtx, 'Paul Cranwell')).toBe(reference);
    expect(mocks.register).toHaveBeenCalledOnce();
    expect(mocks.adminRefresh).toHaveBeenCalledOnce();
    expect(mocks.keys).toHaveBeenCalledOnce();
  });

  it('does not decrypt with a cached admin key after the authorized ciphertext read is revoked', async () => {
    mocks.scopedRead.mockResolvedValue({ Err: 'App admin required' });
    mocks.adminKey.mockResolvedValue({ generation: 1n, key: 'previously-cached-key' });
    await expect(hydratePrivateProfileNames(ctx, [{ display_name: reference }], { audience: adminScope })).rejects.toThrow('App admin required');
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });

  it('never lets an app-admin ciphertext cross into a club audience', async () => {
    mocks.scopedRead.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', master_key_id: 'vetkey-app-admin-names-v1:1', ciphertext: [9] }] });
    await expect(hydratePrivateProfileNames(ctx, [{ display_name: reference }], { audience: { ...adminScope, kind: 'club', resource: 'club-1' } })).rejects.toThrow('key scope');
    expect(mocks.adminKey).not.toHaveBeenCalled();
  });
});

describe('automatic owner name sharing', () => {
  afterEach(() => { vi.useRealTimers(); });
  const localCtx = () => ({ identity: { getPrincipal: () => Principal.fromText(subject) }, target: { host: 'http://127.0.0.1:4943', canisterIds: { pii_access_control: authority } } }) as unknown as FeatureBackendContext;
  const savedCopies = () => {
    mocks.rehearsal.mockReturnValue(true);
    mocks.displays.mockReturnValue(true);
    mocks.read.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [9, 8], master_key_id: 'vetkey-ibe-v1' }] });
    const saved = new Map<string, number[]>();
    mocks.lifecycleRead.mockImplementation(async (_owner, club) => {
      const bytes = saved.get(club);
      return { Ok: bytes ? [{ pii_id: subject, field_id: 'display_name', master_key_id: `vetkey-club-names-v1:${club}`, ciphertext: bytes }] : [] };
    });
    return saved;
  };

  it('starts sharing a confirmed name on the first tick with no second paid key request', async () => {
    vi.useFakeTimers();
    vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', 'opencloud-dev');
    const saved = savedCopies();
    mocks.grants.mockResolvedValue([{ club: ['club-1'] }]);
    mocks.refresh.mockImplementation(async (_owner, club, _original, bytes) => {
      saved.set(club, Array.from(bytes));
      return { Ok: null };
    });
    const context = localCtx();
    context.target.networkKind = 'cloud_engine';
    let maintain: (() => void) | undefined;
    try {
      await readPrivateOwnProfileName(context, reference, { deferMaintenance: (run) => { maintain = run; } });
      await vi.advanceTimersByTimeAsync(10);
      expect(mocks.grants).not.toHaveBeenCalled();
      expect(maintain).toBeTypeOf('function');
      maintain?.();
      await vi.advanceTimersByTimeAsync(1500);
      expect(saved.has('club-1')).toBe(true);
      expect(mocks.adminRefresh).toHaveBeenCalledOnce();
      expect(mocks.keys).toHaveBeenCalledOnce();
    } finally {
      retirePrivateProfileSession();
      vi.unstubAllEnvs();
    }
  });

  it('never spends another paid key or writes stale copies if the original changes before backfill', async () => {
    vi.useFakeTimers();
    vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', 'opencloud-dev');
    savedCopies();
    mocks.grants.mockResolvedValue([{ club: ['club-1'] }]);
    const context = localCtx();
    context.target.networkKind = 'cloud_engine';
    try {
      await readPrivateOwnProfileName(context, reference);
      mocks.read.mockResolvedValue({ Ok: [{ pii_id: subject, field_id: 'display_name', ciphertext: [7], master_key_id: 'vetkey-ibe-v1' }] });
      await vi.advanceTimersByTimeAsync(1501);
      expect(mocks.keys).toHaveBeenCalledOnce();
      expect(mocks.refresh).not.toHaveBeenCalled();
      expect(mocks.adminRefresh).not.toHaveBeenCalled();
    } finally {
      retirePrivateProfileSession();
      vi.unstubAllEnvs();
    }
  });

  it('retires a queued repair when the viewer signs out before it starts', async () => {
    vi.useFakeTimers();
    savedCopies();
    schedulePrivateOwnClubNameBackfill(localCtx(), subject, 'Paul Cranwell');
    retirePrivateProfileSession();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.grants).not.toHaveBeenCalled();
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it('repairs a queued club copy with the latest saved name', async () => {
    vi.useFakeTimers();
    const saved = savedCopies();
    mocks.grants.mockResolvedValue([{ club: ['club-1'] }]);
    mocks.decrypt.mockReturnValue(new TextEncoder().encode('Updated name'));
    mocks.refresh.mockImplementation(async (_owner, club, _original, bytes) => {
      saved.set(club, Array.from(bytes));
      return { Ok: null };
    });
    const context = localCtx();
    schedulePrivateOwnClubNameBackfill(context, subject, 'Previous name');
    schedulePrivateOwnClubNameBackfill(context, subject, 'Updated name');
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.encrypt).toHaveBeenCalledWith(context, 'clubnames:club-1', 'display_name', 'Updated name');
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it('recovers a dropped request within the same pass, with no later retry needed', async () => {
    vi.useFakeTimers();
    const saved = savedCopies();
    mocks.grants.mockResolvedValue([{ club: ['club-9'] }]);
    let failNext = true;
    mocks.refresh.mockImplementation(async (_owner, club, _original, bytes) => {
      if (failNext) { failNext = false; throw Error('Transient network'); }
      saved.set(club, Array.from(bytes));
      return { Ok: null };
    });
    schedulePrivateOwnClubNameBackfill(localCtx(), subject, 'Paul Cranwell');
    await vi.advanceTimersByTimeAsync(500 + OWN_CLUB_NAME_IN_PLACE_RETRY_MS[0]);
    await vi.waitFor(() => expect(saved.has('club-9')).toBe(true));
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    // The identical bytes are repeated, never a new conflicting copy.
    expect(Array.from(mocks.refresh.mock.calls[1][3] as Uint8Array)).toEqual(Array.from(mocks.refresh.mock.calls[0][3] as Uint8Array));
    await vi.advanceTimersByTimeAsync(OWN_CLUB_NAME_RETRY_MS[0] + OWN_CLUB_NAME_RETRY_MS[1] + OWN_CLUB_NAME_RETRY_MS[2]);
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
  });

  it('never repeats a refusal that repeating cannot change', async () => {
    vi.useFakeTimers();
    savedCopies();
    mocks.grants.mockResolvedValue([{ club: ['club-9'] }]);
    mocks.refresh.mockResolvedValue({ Err: 'Conflicting replica retained; never overwrite' });
    schedulePrivateOwnClubNameBackfill(localCtx(), subject, 'Paul Cranwell');
    await vi.advanceTimersByTimeAsync(500 + OWN_CLUB_NAME_IN_PLACE_RETRY_MS[2]);
    await vi.waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(OWN_CLUB_NAME_IN_PLACE_RETRY_MS[2]);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('a club joined while sharing is running still receives the name', async () => {
    vi.useFakeTimers();
    const saved = savedCopies();
    let clubs = [['club-9']];
    mocks.grants.mockImplementation(async () => clubs.map(club => ({ club })));
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    mocks.refresh.mockImplementation(async (_owner, club, _original, bytes) => {
      if (club === 'club-9') await gate;
      saved.set(club, Array.from(bytes));
      return { Ok: null };
    });
    schedulePrivateOwnClubNameBackfill(localCtx(), subject, 'Paul Cranwell');
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    clubs = [['club-9'], ['club-new']];
    schedulePrivateOwnClubNameBackfill(localCtx(), subject, 'Paul Cranwell'); // e.g. a join acknowledged mid-pass
    release();
    await vi.advanceTimersByTimeAsync(10);
    await vi.waitFor(() => expect(saved.has('club-new')).toBe(true));
    expect(saved.has('club-9')).toBe(true);
  });
});
