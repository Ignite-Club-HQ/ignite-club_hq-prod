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
        if (!path.endsWith('?openPitchBoard=1')) { navigate(path); return; }
        void import('@/lib/notificationClubSwitch')
          .then(({ requestClubSwitchForNotificationUrl }) => disposed ? undefined : requestClubSwitchForNotificationUrl(null, path))
          .catch(() => undefined)
          .then(() => { if (!disposed) navigate(path); });
      });
      // Never prompt or delay login/Home. Permission requests remain explicit user taps.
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