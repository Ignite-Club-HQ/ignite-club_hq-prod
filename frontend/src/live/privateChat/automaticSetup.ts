import { Capacitor } from '@capacitor/core';
import { DevBrowserChatSetup } from './browserSetup';
import { PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import { subscribeChatPokes, isChatWsHealthy } from '../wsRealtime';

export function isAutomaticDevTarget(target: { host: string; provider: string; networkKind?: string; canisterIds: Record<string, string | undefined> }): boolean {
  return target.provider === 'icp' && target.networkKind === 'cloud_engine' &&
    target.host === 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net' &&
    target.canisterIds.identity_access === 'h5lly-yyaaa-aaac5-aadqq-cai' &&
    ['gzgek-byaaa-aaac5-aadwq-cai', 'f4s7b-4qaaa-aaac5-aad5a-cai'].includes(target.canisterIds.messaging_domain ?? '');
}

export async function createAutomaticDevSetup(principal: string, conversationId: string): Promise<DevBrowserChatSetup | undefined> {
  const { withFeatureBackend } = await import('../featureRouter');
  return withFeatureBackend('messaging', {
    supabase: async () => undefined,
    icp: async ctx => {
      if (!isAutomaticDevTarget(ctx.target)) return undefined;
      const scope: PrivateChatScope = { environment: 'opencloud-dev', host: ctx.target.host,
        identityCanister: ctx.target.canisterIds.identity_access ?? '', messagingCanister: ctx.target.canisterIds.messaging_domain ?? '',
        principal, deviceId: 'browser-setup-slot', conversationId };
      scopeKey(scope);
      if (ctx.target.status === 'disabled' || ctx.identity.getPrincipal().toText() !== principal) throw new PrivateChatError('session');
      const { connectLiveMessagingDomain } = await import('../domains');
      const connection = await connectLiveMessagingDomain(ctx.target, ctx.identity);
      if (connection.canisterId.toText() !== scope.messagingCanister) throw new PrivateChatError('scope');
      return new DevBrowserChatSetup(scope, connection.actor, undefined, true);
    },
  }, { shared: 'person' });
}

// Session-scoped background enrollment, never a sign-in blocker or key export.
export function startAutomaticDevEncryption(principal: string): () => void {
  const lifetime = new AbortController();
  let active: DevBrowserChatSetup | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scanning = false;
  let armed = false;
  let unsubscribe: (() => void) | undefined;
  const wake = () => { if (armed && !scanning && !lifetime.signal.aborted) { clearTimeout(timer); void scan(); } };
  const stop = () => {
    lifetime.abort(); clearTimeout(timer); active?.close(); unsubscribe?.();
    window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake);
  };
  const scan = async () => {
    if (scanning || lifetime.signal.aborted) return;
    scanning = true;
    let pending = false;
    try {
      if (lifetime.signal.aborted || document.visibilityState === 'hidden') return;
      const { withFeatureBackend } = await import('../featureRouter');
      const { readMyRecentLiveConversations } = await import('../features/messaging');
      const rows = await withFeatureBackend('messaging', { supabase: async () => [], icp: async ctx => {
        if (!isAutomaticDevTarget(ctx.target) || ctx.identity.getPrincipal().toText() !== principal) throw new PrivateChatError('session');
        return readMyRecentLiveConversations(ctx, 20);
      } }, { shared: 'person' });
      for (const row of rows.filter(r => r.kind === 'direct').slice(0, 10)) {
        if (lifetime.signal.aborted) return;
        active = await createAutomaticDevSetup(principal, row.conversation_id);
        if (lifetime.signal.aborted) { active?.close(); return; }
        try {
          if (active) {
            const state = await active.inspect();
            if (state.empty && !state.session[0]?.welcome.length) pending = (await active.advance()).kind !== 'ready' || pending;
          }
        } catch { /* refused/unknown setup stays locked, never downgrade */ }
        finally { active?.close(); active = undefined; }
      }
    } catch { console.warn('[private-chat] background DEV setup is unavailable'); }
    finally {
      scanning = false;
      // No endless per-DM scans when the socket is healthy and setup is done.
      if (!lifetime.signal.aborted && (pending || !isChatWsHealthy())) timer = setTimeout(wake, pending ? 15_000 : 60_000);
    }
  };
  void (async () => {
    try {
      if (Capacitor.isNativePlatform()) return;
      active = await createAutomaticDevSetup(principal, 'device-bootstrap');
      if (lifetime.signal.aborted) { active?.close(); return; }
      if (!active) return;
      await active.initializeDevice(); active.close(); active = undefined;
      if (!lifetime.signal.aborted) {
        armed = true; unsubscribe = subscribeChatPokes(wake);
        window.addEventListener('focus', wake); document.addEventListener('visibilitychange', wake);
        await scan();
      }
    } catch { console.warn('[private-chat] automatic DEV device registration is unavailable'); active?.close(); active = undefined; }
  })();
  return stop;
}