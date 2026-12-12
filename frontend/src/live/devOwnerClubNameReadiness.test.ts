import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import devInventory from '../../../deploy/opencloud/dev.json';

const flags=vi.hoisted(()=>({dev:true,released:false,cloud:false,retire:undefined as undefined | (()=>void)}));
vi.mock('./devCrossGroupTeamNameRoute',()=>({
  isExactDevG2NameTarget:()=>flags.dev,
  sharedClubNameEnforcementEnabled:()=>flags.released,
  devClubNameReleaseTarget:()=>flags.cloud,
}));
const calls = vi.hoisted(() => ({
  member: vi.fn(), profile: vi.fn(), authority: vi.fn(), readOwn: vi.fn(), refresh: vi.fn(), dispose: vi.fn(), original: vi.fn(), copy: vi.fn(),
}));
vi.mock('./domains', () => ({
  connectLiveClubDomain: async () => ({ actor: { read_has_club_membership: calls.member } }),
  connectLivePiiAccessControl: async () => ({
    actor: { get_encrypted_pii_batch: calls.original, read_private_club_name_lifecycle: calls.copy },
  }),
}));
vi.mock('./identityAccess', () => ({
  connectLiveIdentityAccessClientWithIdentity: async () => ({
    client: { getProfile: calls.profile, readSecureNameAuthority: calls.authority, dispose: calls.dispose },
  }),
}));
vi.mock('./privateProfileNames', () => ({
  readPrivateOwnProfileName: calls.readOwn, refreshPrivateOwnClubNames: calls.refresh,
}));
vi.mock('./privateProfileSession',()=>({
  capturePrivateProfileSession:()=>()=>{},
  onPrivateProfileSessionRetired:(cb:()=>void)=>{flags.retire=cb;},
}));

import {
  reconcileConfirmedDevOwnerClubName, afterConfirmedDevMembershipNameReadiness,
  lastConfirmedDevOwnerNameReadiness, parseExactOwnDevNameReference,
} from './devOwnerClubNameReadiness';

const original='iui5p-aaaaa-aaaal-qxllq-cai';
const caller='edt5h-vbtif-a523i-cfe6i-ieemk-2ljzi-frngv-3vjyy-mxf3o-safv3-fae';
const ref=`pii-display-name:v1:${original}:${caller}`;
const club='177f8c01-3617-402a-aedd-5c5c17ccfde1';
let n=0;
const ctx=()=>({
  identity:{getPrincipal:()=>({toText:()=>caller,isAnonymous:()=>false})},
  target:{host:'https://icp-api.io',provider:'icp',canisterIds:{
    identity_access:'mq2sj-fiaaa-aaaal-qxlqa-cai',pii_access_control:'zt5a6-yiaaa-aaaal-qxp5q-cai',
  }},
}) as any;
const io=()=>({
  readMember:vi.fn(async()=>true),
  readSavedReference:vi.fn(async()=>ref),
  unlockOriginal:vi.fn(async()=>({name:'Dev parent',source:ctx(),confirm:vi.fn(async()=>{})})),
  prepareClubCopy:vi.fn(async (_source:unknown,_name:string,_club:string,_active:()=>void)=>{}),
});

beforeEach(()=>{n++;flags.dev=true;flags.released=true;flags.cloud=false;flags.retire?.();});
afterEach(() => vi.unstubAllEnvs());

describe('DEV owner club-name lifecycle after acknowledged membership',()=>{
  it('does not run any canister reads or writes while the release is disabled',async()=>{
    flags.released=false;
    const f=io();
    expect(await reconcileConfirmedDevOwnerClubName(ctx(),club+String(n),{io:f})).toBe('pending-release');
    expect(f.readMember).not.toHaveBeenCalled();
    expect(f.prepareClubCopy).not.toHaveBeenCalled();
  });

  it('never touches PROD, unrelated group, or email/Supabase targets',async()=>{
    flags.dev=false;
    const f=io();
    expect(await reconcileConfirmedDevOwnerClubName(ctx(),club+String(n),{io:f})).toBe('not-applicable');
    expect(f.readMember).not.toHaveBeenCalled();
  });

  it('requires current signed club membership and an exact owner name reference',async()=>{
    const f=io();f.readMember.mockResolvedValue(false);
    expect(await reconcileConfirmedDevOwnerClubName(ctx(),club+String(n),{io:f})).toBe('pending-membership');
    expect(f.readSavedReference).not.toHaveBeenCalled();
    expect(f.prepareClubCopy).not.toHaveBeenCalled();
    f.readMember.mockResolvedValue(true);f.readSavedReference.mockResolvedValue('Unconverted user');
    expect(await reconcileConfirmedDevOwnerClubName(ctx(),club+String(n+1),{io:f})).toBe('pending-original-name');
    expect(f.unlockOriginal).not.toHaveBeenCalled();
  });

  it('rejects a foreign owner, invented name key, and plaintext profile',()=>{
    expect(parseExactOwnDevNameReference(ref,caller)).toBe(original);
    expect(parseExactOwnDevNameReference('Joe',caller)).toBeNull();
    expect(parseExactOwnDevNameReference(`pii-display-name:v1:${original}:somebody-else`,caller)).toBeNull();
    expect(parseExactOwnDevNameReference(`pii-display-name:v1:aaaaa-aa:${caller}`,caller)).toBeNull();
  });

  it('fails closed if signed original authority cannot be verified',async()=>{
    const f=io();f.unlockOriginal.mockRejectedValue(Error('Foreign source'));
    expect(await reconcileConfirmedDevOwnerClubName(ctx(),club+String(n),{io:f})).toBe('pending-source-verification');
    expect(f.prepareClubCopy).not.toHaveBeenCalled();
  });

  it('verifies current club membership before and after a create-only, owner-signed copy',async()=>{
    const f=io();
    const status=await reconcileConfirmedDevOwnerClubName(ctx(),club+String(n),{io:f});
    expect(status).toBe('ready');
    expect(f.readMember).toHaveBeenCalledTimes(2);
    expect(f.unlockOriginal).toHaveBeenCalledWith(ref,original,expect.any(Function));
    expect(f.prepareClubCopy).toHaveBeenCalledTimes(1);
    expect(f.prepareClubCopy.mock.calls[0][2]).toBe(club+String(n));
    const confirmation=f.unlockOriginal.mock.results[0].value as Promise<{confirm:()=>Promise<void>}>;
    expect((await confirmation).confirm).toHaveBeenCalledTimes(2);
  });

  it('does not replay an ambiguous write without an explicit owner action',async()=>{
    const f=io();f.prepareClubCopy.mockRejectedValueOnce(Error('Call deadline expired'));
    const key=club+String(n);
    expect(await reconcileConfirmedDevOwnerClubName(ctx(),key,{io:f})).toBe('pending-owner-check');
    expect(await reconcileConfirmedDevOwnerClubName(ctx(),key,{io:f})).toBe('pending-owner-check');
    expect(f.prepareClubCopy).toHaveBeenCalledTimes(1);
    // Explicit recheck re-reads membership and the saved original before any
    // new attempt. The underlying owner copy writer checks existing ciphertext.
    expect(await reconcileConfirmedDevOwnerClubName(ctx(),key,{io:f,explicitOwnerRetry:true})).toBe('ready');
    expect(f.prepareClubCopy).toHaveBeenCalledTimes(2);
  });

  it('preserves an acknowledged join and records a status without throwing',async()=>{
    const f=io();f.prepareClubCopy.mockRejectedValue(Error('Unknown'));
    const c=ctx(),key=club+String(n);
    expect(await reconcileConfirmedDevOwnerClubName(c,key,{io:f})).toBe('pending-owner-check');
    const s=await afterConfirmedDevMembershipNameReadiness(c,key);
    expect(s).toBe('pending-owner-check');
    expect(lastConfirmedDevOwnerNameReadiness(c,key)).toBe('pending-owner-check');
    expect(f.prepareClubCopy).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent owner preparations for a single club',async()=>{
    const f=io(),key=club+String(n);
    let finish:()=>void=()=>{};
    f.prepareClubCopy.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const a=reconcileConfirmedDevOwnerClubName(ctx(),key,{io:f});
    const b=reconcileConfirmedDevOwnerClubName(ctx(),key,{io:f});
    await vi.waitFor(()=>expect(f.prepareClubCopy).toHaveBeenCalledTimes(1));
    finish();
    expect(await Promise.all([a,b])).toEqual(['ready','ready']);
  });
});

describe('OpenCloud DEV joins', () => {
  const base = devInventory.groups[0].canisterIds.pii_access_control;
  const cloudRef = `pii-display-name:v1:${base}:${caller}`;
  function cloudContext() {
    vi.clearAllMocks();
    flags.dev = false;
    flags.released = false;
    flags.cloud = true;
    vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', 'opencloud-dev');
    const host = devInventory.apiHost;
    vi.stubEnv('IGNITE_LIVE_ICP_HOST', host);
    const ids = { ...devInventory.shared } as Record<string, string>;
    for (const group of devInventory.groups) {
      for (const [service, id] of Object.entries(group.canisterIds)) ids[`${group.id}_${service}`] = id;
    }
    vi.stubEnv('IGNITE_LIVE_OPENCLOUD_IDS_JSON', JSON.stringify(ids));
    calls.member.mockResolvedValue(true);
    calls.profile.mockResolvedValue({ display_name: cloudRef });
    calls.authority.mockResolvedValue({ toText: () => base });
    calls.readOwn.mockResolvedValue('DEV member');
    calls.original.mockResolvedValue({ Ok: [{ pii_id: caller, field_id: 'display_name', master_key_id: 'vetkey-ibe-v1', ciphertext: [2, 9] }] });
    calls.copy.mockResolvedValue({ Ok: [] });
    calls.refresh.mockImplementation(async (_source, _name, discover: () => Promise<string[]>) => {
      expect(await discover()).toEqual([club]);
    });
    const scoped = ctx();
    return { ...scoped, target: { ...scoped.target, host, canisterIds: devInventory.groups[1].canisterIds } };
  }

  it('repairs the joined club in the background using the pinned original PII authority', async () => {
    const scoped = cloudContext();
    expect(await afterConfirmedDevMembershipNameReadiness(scoped, club)).toBe('pending-owner-check');
    await vi.waitFor(() => expect(calls.member).toHaveBeenCalledTimes(2));
    expect(calls.readOwn).toHaveBeenCalledWith(expect.objectContaining({
      identity: scoped.identity, target: expect.objectContaining({ canisterIds: expect.objectContaining({ pii_access_control: base }) }),
    }), cloudRef, { scheduleBackfill: false });
    expect(calls.refresh).toHaveBeenCalledOnce();
  });

  it('confirms a current shared copy without opening the original or attempting a write', async () => {
    const scoped = cloudContext();
    calls.copy.mockResolvedValue({ Ok: [{ pii_id: caller, field_id: 'display_name', master_key_id: `vetkey-club-names-v1:${club}`, ciphertext: [8] }] });
    expect(await reconcileConfirmedDevOwnerClubName(scoped, club)).toBe('ready');
    expect(calls.copy).toHaveBeenCalledOnce();
    const [owner, checkedClub, [expectedOriginal]] = calls.copy.mock.calls[0];
    expect([owner.toText(), checkedClub, [...expectedOriginal]]).toEqual([caller, club, [2, 9]]);
    expect(calls.member).toHaveBeenCalledTimes(2);
    expect(calls.readOwn).not.toHaveBeenCalled();
    expect(calls.refresh).not.toHaveBeenCalled();
  });

  it('does not report the shared copy ready after club access ends', async () => {
    const scoped = cloudContext();
    calls.copy.mockResolvedValue({ Ok: [{ pii_id: caller, field_id: 'display_name', master_key_id: `vetkey-club-names-v1:${club}`, ciphertext: [8] }] });
    calls.member.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await reconcileConfirmedDevOwnerClubName(scoped, club)).toBe('pending-membership');
    expect(calls.readOwn).not.toHaveBeenCalled();
    expect(calls.refresh).not.toHaveBeenCalled();
  });

  it('checks a lost write response by readback without replaying the write', async () => {
    const scoped = cloudContext();
    calls.refresh.mockRejectedValueOnce(new Error('Call deadline expired'));
    expect(await reconcileConfirmedDevOwnerClubName(scoped, club)).toBe('pending-owner-check');
    calls.copy.mockResolvedValue({ Ok: [{ pii_id: caller, field_id: 'display_name', master_key_id: `vetkey-club-names-v1:${club}`, ciphertext: [8] }] });
    expect(await reconcileConfirmedDevOwnerClubName(scoped, club)).toBe('ready');
    expect(calls.readOwn).toHaveBeenCalledTimes(1);
    expect(calls.refresh).toHaveBeenCalledTimes(1);
  });

  it('requires a current member and refuses an original authority outside the pinned inventory', async () => {
    const scoped = cloudContext();
    calls.member.mockResolvedValueOnce(false);
    expect(await reconcileConfirmedDevOwnerClubName(scoped, club)).toBe('pending-membership');
    expect(calls.profile).not.toHaveBeenCalled();
    calls.profile.mockResolvedValueOnce({ display_name: ref });
    expect(await reconcileConfirmedDevOwnerClubName(scoped, club)).toBe('pending-source-verification');
    expect(calls.readOwn).not.toHaveBeenCalled();
    expect(calls.refresh).not.toHaveBeenCalled();
  });
});
