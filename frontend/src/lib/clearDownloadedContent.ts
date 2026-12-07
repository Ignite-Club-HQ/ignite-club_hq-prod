import { clearDeviceReadCacheStorage } from './deviceCacheBudget';
import { clearAllMessageCaches } from './messageCache';
import { clearMessagesPageCache } from './messagesPageCache';
import { forgetSavedQueryCopies } from './queryCachePersistence';
import { clearMediaCache } from './mediaCache';
import { clearClubTeamCache } from './clubTeamCache';

/** Remove downloaded data and saved key copies while preserving auth, drafts and write receipts. */
export async function clearDownloadedContent(): Promise<void> {
  clearAllMessageCaches();
  clearMessagesPageCache();
  clearMediaCache();
  clearClubTeamCache();
  forgetSavedQueryCopies();
  const [photos, queries, signedUrls, nativeKeys, chatKeys] = await Promise.all([
    import('@/live/deviceMediaCache'), import('./icpQueryCachePersist'),
    import('@/hooks/useSignedPhotoUrl'), import('@/live/devNativeVetKeyCache'), import('@/live/nativeChatKeyVault'),
  ]);
  signedUrls.clearSignedUrlCache();
  photos.clearStoredDeviceKeys();
  await Promise.all([photos.clearDeviceCachedPhotos(), queries.clearPersistedIcpQueryCache(), nativeKeys.clearDevNativeVetKeyCache(), chatKeys.clearNativeChatKeyCache()]);
  clearDeviceReadCacheStorage();
}
