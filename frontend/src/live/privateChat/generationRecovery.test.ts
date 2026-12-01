import { describe, expect, it } from 'vitest';
import { conversationKey, scopeKey, type PrivateChatScope } from './scope';
import { CanisterCiphertextTransport } from './canisterTransport';
import { Principal } from '@icp-sdk/core/principal';
const owner = Principal.fromText('rrkah-fqaaa-aaaaa-aaaaq-cai');
const peer = Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai');
const base: PrivateChatScope = { environment: 'opencloud-dev', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', identityCanister: 'h5lly-yyaaa-aaac5-aadqq-cai', messagingCanister: 'gzgek-byaaa-aaac5-aadwq-cai', principal: owner.toText(), deviceId: 'a', conversationId: 'dm-kept' };
describe('renewed encrypted generations', () => {
  it('keeps legacy scope bytes but separates new storage and MLS group identity', () => {
    const legacy = JSON.parse(scopeKey(base));
    expect(scopeKey({ ...base, generation: '1' })).toBe(scopeKey(base));
    expect(JSON.parse(scopeKey({ ...base, generation: '2' }))).toEqual([...legacy, '2']);
    expect(conversationKey({ ...base, generation: '2' })).not.toBe(conversationKey(base));
    expect(JSON.parse(conversationKey({ ...base, generation: '2' })).at(-2)).toBe('dm-kept');
  });
  it('rejects ambiguous and out-of-range generation scopes', () => {
    for (const generation of ['0', '01', '-1', '33']) expect(() => scopeKey({ ...base, generation })).toThrow();
  });
  it('authorizes historical state without allowing any send', async () => {
    let writes = 0;
    const state = { conversation_id: 'dm-kept', revision: 2n, epoch: 1n, next_sequence: 1n, members: [
      { owner, device_id: 'a', signing_key: new Uint8Array(32).fill(1), registry_revision: 2n },
      { owner: peer, device_id: 'b', signing_key: new Uint8Array(32).fill(2), registry_revision: 2n }], accepted: [owner,peer], welcome: [new Uint8Array([1])] as [Uint8Array], records: [] };
    const service = {
      read_private_chat_state: async () => ({ Err: 'No live access' }),
      send_private_chat_ciphertext: async () => { writes++; return { Err: 'No write' }; },
      read_private_chat_ciphertext: async () => ({ Ok: [] as [] }),
      read_private_chat_ciphertext_page: async () => ({ Ok: { records: [], next_sequence: [] as [] } }),
      read_private_chat_history_state: async () => ({ Ok: state }),
      read_private_chat_history_page: async () => ({ Ok: { records: [], next_sequence: [] as [] } }),
    };
    const scope = { ...base, generation: '2' };
    const transport = new CanisterCiphertextTransport(scope, service, 100, true);
    const signal = new AbortController().signal;
    expect((await transport.authorize(signal)).roster.revision).toBe('2');
    await expect(transport.send({ header: { conversation: conversationKey(scope), revision: '2', epoch: '1', senderPrincipal: owner.toText(), senderDeviceId: 'a', messageId: 'm' }, ciphertext: new Uint8Array(32) }, signal)).rejects.toMatchObject({ stage: 'held' });
    expect(writes).toBe(0);
  });
});
