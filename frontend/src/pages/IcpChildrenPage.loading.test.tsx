import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({
  children: vi.fn(), names: vi.fn(), teams: vi.fn(), grants: vi.fn(),
  prewarm: vi.fn(),
  memberCanisters: ['group-2-club'] as string[],
  everyCanisters: ['group-2-club'] as string[],
  routed: vi.fn(),
  identity: { getPrincipal: () => ({ toText: () => 'parent-a' }) },
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'parent-a' } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/icpClubTeamLookup', () => ({ icpCtx: async () => ({ identity: { getPrincipal: () => ({ toText: () => 'parent-a' }) } }) }));
vi.mock('@/live/features/club', () => ({
  listMyLiveOwnChildren: state.children,
  listLiveTeams: state.teams,
  listMyLiveGroupRoleGrants: state.grants,
}));
vi.mock('@/live/piiVetKeys', () => ({ prewarmPiiVerificationKey: state.prewarm }));
// Exercise the real Children-page group callback with one signed-in Group 2
// context, rather than accidentally falling through an unconfigured test
// registry and reporting a child-list error.
vi.mock('@/live/featureRouter', () => ({
  withFeatureBackend: vi.fn(async (_feature: string, providers: { icp: (ctx: unknown) => Promise<unknown> }, scope?: { everyGroup?: boolean; memberGroups?: boolean; merge?: (parts: unknown[]) => unknown }) => {
    state.routed(scope);
    const ids = scope?.memberGroups ? state.memberCanisters : state.everyCanisters;
    const results = await Promise.all(ids.map(id => providers.icp({
      identity: state.identity,
      target: {
        alias: 'mainnet', host: 'https://icp-api.io',
        networkKind: 'public_mainnet',
        canisterIds: { club_domain: id, pii_access_control: 'pii-for-' + id },
      },
    })));
    return scope?.everyGroup || scope?.memberGroups ? scope.merge!(results) : results[0];
  }),
}));
vi.mock('@/live/features/membership', () => ({ getLiveMyRoleGrants: state.grants }));
vi.mock('@/live/features/vault', () => ({ resolveLivePiiTextBatch: state.names }));
import IcpChildrenPage from './IcpChildrenPage';
let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  state.children.mockResolvedValue([{ id: 'child-a', teams: [], parent: [{ toText: () => 'parent-a' }] }]);
  state.names.mockReturnValue(new Promise(() => {}));
  state.grants.mockResolvedValue([]);
  state.memberCanisters = ['group-2-club'];
  state.everyCanisters = ['group-2-club'];
  state.identity = { getPrincipal: () => ({ toText: () => 'parent-a' }) };
});
afterEach(() => { cleanup(); client.clear(); });
const open = () => render(<QueryClientProvider client={client}><MemoryRouter><IcpChildrenPage /></MemoryRouter></QueryClientProvider>);
it('reveals authorized child controls without waiting for name decryption or global team discovery', async () => {
  open();
  expect(await screen.findByRole('button', { name: 'Remove child' })).toBeInTheDocument();
  expect(screen.getByLabelText('Retrieving child name')).toBeInTheDocument();
  // The team query may begin, but it must never block a verified child card.
  expect(state.teams).not.toHaveBeenCalled();
  await waitFor(() => expect(client.getQueryData(['icp-member-children-preview', 'parent-a'])).toHaveLength(1));
  expect(client.getQueryData(['icp-member-children-preview', 'parent-b'])).toBeUndefined();
  // The complete inventory may still be running when the preview appears.
  // Never require its cache to be populated before rendering the card.
});
it('does not start cross-group team discovery until the first child-name unlock resolves', async () => {
  let finishNames!: (rows: Map<string, string>) => void;
  state.names.mockImplementation(() => new Promise<Map<string, string>>(resolve => { finishNames = resolve; }));
  open();
  expect(await screen.findByLabelText('Retrieving child name')).toBeInTheDocument();
  await waitFor(() => expect(state.names).toHaveBeenCalledTimes(1));
  // No membership-role/team sweep competes with the paid PII unlock.
  expect(state.grants).not.toHaveBeenCalled();
  finishNames(new Map([['child-a', 'Ted']]));
  expect(await screen.findByText('Ted')).toBeInTheDocument();
  await waitFor(() => expect(state.grants).toHaveBeenCalled());
});

it('allows an explicitly opened Add child dialog to load teams while names are pending', async () => {
  state.names.mockReturnValue(new Promise(() => {}));
  open();
  const add = await screen.findByRole('button', { name: 'Add child' });
  // Full cross-group verification, not the faster member preview, enables
  // child creation. Never weaken that guard just to make the test faster.
  await waitFor(() => expect(add).toBeEnabled());
  expect(state.grants).not.toHaveBeenCalled();
  fireEvent.click(add);
  expect(await screen.findByRole('complementary', { name: 'Junior privacy' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'privacy@igniteclubhq.app' }))
    .toHaveAttribute('href', 'mailto:privacy@igniteclubhq.app');
  await waitFor(() => expect(state.grants).toHaveBeenCalledTimes(1));
});

it('failed child reads show retry rather than falsely reporting no children', async () => {
  state.children.mockRejectedValue(new Error('Denied'));
  open();
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(screen.queryByText('No children added yet.')).not.toBeInTheDocument();
});
it('shows a retryable private-name state instead of labelling the child as Child', async () => {
  // The group-2 ciphertext can already be readable, while the signed-in
  // vetKey derivation is slow/unavailable on a cold browser session.
  state.names.mockResolvedValue(new Map());
  state.children.mockResolvedValue([{ id: 'child-a', teams: [], parent: [{ toText: () => 'other-parent' }] }]);
  open();
  expect(await screen.findByText('Name unavailable')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry child names' })).toBeInTheDocument();
  expect(screen.queryByText('No children added yet.')).not.toBeInTheDocument();
  expect(screen.getByText("You're a guardian")).toBeInTheDocument();
});

it('renders the locally decrypted child name once it becomes available', async () => {
  state.names.mockResolvedValue(new Map([['child-a', 'Ted']]));
  open();
  expect(await screen.findByText('Ted')).toBeInTheDocument();
  expect(screen.queryByText('Name unavailable')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry child names' })).not.toBeInTheDocument();
});

it('prefers the verified member-group route for names and prewarms the public key', async () => {
  state.names.mockResolvedValue(new Map([['child-a', 'Ted']]));
  open();
  expect(await screen.findByText('Ted')).toBeInTheDocument();
  expect(state.prewarm).toHaveBeenCalled();
  const memberRoutes = state.routed.mock.calls.filter(([scope]) => scope?.memberGroups);
  // The member route now serves both the early child preview and the
  // subsequent ciphertext/name read; neither requires an all-group name sweep.
  expect(memberRoutes.length).toBeGreaterThanOrEqual(2);
  expect(state.names).toHaveBeenCalledTimes(1);
});

it('falls back to verified all-group name reads when an orphan child is not in a member group', async () => {
  state.memberCanisters = []; // No current club membership, but the child still exists.
  state.names.mockResolvedValue(new Map([['child-a', 'Ted']]));
  open();
  await waitFor(() => {
    const status = client.getQueryState(['icp-own-children-all-groups', 'parent-a']);
    if (status?.status === 'error') {
      throw new Error('Full-child lookup failed: ' + String(status.error)
        + '; routed scopes=' + JSON.stringify(state.routed.mock.calls.map(([scope]) =>
          scope ? Object.keys(scope) : ['none'])));
    }
    expect(status?.status).toBe('success');
  });
  expect(await screen.findByText('Ted')).toBeInTheDocument();
  expect(state.routed.mock.calls.some(([scope]) => scope?.memberGroups)).toBe(true);
  expect(state.names).toHaveBeenCalledTimes(1); // No other-group PII reads.
});

it('does not request private names from an unrelated group', async () => {
  state.everyCanisters = ['group-1-club', 'group-2-club'];
  state.memberCanisters = ['group-2-club'];
  state.children.mockImplementation(async (ctx: { target: { canisterIds: { club_domain: string } } }) =>
    ctx.target.canisterIds.club_domain === 'group-2-club'
      ? [{ id: 'child-a', teams: [], parent: [{ toText: () => 'parent-a' }] }]
      : []);
  state.names.mockResolvedValue(new Map([['child-a', 'Ted']]));
  open();
  expect(await screen.findByText('Ted')).toBeInTheDocument();
  expect(state.names).toHaveBeenCalledTimes(1);
  expect(state.names.mock.calls[0][0].target.canisterIds.club_domain).toBe('group-2-club');
});

it('shows a verified member-group child early but blocks writes until full discovery finishes', async () => {
  state.everyCanisters = ['slow-unrelated-group', 'group-2-club'];
  state.children.mockImplementation(async (ctx: { target: { canisterIds: { club_domain: string } } }) =>
    ctx.target.canisterIds.club_domain === 'slow-unrelated-group'
      ? new Promise(() => {}) // simulate protected read pending in another group
      : [{ id: 'child-a', teams: [], parent: [{ toText: () => 'parent-a' }] }]);
  state.names.mockResolvedValue(new Map([['child-a', 'Ted']]));
  open();
  expect(await screen.findByText('Ted')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove child' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Guardians' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add child' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add to team' })).toBeDisabled();
  expect(screen.getByText(/Checking the remaining ICP groups/)).toBeInTheDocument();
  expect(screen.queryByText('No children added yet.')).not.toBeInTheDocument();
});

it('does not falsely show No children when the fast member-group preview is empty', async () => {
  state.memberCanisters = [];
  state.everyCanisters = ['slow-unrelated-group'];
  state.children.mockReturnValue(new Promise(() => {}));
  open();
  expect(await screen.findByText('Loading children...')).toBeInTheDocument();
  expect(screen.queryByText('No children added yet.')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add child' })).toBeDisabled();
});

it('allows child controls only after the complete cross-group inventory is verified', async () => {
  state.names.mockResolvedValue(new Map([['child-a', 'Ted']]));
  open();
  expect(await screen.findByText('Ted')).toBeInTheDocument();
  await waitFor(() => {
    const status = client.getQueryState(['icp-own-children-all-groups', 'parent-a']);
    if (status?.status === 'error') {
      throw new Error('Full-child lookup failed: ' + String(status.error)
        + '; routed scopes=' + JSON.stringify(state.routed.mock.calls.map(([scope]) =>
          scope ? Object.keys(scope) : ['none'])));
    }
    expect(status?.status).toBe('success');
    expect(screen.getByRole('button', { name: 'Add child' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remove child' })).toBeEnabled();
  });
});
