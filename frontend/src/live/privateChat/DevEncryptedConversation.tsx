import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, Loader2, LockKeyhole, RefreshCw } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { DevBrowserChatSetup, type SetupProgress } from './browserSetup';
import { EncryptedDirectMessageThread } from './EncryptedDirectMessageThread';
import { canonicalPrincipal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';

export function DevEncryptedConversation({ conversationId, userId, onBack }: {
  conversationId: string; userId: string; onBack: () => void;
}) {
  const setupRef = useRef<DevBrowserChatSetup>();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<SetupProgress>();
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();
  const [peerCode, setPeerCode] = useState('');
  const [copied, setCopied] = useState(false);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current; let retired = false;
    setStatus(undefined); setAvailable(false); setBusy(true); setError(undefined); setPeerCode('');
    const start = async () => {
      if (Capacitor.isNativePlatform()) throw new Error('This DEV test is available in a web browser only.');
      const { withFeatureBackend } = await import('../featureRouter');
      const setup = await withFeatureBackend('messaging', {
        supabase: async () => { throw new PrivateChatError('scope'); },
        icp: async ctx => {
          const scope: PrivateChatScope = { environment: 'opencloud-dev', host: ctx.target.host,
            identityCanister: ctx.target.canisterIds.identity_access ?? '', messagingCanister: ctx.target.canisterIds.messaging_domain ?? '',
            principal: canonicalPrincipal(userId), deviceId: 'browser-setup-slot', conversationId };
          scopeKey(scope);
          if (ctx.target.provider !== 'icp' || ctx.target.networkKind !== 'cloud_engine' || ctx.target.status === 'disabled' ||
            ctx.identity.getPrincipal().toText() !== userId) throw new PrivateChatError('scope');
          const { connectLiveMessagingDomain } = await import('../domains');
          const connection = await connectLiveMessagingDomain(ctx.target, ctx.identity);
          if (connection.canisterId.toText() !== scope.messagingCanister) throw new PrivateChatError('scope');
          return new DevBrowserChatSetup(scope, connection.actor);
        },
      }, { shared: 'person' });
      if (retired) { setup.close(); return; }
      setupRef.current = setup;
      await setup.inspect();
      if (!retired) { setAvailable(true); setBusy(false); }
    };
    void start().catch(failure => {
      if (!retired) {
        setError(failure instanceof PrivateChatError ? failure.message : Capacitor.isNativePlatform()
          ? 'This DEV test is available in a web browser only.' : 'Encrypted chat setup is unavailable. Reopen the chat after DEV setup is enabled.');
        setBusy(false);
      }
    });
    return () => {
      retired = true; generation.current = current + 1;
      setupRef.current?.close(); setupRef.current = undefined;
    };
  }, [conversationId, userId, attempt]);

  const advance = async (code?: string) => {
    if (busy || !setupRef.current) return;
    const current = generation.current;
    setBusy(true); setError(undefined);
    try {
      const next = await setupRef.current.advance(code);
      if (generation.current === current) setStatus(next);
    } catch (failure) {
      if (generation.current === current) setError(failure instanceof PrivateChatError ? failure.message : 'Private-chat setup could not be confirmed. Reopen the chat before trying again.');
    } finally { if (generation.current === current) setBusy(false); }
  };

  if (status?.kind === 'ready') return <EncryptedDirectMessageThread key={`${userId}:${conversationId}:${attempt}`} session={status.session} title="Private conversation" onBack={onBack} />;
  const code = status?.kind === 'setup' ? status.code : undefined;
  return <section className="flex h-[100dvh] min-h-0 flex-col overflow-hidden bg-background text-foreground">
    <header className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-2">
      <Button size="icon" variant="ghost" aria-label="Back to messages" onClick={onBack}><ArrowLeft className="h-5 w-5" /></Button>
      <LockKeyhole className="h-5 w-5 text-muted-foreground" /><h1 className="text-base font-semibold">Private conversation</h1>
    </header>
    <div className="flex-1 space-y-5 overflow-y-auto px-4 py-6">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {busy && <div role="status" aria-label="Checking private chat setup" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />Checking setup…</div>}
      {!code && available && <Button disabled={busy} onClick={() => void advance()}><LockKeyhole className="mr-2 h-4 w-4" />Set up this browser</Button>}
      {code && <>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2"><label htmlFor="my-browser-code" className="text-sm font-medium">My browser setup code</label>
            <Button size="icon" variant="ghost" aria-label="Copy browser setup code" title="Copy browser setup code" onClick={() => {
              void navigator.clipboard.writeText(code).then(() => setCopied(true), () => setError('The setup code could not be copied. Select the code and copy it manually.'));
            }}>{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}</Button>
          </div>
          <Textarea id="my-browser-code" value={code} readOnly rows={3} className="resize-none break-all font-mono text-xs" />
        </div>
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void advance(peerCode); }}>
          <label htmlFor="other-browser-code" className="text-sm font-medium">Other account’s setup code</label>
          <Textarea id="other-browser-code" value={peerCode} onChange={event => setPeerCode(event.target.value)} rows={3} disabled={busy} className="resize-none font-mono text-xs" />
          <Button type="submit" disabled={busy || !peerCode.trim()}><LockKeyhole className="mr-2 h-4 w-4" />Connect encrypted chat</Button>
        </form>
        {status?.kind === 'setup' && status.waiting && <p role="status" className="text-sm text-muted-foreground">Waiting for the other account</p>}
        <Button variant="outline" disabled={busy} onClick={() => void advance()}><RefreshCw className="mr-2 h-4 w-4" />Check setup</Button>
      </>}
      {error && <Button variant="outline" disabled={busy} onClick={() => setAttempt(value => value + 1)}><RefreshCw className="mr-2 h-4 w-4" />Reopen setup</Button>}
    </div>
  </section>;
}