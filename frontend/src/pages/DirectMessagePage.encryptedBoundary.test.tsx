import React, { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const f = vi.hoisted(() => ({
  account: { id: 'existing-dev-principal-a' } as { id: string } | null,
  draft: vi.fn(), encrypted: vi.fn(), closed: vi.fn(), mode: 'icp' as 'icp' | 'email',
}));
vi.mock('@/live/authBackendMode', async (o) => ({ ...(await o<object>()), resolveAuthBackend: () => f.mode }));
vi.mock('@/live/loadBackendRouting', async (o) => ({ ...(await o<object>()), isFeatureRoutedToIcp: () => false }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: f.account, initialized: true }) }));
vi.mock('@/hooks/useChatDraft', () => ({ useChatDraft: f.draft, useChatDraftReply: vi.fn() }));
vi.mock('@/live/privateChat/DevEncryptedConversation', () => ({
  DevEncryptedConversation: (props: { userId: string; conversationId: string }) => {
    f.encrypted(props);
    useEffect(() => () => { f.closed(props.userId); }, [props.userId]);
    return null;
  },
}));

import DirectMessagePage from './DirectMessagePage';

const screen = () => <MemoryRouter initialEntries={['/messages/dm/dev-empty-dm?encrypted=1']}>
  <Routes><Route path="/messages/dm/:conversationId" element={<DirectMessagePage />} /></Routes>
</MemoryRouter>;

describe('real DM page encrypted entry boundary', () => {
  it('connects the signed-in account and conversation before any plaintext draft hook mounts', async () => {
    f.account = { id: 'existing-dev-principal-a' }; f.draft.mockClear(); f.encrypted.mockClear();
    const rendered = render(screen());
    await waitFor(() => expect(f.encrypted).toHaveBeenCalled());
    expect(f.encrypted.mock.calls.at(-1)?.[0]).toMatchObject({ userId: 'existing-dev-principal-a', conversationId: 'dev-empty-dm' });
    expect(f.draft).not.toHaveBeenCalled(); rendered.unmount();
  });
  it('retires the prior encrypted connection when the signed-in account changes or signs out', async () => {
    f.account = { id: 'existing-dev-principal-a' }; f.closed.mockClear();
    const rendered = render(screen());
    await waitFor(() => expect(f.encrypted).toHaveBeenCalled());
    f.account = { id: 'existing-dev-principal-b' }; rendered.rerender(screen());
    await waitFor(() => expect(f.closed).toHaveBeenCalledWith('existing-dev-principal-a'));
    await waitFor(() => expect(f.encrypted.mock.calls.at(-1)?.[0].userId).toBe('existing-dev-principal-b'));
    f.account = null; rendered.rerender(screen());
    await waitFor(() => expect(f.closed).toHaveBeenCalledWith('existing-dev-principal-b'));
    expect(f.draft).not.toHaveBeenCalled(); rendered.unmount();
  });
  it('never opens the encrypted screen in email mode, even with the test link', () => {
    f.mode = 'email'; f.account = { id: 'email-user' }; f.encrypted.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The normal chat needs app providers this test omits; only the route choice matters.
    try { render(screen()).unmount(); } catch { /* normal chat mounted */ }
    expect(f.encrypted).not.toHaveBeenCalled(); f.mode = 'icp';
  });
});