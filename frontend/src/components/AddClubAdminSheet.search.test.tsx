import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
const mocks = vi.hoisted(() => ({ search: vi.fn(), roles: vi.fn(), add: vi.fn(), notify: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'viewer' } }), useOptionalAuth: () => ({ user: { id: 'viewer' } }) }));
vi.mock('@/hooks/useDebounce', () => ({ useDebounce: (value: string) => value }));
vi.mock('@/hooks/useNativeKeyboardBottomInset', () => ({ useNativeKeyboardBottomInset: () => 0 }));
vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: (_: string, handlers: { icp: (ctx: unknown) => unknown }) => handlers.icp({}) }));
vi.mock('@/live/clubMemberSearch', async importOriginal => ({ ...(await importOriginal<typeof import('@/live/clubMemberSearch')>()), searchClubMembersByName: mocks.search }));
vi.mock('@/live/features/membership', () => ({ listLiveRoleGrants: mocks.roles, addLiveRoleGrant: mocks.add }));
vi.mock('@/live/features/club', () => ({ getLiveClubBranding: async () => ({ name: 'Club A', logo_url: [], contact_email: [] }), createLivePendingInvite: vi.fn() }));
vi.mock('@/live/features/notifications', () => ({ enqueueLiveNotification: vi.fn(), fanOutLiveNotifications: mocks.notify }));
import AddClubAdminSheet from './AddClubAdminSheet';
const person = 'ryjl3-tyaaa-aaaaa-aaaba-cai';
const grant = { account_id: `principal:${person}`, team: [], role: 'parent' };
function openSearch() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><AddClubAdminSheet clubId="club-a" clubName="Club A" /></QueryClientProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Invite to Club' }));
  fireEvent.change(screen.getByPlaceholderText('Search by name or email...'), { target: { value: 'Paul Cranwell' } });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.roles.mockResolvedValue([grant]);
  mocks.search.mockResolvedValue([{ id: person, account_id: grant.account_id, display_name: 'Paul Cranwell', avatar_url: null, masked_email: null }]);
  mocks.add.mockResolvedValue(undefined);mocks.notify.mockResolvedValue(undefined);
});
describe('club invitation existing-member selection', () => {
  it('finds an existing parent and submits the selected club admin role for that exact person', async () => {
    openSearch();
    const result = await screen.findByRole('button', { name: /Paul Cranwell Existing/ });
    fireEvent.click(result);
    fireEvent.click(screen.getByRole('button', { name: 'Add Paul Cranwell as Club Admin' }));
    await waitFor(() => expect(mocks.add).toHaveBeenCalled());
    expect(mocks.add.mock.calls[0][1].toText()).toBe(person);
    expect(mocks.add.mock.calls[0].slice(2)).toEqual(['club-a', 'club_admin', null]);
  });
  it('shows an already-assigned person but prevents selecting the duplicate role', async () => {
    mocks.roles.mockResolvedValue([{ ...grant, role: 'club_admin' }]);
    openSearch();
    expect(await screen.findByRole('button', { name: /Paul Cranwell Already Club Admin/ })).toBeDisabled();
    expect(mocks.add).not.toHaveBeenCalled();
  });
  it('offers a retry after a failed member read', async () => {
    mocks.search.mockRejectedValueOnce(new Error('Membership denied'));
    openSearch();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: /Paul Cranwell Existing/ })).toBeEnabled();
    expect(mocks.search).toHaveBeenCalledTimes(2);
  });
});