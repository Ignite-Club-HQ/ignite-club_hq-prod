import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { RefreshCw, Loader2 } from 'lucide-react';
import { format } from 'date-fns';
import { ChatHeaderShell } from '@/components/chat/ChatHeaderShell';
import { ChatMessage } from '@/components/chat/ChatMessage';
import { ChatDateSeparator } from '@/components/chat/ChatDateSeparator';
import { ChatEmptyState } from '@/components/chat/ChatEmptyState';
import { DirectMessageComposerFooter } from '@/components/chat/DirectMessageComposerFooter';
import { useNativeKeyboardBottomInset } from '@/hooks/useNativeKeyboardBottomInset';
import { Button } from '@/components/ui/button';
import { ChatMessagesScroller } from '@/components/chat/ChatMessagesScroller';
import type { VirtualizedChatMessageListHandle } from '@/components/chat/VirtualizedChatMessageList';
import { useMeasuredElementHeight } from '@/hooks/useMeasuredElementHeight';
import { useKeyboardOpen } from '@/hooks/useKeyboardOpen';
import { useChatViewportHeight } from '@/hooks/useChatViewportHeight';
import type { EncryptedScreenSession } from './screenSession';
import { subscribeChatPokes, isChatWsHealthy } from '../wsRealtime';

// The explicit DEV DM entry supplies a completed, server-authorized bootstrap.
// No enrollment bypass, plaintext message cache or general release setting.
export function EncryptedDirectMessageThread({ session, title }: {
  session: EncryptedScreenSession; title: string; onBack: () => void;
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [draft, setDraft] = useState('');
  const attemptedDraft = useRef<string | undefined>();
  const virtualHandleRef = useRef<VirtualizedChatMessageListHandle>(null);
  const { elementRef: composerRef, height: composerHeight } = useMeasuredElementHeight<HTMLDivElement>([]);
  const isKeyboardOpen = useKeyboardOpen();
  const nativeKbHeight = useNativeKeyboardBottomInset();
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

  const msgs = snapshot.messages;
  const me = session.scope.principal;
  return (
    <div className="flex min-h-0 flex-col overflow-hidden overscroll-none" data-lock-keyboard-scroll="true" style={{ height: chatHeight }} aria-label="Encrypted direct conversation">
      <ChatHeaderShell type="dm" name={title} sublabel="End-to-end encrypted"
        rightSlot={<Button variant="ghost" size="icon" className="h-9 w-9" aria-label="Check encrypted messages" title="Check encrypted messages"
          disabled={loading || snapshot.phase === 'sending' || snapshot.phase === 'closed'} onClick={() => void session.refresh().catch(() => undefined)}>
          <RefreshCw className="h-4 w-4" />
        </Button>} />
      {snapshot.error && <p role="alert" className="shrink-0 border-b border-border px-4 py-3 text-sm text-destructive">{snapshot.error}</p>}
      <div className="flex-1 min-h-0 flex flex-col relative overflow-hidden overscroll-none">
        {loading && msgs.length === 0 ? <div className="flex justify-center py-8" role="status" aria-label="Updating encrypted messages"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground motion-reduce:animate-none" /></div>
        : msgs.length > 0 ? <ChatMessagesScroller
            messages={[...msgs]} hasOlderMessages={false} isLoadingOlder={false} onLoadOlder={() => undefined}
            isPinned isKeyboardOpen={isKeyboardOpen} searchOpen={false} composerHeight={composerHeight} currentUserId={me} virtualHandleRef={virtualHandleRef}
            renderRow={(message, index) => {
              const prev = index > 0 ? msgs[index - 1] : undefined;
              const next = msgs[index + 1];
              const day = (ms: number) => new Date(ms).toDateString();
              const showDate = !prev || day(prev.sentAtMs) !== day(message.sentAtMs);
              const near = (a?: typeof message, b?: typeof message) => !!a && !!b && a.author === b.author && Math.abs(a.sentAtMs - b.sentAtMs) < 5 * 60_000 && day(a.sentAtMs) === day(b.sentAtMs);
              const isOwn = message.author === me;
              return <>
                {showDate && <ChatDateSeparator date={new Date(message.sentAtMs)} />}
                <ChatMessage id={message.id} text={message.body} authorId={message.author}
                  authorName={isOwn ? null : title} timestamp={format(new Date(message.sentAtMs), 'h:mm a')}
                  isOwn={isOwn} currentUserId={me} messageType="dm" queryKey={['encrypted-dm', session.scope.conversationId]}
                  contextId={session.scope.conversationId} isPending={message.delivery === 'unconfirmed'} actionsDisabled
                  isLastMessage={index === msgs.length - 1}
                  isLastOwnMessage={isOwn && !msgs.slice(index + 1).some(m => m.author === me)}
                  groupedWithPrev={near(prev, message)} groupedWithNext={near(message, next)} />
              </>;
            }}
          /> : ready ? <ChatEmptyState title={`Start a conversation with ${title}`} /> : null}
      </div>
      <DirectMessageComposerFooter composerRef={composerRef} searchOpen={false} nativeKbHeight={nativeKbHeight}
        isIgniteSupportConversation={false} attachmentsDisabled typingUsers={[]} replyTo={null} onCancelReply={() => undefined}
        editingMessage={null} onCancelEdit={() => undefined} scheduleTarget={null} scheduleDialogOpen={false}
        onScheduleDialogOpenChange={() => undefined} onScheduled={() => undefined} pendingNewsId={null} onPendingNewsIdChange={() => undefined}
        isSending={snapshot.phase === 'sending'} imageUrl={null} onImageUploaded={() => undefined}
        message={draft} onMessageChange={setDraft} onStartTyping={() => undefined} onStopTyping={() => undefined}
        onKeyPress={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}
        onSend={() => void send()} eventPickerOpen={false} onEventPickerOpenChange={() => undefined}
        newsPickerOpen={false} onNewsPickerOpenChange={() => undefined} boardPickerOpen={false} onBoardPickerOpenChange={() => undefined} />
    </div>
  );
}
