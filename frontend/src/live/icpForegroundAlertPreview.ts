import { formatMessagePreview } from '@/lib/messagePreview';
import { isPersonalPitchKey, pitchNotificationPairs, pitchSubPreview } from '@/lib/pitchSubPreview';
import { mockPlayerName } from '@/components/pitch/hooks/usePitchBoardMockPlayers';
import { repairPitchPlaceholderNames, resolveSharedPitchNames, sharedPitchNameRefs } from '@/lib/sharedPitchPrivacy';
import { readContentInScope } from './contentRouting';
import type { FeatureBackendContext } from './featureRouter';
import { capturePrivateProfileSession } from './privateProfileSession';
import { isEncryptedThreadBody } from './threadEncryptionMode';

export type ForegroundAlert = { id: string; kind: string; url: string };
export type ForegroundPreview = { title: string; description: string };

const messageTitles: Readonly<Record<string, string>> = {
  message_chat: 'New message', message_reply: 'New reply', message_mention: 'You were mentioned',
};

async function messagePreview(ctx: FeatureBackendContext, account: string, alert: ForegroundAlert, active: () => void) {
  const uri = new URL(alert.url, 'https://ignite.invalid');
  if (uri.origin !== 'https://ignite.invalid') return;
  const dmRoute = /^\/messages\/dm\/([a-z0-9-]+)$/.exec(uri.pathname);
  const conversation = dmRoute?.[1] ?? (uri.pathname === '/messages' ? uri.searchParams.get('conversation') : null);
  const id = uri.searchParams.get('message');
  if (!conversation || !id || !/^[a-z0-9-]{1,180}$/.test(conversation) || !/^[a-z0-9-]{1,180}$/.test(id)) return;
  const encryptedPrefix = `encrypted-${conversation}-`;
  const dm = !!dmRoute || id.startsWith(encryptedPrefix);
  const key = dmRoute ? `${encryptedPrefix}${id}` : id;
  if (alert.id !== `chat-${key}-${account}`) return;

  const { getLiveNotificationPreferences } = await import('./features/notifications');
  const prefs = await getLiveNotificationPreferences(ctx, account);
  active();
  if (!prefs.messagesEnabled || !prefs.showMessagePreview) return;

  if (dm) {
    const { readEncryptedDmAlertMessage } = await import('./privateChat/automaticSetup');
    active();
    const message = await readEncryptedDmAlertMessage(account, conversation, key.slice(encryptedPrefix.length));
    if (message?.author !== account) return message?.body;
  } else {
    const { readLiveMessageAlertPreview } = await import('./features/messaging');
    active();
    const message = await readContentInScope(ctx, 'messaging', { conversationId: conversation }, owner => {
      active();
      return readLiveMessageAlertPreview(owner, conversation, id);
    });
    if (!message || message.sender.toText() === account || isEncryptedThreadBody(message.body) || message.body === 'Message unavailable') return;
    return message.body || (message.attachment[0]?.kind === 'image' ? 'Image' : message.attachment[0] ? 'Attachment' : undefined);
  }
}

type SubPlayer = { id?: string; name?: string };
type Substitution = {
  half: number; time: number; skipped?: boolean;
  playerOut?: SubPlayer; playerIn?: SubPlayer;
};

export type IcpSubstitutionNotice = {
  id: string;
  user: string;
  kind: string;
  club: string;
  related_id: readonly string[];
  idempotency_key: string;
  created_at_ms: number | bigint;
};

/** A notice may outlive its board. Never resolve a name from a different match or plan run. */
export function substitutionWindow(pitch: Record<string, unknown>, key: string): Substitution[] {
  const slot = /^pitch-sub-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})-([12])-(\d{1,5})(?:-self)?$/.exec(key);
  const personal = isPersonalPitchKey(key);
  if (!slot || (!personal && pitch.mockMode === true) || pitch.subAlertRunId !== slot[1] || !Array.isArray(pitch.autoSubPlan)) return [];
  const matching = pitch.autoSubPlan.filter((sub: Substitution) => sub && sub.half === Number(slot[2]) &&
    Math.round(sub.time) === Number(slot[3]) && !sub.skipped);
  return (personal ? matching : pitchNotificationPairs(matching)).slice(0, 4);
}

async function substitutionPreview(contexts: readonly FeatureBackendContext[], account: string, alert: ForegroundAlert, active: () => void) {
  const [ctx, ...otherQueues] = contexts;
  const { getLiveNotification, getLiveNotificationPreferences } = await import('./features/notifications');
  const prefs = await getLiveNotificationPreferences(ctx, account);
  active();
  if (!prefs.pitchBoardEnabled) return;
  const read = (target: FeatureBackendContext) => getLiveNotification(target, alert.id).catch(() => undefined);
  const row = await read(ctx) ?? (await Promise.all(otherQueues.map(read))).find(Boolean);
  active();
  if (row?.id !== alert.id || row.user !== account || row.kind !== alert.kind || !row.related_id[0]) return;
  return readIcpSubstitutionNotice(ctx, row, active);
}

/** Names are resolved only for the exact owned notice, from currently authorized board data. */
export async function readIcpSubstitutionNotice(
  ctx: FeatureBackendContext, row: IcpSubstitutionNotice, active: () => void,
) {
  active();
  if (row.kind !== 'pitch_board_substitution' || ctx.identity.getPrincipal().toText() !== row.user ||
      row.id !== `${row.idempotency_key}-${row.user}` || !row.related_id[0] || !row.club) return;
  const age = Date.now() - Number(row.created_at_ms);
  if (!Number.isFinite(age) || age > 5 * 60_000 || age < -60_000) return;
  const [board, event, unexpected] = row.related_id[0].split('\u001f');
  if (!board || unexpected !== undefined) return;
  const groupId = board.startsWith('event-group-') ? board.slice('event-group-'.length) : undefined;
  const namespace = groupId === undefined ? '' : `pitch-${groupId}-`;
  const prefix = namespace + 'pitch-sub-';
  if (groupId === '' || !row.idempotency_key.startsWith(prefix)) return;
  const { getLiveEventGroup, readLiveSharedBoardSnapshot } = await import('./features/events');
  active();
  const pairs = await readContentInScope(ctx, 'events', groupId ? { eventGroupId: groupId } : { teamId: board }, async owner => {
    active();
    let state: Record<string, unknown>;
    if (groupId) {
      const group = await getLiveEventGroup(owner, groupId);
      if (!group?.pitch_state_json[0] || (event && event !== group.event_id)) return [];
      state = JSON.parse(group.pitch_state_json[0]);
    } else {
      const snapshot = await readLiveSharedBoardSnapshot(owner, row.club, board);
      if (!snapshot || (event && event !== snapshot.pitch.linkedEventId)) return [];
      state = snapshot.pitch;
    }
    const matches = substitutionWindow(state, row.idempotency_key.slice(namespace.length));
    if (!matches.length) return [];
    const ids = new Set(matches.flatMap(pair => [pair.playerOut?.id, pair.playerIn?.id]).filter(Boolean));
    const roster = (Array.isArray(state.players) ? state.players as SubPlayer[] : [])
      .filter(player => player?.id && ids.has(player.id));
    const refs = sharedPitchNameRefs([matches, roster]);
    let names = new Map<string, string>();
    if (refs.length) {
      const { resolveLivePiiTextBatch } = await import('./features/vault');
      active();
      names = await resolveLivePiiTextBatch(owner, refs, 'name', 'Read substitution preview', 'Player names');
      active();
    }
    const visibleRoster = resolveSharedPitchNames(roster, names) as SubPlayer[];
    const byId = new Map(visibleRoster.map(player => [player.id, player.name]));
    return repairPitchPlaceholderNames(resolveSharedPitchNames(matches, names) as Substitution[], id => {
      const name = byId.get(id);
      return name && name !== 'Player' ? name : mockPlayerName(id);
    });
  });
  active();
  return pitchSubPreview(pairs, 280);
}

export async function resolveIcpForegroundAlert(
  contexts: readonly [FeatureBackendContext, ...FeatureBackendContext[]], account: string, alert: ForegroundAlert,
  current: () => boolean,
): Promise<ForegroundPreview | undefined> {
  const privateSession = capturePrivateProfileSession();
  const active = () => {
    privateSession();
    if (!current() || document.visibilityState !== 'visible') throw new Error('Alert preview session ended');
  };
  try {
    active();
    if (contexts[0].identity.getPrincipal().toText() !== account) return;
    const sub = alert.kind === 'pitch_board_substitution';
    const title = sub ? 'Sub due' : messageTitles[alert.kind];
    if (!title) return;
    const description = sub ? await substitutionPreview(contexts, account, alert, active)
      : formatMessagePreview(await messagePreview(contexts[0], account, alert, active)).slice(0, 180);
    active();
    if (description) return { title, description };
  } catch { /* A missing, stale or denied preview keeps the original safe alert. */ }
}
