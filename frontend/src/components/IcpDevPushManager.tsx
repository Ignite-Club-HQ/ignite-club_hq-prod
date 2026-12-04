import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useOptionalAuth } from '@/hooks/useAuth';

/** Mounted only for TEST Internet Identity. Does not start email push hooks. */
export function IcpDevPushManager() {
  const userId = useOptionalAuth()?.user?.id;
  const navigate = useNavigate();
  useEffect(() => {
    if (!userId) return;
    let disposed = false;
    let disposeTaps: (() => void) | undefined;
    let removeResume: (() => Promise<void>) | undefined;
    let release: (() => Promise<void>) | undefined;
    void Promise.all([import('@/live/icpNativePush'), import('@/live/icpPushTap')]).then(async ([native, taps]) => {
      if (disposed) return;
      release = () => native.releaseDevIcpNativePush(userId);
      await taps.installDevIcpPushTaps();
      if (disposed) return;
      disposeTaps = taps.subscribeDevIcpPushTaps(userId.replace(/^principal:/, ''), path => {
        void import('@/lib/notificationClubSwitch').then(async ({ requestClubSwitchForNotificationUrl }) => {
          await requestClubSwitchForNotificationUrl(null, path).catch(() => undefined);
          if (!disposed) navigate(path);
        }).catch(() => { if (!disposed) navigate(path); });
      });
      // Startup does not delay Home. PROD may prompt after its all-member switch is enabled.
      void native.initializeDevIcpNativePush(userId, false);
      const { App } = await import('@capacitor/app');
      if (disposed) return;
      const handle = await App.addListener('resume', () => {
        if (!disposed) void native.initializeDevIcpNativePush(userId, false);
      });
      if (disposed) await handle.remove();
      else removeResume = () => handle.remove();
    }).catch(() => undefined);
    return () => {
      disposed = true;
      disposeTaps?.();
      void release?.().catch(() => undefined);
      void removeResume?.();
    };
  }, [userId, navigate]);
  return null;
}