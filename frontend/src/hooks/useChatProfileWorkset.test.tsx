import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useChatOpeningSenders, useChatProfileWorkset } from './useChatProfileWorkset';

describe('mounted viewport scope', () => {
  it('starts with opening senders and keeps the request stable through decryption', () => {
    const messages = [{ id: 'message', author_id: 'speaker', reactions: [{ user_id: 'reactor' }] }];
    const hook = renderHook(({ rows }) => {
      const early = useChatOpeningSenders('team', 'viewer');
      const workset = useChatProfileWorkset(rows, 'team', 'viewer', [], null, early.openingSenderIds);
      return { ...workset, ...early };
    }, { initialProps: { rows: [] as typeof messages } });
    act(() => hook.result.current.onOpeningSenders(['speaker']));
    expect(hook.result.current.ids).toEqual(['speaker']);
    hook.rerender({ rows: messages });
    expect(hook.result.current.ids).toEqual(['speaker']);
    expect(hook.result.current.initialSenderIds).toEqual(['speaker']);
    act(() => hook.result.current.onVisibleMessageIds(['message']));
    expect(hook.result.current.ids).toEqual(['speaker', 'reactor']);
  });

  it('ignores opening IDs for a new viewer or a notification target', () => {
    const rows = [{ id: 'target', author_id: 'target-speaker' }];
    const hook = renderHook(({ viewer, target, messages }) => {
      const early = useChatOpeningSenders('club', viewer);
      return { ...early, ...useChatProfileWorkset(messages, 'club', viewer, [], target, early.openingSenderIds) };
    }, { initialProps: { viewer: 'first', target: '', messages: [] as typeof rows } });
    act(() => hook.result.current.onOpeningSenders(['previous-speaker']));
    expect(hook.result.current.ids).toEqual(['previous-speaker']);
    hook.rerender({ viewer: 'first', target: 'target', messages: rows });
    expect(hook.result.current.ids).toEqual(['target-speaker']);
    hook.rerender({ viewer: 'first', target: '', messages: rows });
    expect(hook.result.current.ids).toEqual(['target-speaker']);
    hook.rerender({ viewer: 'second', target: '', messages: [] });
    expect(hook.result.current.ids).toEqual([]);
  });

  it('moves names with viewport and never reuses another account or thread window', () => {
    const rows = Array.from({ length: 150 }, (_, i) => ({ id: `m${i}`, author_id: `p${i}` }));
    const hook = renderHook(({ chat, viewer }) => useChatProfileWorkset(rows, chat, viewer), { initialProps: { chat: 'a', viewer: 'v1' } });
    act(() => hook.result.current.onVisibleMessageIds(['m0']));
    expect(hook.result.current.ids).toEqual(['p0']);
    act(() => hook.result.current.onVisibleMessageIds(['m140']));
    expect(hook.result.current.ids).toEqual(['p140']);
    hook.rerender({ chat: 'b', viewer: 'v1' });
    expect(hook.result.current.ids).toEqual(rows.slice(-25).reverse().map(row => row.author_id));
    act(() => hook.result.current.onVisibleMessageIds(['m0']));
    hook.rerender({ chat: 'b', viewer: 'v2' });
    expect(hook.result.current.ids).not.toContain('p0');
  });
});