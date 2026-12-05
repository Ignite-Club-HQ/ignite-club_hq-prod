import { beforeEach, afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  mode: true,
  platform: 'android',
  push: new Map<string, (event: any) => void>(),
  firebase: new Map<string, (event: any) => void>(),
  present: vi.fn().mockResolvedValue(undefined),
  listPendingSubstitutions: vi.fn(),
  updateSubstitutionPreview: vi.fn().mockResolvedValue(undefined),
  clearSubstitutionPreviews: vi.fn().mockResolvedValue(undefined),
  registerToken: vi.fn().mockResolvedValue(undefined),
  preview: vi.fn(),
  toast: vi.fn().mockReturnValue({ id: 'toast-1' }),
  removeToast: vi.fn(),
}));
vi.mock('./icpPushMode', () => ({ usesDevIcpPush: () => state.mode, isDevIcpPushTarget: () => true, groupPushQueues: () => [] }));
vi.mock('./internetIdentityAuth', () => ({ getCurrentInternetIdentity: async () => ({
  getPrincipal: () => ({ isAnonymous: () => false, toText: () => 'account-a' }),
}) }));
vi.mock('./targetRegistry', () => ({ getActiveIcpTarget: () => ({ host: 'https://icp-api.io', canisterIds: {} }) }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => state.platform },
  registerPlugin: () => ({ present: state.present, listPendingSubstitutions: state.listPendingSubstitutions,
    updateSubstitutionPreview: state.updateSubstitutionPreview, clearSubstitutionPreviews: state.clearSubstitutionPreviews }) }));
vi.mock('./features/notifications', () => ({ registerLiveDeviceToken: state.registerToken, unregisterLiveDeviceToken: async () => undefined }));
vi.mock('./icpForegroundAlertPreview', () => ({ resolveIcpForegroundAlert: state.preview }));
vi.mock('@/hooks/use-toast', () => ({ toast: state.toast, removeToast: state.removeToast }));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {
  checkPermissions: async () => ({ receive: 'granted' }),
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
import { retirePrivateProfileSession } from './privateProfileSession';

const notification = (id = 'alert-1', recipient = 'account-a', backend = 'icp-dev') => ({
  id, data: { notification_id: id, recipient, ignite_backend: backend },
});
const subId = 'pitch-sub-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-2-0-account-a';
const subAlert = { ...notification(subId), data: { ...notification(subId).data, kind: 'pitch_board_substitution' } };
const subPreview = { title: 'Sub due', description: 'Player off: Alex · Player on: Sam' };

beforeEach(() => {
  state.mode = true; state.platform = 'android';
  state.present.mockClear();
  state.listPendingSubstitutions.mockReset().mockResolvedValue({ ids: [] });
  state.updateSubstitutionPreview.mockClear();
  state.clearSubstitutionPreviews.mockClear();
  state.registerToken.mockClear();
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

it.each(['icp-test-alert', 'account-b'])('refuses an account mismatch %s before token registration', async account => {
  expect((await initializeDevIcpNativePush(account, false)).success).toBe(false);
  expect(state.registerToken).not.toHaveBeenCalled();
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

it('updates the existing Android alert after private names resolve on the device', async () => {
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  state.preview.mockResolvedValue(subPreview);
  await initializeDevIcpNativePush('account-a', false);
  state.firebase.get('notificationReceived')?.({ notification: subAlert });
  state.push.get('pushNotificationReceived')?.(subAlert);
  await vi.waitFor(() => expect(state.toast).toHaveBeenCalledWith(subPreview));
  expect(state.present).toHaveBeenCalledOnce();
  expect(state.present).toHaveBeenCalledWith({ backend: 'icp-dev', recipient: 'account-a', account: 'account-a', id: subId,
    url: '/notifications', kind: 'pitch_board_substitution' });
  expect(state.updateSubstitutionPreview).toHaveBeenCalledExactlyOnceWith({ account: 'account-a', id: subId, description: subPreview.description });
  visible.mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(state.removeToast).toHaveBeenCalledWith('toast-1');
});

it('resolves an Android notification delivered while the app was asleep when the app becomes visible', async () => {
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  state.listPendingSubstitutions.mockResolvedValue({ ids: [subId] });
  state.preview.mockResolvedValue(subPreview);
  await initializeDevIcpNativePush('account-a', false);
  expect(state.listPendingSubstitutions).not.toHaveBeenCalled();
  expect(state.preview).not.toHaveBeenCalled();

  visible.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => {
    expect(state.updateSubstitutionPreview).toHaveBeenCalledExactlyOnceWith({ account: 'account-a', id: subId, description: subPreview.description });
  });
  expect(state.present).not.toHaveBeenCalled();
  expect(state.toast).not.toHaveBeenCalled();
});

it('clears system details and discards the in-flight preview when local authorization retires', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  let finish: (value: typeof subPreview) => void;
  state.preview.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await initializeDevIcpNativePush('account-a', false);
  state.push.get('pushNotificationReceived')?.(subAlert);
  await vi.waitFor(() => expect(state.preview).toHaveBeenCalledOnce());
  retirePrivateProfileSession();
  finish(subPreview);
  await revokeDevIcpNativePush();
  expect(state.clearSubstitutionPreviews).toHaveBeenCalledWith({ account: 'account-a' });
  expect(state.updateSubstitutionPreview).not.toHaveBeenCalled();
  expect(state.toast).not.toHaveBeenCalled();
});

it.each(['android', 'ios'])('keeps private message text in the app on %s', async platform => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  state.platform = platform;
  state.preview.mockResolvedValue({ title: 'New message', description: 'Private message' });
  await initializeDevIcpNativePush('account-a', false);
  const alert = notification();
  state.push.get('pushNotificationReceived')?.({ ...alert, data: { ...alert.data, kind: 'message_chat' } });
  await vi.waitFor(() => expect(state.toast).toHaveBeenCalledOnce());
  expect(state.updateSubstitutionPreview).not.toHaveBeenCalled();
});
