import { describe, it, expect, vi, afterEach } from 'vitest';
import { Principal } from '@icp-sdk/core/principal';
import { CanisterCiphertextTransport, connectDevCiphertextTransport } from './canisterTransport';
import { conversationKey, type PrivateChatScope } from './scope';
import type { MlsCiphertext } from './workerProtocol';
import type { IcpTargetConfig } from '../targetRegistry';
import type { Identity } from '@icp-sdk/core/agent';

const owner = Principal.fromUint8Array(new Uint8Array([1, 2, 3, 2]));
const peer = Principal.fromUint8Array(new Uint8Array([4, 5, 6, 2]));
const scope: PrivateChatScope = { environment: 'opencloud-dev', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
  identityCanister: 'h5lly-yyaaa-aaac5-aadqq-cai', messagingCanister: 'gzgek-byaaa-aaac5-aadwq-cai',
  principal: owner.toText(), deviceId: 'device-a', conversationId: 'dm-1' };
const wire = () => ({ header: { conversation: conversationKey(scope), revision: 1n, epoch: 1n,
  sender: owner, sender_device_id: 'device-a', message_id: 'msg-1' }, ciphertext: new Uint8Array(32).fill(55) });
const receipt = () => ({ envelope: wire(), sequence: 1n, created_at_ms: 123n });
const envelope = (): MlsCiphertext => ({ header: { conversation: conversationKey(scope), revision: '1', epoch: '1',
  senderPrincipal: owner.toText(), senderDeviceId: 'device-a', messageId: 'msg-1' }, ciphertext: new Uint8Array(32).fill(55) });
function fixture() {
  const state = { conversation_id: 'dm-1', revision: 1n, epoch: 1n, next_sequence: 2n,
    accepted: [owner, peer], welcome: [new Uint8Array([7])] as [Uint8Array], records: [], members: [
      { owner, device_id: 'device-a', signing_key: new Uint8Array(32).fill(1), registry_revision: 9007199254740993n },
      { owner: peer, device_id: 'device-b', signing_key: new Uint8Array(32).fill(2), registry_revision: 9007199254740993n },
    ] };
  const service = {
    read_private_chat_state: vi.fn(async () => ({ Ok: state })),
    send_private_chat_ciphertext: vi.fn(async (_id: string, sent: ReturnType<typeof wire>) => ({ Ok: { ...receipt(), envelope: sent } })),
    read_private_chat_ciphertext: vi.fn(async () => ({ Ok: [receipt()] as [ReturnType<typeof receipt>] | [] })),
    read_private_chat_ciphertext_page: vi.fn(async () => ({ Ok: { records: [receipt()], next_sequence: [] as [] | [bigint] } })),
  };
  const transport = new CanisterCiphertextTransport(scope, service, 100);
  return { state, service, transport, signal: new AbortController().signal };
}
afterEach(() => vi.useRealTimers());
describe('typed DEV canister ciphertext transport', () => {
  it('reads a caller-authorized enrolled roster with lossless revisions', async () => {
    const f = fixture();
    expect((await f.transport.authorize(f.signal)).roster.revision).toBe('1');
    expect(f.service.read_private_chat_state).toHaveBeenCalledWith('dm-1', 'device-a');
  });
  it('rejects a renewed session through a legacy generation-one scope', async () => {
    const f = fixture(); f.state.revision = 2n;
    await expect(f.transport.authorize(f.signal)).rejects.toMatchObject({ stage: 'peerChanged' });
  });
  it('sends ciphertext only to the new consensus endpoint and preserves exact bytes', async () => {
    const f = fixture(); const sent = envelope();
    const result = await f.transport.send(sent, f.signal);
    expect(result.envelope).toEqual(sent);
    const [id, record] = f.service.send_private_chat_ciphertext.mock.calls[0];
    expect(id).toBe('dm-1');
    expect(Object.keys(record).sort()).toEqual(['ciphertext', 'header']);
    expect(record.header.revision).toBe(1n);
    expect(record.ciphertext).toEqual(sent.ciphertext);
  });
  it('rejects caller impersonation before any send', async () => {
    const f = fixture(); const sent = envelope();
    await expect(f.transport.send({ ...sent, header: { ...sent.header, senderPrincipal: peer.toText() } }, f.signal)).rejects.toMatchObject({ stage: 'scope' });
    expect(f.service.send_private_chat_ciphertext).not.toHaveBeenCalled();
  });
  it('rejects a foreign conversation or oversized ciphertext before sending', async () => {
    const f = fixture(); const sent = envelope();
    await expect(f.transport.send({ ...sent, header: { ...sent.header, conversation: 'foreign' } }, f.signal)).rejects.toMatchObject({ stage: 'scope' });
    await expect(f.transport.send({ ...sent, ciphertext: new Uint8Array(20_481) }, f.signal)).rejects.toMatchObject({ stage: 'scope' });
    expect(f.service.send_private_chat_ciphertext).not.toHaveBeenCalled();
  });
  it('uses exact readback for an uncertain delivery', async () => {
    const f = fixture();
    expect((await f.transport.readExact('msg-1', f.signal))?.envelope).toEqual(envelope());
    expect(f.service.read_private_chat_ciphertext).toHaveBeenCalledWith('dm-1', 'device-a', 'msg-1');
    f.service.read_private_chat_ciphertext.mockResolvedValueOnce({ Ok: [] });
    expect(await f.transport.readExact('missing', f.signal)).toBeUndefined();
  });
  it('never treats a different readback message as the requested receipt', async () => {
    const f = fixture();
    await expect(f.transport.readExact('different', f.signal)).rejects.toMatchObject({ stage: 'scope' });
  });
  it('reads bounded ordered ciphertext pages including server timestamps', async () => {
    const f = fixture();
    const result = await f.transport.readPage('0', 32, f.signal);
    expect(result.records[0].sentAtMs).toBe(123);
    expect(result.records[0].sequence).toBe('1');
    expect(f.service.read_private_chat_ciphertext_page).toHaveBeenCalledWith('dm-1', 'device-a', 0n, 32n);
    await expect(f.transport.readPage('0', 33, f.signal)).rejects.toMatchObject({ stage: 'scope' });
    await expect(f.transport.readPage('0', 0, f.signal)).rejects.toMatchObject({ stage: 'scope' });
    expect(f.service.read_private_chat_ciphertext_page).toHaveBeenCalledTimes(1);
  });
  it('refuses nonadvancing page sequences and invalid continuations', async () => {
    const f = fixture();
    await expect(f.transport.readPage('1', 32, f.signal)).rejects.toMatchObject({ stage: 'scope' });
    f.service.read_private_chat_ciphertext_page.mockResolvedValueOnce({ Ok: { records: [receipt()], next_sequence: [1n] } });
    await expect(f.transport.readPage('0', 32, f.signal)).rejects.toMatchObject({ stage: 'scope' });
  });
  it('refuses a roster without both participants consent or a Welcome', async () => {
    const f = fixture(); f.state.accepted = [owner];
    await expect(f.transport.authorize(f.signal)).rejects.toMatchObject({ stage: 'scope' });
    f.state.accepted = [owner, peer]; f.state.welcome = [new Uint8Array()];
    await expect(f.transport.authorize(f.signal)).rejects.toMatchObject({ stage: 'scope' });
  });
  it('cancellation retires waiting but does not replay a potentially committed update', async () => {
    const f = fixture(); const controller = new AbortController();
    f.service.send_private_chat_ciphertext.mockImplementationOnce(() => new Promise(() => {}));
    const pending = f.transport.send(envelope(), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ stage: 'session' });
    expect(f.service.send_private_chat_ciphertext).toHaveBeenCalledTimes(1);
  });
  it('a hung send times out once without resending', async () => {
    vi.useFakeTimers(); const f = fixture();
    f.service.send_private_chat_ciphertext.mockImplementationOnce(() => new Promise(() => {}));
    const pending = f.transport.send(envelope(), f.signal);
    const refusal = expect(pending).rejects.toMatchObject({ stage: 'delivery' });
    await vi.advanceTimersByTimeAsync(101); await refusal;
    expect(f.service.send_private_chat_ciphertext).toHaveBeenCalledTimes(1);
  });
  it('a server refusal cannot become an empty inbox', async () => {
    const f = fixture(); const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    f.service.read_private_chat_ciphertext_page.mockRejectedValueOnce(new Error('Account denied'));
    await expect(f.transport.readPage('0', 32, f.signal)).rejects.toMatchObject({ stage: 'delivery' });
    warning.mockRestore();
  });
  it('rejects PROD, mainnet, wrong identities and alternate messaging targets before connecting', async () => {
    const target: IcpTargetConfig = { provider: 'icp', alias: 'test', networkKind: 'cloud_engine', deploymentClass: 'cloud_engine', host: scope.host,
      canisterIds: { identity_access: scope.identityCanister, messaging_domain: scope.messagingCanister } };
    const identity = { getPrincipal: () => owner } as Identity;
    for (const wrong of [
      { ...target, host: 'https://icp-api.io' },
      { ...target, networkKind: 'public_mainnet' as const },
      { ...target, canisterIds: { ...target.canisterIds, identity_access: 'fyeax-jqaaa-aaac5-aaeaq-cai' } },
      { ...target, canisterIds: { ...target.canisterIds, messaging_domain: 'f7fgd-eiaaa-aaac5-aaeaa-cai' } },
    ]) await expect(connectDevCiphertextTransport(scope, wrong, identity)).rejects.toMatchObject({ stage: 'scope' });
    await expect(connectDevCiphertextTransport(scope, target, { getPrincipal: () => peer } as Identity)).rejects.toMatchObject({ stage: 'scope' });
  });
});
