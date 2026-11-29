import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowLeft, LockKeyhole, RefreshCw, Send, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ChatMessagesScroller } from '@/components/chat/ChatMessagesScroller';
import type { VirtualizedChatMessageListHandle } from '@/components/chat/VirtualizedChatMessageList';
import { useMeasuredElementHeight } from '@/hooks/useMeasuredElementHeight';
import { useKeyboardOpen } from '@/hooks/useKeyboardOpen';
import { useChatViewportHeight } from '@/hooks/useChatViewportHeight';
import type { EncryptedScreenSession } from './screenSession';
import { subscribeChatPokes, isChatWsHealthy } from '../wsRealtime';

// The explicit DEV DM entry supplies a completed, server-authorized bootstrap.
// No enrollment bypass, plaintext message cache or general release setting.
export function EncryptedDirectMessageThread({ session, title, onBack }: {
  session: EncryptedScreenSession; title: string; onBack: () => void;
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [draft, setDraft] = useState('');
  const attemptedDraft = useRef<string | undefined>();
  const virtualHandleRef = useRef<VirtualizedChatMessageListHandle>(null);
  const { elementRef: composerRef, height: composerHeight } = useMeasuredElementHeight<HTMLFormElement>([]);
  const isKeyboardOpen = useKeyboardOpen();
  // Same height as the normal chat, so the composer sits above the app's header and bottom bar.
  const chatHeight = useChatViewportHeight();
  const loading = snapshot.phase === 'loading' || snapshot.phase === 'locked';
  const ready = snapshot.phase === 'ready';

  useEffect(() => {
    setDraft(''); attemptedDraft.current = undefined;
    void session.refresh().catch(() => undefined);
    const onVisible = () => { if (document.visibilityState === 'visible') void session.refresh().catch(() => undefined); };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const unsubscribe = subscribeChatPokes(poke => { if (poke.conversation_id === session.scope.conversationId) onVisible(); });
    const timer = window.setInterval(() => { if (!isChatWsHealthy()) onVisible(); }, 15_000);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      unsubscribe(); window.clearInterval(timer);
      attemptedDraft.current = undefined;
      // The owning setup connection closes on account/route change. A thread
      // effect cleanup must not destroy its parent's session during StrictMode.
    };
  }, [session]);

  useEffect(() => {
    if (!snapshot.confirmedSendId || attemptedDraft.current === undefined) return;
    const submitted = attemptedDraft.current;
    setDraft(current => current === submitted ? '' : current);
    attemptedDraft.current = undefined;
  }, [snapshot.confirmedSendId]);

  const send = async () => {
    if (!ready || !draft.trim()) return;
    const submitted = draft;
    attemptedDraft.current = submitted;
    if (await session.send(submitted).catch(() => false)) {
      setDraft(current => current === submitted ? '' : current);
      attemptedDraft.current = undefined;
    }
  };

  return (
    <section style={{ height: chatHeight }} className="flex min-h-0 flex-col overflow-hidden bg-background text-foreground" data-lock-keyboard-scroll="true" aria-label="Encrypted direct conversation">
      <header className="flex shrink-0 items-center gap-3 border-b border-border bg-background px-3 py-2">
        <Button size="icon" variant="ghost" aria-label="Back to messages" onClick={onBack}><ArrowLeft className="h-5 w-5" /></Button>
        <div className="min-w-0 flex-1">
          <h1 className="break-words text-base font-semibold">{title}</h1>
          <p className="flex items-center gap-1 text-xs text-muted-foreground"><LockKeyhole className="h-3 w-3" />End-to-end encrypted</p>
        </div>
        <Button size="icon" variant="ghost" aria-label="Check encrypted messages" title="Check encrypted messages" disabled={loading || snapshot.phase === 'sending' || snapshot.phase === 'closed'} onClick={() => void session.refresh().catch(() => undefined)}>
          <RefreshCw className="h-4 w-4" />
        </Button>
      </header>
      {snapshot.error && <p role="alert" className="shrink-0 border-b border-border px-4 py-3 text-sm text-destructive">{snapshot.error}</p>}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {loading && <div className="flex shrink-0 items-center justify-center gap-2 py-2 text-xs text-muted-foreground" role="status" aria-label="Updating encrypted messages"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />Updating…</div>}
        {snapshot.messages.length > 0 ? <ChatMessagesScroller
            messages={[...snapshot.messages]} hasOlderMessages={false} isLoadingOlder={false} onLoadOlder={() => undefined}
            isPinned isKeyboardOpen={isKeyboardOpen} searchOpen={false} composerHeight={composerHeight} currentUserId={session.scope.principal} virtualHandleRef={virtualHandleRef}
            renderRow={message => <article className={`flex px-4 py-1 ${message.author === session.scope.principal ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[85%] rounded-md px-3 py-2 ${message.author === session.scope.principal ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground'}`}>
                <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm">{message.body}</p>
                <p className="mt-1 text-xs opacity-75">{message.delivery === 'unconfirmed' ? 'Delivery unconfirmed' : new Date(message.sentAtMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</p>
              </div>
            </article>}
          /> : ready ? <p className="m-auto px-4 text-sm text-muted-foreground">No messages yet</p> : null}
      </div>
      <form ref={composerRef} className="flex shrink-0 items-end gap-2 border-t border-border bg-background p-3" onSubmit={event => { event.preventDefault(); void send(); }}>
        <Textarea aria-label="Private message" placeholder="Type a message…" value={draft} onChange={event => setDraft(event.target.value)} disabled={!ready} className="min-h-11 max-h-32 resize-none" rows={2}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
        <Button type="submit" size="icon" aria-label="Send encrypted message" title="Send encrypted message" disabled={!ready || !draft.trim()}>
          {snapshot.phase === 'sending' ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Send className="h-4 w-4" />}
        </Button>
      </form>
    </section>
  );
}