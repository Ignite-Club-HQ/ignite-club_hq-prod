import { DevBrowserChatSetup } from './browserSetup';
import { PrivateChatError, releasedEnvironmentFor, scopeKey, type PrivateChatScope } from './scope';
import { subscribeChatPokes, isChatWsHealthy } from '../wsRealtime';
import { RetainedConnections } from './retainedConnections';
import { rememberEncryptedPreview, rememberEncryptedThread } from './encryptedPreviewMemory';
import { lastConfirmedEncryptedPreview } from './latestInboxPreview';

export type AutomaticConnection = { setup: DevBrowserChatSetup; release(): void; discard(): void };
let accountRuntime: { principal: string; connections: RetainedConnections<DevBrowserChatSetup> } | undefined;
let accountGeneration = 0;

export function isAutomaticDevTarget(target: { host: string; provider: string; networkKind?: string; canisterIds: Record<string, string | undefined> }): boolean {
  return target.provider === 'icp' && target.networkKind === 'cloud_engine' &&
    releasedEnvironmentFor(target.host, target.canisterIds.identity_access, target.canisterIds.messaging_domain) !== undefined;
}

export async function createAutomaticDevSetup(principal: string, conversationId: string): Promise<DevBrowserChatSetup | undefined> {
  const { withFeatureBackend } = await import('../featureRouter');
  return withFeatureBackend('messaging', {
    supabase: async () => undefined,
    icp: async ctx => {
      if (!isAutomaticDevTarget(ctx.target)) return undefined;
      const environment = releasedEnvironmentFor(ctx.target.host, ctx.target.canisterIds.identity_access, ctx.target.canisterIds.messaging_domain);
      if (!environment) throw new PrivateChatError('scope');
      const scope: PrivateChatScope = { environment, host: ctx.target.host,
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

export async function acquireAutomaticDevSetup(principal: string, conversationId: string): Promise<AutomaticConnection | undefined> {
  const generation = accountGeneration;
  const initial = accountRuntime;
  if (initial && initial.principal !== principal) throw new PrivateChatError('session');
  // Resolve the current authority on each acquire; a changed deployment cannot
  // reuse an old actor/key even when the principal and conversation match.
  const candidate = await createAutomaticDevSetup(principal, conversationId);
  if (generation !== accountGeneration) { candidate?.close(); throw new PrivateChatError('session'); }
  if (!candidate) return undefined;
  // A route can mount before the sign-in effect finishes importing this module.
  // Only the current, server-bound identity check above can create that runtime.
  const runtime = accountRuntime ?? { principal, connections: new RetainedConnections<DevBrowserChatSetup>() };
  if (runtime.principal !== principal) { candidate.close(); throw new PrivateChatError('session'); }
  accountRuntime = runtime;
  try {
    const lease = runtime.connections.acquire(scopeKey(candidate.binding()), () => candidate);
    if (lease.value !== candidate) candidate.close();
    return { setup: lease.value, release: lease.release, discard: lease.discard };
  } catch (error) { candidate.close(); throw error; }
}

// Session-scoped background enrollment, never a sign-in blocker or key export.
export function startAutomaticDevEncryption(principal: string): () => void {
  if (accountRuntime?.principal !== principal) { accountRuntime?.connections.close(); accountGeneration++; }
  const runtime = accountRuntime?.principal === principal ? accountRuntime : { principal, connections: new RetainedConnections<DevBrowserChatSetup>() };
  accountRuntime = runtime;
  const lifetime = new AbortController();
  let active: DevBrowserChatSetup | undefined;
  let connection: AutomaticConnection | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let bootstrapAttempts = 0;
  let scanning = false;
  let armed = false;
  let queued = false;
  const pokedConversations = new Set<string>();
  // A healthy socket normally delivers the package-only poke immediately.
  // Remember completed chats so the slower missed-poke discovery pass only
  // sets up new/unresolved DMs instead of re-reading every ready ratchet.
  const preparedConversations = new Set<string>();
  const endedConversations = new Set<string>();
  let unsubscribe: (() => void) | undefined;
  const wake = () => {
    if (!armed || lifetime.signal.aborted || document.visibilityState === 'hidden') return;
    if (scanning) { queued = true; return; }
    clearTimeout(timer); void scan();
  };
  const onPoke = (poke: { conversation_id: string }) => {
    if (pokedConversations.size < 10) pokedConversations.add(poke.conversation_id);
    wake();
  };
  const stop = () => {
    lifetime.abort(); clearTimeout(timer); active?.close(); connection?.release(); unsubscribe?.();
    preparedConversations.clear(); endedConversations.clear(); pokedConversations.clear();
    runtime.connections.close();
    if (accountRuntime === runtime) { accountRuntime = undefined; accountGeneration++; }
    window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('ignite-private-chat-device-ready', deviceReady);
  };
  const scan = async () => {
    if (scanning || lifetime.signal.aborted) return;
    scanning = true;
    let pending = false;
    let failed = false;
    const targeted = pokedConversations.size > 0;
    try {
      if (lifetime.signal.aborted || document.visibilityState === 'hidden') return;
      let rows: { kind: string; conversation_id: string }[];
      if (targeted) {
        // A socket poke is only a hint: acquire/inspect/view still authorize the
        // exact conversation. Do not rescan every chat for one incoming message.
        rows = [...pokedConversations].map(conversation_id => ({ kind: 'direct', conversation_id }));
        pokedConversations.clear();
      } else {
        const { withFeatureBackend } = await import('../featureRouter');
        const { readMyRecentLiveConversations } = await import('../features/messaging');
        rows = await withFeatureBackend('messaging', { supabase: async () => [], icp: async ctx => {
          if (!isAutomaticDevTarget(ctx.target) || ctx.identity.getPrincipal().toText() !== principal) throw new PrivateChatError('session');
          return readMyRecentLiveConversations(ctx, 20);
        } }, { shared: 'person' });
      }
      const candidates = rows.filter(r => r.kind === 'direct').slice(0, 10);
      for (const row of candidates) {
        if (endedConversations.has(row.conversation_id)) continue;
        // New empty DMs are discovered even if their package-only socket poke
        // was lost. Ready chats still refresh on pokes and unhealthy-socket
        // fallback scans, but do not pay another setup read every minute.
        if (!targeted && isChatWsHealthy() && preparedConversations.has(row.conversation_id)) continue;
        if (lifetime.signal.aborted) return;
        try {
          connection = await acquireAutomaticDevSetup(principal, row.conversation_id);
          if (lifetime.signal.aborted) { connection?.release(); return; }
          if (connection) {
            const state = await connection.setup.inspect();
            if (state.empty || state.session.length > 0) {
              const progress = await connection.setup.advance();
              if (progress.kind === 'ready') {
                await progress.session.refresh();
                const snap = progress.session.getSnapshot();
                if (snap.phase === 'error') { preparedConversations.delete(row.conversation_id); connection.discard(); }
                else {
                  preparedConversations.add(row.conversation_id);
                  // Memory-only previews so Messages shows real text, not a lock label.
                  const preview = lastConfirmedEncryptedPreview(snap.messages);
                  if (snap.phase !== 'locked') rememberEncryptedThread(principal, row.conversation_id, snap.messages);
                  if (preview) rememberEncryptedPreview(principal, row.conversation_id, preview);
                }
              }
              else { preparedConversations.delete(row.conversation_id); pending = true; }
            }
          }
        } catch (error) {
          if (error instanceof PrivateChatError && (error.stage === 'replaced' || error.stage === 'replacement')) {
            endedConversations.add(row.conversation_id);
            preparedConversations.delete(row.conversation_id);
            continue;
          }
          // A lost package poke or temporary service failure must not disable
          // discovery until somebody manually opens the conversation.
          preparedConversations.delete(row.conversation_id); failed = true;
        }
        finally { connection?.release(); connection = undefined; }
      }
      if (!targeted && !lifetime.signal.aborted) await topUpSpares();
    } catch { failed = true; console.warn('[private-chat] background DEV setup is unavailable'); }
    finally {
      scanning = false;
      if (!lifetime.signal.aborted && queued) { queued = false; timer = setTimeout(wake, 0); }
      else if (!lifetime.signal.aborted) timer = setTimeout(wake, pending || failed ? 15_000 : 60_000);
    }
  };
  // Others claim our spares to start DMs while we are offline; refill them.
  const topUpSpares = async () => {
    let spare: DevBrowserChatSetup | undefined;
    try {
      spare = await createAutomaticDevSetup(principal, 'device-bootstrap');
      if (spare && !lifetime.signal.aborted) await spare.replenishSpares();
    } catch { console.warn('[private-chat] spare packages unavailable'); }
    finally { spare?.close(); }
  };
  const bootstrap = async () => {
    try {
      active = await createAutomaticDevSetup(principal, 'device-bootstrap');
      if (lifetime.signal.aborted) { active?.close(); return; }
      if (!active) return;
      await active.initializeDevice();
      await active.replenishSpares().catch(() => console.warn('[private-chat] spare packages unavailable'));
      active.close(); active = undefined;
      if (!lifetime.signal.aborted) {
        armed = true; unsubscribe = subscribeChatPokes(onPoke);
        window.addEventListener('focus', wake); document.addEventListener('visibilitychange', wake);
        await scan();
      }
    } catch (error) {
      console.warn('[private-chat] automatic device registration is unavailable');
      active?.close(); active = undefined;
      // A newer device took over this account: never retry or take it back.
      const elsewhere = error instanceof PrivateChatError && (error.stage === 'replaced' || error.stage === 'replacement');
      if (!elsewhere && !lifetime.signal.aborted && ++bootstrapAttempts < 5) {
        timer = setTimeout(() => { void bootstrap(); }, Math.min(30_000, 2_000 * 2 ** (bootstrapAttempts - 1)));
      }
    }
  };
  const deviceReady = (event: Event) => {
    if (!(event instanceof CustomEvent) || event.detail !== principal || lifetime.signal.aborted || accountRuntime !== runtime) return;
    preparedConversations.clear(); endedConversations.clear();
    if (armed) wake();
    else if (!active) { bootstrapAttempts = 0; clearTimeout(timer); void bootstrap(); }
  };
  window.addEventListener('ignite-private-chat-device-ready', deviceReady);
  void bootstrap();
  return stop;
}