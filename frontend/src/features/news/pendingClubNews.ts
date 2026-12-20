import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { NewsAttachment } from "./newsAttachments";
import type { NewsAudience } from "./newsAudience";

export type NewsDraftFile = { id: string; file: File };
export type NewsDraft = {
  clubId: string;
  title: string;
  content: string;
  audience: NewsAudience;
  teamIds: string[];
  targetId: string;
  important: boolean;
  sendPush: boolean;
  imageFile: File | null;
  extraImages: NewsDraftFile[];
  docFiles: NewsDraftFile[];
  existingImageUrl: string | null;
  existingAttachments: NewsAttachment[];
  outcomeUnknown: boolean;
};

export type UploadedNewsAttachment = { url: string; size: number; mimeType: string | null };
export type NewsUploadCache = WeakMap<File, Map<string, Promise<UploadedNewsAttachment>>>;

export type PendingClubNews = {
  id: string;
  draft: NewsDraft;
  audienceLabel: string;
  status: "publishing" | "failed" | "unconfirmed" | "published";
  message: string;
  postId?: string;
  uploads?: NewsUploadCache;
  retryMedia?: () => void;
};

const pendingNewsPrefix = ["pending-club-news"] as const;
const pendingNewsKey = (userId: string | undefined) => [...pendingNewsPrefix, userId] as const;
// Files are local to this signed-in session. Never persist them with the public feed.
const localNewsOptions = { meta: { persist: false }, gcTime: Infinity };
const noPendingNews: PendingClubNews[] = [];

export function usePendingClubNews(userId: string | undefined) {
  const { data } = useQuery<PendingClubNews[]>({
    queryKey: pendingNewsKey(userId),
    enabled: false,
    ...localNewsOptions,
  });
  return userId ? data ?? noPendingNews : noPendingNews;
}

export function recordPendingClubNews(client: QueryClient, userId: string, post: PendingClubNews) {
  client.setQueryDefaults(pendingNewsPrefix, localNewsOptions);
  client.setQueryData<PendingClubNews[]>(pendingNewsKey(userId), previous => [
    post, ...(previous ?? []).filter(candidate => candidate.id !== post.id),
  ]);
}

export function updatePendingClubNews(client: QueryClient, userId: string, id: string, patch: Partial<PendingClubNews>) {
  client.setQueryData<PendingClubNews[]>(pendingNewsKey(userId), previous =>
    previous?.map(post => post.id === id ? { ...post, ...patch } : post));
}

export function dropPendingClubNews(client: QueryClient, userId: string, id: string) {
  client.setQueryData<PendingClubNews[]>(pendingNewsKey(userId), previous =>
    previous?.filter(post => post.id !== id));
}

export function hasPendingClubNews(client: QueryClient, userId: string, id: string) {
  return client.getQueryData<PendingClubNews[]>(pendingNewsKey(userId))?.some(post => post.id === id) ?? false;
}

export function pendingClubNewsPath(id: string) {
  return `/news?publishing=${encodeURIComponent(id)}`;
}
