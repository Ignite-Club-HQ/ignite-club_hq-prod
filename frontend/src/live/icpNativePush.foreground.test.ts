import { beforeEach, afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  mode: true,
  prod: false,
  queues: [] as string[],
  createChannel: vi.fn().mockResolvedValue(undefined),
  platform: 'android',
  push: new Map<string, (event: any) => void>(),
  firebase: new Map<string, (event: any) => void>(),
  present: vi.fn().mockResolvedValue(undefined),
  registerPreviewKey: vi.fn(),
  retirePreviewKey: vi.fn().mockResolvedValue(undefined),
  registerToken: vi.fn().mockResolvedValue(undefined),
  unregisterToken: vi.fn().mockResolvedValue(undefined),
  preview: vi.fn(),
  toast: vi.fn().mockReturnValue({ id: 'toast-1' }),
  removeToast: vi.fn(),
}));
vi.mock('./icpPushMode', () => ({ usesDevIcpPush: () => state.mode, isDevIcpPushTarget: () => true, isOpenCloudProdPushTarget: () => state.prod, groupPushQueues: () => state.queues }));
vi.mock('./internetIdentityAuth', () => ({ getCurrentInternetIdentity: async () => ({
  getPrincipal: () => ({ isAnonymous: () => false, toText: () => 'account-a' }),
}) }));
vi.mock('./targetRegistry', () => ({ getActiveIcpTarget: () => ({ host: 'https://icp-api.io', canisterIds: { notification_queue: 'base-queue' } }) }));
vi.mock('@capacitor/app', () => ({ App: { getInfo: async () => ({ version: '1.2.3', build: '42' }) } }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => state.platform },
  registerPlugin: () => ({ present: state.present, registerPreviewKey: state.registerPreviewKey, retirePreviewKey: state.retirePreviewKey }) }));
vi.mock('./features/notifications', () => ({ registerLiveDeviceToken: state.registerToken, unregisterLiveDeviceToken: state.unregisterToken }));
vi.mock('./icpForegroundAlertPreview', () => ({ resolveIcpForegroundAlert: state.preview }));
vi.mock('@/hooks/use-toast', () => ({ toast: state.toast, removeToast: state.removeToast }));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {
  checkPermissions: async () => ({ receive: 'granted' }),
  createChannel: state.createChannel,
  addListener: async (name: string, callback: (event: any) => void) => {
    state.push.set(name, callback);
    return { remove: async () => { state.push.delete(name); } };
  },
  register: async () => { state.push.get('registration')?.({}); },
} }));
vi.mock('@capacitor-firebase/messaging', () => ({ FirebaseMessaging: {
  getToken: async () => ({ token: 'phone-token' }),
  addListener: async (name: string, callback: (event: any) => void) => {
    state.firebase.set(name, callback);
    return { remove: async () => { state.firebase.delete(name); } };
  },
} }));
import { initializeDevIcpNativePush, revokeDevIcpNativePush } from './icpNativePush';

const notification = (id = 'alert-1', recipient = 'account-a', backend = 'icp-dev') => ({
  id, data: { notification_id: id, recipient, ignite_backend: backend },
});

beforeEach(() => {
  state.mode = true; state.prod = false; state.platform = 'android'; state.queues = [];
  state.createChannel.mockClear();
  state.present.mockClear();
  state.registerPreviewKey.mockReset().mockRejectedValue(new Error('Old native build'));
  state.retirePreviewKey.mockClear();
  state.registerToken.mockClear();
  state.unregisterToken.mockReset().mockResolvedValue(undefined);
  state.preview.mockReset();
  state.toast.mockClear();
  state.removeToast.mockClear();
  vi.stubEnv('IGNITE_LIVE_DEV_ICP_PUSH_ENABLED', undefined);
});
afterEach(async () => { await revokeDevIcpNativePush(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it.each(['account-a', 'principal:account-a'])('links the signed-in account %s without the obsolete build flag', async account => {
  expect(await initializeDevIcpNativePush(account, false)).toEqual({ success: true });
  expect(state.registerToken).toHaveBeenCalledTimes(1);
  expect(state.registerToken.mock.calls[0]?.[1]).toEqual({ token: 'phone-token', platform: 'android' });
  expect(state.registerToken.mock.calls[0]?.[0].identity.getPrincipal().toText()).toBe('account-a');
});

it('registers a signed-in PROD Android account on the shared default channel', async () => {
  state.prod = true;
  state.queues = ['fixture-messaging-group'];
  expect(await initializeDevIcpNativePush('account-a', false)).toEqual({ success: true });
  expect(state.createChannel).toHaveBeenCalledExactlyOnceWith({
    id: 'default', name: 'Default', importance: 5, visibility: 1, sound: 'default', vibration: true,
  });
  expect(state.registerToken).toHaveBeenCalledTimes(2);
  expect(state.registerToken.mock.calls.map(([, device]) => device)).toEqual([
    { token: 'phone-token', platform: 'android', appVersion: '1.2.3', buildNumber: '42' },
    { token: 'phone-token', platform: 'android', appVersion: '1.2.3', buildNumber: '42' },
  ]);
});

it.each(['icp-test-alert', 'account-b'])('refuses an account mismatch %s before token registration', async account => {
  expect((await initializeDevIcpNativePush(account, false)).success).toBe(false);
  expect(state.registerToken).not.toHaveBeenCalled();
});

it('registers only the installation public material and retires the local key at sign-out', async () => {
  const publicMaterial = { p256dh: 'device-public-key', auth: 'native-preview-v1:device-auth' };
  state.registerPreviewKey.mockResolvedValue(publicMaterial);
  expect(await initializeDevIcpNativePush('account-a', false)).toEqual({ success: true });
  expect(state.registerPreviewKey).toHaveBeenCalledWith({ account: 'account-a', environment: 'dev' });
  expect(state.registerToken.mock.calls[0]?.[1]).toEqual({ token: 'phone-token', platform: 'android', ...publicMaterial });
  await revokeDevIcpNativePush('account-a');
  expect(state.retirePreviewKey).toHaveBeenCalledWith({ account: 'account-a' });
});

it.each(['android', 'ios'])('receives Firebase foreground notifications on %s once across both plugins', async platform => {
  state.platform = platform;
  expect(await initializeDevIcpNativePush('account-a', false)).toEqual({ success: true });
  const received = vi.fn();
  window.addEventListener('ignite:icp-push-received', received);
  try {
    state.firebase.get('notificationReceived')?.({ notification: notification() });
    expect(received).toHaveBeenCalledTimes(1);
    state.push.get('pushNotificationReceived')?.(notification());
    expect(received).toHaveBeenCalledTimes(1);
    state.firebase.get('notificationReceived')?.({ notification: notification('alert-2') });
    expect(received).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => {
      expect(state.present).toHaveBeenCalledTimes(platform === 'android' ? 2 : 0);
    });
    if (platform === 'android') expect(state.present).toHaveBeenCalledWith({
      backend: 'icp-dev', recipient: 'account-a', account: 'account-a', id: 'alert-1', url: '/notifications',
    });
  } finally { window.removeEventListener('ignite:icp-push-received', received); }
});

it('ignores other accounts, email payloads, switched modes and retired listeners', async () => {
  await initializeDevIcpNativePush('account-a', false);
  const receive = state.firebase.get('notificationReceived');
  expect(receive).toBeTypeOf('function');
  const received = vi.fn();
  window.addEventListener('ignite:icp-push-received', received);
  try {
    receive?.({ notification: notification('wrong-account', 'account-b') });
    receive?.({ notification: notification('email', 'account-a', 'supabase') });
    state.mode = false;
    receive?.({ notification: notification('switched') });
    state.mode = true;
    await revokeDevIcpNativePush();
    receive?.({ notification: notification('retired') });
    expect(received).not.toHaveBeenCalled();
    expect(state.present).not.toHaveBeenCalled();
    expect(state.firebase.has('notificationReceived')).toBe(false);
  } finally { window.removeEventListener('ignite:icp-push-received', received); }
});

it('does not re-present PushNotifications receipts already displayed by the native plugin', async () => {
  await initializeDevIcpNativePush('account-a', false);
  state.push.get('pushNotificationReceived')?.(notification());
  state.firebase.get('notificationReceived')?.({ notification: notification() });
  await Promise.resolve();
  expect(state.present).not.toHaveBeenCalled();
});

it('passes only the public alert kind to the native presenter and clears the in-app preview on hiding', async () => {
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  state.preview.mockResolvedValue({ title: 'Sub due', description: 'Player off: Alex · Player on: Sam' });
  await initializeDevIcpNativePush('account-a', false);
  const alert = notification();
  state.firebase.get('notificationReceived')?.({ notification: { ...alert, data: { ...alert.data, kind: 'pitch_board_substitution' } } });
  await vi.waitFor(() => expect(state.toast).toHaveBeenCalledWith({ title: 'Sub due', description: 'Player off: Alex · Player on: Sam' }));
  expect(state.present).toHaveBeenCalledOnce();
  expect(state.present).toHaveBeenCalledWith({ backend: 'icp-dev', recipient: 'account-a', account: 'account-a',
    id: 'alert-1', url: '/notifications', kind: 'pitch_board_substitution' });
  visible.mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(state.removeToast).toHaveBeenCalledWith('toast-1');
});

it('refreshes the app after a native substitution without replacing the system preview', async () => {
  const received = vi.fn();
  window.addEventListener('ignite:icp-push-received', received);
  try {
    await initializeDevIcpNativePush('account-a', false);
    const alert = notification();
    state.firebase.get('notificationReceived')?.({ notification: { ...alert, data: {
      ...alert.data, kind: 'pitch_board_substitution', native_preview_presented: '1',
    } } });
    expect(state.present).not.toHaveBeenCalled();
    expect(received).toHaveBeenCalledOnce();
  } finally { window.removeEventListener('ignite:icp-push-received', received); }
});

it.each([false, true])('starts push removal in both groups concurrently (PROD=%s) and waits for both confirmations', async production => {
  state.prod = production;
  state.queues = ['secondary-queue'];
  expect(await initializeDevIcpNativePush('account-a', false)).toEqual({ success: true });
  const finish = new Map<string, () => void>();
  state.unregisterToken.mockImplementation((ctx: { target: { canisterIds: { notification_queue: string } } }) =>
    new Promise<void>(resolve => finish.set(ctx.target.canisterIds.notification_queue, resolve)),
  );
  const revoking = revokeDevIcpNativePush('account-a');
  let settled = false;
  void revoking.then(() => { settled = true; });
  try {
    await vi.waitFor(() => {
      expect(finish.has('base-queue')).toBe(true);
      expect(finish.has('secondary-queue')).toBe(true);
    });
    finish.get('base-queue')?.();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(state.unregisterToken).toHaveBeenCalledTimes(2);
  } finally {
    // Release both promises even if an assertion fails.
    for (const resolve of finish.values()) resolve();
    // If the implementation is accidentally serial, finish the late call too.
    state.unregisterToken.mockResolvedValue(undefined);
    await revoking;
  }
  expect(settled).toBe(true);
});
