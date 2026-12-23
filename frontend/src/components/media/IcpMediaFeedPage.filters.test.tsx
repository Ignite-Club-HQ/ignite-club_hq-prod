import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({
  club: 'winter-cats' as string | null, reads: vi.fn(), pending: [] as any[], posts: [] as any[],
  comments: vi.fn(), reconcile: vi.fn(), resolvePhoto: vi.fn(), lightbox: vi.fn(),
  missingPhoto: '' as string, params: new URLSearchParams(), queryOptions: new Map<string, unknown>(), memberTeamIds: ['peanut', 'hawks'],
}));
vi.mock('./pendingGalleryUploads', () => ({ usePendingGalleryUploads: () => state.pending, reconcileGalleryUploads: state.reconcile }));
vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: vi.fn(async () => []) }));
vi.mock('@/components/EmojiReactions', () => ({ EmojiReactions: () => <span>Reaction controls</span> }));
vi.mock('@/components/AlbumCarousel', () => ({ AlbumCarousel: ({ photos }: { photos: { file_url: string }[] }) => <img src={photos[0]?.file_url} alt="Gallery photo" /> }));
vi.mock('@/hooks/useClubTheme', () => ({ useClubTheme: () => ({ activeClubFilter: state.club }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'member' }, profile: null }), useOptionalAuth: () => null }));
vi.mock('react-router-dom', () => ({ useSearchParams: () => [state.params, vi.fn()], useLocation: () => ({ key: 'gallery-test' }) }));
vi.mock('@/hooks/useIcpMediaAvailability', () => ({
  useIcpMediaAvailability: () => (source: string) => source === state.missingPhoto ? 'missing' : 'available',
}));
vi.mock('@/live/mediaDecrypt', () => ({
  storedIcpPrincipal: () => 'member',
  icpPhotoResolutionScope: () => 'test-gallery',
  readCachedIcpBlobObjectUrl: async () => null,
  resolveIcpBlobObjectUrl: state.resolvePhoto,
}));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-query')>(),
  useQuery: (options: { queryKey: string[]; enabled?: boolean; refetchInterval?: number | false }) => {
    state.reads(options.queryKey);
    state.queryOptions.set(options.queryKey.join(":"), options);
    if (options.queryKey[0] === 'icp-media-post-details') return { data: null, isLoading: true };
    if (options.queryKey[0] === 'icp-gallery-comments') return { data: [], isLoading: true };
    if (['icp-gallery-card', 'icp-gallery-card-assets', 'icp-gallery-linked-post', 'icp-gallery-views'].includes(options.queryKey[0])) return { data: null };
    if (options.queryKey[0] === 'icp-gallery-moderation') return { data: [] };
    if (options.queryKey[0] === 'blocked-users') return { data: [] };
    return options.queryKey[0] === 'icp-principal' ? { data: 'member' } : {
      data: { posts: state.posts, options: {
        clubs: [{ id: 'winter-cats', name: 'Winter Cats' }, { id: 'riverdogs', name: 'Riverdogs' }],
        teams: [{ id: 'peanut', name: 'Peanut', club_id: 'winter-cats' }, { id: 'hawks', name: 'Hawks', club_id: 'riverdogs' }],
        memberTeamIds: state.memberTeamIds,
        miniLeagues: [{ id: 'cats-league', name: 'Cats League', club_id: 'winter-cats' }, { id: 'dogs-league', name: 'Dogs League', club_id: 'riverdogs' }],
        competitions: [],
      } },
    };
  },
  useMutation: () => ({}), useQueryClient: () => ({}),
}));
vi.mock('@/components/ui/drawer', () => ({
  Drawer: ({ open, children }: any) => open ? <div>{children}</div> : null,
  DrawerContent: ({ children }: any) => <div>{children}</div>,
  DrawerHeader: ({ children }: any) => <div>{children}</div>,
  DrawerTitle: ({ children }: any) => <h2>{children}</h2>,
}));
vi.mock('@/components/media/IcpUploadPhotoSheet', () => ({ IcpUploadPhotoSheet: () => null }));
vi.mock('@/components/media/MediaHeaderSponsorStrip', () => ({ MediaHeaderSponsorStrip: () => null }));
vi.mock('@/components/media/MediaSponsorTile', () => ({ MediaSponsorTile: () => null }));
vi.mock('@/components/MediaCommentSheet', () => ({ MediaCommentSheet: (props: any) => { state.comments(props); return null; } }));
vi.mock('@/components/PhotoLightbox', () => ({ PhotoLightbox: (props: unknown) => { state.lightbox(props); return null; } }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/lib/miniLeaguesFeature', () => ({ MINI_LEAGUES_ENABLED: true }));
import { IcpMediaFeedPage } from './IcpMediaFeedPage';
import { acknowledgedGalleryPosts } from './acknowledgedGalleryPosts';
afterEach(() => { cleanup(); state.club = 'winter-cats'; state.missingPhoto = ''; state.reads.mockClear(); state.pending = []; state.posts = []; state.memberTeamIds = ['peanut', 'hawks']; state.comments.mockClear(); state.reconcile.mockClear(); state.params = new URLSearchParams(); state.resolvePhoto.mockReset(); state.lightbox.mockClear(); state.queryOptions.clear(); vi.unstubAllGlobals(); });
describe('gallery theme club scope', () => {
  it('omits a post when all its photos are missing and keeps other photos visible', () => {
    const [base] = acknowledgedGalleryPosts([{
      id: 'local', batchId: 'batch', src: 'blob:survivor', clubId: 'winter-cats', clubName: 'Winter Cats',
      teamId: null, scopeName: null, competitionId: null, isVideo: false, assetId: 'survivor', settled: true,
      publication: { albumId: null, miniLeagueId: null, eventId: null, caption: null, createdAtMs: 1234 },
    }], 'member');
    state.missingPhoto = 'https://store-cai.raw.icp0.io/clubs/winter-cats/old.jpg';
    state.posts = [
      { ...base, id: 'expired-post', representativeAssetId: 'expired', caption: 'Expired post caption',
        assets: [{ ...base.assets[0], id: 'expired', sourceUrl: state.missingPhoto, url: 'blob:stale' }] },
      { ...base, id: 'surviving-post', caption: 'Visible post caption' },
    ];
    render(<IcpMediaFeedPage />);
    expect(screen.queryByText('Expired post caption')).not.toBeInTheDocument();
    expect(screen.getByText('Visible post caption')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Gallery photo' })).toHaveAttribute('src', 'blob:survivor');
  });

  it('only unlocks the first two posts, a directly opened photo and posts approaching the viewport', async () => {
    const observers = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(element: Element) { observers.set(element, this.callback); }
      disconnect() {}
    });
    const [base] = acknowledgedGalleryPosts([{
      id: 'local', batchId: 'batch', src: 'blob:local', clubId: 'winter-cats', clubName: 'Winter Cats',
      teamId: null, scopeName: null, competitionId: null, isVideo: false, assetId: 'photo-0', settled: true,
      publication: { albumId: null, miniLeagueId: null, eventId: null, caption: null, createdAtMs: 1234 },
    }], 'member');
    state.posts = Array.from({ length: 12 }, (_, index) => ({
      ...base,
      id: `post-${index}`,
      representativeAssetId: `photo-${index}`,
      createdAtMs: 1234 - index,
      clubId: index === 11 ? 'riverdogs' : 'winter-cats',
      assets: [{ ...base.assets[0], id: `photo-${index}`, url: '', sourceUrl: `https://photos.example/lazy-${index}`, loading: true }],
    }));
    state.params = new URLSearchParams('photo=photo-8');
    state.resolvePhoto.mockImplementation(async (url: string) => url.replace('https://photos.example/', 'blob:'));

    render(<IcpMediaFeedPage />);

    await waitFor(() => expect(state.resolvePhoto.mock.calls.flat().sort()).toEqual([
      'https://photos.example/lazy-0', 'https://photos.example/lazy-1', 'https://photos.example/lazy-8',
    ]));
    expect(state.lightbox.mock.lastCall?.[0]).toMatchObject({ isOpen: true, currentIndex: 8 });
    const row = document.querySelector('[data-reading-row="winter-cats:post-2"]')?.firstElementChild;
    expect(row).toBeTruthy();
    const setIntersection = (isIntersecting: boolean) => {
      act(() => observers.get(row!)?.([{ isIntersecting }] as IntersectionObserverEntry[], {} as IntersectionObserver));
    };
    const detailsKey = 'icp-media-post-details:member:winter-cats:photo-2';
    const viewsKey = 'icp-gallery-views:member:winter-cats:photo-2';
    setIntersection(true);
    await waitFor(() => expect(state.resolvePhoto).toHaveBeenCalledTimes(4));
    expect(state.resolvePhoto).toHaveBeenLastCalledWith('https://photos.example/lazy-2');
    for (const key of [detailsKey, viewsKey]) {
      expect(state.queryOptions.get(key)).toMatchObject({ enabled: true, refetchInterval: 30_000 });
    }
    setIntersection(false);
    for (const key of [detailsKey, viewsKey]) {
      expect(state.queryOptions.get(key)).toMatchObject({ enabled: false, refetchInterval: false });
    }
  });

  it('opens comments on the actual acknowledged asset before canonical feed or details finish', () => {
    state.pending = [{ id:'local', batchId:'batch', src:'blob:local', clubId:'winter-cats', clubName:'Winter Cats', teamId:'peanut', scopeName:'Peanut', competitionId:null, isVideo:false,
      assetId:'published-asset', settled:true, publication:{albumId:null,miniLeagueId:null,eventId:null,caption:null,createdAtMs:1234} }];
    render(<IcpMediaFeedPage />);
    fireEvent.click(screen.getByRole('button',{name:'Comments'}));
    expect(state.reads).toHaveBeenCalledWith(['icp-gallery-comments','member','winter-cats','published-asset']);
  });
  it('keeps the uploaded image visible through an unreadable feed receipt', () => {
    state.pending = [{ id: 'local', batchId: 'batch', src: 'blob:local', clubId: 'winter-cats', clubName: 'Winter Cats',
      teamId: null, scopeName: null, competitionId: null, isVideo: false, assetId: 'published-asset', settled: true,
      publication: { albumId: null, miniLeagueId: null, eventId: null, caption: null, createdAtMs: 1234 } }];
    const gallery = render(<IcpMediaFeedPage />);
    const photoSrc = () => screen.getByRole('img', { name: 'Gallery photo' }).getAttribute('src');
    expect(photoSrc()).toBe('blob:local');

    const asset = { id: 'published-asset', url: 'blob:confirmed', loading: true, isVideo: false };
    const [localPost] = acknowledgedGalleryPosts(state.pending, 'member');
    const post = { ...localPost, assets: [asset] };
    state.posts = [post];
    gallery.rerender(<IcpMediaFeedPage />);
    expect(photoSrc()).toBe('blob:local');
    expect(state.reconcile).toHaveBeenLastCalledWith(expect.anything(), 'member', []);

    state.posts = [{ ...post, assets: [{ ...asset, loading: false }] }];
    gallery.rerender(<IcpMediaFeedPage />);
    expect(photoSrc()).toBe('blob:confirmed');
    expect(state.reconcile).toHaveBeenLastCalledWith(expect.anything(), 'member', [asset.id]);
  });

  it('offers only the theme club teams and leagues, including after clearing', () => {
    render(<IcpMediaFeedPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    expect(screen.getByRole('button', { name: 'Peanut' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Cats League/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Riverdogs' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'All Clubs' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hawks' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Dogs League/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Peanut' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('button', { name: 'Peanut' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hawks' })).toBeNull();
  });
  it('offers no team filters for a club administrator without personal team memberships', () => {
    state.memberTeamIds = [];
    render(<IcpMediaFeedPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    expect(screen.queryByRole('button', { name: 'Peanut' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hawks' })).toBeNull();
  });
  it('keeps club selection available without a theme club and narrows teams locally', () => {
    state.club = null;
    render(<IcpMediaFeedPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Riverdogs' }));
    expect(screen.getByRole('button', { name: 'Hawks' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Peanut' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('button', { name: 'Peanut' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hawks' })).toBeTruthy();
  });
});
