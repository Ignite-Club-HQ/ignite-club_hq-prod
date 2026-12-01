import { useEffect, useState, useSyncExternalStore } from 'react';
import { PrivateChatError } from './scope';
import { acquireAutomaticDevSetup, createAutomaticDevSetup, type AutomaticConnection } from './automaticSetup';
import type { EncryptedScreenSession } from './screenSession';
import { rememberEncryptedPreview, rememberEncryptedThread } from './encryptedPreviewMemory';
import { lastConfirmedEncryptedPreview } from './latestInboxPreview';
import { subscribeChatPokes, isChatWsHealthy } from '../wsRealtime';

/**
 * Adds encryption to the existing DM screen (no separate encrypted screen).
 * - 'off':      not an encrypted DM (email mode, historical chat) → normal chat.
 * - 'setting-up' / 'waiting': encrypted DM, sending held (never silently plaintext).
 * - 'ready':    send encrypts, received messages decrypt locally.
 */
export type EncryptedDmState =
  | { status: 'off' }
  | { status: 'setting-up' | 'waiting'; error?: string; final?: boolean; reconnect?: () => void; replaceDevice?: () => Promise<void> }
  | { status: 'ready'; session: EncryptedScreenSession };

export function encryptedDmStatusLabel(state: EncryptedDmState, otherName?: string): string | undefined {
  if (state.status === 'off') return undefined;
  if (state.status === 'ready') return 'End-to-end encrypted';
  if (state.status === 'waiting') return `Waiting for ${otherName || 'the other person'}’s device to finish automatic setup`;
  if (state.status === 'setting-up' && state.final) return 'Encryption device changed';
  return state.error ? 'Encryption could not start — retrying' : 'Securing chat…';
}

export function encryptedDmSendHoldMessage(state: EncryptedDmState, otherName?: string): string {
  if (state.status === 'waiting') return `${otherName || 'The other person'}’s device will finish encryption setup automatically while they are online. Neither of you needs to keep this chat open.`;
  if (state.status === 'setting-up' && state.error) return state.error;
  return 'Securing this chat… try again in a moment.';
}

export function useEncryptedDm(userId: string | undefined, conversationId: string | undefined, enabled: boolean): EncryptedDmState {
  const [state, setState] = useState<EncryptedDmState>(() => enabled && userId && conversationId ? { status: 'setting-up' } : { status: 'off' });
  useEffect(() => {
    if (!enabled || !userId || !conversationId) { setState({ status: 'off' }); return; }
    let retired = false;
    let connection: AutomaticConnection | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState({ status: 'setting-up' });
    let attempt = 0;
    let unsubscribeScreen: (() => void) | undefined;
    const fail = (failure: unknown) => {
      if (retired) return;
      // Release (never discard): a send still finishing on this shared
      // connection must keep its ratchet. Retry with bounded backoff so a
      // busy moment (e.g. a message still sending) never leaves the chat stuck.
      if (failure instanceof PrivateChatError && ['peerChanged', 'replaced', 'replacement', 'session'].includes(failure.stage)) connection?.discard();
      else connection?.release();
      connection = undefined;
      const replace = failure instanceof PrivateChatError && (failure.stage === 'replaced' || failure.stage === 'replacement');
      const final = replace || attempt >= 5;
      const reconnect = () => { if (!retired) { attempt = 0; clearTimeout(timer); setState({ status: 'setting-up' }); void start().catch(fail); } };
      const replaceDevice = async () => {
        const bootstrap = await createAutomaticDevSetup(userId, 'device-bootstrap');
        if (!bootstrap || retired) { bootstrap?.close(); return; }
        try {
          await bootstrap.replaceDevice();
          await bootstrap.replenishSpares();
          window.dispatchEvent(new CustomEvent('ignite-private-chat-device-ready', { detail: userId }));
          reconnect();
        } catch (error) { fail(error); }
        finally { bootstrap.close(); }
      };
      setState({ status: 'setting-up', error: failure instanceof PrivateChatError ? failure.message : 'Encryption could not connect. Reconnect to try again. Nothing was sent.',
        ...(final ? { final: true, reconnect } : {}), ...(replace ? { replaceDevice } : {}) });
      if (final) return;
      if (failure instanceof Error && /not ready in the phone app/.test(failure.message)) return;
      const delay = Math.min(15000, 1500 * 2 ** attempt++);
      timer = setTimeout(() => void start().catch(fail), delay);
    };
    const start = async () => {
      connection = await acquireAutomaticDevSetup(userId, conversationId);
      if (retired) { connection?.release(); return; }
      const setup = connection?.setup;
      if (!setup) { setState({ status: 'off' }); return; }
      const inspected = await setup.inspect();
      if (retired) return;
      // Existing chats with ordinary history stay ordinary.
      if (!inspected.empty && inspected.session.length === 0) { connection.discard(); connection = undefined; setState({ status: 'off' }); return; }
      const advance = async () => {
        if (retired) return;
        const next = await setup.advance();
        if (retired) return;
        if (next.kind === 'ready') {
          attempt = 0; setState({ status: 'ready', session: next.session });
          unsubscribeScreen?.();
          unsubscribeScreen = next.session.subscribe?.(() => {
            if (!retired && next.session.getSnapshot().phase === 'error') {
              unsubscribeScreen?.(); unsubscribeScreen = undefined;
              fail(new PrivateChatError('peerChanged'));
            }
          });
        }
        else { setState({ status: 'waiting' }); timer = setTimeout(() => void advance().catch(fail), 3000); }
      };
      await advance();
    };
    void import('./autoBackup').then(m => m.loadCloudBackup(userId)).catch(() => undefined);
    start().catch(fail);
    return () => { retired = true; clearTimeout(timer); unsubscribeScreen?.(); connection?.release(); };
  }, [enabled, userId, conversationId]);
  return state;
}

const EMPTY = Object.freeze({ phase: 'locked', messages: [] }) as unknown as ReturnType<EncryptedScreenSession['getSnapshot']>;
const noop = () => () => undefined;

/** Live decrypted snapshot, refreshed on socket pokes, focus and a slow fallback poll. */
export function useEncryptedDmSnapshot(session: EncryptedScreenSession | undefined) {
  const snapshot = useSyncExternalStore(session?.subscribe ?? noop, session ? session.getSnapshot : () => EMPTY, session ? session.getSnapshot : () => EMPTY);
  useEffect(() => {
    if (!session) return;
    const refresh = () => { if (document.visibilityState === 'visible') void session.refresh().catch(() => undefined); };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const unsubscribe = subscribeChatPokes(poke => { if (poke.conversation_id === session.scope.conversationId) refresh(); });
    const interval = window.setInterval(() => { if (!isChatWsHealthy()) refresh(); }, 15_000);
    return () => { window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); unsubscribe(); window.clearInterval(interval); };
  }, [session]);
  useEffect(() => {
    const preview = lastConfirmedEncryptedPreview(snapshot.messages);
    const self = session?.scope.principal;
    if (session && self && snapshot.phase !== 'locked') rememberEncryptedThread(self, session.scope.conversationId, snapshot.messages);
    if (session && preview && self && snapshot.phase !== 'error' && snapshot.phase !== 'closed' && snapshot.phase !== 'locked') rememberEncryptedPreview(self, session.scope.conversationId, preview);
  }, [session, snapshot]);
  return snapshot;
}

/** An encrypted message shown instantly while it is being sent. */
export type OptimisticEncryptedMessage = Readonly<{ id: string; body: string; sentAtMs: number; status: 'sending' | 'failed' }>;

/** True once the saved/decrypted history holds this optimistic send (same text, sent at or after it started). */
export function isOptimisticSettled(item: OptimisticEncryptedMessage, messages: readonly { author: string; body: string; sentAtMs: number }[], selfId: string | undefined): boolean {
  return messages.some(m => m.body === item.body && m.sentAtMs >= item.sentAtMs - 5_000 && (!selfId || m.author === selfId));
}
