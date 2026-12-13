import { useEffect, useMemo, useRef, useState } from 'react';
import { withFeatureBackend } from '@/live/featureRouter';
import { readChatRelationshipProfiles, readDirectChatProfiles, type ChatProfile } from '@/live/chatRelationshipProfiles';
import { onPrivateProfileSessionRetired, PRIVATE_PROFILE_DISPLAY_LIFETIME_MS } from '@/live/privateProfileSession';
import { timeChatOperation } from '@/lib/chatOpenTrace';
import { readClubAdminInboxProfile } from '@/live/clubAdminInboxProfileHandoff';

const MAX_SENDERS = 100;
const RENEWAL_LEAD_MS = 5_000;
const TRANSPORT_RETRY_MS = 1_500;

type Entry = { profile: ChatProfile | null; expiresAt: number; recheck?: boolean };
type Scope = {
  foreground: boolean;
  retired: boolean;
  unavailable: Set<string>;
  entries: Map<string, Entry>;
  abort?: () => void;
};

/** Decrypted names stay in the mounted chat's authorized audience. A changing
 * viewport controls what to fetch without retiring other valid display leases. */
export function usePrivateChatProfiles(conversationId: string | undefined, viewerId: string | undefined, ids: readonly string[], enabled: boolean, kind: 'group' | 'direct' = 'group', broadcastMessageId?: string, directClubId?: string, owningClubId?: string) {
  const idsKey = JSON.stringify([...new Set(ids)].slice(0, MAX_SENDERS).sort());
  const scopeKey = JSON.stringify([conversationId, viewerId, enabled, kind, broadcastMessageId, directClubId]);
  const clubAdminHeaderMember = kind === 'group' ? conversationId?.match(/^club-admin-.{36}-(.+)$/)?.[1] : undefined;
  const scope = useRef<Scope>();
  const clubRouteHint = useRef(owningClubId);
  clubRouteHint.current = owningClubId;
  const [foregroundRevision, resume] = useState(0);
  const [snapshot, setSnapshot] = useState<{ key: string; scope: Scope }>();

  useEffect(() => {
    if (!enabled || !conversationId || !viewerId) return;
    const current: Scope = {
      foreground: document.visibilityState !== 'hidden', retired: false, unavailable: new Set(), entries: new Map(),
    };
    scope.current = current;
    // The inbox label keeps its original lease while the thread starts
    // its own verification immediately.
    const handoff = clubAdminHeaderMember && current.foreground
      ? readClubAdminInboxProfile(viewerId, conversationId, clubAdminHeaderMember) : undefined;
    if (handoff) current.entries.set(handoff.profile.id, { ...handoff, recheck: true });
    setSnapshot(handoff ? { key: scopeKey, scope: current } : undefined);

    const hide = () => {
      current.foreground = false;
      current.unavailable.clear();
      current.abort?.();
      current.entries = new Map();
      setSnapshot(undefined);
    };
    const show = () => {
      if (current.retired || current.foreground || document.visibilityState === 'hidden') return;
      current.foreground = true;
      resume(previous => previous + 1);
    };
    const visibility = () => { if (document.visibilityState === 'hidden') hide(); else show(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    const unsubscribe = onPrivateProfileSessionRetired(() => { current.retired = true; hide(); });

    return () => {
      current.retired = true;
      current.abort?.();
      scope.current = undefined;
      unsubscribe();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  }, [scopeKey, enabled, conversationId, viewerId, clubAdminHeaderMember]);

  useEffect(() => {
    const current = scope.current;
    if (!current?.foreground || current.retired || !conversationId) return;
    const conversation = conversationId;
    const wanted = new Set(JSON.parse(idsKey) as string[]);
    const controller = new AbortController();
    let renewal: ReturnType<typeof setTimeout> | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let retried = false;
    const abort = () => { controller.abort(); clearTimeout(renewal); clearTimeout(expiry); };
    current.abort = abort;
    const active = () => !controller.signal.aborted && !current.retired && current.foreground;
    const publish = (entries: Map<string, Entry>) => {
      current.entries = entries;
      setSnapshot({ key: scopeKey, scope: current });
    };
    const expire = () => {
      clearTimeout(expiry);
      const now = Date.now();
      const live = new Map([...current.entries].filter(([, entry]) => entry.expiresAt > now));
      if (live.size !== current.entries.size) publish(live);
      const next = Math.min(...Array.from(live.values(), entry => entry.expiresAt));
      if (Number.isFinite(next)) expiry = setTimeout(expire, next - now);
    };
    const retireHeaderHandoff = () => {
      if (clubAdminHeaderMember) readClubAdminInboxProfile(viewerId, conversationId, clubAdminHeaderMember, true);
    };
    const renewalTime = (entry: Entry | undefined) =>
      entry && !entry.recheck ? entry.expiresAt - (entry.profile ? RENEWAL_LEAD_MS : 0) : 0;

    async function refresh() {
      if (!active()) return;
      const now = Date.now();
      const due = [...wanted].filter(id => renewalTime(current.entries.get(id)) <= now);
      if (!due.length) {
        const next = Math.min(...Array.from(wanted, id => renewalTime(current.entries.get(id))));
        if (Number.isFinite(next)) renewal = setTimeout(() => void refresh(), next - now);
        return;
      }

      try {
        const profiles = await timeChatOperation('chat_sender_profiles', kind, () => withFeatureBackend('messaging', {
          supabase: async () => { throw new Error('Private chat profiles require Internet Identity.'); },
          icp: owner => kind === 'direct'
            ? readDirectChatProfiles(owner, conversation, due, controller.signal, directClubId)
            : readChatRelationshipProfiles(owner, conversation, due, controller.signal, broadcastMessageId),
        }, kind === 'direct' ? { shared: 'person' } : conversation === 'broadcast' ? { shared: 'app' }
          : clubRouteHint.current ? { clubId: clubRouteHint.current } : { conversationId: conversation }));
        if (!active()) return;
        if (clubAdminHeaderMember && due.includes(clubAdminHeaderMember)) retireHeaderHandoff();
        current.unavailable.clear();
        const entries = new Map(current.entries);
        const expiresAt = Date.now() + PRIVATE_PROFILE_DISPLAY_LIFETIME_MS;
        for (const id of due) entries.set(id, { profile: profiles.get(id) ?? null, expiresAt });
        for (const id of entries.keys()) {
          if (entries.size <= MAX_SENDERS) break;
          if (!wanted.has(id)) entries.delete(id);
        }
        publish(entries);
        expire();
        retried = false;
        void refresh();
      } catch (error) {
        if (!active()) return;
        // An unsuccessful audience check does not certify an old display.
        retireHeaderHandoff();
        const canRetry = !retried && error instanceof Error && /network error|fetch failed|timed out|timeout/i.test(error.message);
        current.unavailable = new Set(canRetry ? [] : due);
        publish(new Map());
        clearTimeout(expiry);
        if (canRetry) {
          retried = true;
          renewal = setTimeout(() => void refresh(), TRANSPORT_RETRY_MS);
        }
      }
    }

    expire();
    void refresh();
    return () => {
      abort();
      if (current.abort === abort) current.abort = undefined;
    };
  }, [idsKey, scopeKey, foregroundRevision, conversationId, kind, broadcastMessageId, directClubId, viewerId, clubAdminHeaderMember]);

  return useMemo(() => {
    const authorizedScope = snapshot?.key === scopeKey ? snapshot.scope : undefined;
    const currentScope = () => authorizedScope === scope.current && authorizedScope?.foreground && !authorizedScope.retired
      ? authorizedScope : undefined;
    const entry = (id: string) => {
      const saved = currentScope()?.entries.get(id);
      return saved && saved.expiresAt > Date.now() ? saved : undefined;
    };
    const getProfile = (id: string) => {
      if (snapshot) return entry(id)?.profile ?? null;
      return enabled && id === clubAdminHeaderMember
        ? readClubAdminInboxProfile(viewerId, conversationId, id)?.profile ?? null : null;
    };
    return Object.assign(getProfile, {
      retry: () => {
        const current = scope.current;
        if (!current?.foreground || current.retired) return;
        for (const [id, entry] of current.entries) {
          if (!entry.profile?.display_name?.trim()) current.entries.delete(id);
        }
        current.unavailable.clear();
        resume(previous => previous + 1);
      },
      isResolved: (id: string) => !!getProfile(id)?.display_name || !!entry(id) || !!currentScope()?.unavailable.has(id),
    });
  }, [snapshot, scopeKey, enabled, viewerId, conversationId, clubAdminHeaderMember]);
}
