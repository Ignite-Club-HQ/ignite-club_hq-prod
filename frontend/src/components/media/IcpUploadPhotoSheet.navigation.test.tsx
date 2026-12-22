import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ upload: vi.fn(), register: vi.fn(), scope: vi.fn(), premium: vi.fn(), copy: vi.fn(), allowance: vi.fn() }));
vi.mock('@/live/mediaPhotoAllowance', () => ({ checkLivePhotoUpload: mocks.allowance, MEDIA_PHOTO_CYCLE_LIMIT: 10 }));
vi.mock('@/hooks/useClubTheme', () => ({ useClubTheme: () => ({ activeClubFilter: null }) }));
vi.mock('@/live/internetIdentityAuth', () => ({ getCurrentInternetIdentity: async () => null }));
vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: async (_: unknown, providers: any) => providers.icp({}) }));
vi.mock('@/live/features/media', () => ({ registerLiveAsset: mocks.register, setLiveAssetScope: mocks.scope,
  announceLiveGalleryAsset: async () => 'queued' }));
vi.mock('@/live/mediaUpload', () => ({ tryUploadMediaToBlobStore: mocks.upload }));
vi.mock('@/live/domains', () => ({ connectLiveClubDomain: async () => ({ actor: { get_media_allowance: mocks.premium } }) }));
vi.mock('./galleryVaultCopy', () => ({ copyGalleryAssetToVault: mocks.copy }));
vi.mock('@/lib/imageCompression', () => ({ compressImage: async (file: File) => ({ file }) }));
vi.mock('@/components/ui/sheet', () => ({ Sheet: ({ children }: any) => <div>{children}</div>,
  SheetContent: ({ children }: any) => <div>{children}</div>, SheetHeader: ({ children }: any) => <div>{children}</div>,
  SheetTitle: ({ children }: any) => <h2>{children}</h2> }));
import { IcpUploadPhotoSheet } from './IcpUploadPhotoSheet';
import { reconcileGalleryUploads, usePendingGalleryUploads } from './pendingGalleryUploads';
function Preview({ client }: { client: QueryClient }) {
  const rows = usePendingGalleryUploads(client, 'paul');
  return <output>{rows.map(row => `${row.id}:${row.assetId ?? 'pending'}`).join(',')}</output>;
}
function Upload() {
  const [open, setOpen] = useState(true);
  return <IcpUploadPhotoSheet principal="paul" open={open} onOpenChange={setOpen} onUploaded={() => undefined}
    clubs={[{ id: 'riverdogs', name: 'Riverdogs' }]} teams={[]} miniLeagues={[]} competitions={[]} />;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.premium.mockResolvedValue({ Ok: { premium: true } });
  mocks.allowance.mockResolvedValue(undefined);
  mocks.register.mockResolvedValue({ id: 'saved-photo' }); mocks.scope.mockResolvedValue(undefined);
  mocks.copy.mockResolvedValue(undefined);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:local-photo') }));
});
describe('actual upload workflow across navigation', () => {
  it.each([false, true])('keeps photos from a mixed selection and makes the Vault copy opt-in (%s)', async (optIn) => {
    const client = new QueryClient();
    mocks.upload.mockResolvedValue({ url: 'https://store/photo', blobRef: { path: 'photo.jpg', content_hash: 'hash' } });
    const page = render(<QueryClientProvider client={client}><Upload /></QueryClientProvider>);
    const input = page.container.querySelector('input[accept="image/*"]');
    if (!input) throw new Error('Photo-only picker missing');
    fireEvent.change(input, { target: { files: [
      new File(['photo'], 'one.jpg', { type: 'image/jpeg' }),
      new File(['photo'], 'copy.png', { type: 'image/png' }),
      new File(['video'], 'clip.mp4', { type: 'video/mp4' }),
      new File(['video'], 'clip.MOV', { type: 'image/jpeg' }),
    ] } });
    const option = await screen.findByRole('checkbox', { name: /also save a copy/i });
    expect(option).not.toBeChecked();
    if (optIn) fireEvent.click(option);
    fireEvent.click(screen.getByRole('button', { name: /Share/ }));
    await waitFor(() => expect(mocks.scope).toHaveBeenCalledTimes(1));
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.register).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'photo', mime: 'image/jpeg' }));
    expect(mocks.allowance).toHaveBeenCalledWith({}, 'clubs/riverdogs/gallery/photo.jpg', 1);
    if (optIn) await waitFor(() => expect(mocks.copy).toHaveBeenCalledTimes(1));
    else expect(mocks.copy).not.toHaveBeenCalled();
  });

  it('never offers a private copy on the Free plan', async () => {
    mocks.premium.mockResolvedValue({ Ok: { premium: false } });
    const client = new QueryClient();
    const page = render(<QueryClientProvider client={client}><Upload /></QueryClientProvider>);
    const input = page.container.querySelector('input[type="file"]');
    if (!input) throw new Error('File picker missing');
    fireEvent.change(input, { target: { files: [new File(['photo'], 'free.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(client.getQueryData(['gallery-vault-option', 'paul', 'riverdogs', ''])).toBe(false));
    expect(screen.queryByRole('checkbox', { name: /also save a copy/i })).not.toBeInTheDocument();
  });

  it('refuses an over-limit album before any upload or gallery registration', async () => {
    mocks.allowance.mockRejectedValueOnce(new Error("You've used your 10 free photo uploads this cycle. Upgrade to Pro for unlimited uploads."));
    const client = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const page = render(<Upload />, { wrapper });
    const input = page.container.querySelector('input[type="file"]');
    if (!input) throw new Error('File picker missing');
    fireEvent.change(input, { target: { files: [new File(['photo'], 'one.jpg', { type: 'image/jpeg' }), new File(['other'], 'two.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Share/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Share/ }));
    await waitFor(() => expect(mocks.allowance).toHaveBeenCalledWith({}, 'clubs/riverdogs/gallery/photo.jpg', 2));
    await waitFor(() => expect(screen.getByRole('button', { name: /Share/ })).toBeEnabled());
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.register).not.toHaveBeenCalled();
  });
  it('continues after leaving, restores pending previews and refreshes the inactive feed on completion', async () => {
    let resolveUpload: (value: unknown) => void = () => {};
    mocks.upload.mockReturnValue(new Promise(resolve => { resolveUpload = resolve; }));
    const client = new QueryClient();
    client.setQueryData(['icp-media-feed', 'paul'], { posts: [] });
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const page = render(<><Upload /><Preview client={client} /></>, { wrapper });
    const file = new File(['photo'], 'photo.jpg', { type: 'image/jpeg' });
    const input = page.container.querySelector('input[type="file"]');
    if (!input) throw new Error('File picker missing');
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Share/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Share/ }));
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status').textContent).toContain('pending');
    page.unmount();
    const returned = render(<Preview client={client} />, { wrapper });
    expect(screen.getByRole('status').textContent).toContain('pending');
    returned.unmount();
    await act(async () => resolveUpload({ url: 'https://store/photo', blobRef: { path: 'photo', content_hash: 'hash' } }));
    await waitFor(() => expect(client.getQueryState(['icp-media-feed', 'paul'])?.isInvalidated).toBe(true));
    render(<Preview client={client} />, { wrapper });
    expect(screen.getByRole('status').textContent).toContain('saved-photo');
    expect(mocks.register).toHaveBeenCalledTimes(1);
    act(() => reconcileGalleryUploads(client, 'paul', ['saved-photo']));
    expect(screen.getByRole('status').textContent).toBe('');
  });
});