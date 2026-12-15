import { withChatMessageDecryption } from "@/lib/chatMessageLoading";
import type { ChatSenderAudience } from '@/lab/bindings/messaging_domain/declarations/messaging_domain.did.js';
import { Principal } from "@icp-sdk/core/principal";
import { connectLiveClubDomain, connectLiveMessagingDomain } from "../domains";
import type { FeatureBackendContext } from "../featureRouter";
import { candidOpt, unwrapCandid } from "./candid";
import { batched, groupBy } from "./batching";
import { isEncryptedThreadBody, threadEncryptionBuild } from "../threadEncryptionMode";
import type { ChatRecord, ThreadReadMode } from "../threadEncryption";
import { isAutomaticDevTarget, isAutomaticProdTarget } from "../chatAuthorities";
import { opencloudEnvironment, prodVetKeyRecoveryEnabled } from "../opencloudEnvironment";
import { INITIAL_CHAT_SENDER_ROWS } from "@/lib/chatProfileWorkset";
import type { MessagePage } from "@/lab/bindings/messaging_domain/declarations/messaging_domain.did.js";
import { capturePrivateProfileSession } from "../privateProfileSession";
import { readThreadPreview, rememberThreadPreview, rememberVisibleThreadUnlock, threadPreviewRef } from "../threadPreviewMemory";
import {
  timeChatOperation, traceConnected, traceEnrichmentDone, traceQueryRefused, traceReadDone, traceReadStart, type ChatReadPath,
} from "@/lib/chatOpenTrace";

type MessagingActor = Awaited<ReturnType<typeof connectLiveMessagingDomain>>["actor"];
const msgConn = (ctx: FeatureBackendContext) => () => connectLiveMessagingDomain(ctx.target, ctx.identity);

async function openThreadRows<T extends ChatRecord>(
  ctx: FeatureBackendContext, rows: T[], mode: ThreadReadMode = "open",
): Promise<T[]> {
  if (!threadEncryptionBuild() || !rows.some(row => isEncryptedThreadBody(row.body))) return rows;
  const active = capturePrivateProfileSession();
  const [{ decryptThreadRecord }, { canisterId }] = await Promise.all([
    import("../threadEncryption"), connectLiveMessagingDomain(ctx.target, ctx.identity),
  ]);
  active();
  return Promise.all(rows.map(row => decryptThreadRecord(ctx, canisterId, row, mode)));
}

async function openThreadPage<T extends { messages: ChatRecord[] }>(ctx: FeatureBackendContext, page: T, mode: ThreadReadMode = "open"): Promise<T> {
  return { ...page, messages: await openThreadRows(ctx, page.messages, mode) };
}

/**
 * Messaging feature -> messaging_domain canister.
 *
 * Canister-side counterpart of the Supabase chat data layer in
 * `features/messaging/`. Routed to only when placement settings resolve ICP
 * and a messaging_domain canister ID is configured.
 *
 * NOTE: untested against a live canister until deployment. The canister has
 * no realtime broadcast — live message updates need polling or a future
 * push path; the Supabase branch keeps its realtime channels.
 */

export async function createLiveConversation(
  ctx: FeatureBackendContext,
  clubId: string,
  participants: Principal[],
  teamId?: string | null,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.create_conversation(clubId, candidOpt(teamId), participants),
    "Create conversation",
  );
}

/**
 * Provisions the club chat and every team chat of a club on the messaging
 * canister (find-or-create with current membership). Any club member may
 * trigger it; the chat pages call this before first read/send so a
 * conversation missing on the messaging canister self-heals.
 */
export async function ensureLiveClubConversations(
  ctx: FeatureBackendContext,
  clubId: string,
) {
  const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.ensure_club_conversations(clubId), "Ensure club conversations");
}

/** Absence evidence only; a refused/failed read must never authorize repair. */
export async function isLiveConversationAbsent(ctx: FeatureBackendContext, conversationId: string): Promise<boolean> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const owner = await unwrapCandid(actor.read_conversation_club(conversationId), "Locate conversation");
  return owner.length === 0;
}

export async function listLiveMessages(
  ctx: FeatureBackendContext,
  conversationId: string,
  afterMs?: number | null,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const records = await actor.list_messages(
    conversationId,
    candidOpt(afterMs === null || afterMs === undefined ? undefined : BigInt(afterMs)),
  );
  return openThreadRows(ctx, records);
}

/** Exact caller-authorized DM identity, including empty conversations. */
export async function getLiveDirectConversation(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const conversation = await unwrapCandid(actor.get_direct_conversation(conversationId), "Get direct conversation");
  if (conversation.id !== conversationId || conversation.participants.length !== 2 ||
      !conversation.participants.some(p => p.toText() === ctx.identity.getPrincipal().toText())) {
    throw new Error("Direct conversation identity mismatch");
  }
  return { id: conversation.id, participant_1: conversation.participants[0].toText(), participant_2: conversation.participants[1].toText() };
}

async function readMessageWindow(ctx: FeatureBackendContext, conversationId: string, messageId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const page = await unwrapCandid(actor.get_message_window(conversationId, messageId), "Get message window");
  if (!page.messages.some(m => m.id === messageId) || page.messages.some(m => m.conversation_id !== conversationId)) {
    throw new Error("Message window identity mismatch");
  }
  return page;
}

export async function getLiveMessageWindow(ctx: FeatureBackendContext, conversationId: string, messageId: string) {
  return openThreadPage(ctx, await readMessageWindow(ctx, conversationId, messageId));
}

async function readAlertMessage(ctx: FeatureBackendContext, conversationId: string, messageId: string) {
  const page = await readMessageWindow(ctx, conversationId, messageId);
  return page.messages.find(row => row.id === messageId);
}

export async function readLiveMessageAlertSender(ctx: FeatureBackendContext, conversationId: string, messageId: string) {
  return (await readAlertMessage(ctx, conversationId, messageId))?.sender.toText();
}

export async function readLiveMessageAlertPreview(ctx: FeatureBackendContext, conversationId: string, messageId: string) {
  const message = await readAlertMessage(ctx, conversationId, messageId);
  if (!message || (isEncryptedThreadBody(message.body) && !threadEncryptionBuild())) return undefined;
  return (await openThreadRows(ctx, [message], "memory-preview"))[0];
}

export async function listLiveConversationOnlineUsers(ctx: FeatureBackendContext, conversationId: string): Promise<string[]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const users = await unwrapCandid(actor.list_conversation_online_users(conversationId), "List conversation online users");
  return users.map(p => p.toText());
}

export async function listLiveMessagesPage(
  ctx: FeatureBackendContext,
  conversationId: string,
  afterMs: number | null,
  limit: number,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const page = await unwrapCandid(
    actor.list_messages_page(
      conversationId,
      candidOpt(afterMs === null ? undefined : BigInt(afterMs)),
      limit,
    ),
    "List messages",
  );
  return openThreadPage(ctx, page, limit === 1 ? "memory-preview" : "open");
}

/**
 * Newest-first page read. `before = null` returns the newest `limit` messages;
 * `before = <cursor>` returns the page just older than that cursor. The
 * returned `next_sequence` is the backward cursor for the next-older page —
 * null means nothing older remains. This is what a chat screen wants on open;
 * `listLiveMessagesPage` pages forward from the OLDEST message instead.
 */
// open_conversation returns the newest page plus its reactions and the
// conversation's pins in one call. The chat page still asks for reactions and
// pins separately, so those calls take the bundled copy once (if fresh)
// instead of making their own round trips. null = unknown, false = canister
// predates open_conversation (fall back to separate calls).
const unsupportedOpenServices = new Set<string>();

// Quick-read (composite query) first page. Same on-canister checks as the
// consensus open; any refusal falls back to it. Freshness guards: skip the
// quick read briefly after this device writes to the chat (a lagging replica
// could omit the just-sent message), and discard a quick read whose
// latest_sequence is behind one this device already saw (never regress).
const unsupportedQueryServices = new Set<string>();
export const QUERY_OPEN_WRITE_FENCE_MS = 8_000;
const recentWrites = new Map<string, number>();
const seenLatest = new Map<string, bigint>();
export function noteLiveConversationWrite(conversationId: string, at = Date.now(), ctx?: FeatureBackendContext): void {
  recentWrites.set(ctx ? chatStateKey(ctx, conversationId) : conversationId, at);
  if (recentWrites.size > 200) recentWrites.delete(recentWrites.keys().next().value as string);
}
export function shouldTryQueryOpen(conversationId: string, now = Date.now(), ctx?: FeatureBackendContext): boolean {
  if (ctx && unsupportedQueryServices.has(chatStateKey(ctx, ""))) return false;
  // "*" = a write addressed by message/poll id (conversation unknown here).
  for (const key of [conversationId, "*"]) {
    const wrote = recentWrites.get(ctx ? chatStateKey(ctx, key) : key) ?? recentWrites.get(key);
    if (wrote !== undefined && now - wrote <= QUERY_OPEN_WRITE_FENCE_MS) return false;
  }
  return true;
}
function toBig(v: unknown): bigint | null {
  try { return typeof v === "bigint" ? v : typeof v === "number" ? BigInt(v) : null; } catch { return null; }
}
export function noteSeenLatest(conversationId: string, latest: unknown, ctx?: FeatureBackendContext): void {
  if (ctx) conversationId = chatStateKey(ctx, conversationId);
  const v = toBig(latest);
  if (v === null) return;
  const prev = seenLatest.get(conversationId);
  if (prev === undefined || v > prev) seenLatest.set(conversationId, v);
  if (seenLatest.size > 500) seenLatest.delete(seenLatest.keys().next().value as string);
}
export function isStaleAgainstSeen(conversationId: string, latest: unknown, ctx?: FeatureBackendContext): boolean {
  if (ctx) conversationId = chatStateKey(ctx, conversationId);
  const v = toBig(latest);
  const prev = seenLatest.get(conversationId);
  return v === null ? true : prev !== undefined && v < prev;
}
/** Sign-out / test reset. */
export function resetLiveOpenFreshness(): void {
  recentWrites.clear();
  seenLatest.clear();
  unsupportedQueryServices.clear();
  unsupportedOpenServices.clear();
  openBundleCache.clear();
}
const OPEN_BUNDLE_TTL_MS = 10_000;
const OPEN_SENDER_AUDIENCE_TTL_MS = 5_000;
export type LiveChatSenderAudience = Pick<LiveGroupMetadata, "conversationId" | "kind" | "clubId" | "teamId" | "members">;
type OpeningSenderAudience = {
  identity: FeatureBackendContext["identity"];
  active: () => void;
  audience: LiveChatSenderAudience;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped candid actor
const openBundleCache = new Map<string, { at: number; reactions: LiveReaction[] | null; pins: any[] | null; polls: Map<string, unknown> | null; senderAudience?: OpeningSenderAudience }>();
/** The first names lookup may consume the opening audience once. Closing
 * authorization always goes back to the owning messaging service. */
export function takeOpeningSenderAudience(ctx: FeatureBackendContext, conversationId: string): LiveChatSenderAudience | undefined {
  const entry = openBundleCache.get(chatStateKey(ctx, conversationId));
  const opening = entry?.senderAudience;
  if (!entry || !opening || opening.identity !== ctx.identity) return;
  delete entry.senderAudience;
  if (Date.now() - entry.at > OPEN_SENDER_AUDIENCE_TTL_MS) return;
  try { opening.active(); } catch { return; }
  return opening.audience;
}
function takeBundled<K extends "reactions" | "pins">(ctx: FeatureBackendContext, conversationId: string, key: K) {
  const entry = openBundleCache.get(chatStateKey(ctx, conversationId));
  if (!entry || Date.now() - entry.at > OPEN_BUNDLE_TTL_MS) return null;
  const value = entry[key];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped candid actor
  entry[key] = null as any;
  return value;
}

/**
 * Poll results that rode along with open_conversation, taken once per poll so
 * poll cards render without their own canister round trip. null = not bundled
 * (older canister, expired, or already consumed) — the caller fetches then.
 */
export function takeBundledPollResult(conversationId: string, pollId: string, ctx?: FeatureBackendContext): unknown | null {
  if (!ctx) return null; // A raw thread ID cannot establish account or destination.
  const entry = openBundleCache.get(chatStateKey(ctx, conversationId));
  if (!entry || Date.now() - entry.at > OPEN_BUNDLE_TTL_MS || !entry.polls) return null;
  const value = entry.polls.get(pollId) ?? null;
  entry.polls.delete(pollId);
  return value;
}

// Short-lived warm cache for the newest page of a conversation, filled in the
// background from the inbox so the first open of a chat skips the canister wait.
const WARM_PAGE_TTL_MS = 20_000;
const warmLatestPages = new Map<string, { at: number; page: Promise<unknown> }>();
const latestPageInflight = new Map<string, Promise<Awaited<ReturnType<typeof readLatestMessagesPage>>>>();
function chatStateKey(ctx: FeatureBackendContext, conversationId: string): string {
  return warmKey(ctx, conversationId, 0);
}
function warmKey(ctx: FeatureBackendContext, conversationId: string, limit: number): string {
  let who = "anon";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- identity shape varies by provider
  try { who = (ctx.identity as any)?.getPrincipal?.().toText() ?? "anon"; } catch { /* ignore */ }
  return JSON.stringify([who, ctx.target?.alias, ctx.target?.host, ctx.target?.networkKind,
    Object.entries(ctx.target?.canisterIds ?? {}).sort(([a], [b]) => a.localeCompare(b)), conversationId, limit]);
}
/** Background-load the newest page so a later open of this chat returns at once. */
export function warmLiveLatestMessagesPage(ctx: FeatureBackendContext, conversationId: string, limit: number): Promise<unknown> {
  const key = warmKey(ctx, conversationId, limit);
  const hit = warmLatestPages.get(key);
  if (hit && Date.now() - hit.at < WARM_PAGE_TTL_MS) return hit.page;
  const opening = latestPageInflight.get(`${key}|latest`);
  if (opening) return opening;
  const page = readLatestMessagesPage(ctx, conversationId, null, limit);
  warmLatestPages.set(key, { at: Date.now(), page });
  if (warmLatestPages.size > 50) warmLatestPages.delete(warmLatestPages.keys().next().value as string);
  page.catch(() => warmLatestPages.delete(key));
  return page;
}
export function clearWarmLiveLatestPages(): void { warmLatestPages.clear(); latestPageInflight.clear(); resetLiveOpenFreshness(); }

/** Read one authorized inbox row. Cleartext stays in the session's preview cache. */
export async function readLiveInboxMessagePreview(ctx: FeatureBackendContext, conversationId: string) {
  const active = capturePrivateProfileSession();
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const protectedRead = ctx.target.networkKind === "cloud_engine" &&
    (isAutomaticProdTarget(ctx.target) || isAutomaticDevTarget(ctx.target));
  // A row needs the latest message only. The thread-open bundle also scans
  // reaction, pin and poll state, which belongs on the actual thread route.
  const page: MessagePage = await Promise.resolve().then(() => unwrapCandid(
    protectedRead
      ? actor.read_account_list_latest_messages_page(conversationId, [], 1)
      : actor.list_latest_messages_page(conversationId, [], 1),
    "Read inbox message preview",
  )).catch(error => {
    // Some older canisters only provide the bundled endpoint.
    const message = error instanceof Error ? error.message : String(error);
    if (!/has no (?:query |update |)method|IC0536|IC0504|is not a function/i.test(message)) throw error;
    return readLatestMessagesPage(ctx, conversationId, null, 1);
  });
  active();
  noteSeenLatest(conversationId, page.latest_sequence, ctx);
  const message = page.messages[0];
  if (!message) return null;
  if (message.conversation_id !== conversationId) throw new Error("Invalid inbox conversation");
  return formatInboxPreview(ctx, message, active);
}

function formatInboxPreview(ctx: FeatureBackendContext, message: MessagePage["messages"][number], active: () => void) {
  if (!threadEncryptionBuild() || !isEncryptedThreadBody(message.body)) return { message };
  const ref = threadPreviewRef(ctx, message);
  const mode = (opencloudEnvironment() === "opencloud-dev" && isAutomaticDevTarget(ctx.target))
    || (prodVetKeyRecoveryEnabled() && isAutomaticProdTarget(ctx.target))
    ? "device-preview" : "open";
  rememberVisibleThreadUnlock(ref, async () => {
    active();
    if (readThreadPreview(ref) === undefined) await openThreadRows(ctx, [message], "open");
  });
  return {
    message: { ...message, body: "" },
    encrypted_thread_preview: mode === "device-preview" ? { ...ref, cacheOnly: true as const } : ref,
    unlock: async () => {
      active();
      if (readThreadPreview(ref) === undefined) await openThreadRows(ctx, [message], mode);
    },
  };
}

/** Read authorized latest rows from one messaging canister. Older canisters
 * retain the established single-read path during independently staged releases. */
export async function readLiveInboxMessagePreviews(
  ctx: FeatureBackendContext,
  conversationIds: readonly string[],
  options: { openFromMemory?: boolean } = {},
): Promise<Map<string, NonNullable<Awaited<ReturnType<typeof readLiveInboxMessagePreview>>>>> {
  const ids = [...new Set(conversationIds)];
  type Preview = NonNullable<Awaited<ReturnType<typeof readLiveInboxMessagePreview>>>;
  const previews = new Map<string, Preview>();
  if (!ids.length) return previews;
  const active = capturePrivateProfileSession();
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);

  for (let offset = 0; offset < ids.length; offset += 20) {
    const chunk = ids.slice(offset, offset + 20);
    const wanted = new Set(chunk);
    let authorized: Array<[string, [] | [MessagePage["messages"][number]]]>;
    try {
      authorized = await unwrapCandid(actor.read_account_latest_inbox_messages(chunk), "Read inbox previews");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/has no (?:query |update |)method|IC0536|IC0504|is not a function/i.test(message)) throw error;
      await Promise.all(ids.slice(offset).map(async id => {
        try {
          const preview = options.openFromMemory
            ? (await listLiveLatestMessagesPage(ctx, id, null, 1)).messages[0]
            : await readLiveInboxMessagePreview(ctx, id);
          if (preview) previews.set(id, "conversation_id" in preview ? { message: preview } : preview);
        } catch { /* Older inbox readers isolate unavailable previews. */ }
      }));
      active();
      return previews;
    }

    active();
    const messages = authorized.flatMap(([id, [row]]) => {
      if (!wanted.delete(id) || (row && row.conversation_id !== id)) throw new Error("Invalid inbox preview batch");
      return row ? [row] : [];
    });
    const rows = options.openFromMemory ? await openThreadRows(ctx, messages, "memory-preview") : messages;
    active();
    for (const row of rows) {
      noteSeenLatest(row.conversation_id, row.sequence, ctx);
      previews.set(row.conversation_id, formatInboxPreview(ctx, row, active));
    }
  }
  return previews;
}

export async function listLiveLatestMessagesPage(
  ctx: FeatureBackendContext,
  conversationId: string,
  before: number | null,
  limit: number,
  onOpeningSenders?: (ids: readonly string[]) => void,
) {
  const active = capturePrivateProfileSession();
  const open = (page: Awaited<ReturnType<typeof readLatestMessagesPage>>) => {
    active();
    if (before === null && onOpeningSenders && page.messages.every(row => row.conversation_id === conversationId)) {
      const viewer = ctx.identity.getPrincipal().toText();
      const recent = [...page.messages].sort((a, b) => Number(b.sequence - a.sequence)).slice(0, INITIAL_CHAT_SENDER_ROWS);
      onOpeningSenders([...new Set(recent.map(row => row.sender.toText()).filter(id => id !== viewer))]);
    }
    if (before === null && limit > 1) {
      return timeChatOperation("chat_open_message_bodies", "icp", () => {
        const decrypt = () => openThreadPage(ctx, page);
        if (!threadEncryptionBuild() || !page.messages.some(row => isEncryptedThreadBody(row.body))) return decrypt();
        return withChatMessageDecryption(ctx.identity.getPrincipal().toText(), conversationId, decrypt);
      });
    }
    return openThreadPage(ctx, page, limit === 1 ? "memory-preview" : "open");
  };
  const pageRead = (read: () => Promise<Awaited<ReturnType<typeof readLatestMessagesPage>>>) =>
    before === null && limit > 1 ? timeChatOperation("chat_open_page_read", "icp", read) : read();
  if (before === null) {
    const key = warmKey(ctx, conversationId, limit);
    const hit = warmLatestPages.get(key);
    warmLatestPages.delete(key);
    if (hit && Date.now() - hit.at < WARM_PAGE_TTL_MS) {
      if (limit > 1) traceReadStart(conversationId);
      try {
        const warm = await pageRead(() => hit.page as ReturnType<typeof readLatestMessagesPage>);
        if (limit > 1) { traceConnected(conversationId); traceReadDone(conversationId, "warm"); }
        return open(warm as Awaited<ReturnType<typeof readLatestMessagesPage>>);
      } catch { active(); /* Only a live session may fall through to a fresh read. */ }
    }
  }
  const key = `${warmKey(ctx, conversationId, limit)}|${before ?? 'latest'}`;
  const existing = latestPageInflight.get(key);
  if (existing) return open(await pageRead(() => existing));
  const read = readLatestMessagesPage(ctx, conversationId, before, limit);
  latestPageInflight.set(key, read);
  try { return await open(await pageRead(() => read)); }
  finally { if (latestPageInflight.get(key) === read) latestPageInflight.delete(key); }
}

async function readLatestMessagesPage(
  ctx: FeatureBackendContext,
  conversationId: string,
  before: number | null,
  limit: number,
) {
  const traced = before === null && limit > 1;
  const active = capturePrivateProfileSession();
  if (traced) traceReadStart(conversationId);
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  if (traced) traceConnected(conversationId);
  // The pinned OpenCloud groups enforce account admission. Both legacy
  // methods reject there, even when the SDK can map one to a protected twin.
  const protectedOpen = ctx.target.networkKind === "cloud_engine" &&
    (isAutomaticProdTarget(ctx.target) || isAutomaticDevTarget(ctx.target));
  if (before === null && (protectedOpen || !unsupportedOpenServices.has(chatStateKey(ctx, "")))) {
    try {
      let bundle: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any -- untyped candid actor
      let path: ChatReadPath = "update";
      if (!protectedOpen && shouldTryQueryOpen(conversationId, Date.now(), ctx)) {
        try {
          bundle = await unwrapCandid(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped candid actor
            (actor as any).open_conversation_query(conversationId, limit),
            "Open conversation",
          );
          if (isStaleAgainstSeen(conversationId, bundle?.page?.latest_sequence, ctx)) bundle = null;
          else path = "query";
        } catch (err) {
          // Refusals (protected mode, membership authority unreachable or
          // denied, older canister) all fall through to the consensus read,
          // which re-applies every check and reports the real outcome.
          const message = err instanceof Error ? err.message : String(err);
          if (/has no (?:query |update |composite_query |)method|IC0536|IC0504|is not a function/i.test(message)) {
            unsupportedQueryServices.add(chatStateKey(ctx, ""));
          }
          bundle = null;
        }
        if (!bundle) {
          if (traced) traceQueryRefused(conversationId);
          path = "query_refused_update";
        }
      }
      if (!bundle) {
        bundle = await unwrapCandid(
          protectedOpen ? actor.read_account_open_conversation(conversationId, limit)
            : actor.open_conversation(conversationId, limit),
          "Open conversation",
        );
      }
      noteSeenLatest(conversationId, bundle?.page?.latest_sequence, ctx);
      if (traced) { traceReadDone(conversationId, path); traceEnrichmentDone(conversationId); }
      unsupportedOpenServices.delete(chatStateKey(ctx, ""));
      const pins = Array.isArray(bundle.pins) && bundle.pins.length > 0 ? bundle.pins[0] : null;
      // Poll results bundled with the page (absent on canisters deployed
      // before the bundle included them — cards then fetch individually).
      const bundledPolls = new Map<string, unknown>();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped candid actor
      for (const pr of (bundle.polls ?? []) as any[]) {
        if (pr?.poll?.id && (!threadEncryptionBuild() || !isEncryptedThreadBody(pr.poll.question))) bundledPolls.set(pr.poll.id, pr);
      }
      const metadata: ChatSenderAudience | undefined = protectedOpen && traced ? bundle.sender_audience?.[0] : undefined;
      const senderAudience: OpeningSenderAudience | undefined =
        metadata && metadata.conversation_id === conversationId && metadata.club_id[0]
          ? {
              identity: ctx.identity,
              active,
              audience: {
                conversationId,
                kind: metadata.kind,
                clubId: metadata.club_id[0],
                teamId: metadata.team_id[0] ?? null,
                members: metadata.members,
              },
            }
          : undefined;
      const stateKey = chatStateKey(ctx, conversationId);
      openBundleCache.set(stateKey, {
        at: Date.now(),
        reactions: bundle.reactions as LiveReaction[],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped candid actor
        pins: pins as any[] | null,
        polls: bundledPolls,
        senderAudience,
      });
      if (senderAudience) setTimeout(() => {
        const current = openBundleCache.get(stateKey);
        if (current?.senderAudience === senderAudience) delete current.senderAudience;
      }, OPEN_SENDER_AUDIENCE_TTL_MS);
      return bundle.page;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!protectedOpen && /has no (?:query |update |)method|IC0536|IC0504|is not a function/i.test(message)) {
        unsupportedOpenServices.add(chatStateKey(ctx, ""));
      } else {
        throw err;
      }
    }
  }
  try {
    const page = await unwrapCandid(
      actor.list_latest_messages_page(
        conversationId,
        candidOpt(before === null ? undefined : BigInt(before)),
        limit,
      ),
      "List latest messages",
    );
    if (before === null) noteSeenLatest(conversationId, (page as { latest_sequence?: unknown }).latest_sequence, ctx);
    if (traced) traceReadDone(conversationId, "update");
    return page;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Canisters deployed before this method existed reject the call outright
    // ("Canister has no query method '<name>'", IC0536; some paths report
    // IC0504). Fall back to the forward read for the first page so chat still
    // loads until the redeploy lands; scroll-back paging keeps its pre-fix
    // behaviour on those canisters.
    const methodMissing =
      /has no (?:query |update |)method|IC0536|IC0504|method .*(?:not found|does not exist)|does not exist/i.test(
        message,
      );
    if (before !== null || !methodMissing) throw err;
    return unwrapCandid(
      actor.list_messages_page(conversationId, candidOpt(undefined), limit),
      "List messages",
    );
  }

}



export interface LiveMessageAttachment {
  /** "poll" | "news" | "image" — matches the group chat composer payloads. */
  kind: string;
  refId: string;
  url?: string | null;
}

async function shortCanisterRefId(refId: string): Promise<string> {
  if (refId.length > 0 && refId.length <= 128) return refId;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(refId));
  return "sha256:" + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

import { isNothingSentRefusal, serializeLiveSend } from "../liveSendQueue";

export async function sendLiveMessage(
  ctx: FeatureBackendContext,
  conversationId: string,
  body: string,
  idempotencyKey: string,
  attachment?: LiveMessageAttachment | null,
  replyToId?: string | null,
) {
  return serializeLiveSend(conversationId, async () => {
    try {
      return await sendLiveMessageOnce(ctx, conversationId, body, idempotencyKey, attachment, replyToId);
    } catch (err) {
      if (!isNothingSentRefusal(err)) throw err;
      // Nothing was written; the same key also dedupes on the canister.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return sendLiveMessageOnce(ctx, conversationId, body, idempotencyKey, attachment, replyToId);
    }
  });
}

async function sendLiveMessageOnce(
  ctx: FeatureBackendContext,
  conversationId: string,
  body: string,
  idempotencyKey: string,
  attachment?: LiveMessageAttachment | null,
  replyToId?: string | null,
) {
  const active = capturePrivateProfileSession();
  const { actor, canisterId } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  // The canister rejects an empty body and ids over 128 chars. Photo-only
  // messages send a single space; long photo addresses get a short digest id
  // (the full address still travels in `url`, which allows 2048 chars).
  const clearBody = body.trim() === "" && attachment ? " " : body;
  const encrypted = threadEncryptionBuild();
  const previews = encrypted ? import('../nativeChatPreview').then(({ prepareNativeChatPreviews }) =>
    prepareNativeChatPreviews(() => actor.plan_native_chat_preview(conversationId), conversationId, idempotencyKey,
      body.trim() || (attachment ? attachment.kind === "image" ? "Photo" : "Attachment" : ""), actor),
  ).catch(() => []) : Promise.resolve([]);
  const safeBody = encrypted
    ? await (await import("../threadEncryption")).encryptThreadText(ctx, canisterId, {
      conversation: conversationId, author: ctx.identity.getPrincipal(), key: idempotencyKey, reply: replyToId,
    }, clearBody)
    : clearBody;
  const refId = attachment ? await shortCanisterRefId(attachment.refId) : "";
  noteLiveConversationWrite(conversationId, Date.now(), ctx);
  const sealedAttachment = candidOpt(attachment ? { kind: attachment.kind, ref_id: refId, url: candidOpt(attachment.url) } : null);
  const reply = candidOpt(replyToId ?? null);
  let sent;
  if (encrypted) {
    const { extractMentionedUserIds } = await import("@/lib/photoCommentMentions");
    const mentions = [...new Set(extractMentionedUserIds(clearBody))].slice(0, 20).flatMap(id => {
      try { return [Principal.fromText(id)]; } catch { return []; }
    });
    const sealed = await previews;
    active();
    const result = sealed.length
      ? actor.send_thread_message_with_previews(conversationId, safeBody, idempotencyKey, sealedAttachment, reply, mentions, sealed)
      : actor.send_thread_message(conversationId, safeBody, idempotencyKey, sealedAttachment, reply, mentions);
    sent = await unwrapCandid(result, "Send encrypted message");
  } else {
    sent = await unwrapCandid(actor.send_message(conversationId, safeBody, idempotencyKey, sealedAttachment, reply), "Send message");
  }
  kickIcpPush();
  if (encrypted) {
    if (sent.sender.toText() !== ctx.identity.getPrincipal().toText() || sent.conversation_id !== conversationId ||
        sent.idempotency_key !== idempotencyKey) throw new Error("Encrypted send receipt did not match");
    if (sent.body === safeBody) {
      active();
      rememberThreadPreview(ctx, sent, clearBody);
      return { ...sent, body: clearBody };
    }
    const [existing] = await openThreadRows(ctx, [sent]);
    return existing;
  }
  return sent;
}

/** Explicit canister refusals that mean the club/team chat or its member list is not provisioned yet. Nothing was written. */
export function isChatProvisioningRefusal(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /Conversation access forbidden|Conversation not found|Unknown conversation|Chat access required|not a participant/i.test(message);
}

/**
 * Send to a club or team chat without waiting on the club-wide chat setup
 * (one sequential service call per team) before every message. Setup runs
 * only after an explicit "not provisioned" refusal, then the same send key is
 * retried once. Network/unknown outcomes are never retried.
 */
export async function sendLiveClubScopedMessage(
  ctx: FeatureBackendContext,
  clubId: string | null | undefined,
  conversationId: string,
  body: string,
  idempotencyKey: string,
  attachment?: LiveMessageAttachment | null,
  replyToId?: string | null,
) {
  try {
    return await sendLiveMessage(ctx, conversationId, body, idempotencyKey, attachment, replyToId);
  } catch (err) {
    if (!clubId || !isChatProvisioningRefusal(err)) throw err;
    await ensureLiveClubConversations(ctx, clubId);
    return sendLiveMessage(ctx, conversationId, body, idempotencyKey, attachment, replyToId);
  }
}

/**
 * Fire-and-forget: asks the Supabase push sender (verify-iap-receipt-icp
 * ?job=push-kick) to deliver queued notifications now instead of waiting for
 * the 5-minute backstop worker. Never blocks or fails the send.
 */
// icp-guard: allow push delivery — this edge function only drains the
// notification_queue canister for Internet Identity users, so it is the ICP
// path itself, not a Supabase write that needs routing to a canister.
function kickIcpPush() {
  try {
    // TEST uses the isolated gateway once commissioned, never the legacy Supabase drain.
    // No wake-up endpoint is called while that isolated delivery service is unavailable.
    void import('../icpPushMode').then(({ usesDevIcpPush }) => {
      if (usesDevIcpPush()) return;
    void import("@/integrations/supabase/client")
      .then(({ supabase }) =>
        supabase.functions.invoke("verify-iap-receipt-icp?job=push-kick", { body: {} }),
      )
      .catch(() => undefined);
    }).catch(() => undefined);
  } catch {
    /* ignore */
  }
}

export async function updateLiveMessage(
  ctx: FeatureBackendContext,
  messageId: string,
  body: string,
) {
  const { actor, canisterId } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  noteLiveConversationWrite("*", Date.now(), ctx);
  if (!threadEncryptionBuild()) return unwrapCandid(actor.update_message(messageId, body), "Update message");
  const original = await unwrapCandid(actor.get_thread_message_for_edit(messageId), "Read message edit scope");
  const sealed = await (await import("../threadEncryption")).encryptThreadText(ctx, canisterId, {
    conversation: original.conversation_id, author: original.sender, key: original.idempotency_key, reply: original.reply_to_id[0],
  }, body);
  const saved = await unwrapCandid(actor.update_message(messageId, sealed), "Update encrypted message");
  if (saved.id !== messageId || saved.body !== sealed) throw new Error("Encrypted edit receipt did not match");
  return { ...saved, body };
}

export async function deleteLiveMessage(ctx: FeatureBackendContext, messageId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  noteLiveConversationWrite("*", Date.now(), ctx);
  return unwrapCandid(actor.delete_message(messageId), "Delete message");
}

export async function markLiveConversationRead(
  ctx: FeatureBackendContext,
  conversationId: string,
  messageId: string,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.mark_read(conversationId, messageId), "Mark read");
}

export async function getLiveUnreadCount(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.unread_count(conversationId), "Unread count");
}

export interface LiveAnnouncementInput {
  clubId: string;
  teamIds: string[];
  includeClubChat: boolean;
  body: string;
  idempotencyKey: string;
}

/**
 * Club announcement fan-out (the canister counterpart of the
 * send-club-announcement edge function): posts the message to the club chat
 * and/or each listed team's conversation in one call. Teams without a
 * canister conversation are skipped and reported in `skipped`, never
 * fatal. The caller must be a club admin on the canister; announcements
 * allow a longer body than the 128-char chat message limit.
 */
export async function broadcastLiveAnnouncement(
  ctx: FeatureBackendContext,
  input: LiveAnnouncementInput,
) {
  const { actor, canisterId } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  if (threadEncryptionBuild()) {
    const plan = await unwrapCandid(actor.plan_encrypted_announcement(input.clubId, input.teamIds, input.includeClubChat), "Plan encrypted announcement");
    const { encryptThreadText } = await import("../threadEncryption");
    const author = ctx.identity.getPrincipal();
    const targets = new Map(plan);
    const skipped: string[] = [];
    let delivered = 0;
    for (const conversation of new Set(input.includeClubChat ? [input.clubId, ...input.teamIds] : input.teamIds)) {
      const epoch = targets.get(conversation);
      if (epoch === undefined) { skipped.push(conversation); continue; }
      const key = await shortCanisterRefId(`${input.idempotencyKey}-${conversation}`);
      const body = await encryptThreadText(ctx, canisterId, { conversation, author, key }, input.body, epoch);
      await unwrapCandid(actor.deliver_encrypted_announcement(input.clubId, conversation, key, body), "Deliver encrypted announcement");
      delivered++;
    }
    kickIcpPush();
    return { delivered, skipped };
  }
  return unwrapCandid(
    actor.broadcast_announcement(
      input.clubId,
      input.teamIds,
      input.includeClubChat,
      input.body,
      input.idempotencyKey,
    ),
    "Broadcast announcement",
  );
}

export interface LiveGroupMetadata {
  conversationId: string;
  kind: string;
  name: string;
  teamId: string | null;
  clubId: string | null;
  members: Principal[];
  createdAtMs: number;
  description: string | null;
  avatar: string | null;
  adminOnlyPosting: boolean;
}

function toLiveGroupMetadata(raw: {
  conversation_id: string;
  kind: string;
  name: string;
  team_id: [] | [string];
  club_id: [] | [string];
  members: Principal[];
  created_at_ms: bigint;
  // Optional so metadata from a canister deployed before the
  // description/avatar/admin_only_posting migration still maps cleanly.
  description?: [] | [string];
  avatar?: [] | [string];
  admin_only_posting?: boolean;
}): LiveGroupMetadata {
  return {
    conversationId: raw.conversation_id,
    kind: raw.kind,
    name: raw.name,
    teamId: raw.team_id[0] ?? null,
    clubId: raw.club_id[0] ?? null,
    members: raw.members,
    createdAtMs: Number(raw.created_at_ms),
    description: raw.description?.[0] ?? null,
    avatar: raw.avatar?.[0] ?? null,
    adminOnlyPosting: raw.admin_only_posting ?? false,
  };
}

/**
 * Group/team/competition-thread metadata (name, kind, members) — the
 * canister counterpart of the Supabase `chat_groups` row read.
 */
/**
 * Provision the platform broadcast feed on the chat canister. Any signed-in
 * member may call it — it grants no membership: reads are open to every
 * authenticated caller canister-side, and posting is restricted to platform
 * admins there. Returns the fixed conversation id the app reads and posts by.
 */
export async function ensureLiveBroadcastConversation(ctx: FeatureBackendContext): Promise<string> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const conversation = await unwrapCandid(
    actor.ensure_broadcast_conversation(),
    "Ensure broadcast conversation",
  );
  return conversation.id;
}

/**
 * Thread id formula shared with the canister: a club's admin thread for one
 * member. Both sides derive it, so opening a thread needs no lookup.
 */
export function liveClubAdminThreadId(clubId: string, member: string): string {
  return `club-admin-${clubId}-${member}`;
}

/**
 * Thread id formula for a competition admin thread: a member's thread to the
 * competition admins. Derived on both sides so the inbox opens without a
 * server lookup.
 */
export function liveCompetitionAdminThreadId(competitionId: string, member: string): string {
  return `competition-admin-${competitionId}-${member}`;
}

/**
 * Open (and re-sync) one member's thread with their club's admins. Canister-side
 * the caller must be that member or one of the club's admins; membership is
 * re-read from club_domain on every call, so admin changes take effect on the
 * next open.
 */
export async function ensureLiveClubAdminThread(
  ctx: FeatureBackendContext,
  clubId: string,
  member: string,
): Promise<string> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const conversation = await unwrapCandid(
    actor.ensure_club_admin_thread(clubId, Principal.fromText(member)),
    "Ensure club admin thread",
  );
  return conversation.id;
}

/**
 * The club's admin inbox: every member thread in the club with its owner.
 * Canister-side only that club's admins receive anything; everyone else gets an
 * empty list.
 */
export async function listLiveClubAdminThreads(
  ctx: FeatureBackendContext,
  clubId: string,
): Promise<Array<{ id: string; member: string }>> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  // Returns a plain array (not a Result variant), so no unwrapCandid.
  const raw = await actor.list_club_admin_threads(clubId);
  return raw.map((entry) => ({ id: entry.id, member: entry.member.toText() }));
}

/**
 * Open (and re-sync) one member's thread to the competition admins. The
 * canister resolves admin principals from the competition-domain role store
 * and keeps the participant list stable by thread id; the UI never supplies an
 * allow-list.
 */
export async function ensureLiveCompetitionAdminThread(
  ctx: FeatureBackendContext,
  competitionId: string,
  member: string,
): Promise<string> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const conversation = await unwrapCandid(
    actor.ensure_competition_admin_thread(competitionId, Principal.fromText(member)),
    "Ensure competition admin thread",
  );
  return conversation.id;
}

export async function listLiveCompetitionAdminThreads(
  ctx: FeatureBackendContext,
  competitionId: string,
): Promise<Array<{ id: string; member: string }>> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await actor.list_competition_admin_threads(competitionId);
  return raw.map((entry) => ({ id: entry.id, member: entry.member.toText() }));
}

export async function upsertLiveGroupMetadata(

  ctx: FeatureBackendContext,
  conversationId: string,
  kind: string,
  name: string,
  teamId: string | null | undefined,
  clubId: string | null | undefined,
  members: Principal[],
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(
    actor.upsert_group_metadata(
      conversationId,
      kind,
      name,
      candidOpt(teamId),
      candidOpt(clubId),
      members,
    ),
    "Upsert group metadata",
  );
  return toLiveGroupMetadata(raw);
}

export async function getLiveGroupMetadata(ctx: FeatureBackendContext, conversationId: string) {
  type Raw = Awaited<ReturnType<MessagingActor["get_group_metadata"]>> extends infer R
    ? R extends { Ok: infer O } ? O : never : never;
  const raw = await batched<MessagingActor, Raw | null>(
    ctx, "messaging:group_meta", conversationId, msgConn(ctx),
    async (actor, ids) => {
      const rows = await unwrapCandid(actor.get_group_metadata_multi(ids), "Get group metadata");
      const m = new Map<string, Raw | null>(ids.map((i) => [i, null]));
      for (const r of rows) m.set((r as { conversation_id: string }).conversation_id, r as Raw);
      return m;
    },
    (actor, id) => unwrapCandid(actor.get_group_metadata(id), "Get group metadata") as Promise<Raw>,
  );
  if (!raw) throw new Error("Get group metadata failed: Group metadata not found");
  return toLiveGroupMetadata(raw);
}

/**
 * Club membership roster used by `can_dm_user` / messaging ACL checks on the
 * canister. NOTE: there is no frontend membership-write path that produces
 * an Internet-Identity-keyed club membership row yet (team/club membership
 * is still written to Supabase `user_roles` keyed by uuid) — this wrapper is
 * intentionally unused today. It exists so the future Supabase->ICP
 * membership migration can call it directly once club membership writes
 * move to identity_access/club_domain principals.
 */
export async function upsertLiveClubMembership(
  ctx: FeatureBackendContext,
  user: Principal,
  clubId: string,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.upsert_club_membership(user, clubId), "Upsert club membership");
}

/** Whether the caller is allowed to open/continue a DM with `other`. */
export async function canLiveDmUser(ctx: FeatureBackendContext, other: Principal) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return actor.can_dm_user(other);
}

export async function canSendLiveProDm(ctx: FeatureBackendContext, other: Principal) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return actor.can_send_pro_dm(other);
}

/** App-admin-controlled per-user disable of the DM "+" attachment menu. */
export async function setLiveDmAttachmentsDisabled(
  ctx: FeatureBackendContext,
  user: Principal,
  disabled: boolean,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.set_dm_attachments_disabled(user, disabled),
    "Set DM attachments disabled",
  );
}

export async function isLiveDmAttachmentsDisabled(ctx: FeatureBackendContext, user: Principal) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return actor.dm_attachments_disabled(user);
}

/** Grants competition-admin standing for a conversation (enforced canister-side in send_message). */
export async function grantLiveCompetitionAdmin(
  ctx: FeatureBackendContext,
  conversationId: string,
  user: Principal,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.grant_competition_admin(conversationId, user),
    "Grant competition admin",
  );
}

export async function isLiveCompetitionAdmin(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return actor.is_competition_admin(conversationId);
}

export interface LiveUnreadSummary {
  conversationId: string;
  kind: string;
  count: number;
}

/** Per-conversation unread counts for the caller — the canister counterpart of `get_unread_message_counts`. */
export async function myLiveUnreadCounts(ctx: FeatureBackendContext): Promise<LiveUnreadSummary[]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await actor.my_unread_counts();
  // Canister metadata uses "direct"; every inbox/badge consumer uses "dm".
  return raw.map((r) => ({ conversationId: r.conversation_id, kind: r.kind === "direct" ? "dm" : r.kind, count: Number(r.count) }));
}

// ---------------------------------------------------------------------------
// Groups with roles, membership, and lifecycle.
// ---------------------------------------------------------------------------

export async function createLiveGroupWithRoles(
  ctx: FeatureBackendContext,
  clubId: string,
  teamId: string | null | undefined,
  name: string,
  kind: string,
  roleEntries: Array<[Principal, string]>,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.create_group_with_roles(clubId, candidOpt(teamId), name, kind, roleEntries),
    "Create group",
  );
}

/** Canister-owned standard identity; never fall back to a create-only call. */
export async function ensureLiveStandardClubChat(
  ctx: FeatureBackendContext,
  clubId: string,
  key: string,
  existingId: string | null,
  roleEntries: Array<[Principal, string]>,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.ensure_default_club_chat(clubId, key, candidOpt(existingId), roleEntries),
    "Ensure standard chat",
  );
}

export async function updateLiveGroup(
  ctx: FeatureBackendContext,
  conversationId: string,
  name?: string | null,
  description?: string | null,
  avatar?: string | null,
  adminOnlyPosting?: boolean | null,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.update_group(
      conversationId,
      candidOpt(name),
      candidOpt(avatar),
      candidOpt(description),
      candidOpt(adminOnlyPosting),
    ),
    "Update group",
  );
}

/**
 * AI catch-up recap for a conversation — messaging_domain asks DFINITY's
 * free on-chain LLM canister (no HTTPS outcall, no API key). Caller
 * needs message-read access and ai_catchup_enabled in their messaging
 * settings (governor/app_admin bypass).
 */
export async function generateLiveChatRecap(
  ctx: FeatureBackendContext,
  conversationId: string,
  sinceMs: bigint | null,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.generate_chat_recap(conversationId, sinceMs === null ? [] : [sinceMs]),
    "Generate chat recap",
  );
}

export async function addLiveGroupMembers(
  ctx: FeatureBackendContext,
  conversationId: string,
  members: Principal[],
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.add_group_members(conversationId, members), "Add group members");
}

export async function softDeleteLiveGroup(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.soft_delete_group(conversationId), "Delete group");
}

// ---------------------------------------------------------------------------
// Presence & blocking.
// ---------------------------------------------------------------------------

/** Record the caller's heartbeat; call on an interval while chat is open. */
export async function livePresenceHeartbeat(ctx: FeatureBackendContext, platform?: string | null) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.presence_heartbeat(candidOpt(platform ?? null)), "Presence heartbeat");
}

/** All users seen online in the last 90s. App-admin/governor only canister-side. */
export async function liveListAllOnlineUsers(
  ctx: FeatureBackendContext,
): Promise<{ user: Principal; last_seen_ms: bigint; platform: [] | [string] }[]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const result = await actor.list_all_online_users();
  if ("Err" in result) throw new Error(`List online users failed: ${result.Err}`);
  return result.Ok;
}

/**
 * Governor-only system DM (welcome message). Idempotent per
 * `idempotencyKey`; the canister finds-or-creates the DM conversation and
 * bypasses block checks. Throws on #Err so callers fall back to the
 * Supabase edge-function path or skip silently.
 */
export async function sendLiveSystemMessage(
  ctx: FeatureBackendContext,
  toUser: Principal,
  body: string,
  idempotencyKey: string,
): Promise<void> {
  const { isNativeDmTarget } = await import("../privateChat/automaticSetup");
  if (isNativeDmTarget(ctx.target)) throw new Error("System alerts use the notification queue");
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  await unwrapCandid(Promise.resolve(actor.send_system_message(toUser, body, idempotencyKey)), "Send system message");
}

/**
 * Legacy welcome for targets outside the OpenCloud DEV cutover. Encrypted
 * DMs cannot be posted on behalf of a different principal.
 */
export async function sendLiveWelcomeMessage(
  ctx: FeatureBackendContext,
  body: string,
): Promise<void> {
  const { isNativeDmTarget } = await import("../privateChat/automaticSetup");
  if (isNativeDmTarget(ctx.target)) return;
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  await unwrapCandid(Promise.resolve(actor.send_welcome_message(body)), "Send welcome message");
}

/** Minimum supported app versions per platform, governor-configured on the canister. */
export async function getLiveMinimumAppVersions(
  ctx: FeatureBackendContext,
): Promise<[string, string][]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const result = await actor.get_minimum_app_versions();
  if ("Err" in result) throw new Error(`Get minimum app versions failed: ${result.Err}`);
  return result.Ok;
}

export async function setLiveMinimumAppVersions(ctx: FeatureBackendContext, versions: [string, string][]) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.set_minimum_app_versions(versions), "Save minimum app versions");
}

export type LivePhotoReminderSettings = {
  enabled: boolean; window_start_hours: number; window_end_hours: number; cooldown_days: number;
};

export async function getLiveChatPhotoReminderSettings(ctx: FeatureBackendContext): Promise<LivePhotoReminderSettings> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.get_chat_photo_reminder_settings(), "Load photo reminder settings");
}

export async function setLiveChatPhotoReminderSettings(ctx: FeatureBackendContext, settings: LivePhotoReminderSettings) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.set_chat_photo_reminder_settings(settings), "Save photo reminder settings");
}

/**
 * Server-side link preview via the canister's HTTPS outcall (replicated
 * read, no API key needed). Replaces the Supabase fetch-link-preview edge
 * function in ICP mode.
 */
export async function fetchLiveLinkPreview(
  ctx: FeatureBackendContext,
  url: string,
): Promise<{ title: [] | [string]; description: [] | [string]; image: [] | [string]; site_name: [] | [string] }> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(Promise.resolve(actor.fetch_link_preview(url)), "Fetch link preview");
}

/**
 * Link preview for email-account (Supabase) users: same messaging_domain
 * outcall, called anonymously (the canister caches per URL and caps anonymous
 * outcalls per hour). Returns null when the messaging canister isn't set.
 */
export async function fetchAnonymousLinkPreview(url: string) {
  const [{ AnonymousIdentity }, { getActiveIcpTarget }, { isDomainConfigured }] = await Promise.all([
    import("@icp-sdk/core/agent"),
    import("../targetRegistry"),
    import("../domains"),
  ]);
  const target = getActiveIcpTarget();
  if (!isDomainConfigured(target, "messaging_domain")) return null;
  return fetchLiveLinkPreview({ target, identity: new AnonymousIdentity() } as unknown as FeatureBackendContext, url);
}

/**
 * Online participant count for a conversation (last 90s, caller excluded).
 * Callers pass the team/club/group id — it doubles as the conversation id
 * under the same provisional mapping the send/read paths use.
 */
export async function liveOnlineCount(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  // Query call: the binding resolves to the variant directly, not a Promise.
  const result = await actor.online_count(conversationId);
  if ("Err" in result) throw new Error(`Online count failed: ${result.Err}`);
  return Number(result.Ok);
}

export async function liveBlockUser(ctx: FeatureBackendContext, user: Principal) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.block_user(user), "Block user");
}

export async function liveUnblockUser(ctx: FeatureBackendContext, user: Principal) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.unblock_user(user), "Unblock user");
}

/** Principals (as text) the caller has blocked. */
export async function liveListBlockedUsers(ctx: FeatureBackendContext) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const blocked = await actor.list_blocked_users();
  return blocked.map((p) => p.toText());
}

// ---------------------------------------------------------------------------
// Join requests.
// ---------------------------------------------------------------------------

export async function requestLiveJoinGroup(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.request_join_group(conversationId), "Request to join group");
}

export async function approveLiveJoinRequest(
  ctx: FeatureBackendContext,
  conversationId: string,
  user: Principal,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.approve_join_request(conversationId, user), "Approve join request");
}

export async function rejectLiveJoinRequest(
  ctx: FeatureBackendContext,
  conversationId: string,
  user: Principal,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.reject_join_request(conversationId, user), "Reject join request");
}

export async function listLiveJoinRequests(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.list_join_requests(conversationId), "List join requests");
}

// ---------------------------------------------------------------------------
// Polls.
// ---------------------------------------------------------------------------

export async function createLivePoll(
  ctx: FeatureBackendContext,
  conversationId: string,
  messageId: string | null | undefined,
  question: string,
  options: string[],
) {
  const { actor, canisterId } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  if (threadEncryptionBuild()) {
    const marker = `sealed:${crypto.randomUUID()}`;
    const body = await (await import("../threadEncryption")).encryptThreadText(ctx, canisterId, {
      conversation: conversationId, author: ctx.identity.getPrincipal(), key: marker, reply: messageId,
    }, JSON.stringify([question, options]));
    const poll = await unwrapCandid(actor.create_poll(conversationId, candidOpt(messageId), body,
      options.map((_, idx) => idx === 0 ? marker : String(idx))), "Create encrypted poll");
    return { ...poll, question, options };
  }
  return unwrapCandid(
    actor.create_poll(conversationId, candidOpt(messageId), question, options),
    "Create poll",
  );
}

export async function voteLivePoll(ctx: FeatureBackendContext, pollId: string, optionIndex: number) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  noteLiveConversationWrite("*", Date.now(), ctx);
  return unwrapCandid(actor.vote_poll(pollId, optionIndex), "Vote poll");
}

export async function closeLivePoll(ctx: FeatureBackendContext, pollId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.close_poll(pollId), "Close poll");
}

export async function getLivePollResults(ctx: FeatureBackendContext, pollId: string) {
  const { actor, canisterId } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const result = await unwrapCandid(actor.get_poll_results(pollId), "Get poll results");
  const poll = result.poll;
  if (!threadEncryptionBuild() || !isEncryptedThreadBody(poll.question)) return result;
  const payload = await (await import("../threadEncryption")).decryptThreadText(ctx, canisterId, {
    conversation: poll.conversation_id, author: poll.creator, key: poll.options[0], reply: poll.message_id[0],
  }, poll.question);
  const [question, options] = JSON.parse(payload);
  if (typeof question !== "string" || !Array.isArray(options) || options.length !== poll.options.length ||
      options.some(option => typeof option !== "string")) throw new Error("Invalid encrypted poll");
  return { ...result, poll: { ...poll, question, options } };
}

// ---------------------------------------------------------------------------
// Mute preferences.
// ---------------------------------------------------------------------------

export async function setLiveMutePreference(
  ctx: FeatureBackendContext,
  conversationId: string,
  muted: boolean,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.set_mute_preference(conversationId, muted), "Set mute preference");
}

export async function getLiveMutePreference(ctx: FeatureBackendContext, conversationId: string) {
  return batched<MessagingActor, boolean>(
    ctx, "messaging:mute", conversationId, msgConn(ctx),
    async (actor, ids) => new Map(await unwrapCandid(actor.get_mute_preferences(ids), "Get mute preferences")),
    (actor, id) => actor.get_mute_preference(id),
  );
}

// ---------------------------------------------------------------------------
// Direct messages and message forwarding.
// ---------------------------------------------------------------------------

export async function deleteLiveDirectConversationForMe(ctx: FeatureBackendContext, conversationId: string): Promise<bigint> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.delete_direct_conversation_for_me(conversationId), "Delete DM for me");
}

export async function deleteLiveDirectConversationForEveryone(ctx: FeatureBackendContext, conversationId: string): Promise<bigint> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.delete_direct_conversation_for_everyone(conversationId), "Delete DM for everyone");
}

export async function getOrCreateLiveDm(ctx: FeatureBackendContext, other: Principal) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const conversation = await unwrapCandid(actor.get_or_create_dm(other), "Get or create DM");
  const members = new Set(conversation.participants.map(participant => participant.toText()));
  if (conversation.club_id !== "dm" || conversation.team_id.length || conversation.participants.length !== 2 || members.size !== 2 ||
      !members.has(ctx.identity.getPrincipal().toText()) || !members.has(other.toText())) {
    throw new Error("The direct conversation could not be verified");
  }
  return conversation;
}

export async function forwardLiveMessage(
  ctx: FeatureBackendContext,
  messageId: string,
  toConversationId: string,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.forward_message(messageId, toConversationId), "Forward message");
}

// ---------------------------------------------------------------------------
// Scheduled messages — canister-side register/replay, distinct from the
// notification_queue's schedule_message/list_scheduled/cancel_scheduled.
// ---------------------------------------------------------------------------

export async function registerLiveScheduledMessage(
  ctx: FeatureBackendContext,
  conversationId: string,
  body: string,
  scheduledAtMs: number,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.register_scheduled_message(conversationId, body, BigInt(Math.trunc(scheduledAtMs))),
    "Register scheduled message",
  );
}

export async function replayLiveScheduledMessage(ctx: FeatureBackendContext, id: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.replay_scheduled_message(id), "Replay scheduled message");
}

// ---------------------------------------------------------------------------
// Attachments and reactions.
// ---------------------------------------------------------------------------

export async function registerLiveAttachmentMetadata(
  ctx: FeatureBackendContext,
  conversationId: string,
  messageId: string | null | undefined,
  kind: string,
  refId: string,
  url?: string | null,
  sizeBytes?: number | null,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.register_attachment_metadata(
      conversationId,
      candidOpt(messageId),
      kind,
      refId,
      candidOpt(url),
      candidOpt(sizeBytes === null || sizeBytes === undefined ? undefined : BigInt(Math.trunc(sizeBytes))),
    ),
    "Register attachment metadata",
  );
}

export async function toggleLiveReaction(ctx: FeatureBackendContext, messageId: string, emoji: string, remove = false) {
  const { actor, canisterId } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  let body = emoji;
  if (threadEncryptionBuild()) {
    if (remove) body = "ignite-thread-remove-v1";
    else {
      const { conversation, epoch } = await unwrapCandid(actor.read_thread_reaction_scope(messageId), "Read reaction scope");
      body = await (await import("../threadEncryption")).encryptThreadText(ctx, canisterId, {
        conversation, author: ctx.identity.getPrincipal(), key: `reaction:${messageId}`,
      }, emoji, epoch);
    }
  }
  noteLiveConversationWrite("*", Date.now(), ctx);
  return unwrapCandid(actor.toggle_reaction(messageId, body), "Toggle reaction");
}

export interface LiveReaction {
  message_id: string;
  user: Principal;
  emoji: string;
}

/**
 * Full reaction rows for a conversation (who reacted with which emoji), so
 * chat pages can restore reactions after a refetch. Requires the canister
 * version that ships `list_reactions`; callers should tolerate the method
 * being absent on an older deploy.
 */
export async function listLiveReactions(
  ctx: FeatureBackendContext,
  conversationId: string,
): Promise<LiveReaction[]> {
  const bundled = takeBundled(ctx, conversationId, "reactions");
  const encrypted = threadEncryptionBuild();
  if (bundled && (!encrypted || !bundled.some(row => isEncryptedThreadBody(row.emoji)))) return bundled;
  const { actor, canisterId } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const rows = bundled ?? await unwrapCandid(actor.list_reactions(conversationId), "List reactions");
  if (!encrypted || !rows.some(row => isEncryptedThreadBody(row.emoji))) return rows;
  const { decryptThreadText, InvalidThreadCiphertext } = await import("../threadEncryption");
  const opened = await Promise.all(rows.map(async row => {
    try {
      return { ...row, emoji: await decryptThreadText(ctx, canisterId, {
        conversation: conversationId, author: row.user, key: `reaction:${row.message_id}`,
      }, row.emoji) };
    } catch (error) {
      if (!(error instanceof InvalidThreadCiphertext)) throw error;
      return null;
    }
  }));
  return opened.filter(row => row !== null);
}

// ---------------------------------------------------------------------------
// Messages since / unread-by-club / recent conversations.
// ---------------------------------------------------------------------------

export async function messagesLiveSince(
  ctx: FeatureBackendContext,
  conversationId: string,
  sinceMs: number,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const records = await unwrapCandid(
    actor.messages_since(conversationId, BigInt(Math.trunc(sinceMs))),
    "Messages since",
  );
  const messages = await openThreadRows(ctx, records.map(row => row.message));
  return records.map((row, index) => ({ ...row, message: messages[index] }));
}

export async function unreadLiveCountByClub(ctx: FeatureBackendContext, principal: Principal) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.unread_count_by_club(principal), "Unread count by club");
}

export async function recentLiveConversations(
  ctx: FeatureBackendContext,
  principal: Principal,
  limit: number,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.recent_conversations(principal, limit), "Recent conversations");
}

/** Caller's own recent conversations via the admitted account path. */
export async function readMyRecentLiveConversations(ctx: FeatureBackendContext, limit: number) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.read_account_recent_conversations(ctx.identity.getPrincipal(), limit), "Recent conversations");
}

// ---------------------------------------------------------------------------
// Club DM settings and per-user messaging settings.
// ---------------------------------------------------------------------------

export async function getLiveClubDmSettings(ctx: FeatureBackendContext, clubId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return actor.get_club_dm_settings(clubId);
}

export async function setLiveClubDmSettings(
  ctx: FeatureBackendContext,
  clubId: string,
  dmDisabled: boolean,
  attachmentsDisabled: boolean,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.set_club_dm_settings(clubId, dmDisabled, attachmentsDisabled),
    "Set club DM settings",
  );
}

export async function setLiveClubDmAllowedRoles(
  ctx: FeatureBackendContext,
  clubId: string,
  allowedRoles: string[],
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.set_club_dm_allowed_roles(clubId, allowedRoles),
    "Set club DM allowed roles",
  );
}

export async function setLiveClubMessagePrivacy(
  ctx: FeatureBackendContext,
  clubId: string,
  forceDisablePreviews: boolean,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.set_club_message_privacy(clubId, forceDisablePreviews),
    "Set club message privacy",
  );
}

export async function setLiveClubAiCatchUp(
  ctx: FeatureBackendContext,
  clubId: string,
  aiCatchUpEnabled: boolean,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.set_club_ai_catch_up(clubId, aiCatchUpEnabled),
    "Set club AI catch-up",
  );
}

/**
 * Principals holding a role in exactly this club (app-wide grants excluded:
 * an app admin is not a member of every club for opt-in purposes).
 * club_domain account ids are "principal:<text>".
 */
export function clubMemberPrincipalsFromGrants(
  grants: ReadonlyArray<{ account_id: string; club: [] | [string] }>,
  clubId: string,
): Principal[] {
  const seen = new Set<string>();
  const out: Principal[] = [];
  for (const grant of grants) {
    if (grant.club[0] !== clubId) continue;
    const text = grant.account_id.startsWith("principal:") ? grant.account_id.slice("principal:".length) : grant.account_id;
    if (seen.has(text)) continue;
    let principal: Principal;
    try { principal = Principal.fromText(text); } catch { continue; }
    if (principal.isAnonymous()) continue;
    seen.add(text);
    out.push(principal);
  }
  return out;
}

export const AI_CATCH_UP_MEMBER_BATCH = 200;

/**
 * The messaging service's own club list is never filled, so the roster comes
 * from club_domain (the membership source of truth) and messaging_domain
 * re-verifies every principal with club_domain before enabling anything.
 */
export async function enableLiveAiCatchUpForAllMembers(ctx: FeatureBackendContext, clubId: string) {
  const { actor: club } = await connectLiveClubDomain(ctx.target, ctx.identity);
  const grants = await unwrapCandid(club.read_account_list_role_grants(clubId), "List club members");
  const members = clubMemberPrincipalsFromGrants(grants, clubId);
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  let enabled = 0;
  for (let i = 0; i < members.length; i += AI_CATCH_UP_MEMBER_BATCH) {
    const raw = await unwrapCandid(
      actor.enable_ai_catch_up_for_members(clubId, members.slice(i, i + AI_CATCH_UP_MEMBER_BATCH)),
      "Enable AI catch-up for all members",
    );
    enabled += Number(raw);
  }
  return enabled;
}

export async function getLiveUserMessagingSettings(ctx: FeatureBackendContext) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return actor.get_user_messaging_settings();
}

export async function setLiveUserMessagingSettings(
  ctx: FeatureBackendContext,
  hideMessagePreview: boolean,
  aiCatchupEnabled: boolean,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(
    actor.set_user_messaging_settings(hideMessagePreview, aiCatchupEnabled),
    "Set user messaging settings",
  );
}

// ---------------------------------------------------------------------------
// Poll delete / group membership removal / leave.
// ---------------------------------------------------------------------------

export async function deleteLivePoll(ctx: FeatureBackendContext, pollId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  noteLiveConversationWrite("*", Date.now(), ctx);
  return unwrapCandid(actor.delete_poll(pollId), "Delete poll");
}

export async function removeLiveGroupMember(
  ctx: FeatureBackendContext,
  conversationId: string,
  member: Principal,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(
    actor.remove_group_member(conversationId, member),
    "Remove group member",
  );
  return toLiveGroupMetadata(raw);
}

export async function leaveLiveGroup(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(actor.leave_group(conversationId), "Leave group");
  return toLiveGroupMetadata(raw);
}

// ---------------------------------------------------------------------------
// Typing indicators & pinned messages.
// ---------------------------------------------------------------------------

export interface LiveTypingUser {
  user: Principal;
  name: string;
}

/** Record (or clear) the caller's typing state in a conversation. */
export async function setLiveTyping(
  ctx: FeatureBackendContext,
  conversationId: string,
  isTyping: boolean,
  name: string,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.set_typing(conversationId, isTyping, name), "Set typing");
}

/** Currently-typing users in a conversation (recent pings only, canister-side TTL). */
export async function listLiveTyping(
  ctx: FeatureBackendContext,
  conversationId: string,
): Promise<LiveTypingUser[]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(actor.list_typing(conversationId), "List typing");
  return raw.map((entry) => ({ user: entry.user, name: entry.name }));
}

export interface LivePinnedMessage {
  id: string;
  conversationId: string;
  messageId: string;
  pinnedBy: Principal;
  createdAtMs: number;
}

function toLivePinnedMessage(raw: {
  id: string;
  conversation_id: string;
  message_id: string;
  pinned_by: Principal;
  created_at_ms: bigint;
}): LivePinnedMessage {
  return {
    id: raw.id,
    conversationId: raw.conversation_id,
    messageId: raw.message_id,
    pinnedBy: raw.pinned_by,
    createdAtMs: Number(raw.created_at_ms),
  };
}

export async function pinLiveMessage(
  ctx: FeatureBackendContext,
  conversationId: string,
  messageId: string,
): Promise<LivePinnedMessage> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  noteLiveConversationWrite(conversationId, Date.now(), ctx);
  const raw = await unwrapCandid(actor.pin_message(conversationId, messageId), "Pin message");
  return toLivePinnedMessage(raw);
}

export async function unpinLiveMessage(
  ctx: FeatureBackendContext,
  conversationId: string,
  messageId: string,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  noteLiveConversationWrite(conversationId, Date.now(), ctx);
  return unwrapCandid(actor.unpin_message(conversationId, messageId), "Unpin message");
}

export async function listLivePinnedMessages(
  ctx: FeatureBackendContext,
  conversationId: string,
): Promise<LivePinnedMessage[]> {
  const bundledPins = takeBundled(ctx, conversationId, "pins");
  if (bundledPins) return bundledPins.map(toLivePinnedMessage);
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(
    actor.list_pinned_messages(conversationId),
    "List pinned messages",
  );
  return raw.map(toLivePinnedMessage);
}

export interface LiveGroupSummary {
  conversationId: string;
  kind: string;
  name: string;
  teamId: string | null;
  clubId: string | null;
  memberCount: number;
  isMember: boolean;
  description: string | null;
  avatar: string | null;
}

function toLiveGroupSummary(raw: {
  conversation_id: string;
  kind: string;
  name: string;
  team_id: [] | [string];
  club_id: [] | [string];
  member_count: number;
  is_member: boolean;
  description: [] | [string];
  avatar: [] | [string];
}): LiveGroupSummary {
  return {
    conversationId: raw.conversation_id,
    kind: raw.kind,
    name: raw.name,
    teamId: raw.team_id[0] ?? null,
    clubId: raw.club_id[0] ?? null,
    memberCount: Number(raw.member_count),
    isMember: raw.is_member,
    description: raw.description[0] ?? null,
    avatar: raw.avatar[0] ?? null,
  };
}

/** The personal group directory and its already-authorized latest rows. */
export async function readLiveGroupInbox(ctx: FeatureBackendContext, clubId: string, repairStaff = false) {
  if (!isAutomaticProdTarget(ctx.target) && !isAutomaticDevTarget(ctx.target)) return null;
  const active = capturePrivateProfileSession();
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  try {
    const [rows] = await unwrapCandid(actor.read_account_group_inbox(clubId, repairStaff ? [true] : []), "Read group inbox");
    active();
    if (!rows) return null;
    return rows.map(([group, [message]]) => {
      if (group.club_id[0] !== clubId || !group.is_member || group.team_id.length || group.kind !== "group" ||
          group.conversation_id === clubId || (message && message.conversation_id !== group.conversation_id)) {
        throw new Error("Invalid group inbox scope");
      }
      if (message) noteSeenLatest(message.conversation_id, message.sequence, ctx);
      return { row: toLiveGroupSummary(group), preview: message ? formatInboxPreview(ctx, message, active) : undefined };
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/has no (?:query |update |)method|IC0536|IC0504|is not a function/i.test(message)) return null;
    throw error;
  }
}

/** Groups (team/club/competition chats) scoped to a club — the canister counterpart of the `chat_groups` by-club read. */
export async function listLiveGroupsByClub(ctx: FeatureBackendContext, clubId: string) {
  const raw = await batched(
    ctx, "messaging:groups_by_club", clubId, msgConn(ctx),
    async (actor: MessagingActor, ids) => {
      const rows = await unwrapCandid(actor.list_groups_by_clubs(ids), "List groups by club");
      return groupBy(ids, rows, (r) => {
        const c = (r as { club_id?: unknown }).club_id;
        return Array.isArray(c) ? String(c[0] ?? "") : String(c ?? "");
      });
    },
    (actor: MessagingActor, id) => unwrapCandid(actor.list_groups_by_club(id), "List groups by club"),
  );
  return raw.map(toLiveGroupSummary);
}

/** Groups scoped to a team — the canister counterpart of the `chat_groups` by-team read. */
export async function listLiveGroupsByTeam(ctx: FeatureBackendContext, teamId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(actor.list_groups_by_team(teamId), "List groups by team");
  return raw.map(toLiveGroupSummary);
}

export interface LiveReadReceipt {
  conversationId: string;
  messageId: string;
  read: boolean;
  user: Principal;
}

/** The owning service resolves stored read frontiers to exact displayed messages. */
export async function listLiveBroadcastMessageReaders(ctx: FeatureBackendContext, messageIds: readonly string[]): Promise<LiveReadReceipt[]> {
  const ids = [...new Set(messageIds)];
  if (!ids.length) return [];
  if (ids.length > 100 || ids.some(id => !id || id.length > 128)) throw new Error('Exact bounded broadcast messages required');
  const identity = ctx.identity, principal = identity.getPrincipal().toText(), target = JSON.stringify(ctx.target);
  const { actor } = await connectLiveMessagingDomain(ctx.target, identity);
  const raw = await unwrapCandid(actor.list_broadcast_message_readers(ids), 'Read broadcast message readers');
  if (identity !== ctx.identity || identity.getPrincipal().toText() !== principal || target !== JSON.stringify(ctx.target)) throw new Error('Broadcast reader account changed');
  if (raw.length > 2500 || raw.some(r => r.conversation_id !== 'broadcast' || !ids.includes(r.message_id) || !r.read)) throw new Error('Broadcast reader message mismatch');
  return raw.map(r => ({ conversationId: r.conversation_id, messageId: r.message_id, read: r.read, user: r.user }));
}

/** Per-conversation read receipts — the canister counterpart of the Supabase `message_reads` table read. */
export async function listLiveReadReceipts(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(actor.list_read_receipts(conversationId), "List read receipts");
  return raw.map((r) => ({
    conversationId: r.conversation_id,
    messageId: r.message_id,
    read: r.read,
    user: r.user,
  } satisfies LiveReadReceipt));
}

// ---------------------------------------------------------------------------
// Deleted-chats admin tool (app admin: all clubs; club admin: own club).
// ---------------------------------------------------------------------------

export interface LiveDeletedGroup {
  conversationId: string;
  name: string;
  kind: string;
  clubId: string | null;
  teamId: string | null;
  memberCount: number;
  createdAtMs: number;
  deletedAtMs: number | null;
  deletedBy: string | null;
}

/** Soft-deleted groups visible to the caller (scoped canister-side by role). */
export async function listLiveDeletedGroups(ctx: FeatureBackendContext): Promise<LiveDeletedGroup[]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(actor.list_deleted_groups(), "List deleted groups");
  return raw.map((m) => ({
    conversationId: m.conversation_id,
    name: m.name,
    kind: m.kind,
    clubId: m.club_id[0] ?? null,
    teamId: m.team_id[0] ?? null,
    memberCount: m.members.length,
    createdAtMs: Number(m.created_at_ms),
    deletedAtMs: m.deleted_at_ms[0] != null ? Number(m.deleted_at_ms[0]) : null,
    deletedBy: m.deleted_by[0]?.toText() ?? null,
  }));
}

export async function restoreLiveGroup(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.restore_group(conversationId), "Restore group");
}

/** Permanently removes a soft-deleted group and all of its data. App admin only. */
export async function purgeLiveGroup(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.purge_group(conversationId), "Purge group");
}

// ---------------------------------------------------------------------------
// DM attachment restriction admin lists (app admin only).
// ---------------------------------------------------------------------------

export async function listLiveDmAttachmentsDisabled(ctx: FeatureBackendContext): Promise<string[]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(actor.list_dm_attachments_disabled(), "List DM attachment restrictions");
  return raw.map((p) => p.toText());
}

export interface LiveClubDmSettings {
  clubId: string;
  dmDisabled: boolean;
  attachmentsDisabled: boolean;
  allowedRoles: string[];
  forceDisablePreviews: boolean;
  aiCatchUpEnabled: boolean;
}

export async function listLiveAllClubDmSettings(ctx: FeatureBackendContext): Promise<LiveClubDmSettings[]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const raw = await unwrapCandid(actor.list_club_dm_settings(), "List club DM settings");
  return raw.map((s) => ({
    clubId: s.club_id,
    dmDisabled: s.dm_disabled,
    attachmentsDisabled: s.attachments_disabled,
    allowedRoles: s.allowed_roles,
    forceDisablePreviews: s.force_disable_previews,
    aiCatchUpEnabled: s.ai_catch_up_enabled,
  }));
}

// ---------------------------------------------------------------------------
// Open-group discovery (join policy + category per club group)
// ---------------------------------------------------------------------------

export async function setLiveGroupJoinPolicy(
  ctx: FeatureBackendContext,
  conversationId: string,
  joinPolicy: "invite_only" | "request_to_join" | "open_to_club",
  category: string | null,
) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.set_group_join_policy(conversationId, joinPolicy, candidOpt(category)), "Set join policy");
}

export async function getLiveGroupJoinPolicy(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const r = await actor.get_group_join_policy(conversationId);
  return { joinPolicy: r.join_policy, category: r.category[0] ?? null };
}

export async function listLiveOpenGroups(ctx: FeatureBackendContext, clubId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const rows = await unwrapCandid(actor.list_open_groups(clubId), "List open groups");
  return rows.map((r) => ({
    ...toLiveGroupSummary(r.summary),
    joinPolicy: r.join_policy,
    category: r.category[0] ?? null,
    requested: r.requested,
  }));
}

export async function joinLiveOpenGroup(ctx: FeatureBackendContext, conversationId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  return unwrapCandid(actor.join_open_group(conversationId), "Join group");
}

export interface LiveSearchedMessage {
  id: string;
  text: string;
  author_id: string;
  created_at: string;
  reply_to_id: string | null;
  profiles: null;
  reactions: [];
}

/**
 * Case-insensitive substring search over a conversation's canister-stored
 * messages, mapped to the same shape `searchChatHistory` returns for the
 * Supabase-backed chat pages (see chatHistorySearchFetcher.ts).
 */
export async function searchLiveMessages(
  ctx: FeatureBackendContext,
  conversationId: string,
  query: string,
  limit: number,
): Promise<LiveSearchedMessage[]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  let matches;
  if (threadEncryptionBuild()) {
    // Search terms stay on the device. Read bounded authorised pages on demand.
    matches = [];
    const needle = query.toLowerCase();
    let before: number | null = null;
    for (let i = 0; i < 10 && matches.length < limit; i++) {
      const page = await listLiveLatestMessagesPage(ctx, conversationId, before, 100);
      matches.push(...page.messages.filter(row => row.body.toLowerCase().includes(needle)));
      const next = page.next_sequence[0];
      if (next === undefined) break;
      before = Number(next);
    }
    matches = matches.slice(0, limit);
  } else {
    matches = await unwrapCandid(actor.search_messages(conversationId, query, limit as never), "Search messages");
  }
  return matches.map((m) => ({
    id: m.id,
    text: m.body,
    author_id: m.sender.toText(),
    created_at: new Date(Number(m.created_at_ms)).toISOString(),
    reply_to_id: m.reply_to_id[0] ?? null,
    profiles: null,
    reactions: [],
  }));
}

// ---------------------------------------------------------------------------
// Content reports (moderation) — backs components/reporting/ReportContentDialog.
// ---------------------------------------------------------------------------

export interface LiveContentReport {
  id: string;
  reporter: string;
  subject_kind: string;
  subject_id: string;
  conversation_id: string | null;
  reason: string;
  details: string | null;
  created_at_ms: number;
  status: string;
}

function mapLiveContentReport(r: {
  id: string;
  reporter: Principal;
  subject_kind: string;
  subject_id: string;
  conversation_id: [] | [string];
  reason: string;
  details: [] | [string];
  created_at_ms: bigint;
  status: string;
}): LiveContentReport {
  return {
    id: r.id,
    reporter: r.reporter.toText(),
    subject_kind: r.subject_kind,
    subject_id: r.subject_id,
    conversation_id: r.conversation_id[0] ?? null,
    reason: r.reason,
    details: r.details[0] ?? null,
    created_at_ms: Number(r.created_at_ms),
    status: r.status,
  };
}

/** Submit a moderation report (chat message/user/club/photo/...). */
export async function submitLiveContentReport(
  ctx: FeatureBackendContext,
  subjectKind: string,
  subjectId: string,
  conversationId: string | null,
  reason: string,
  details?: string | null,
): Promise<LiveContentReport> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const report = await unwrapCandid(
    actor.submit_content_report(
      subjectKind,
      subjectId,
      candidOpt(conversationId),
      reason,
      candidOpt(details),
    ),
    "Submit content report",
  );
  return mapLiveContentReport(report);
}

/** Admin/governor-only: list moderation reports, optionally filtered by status. */
export async function listLiveContentReports(
  ctx: FeatureBackendContext,
  status?: string | null,
): Promise<LiveContentReport[]> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const reports = await unwrapCandid(
    actor.list_content_reports(candidOpt(status)),
    "List content reports",
  );
  return reports.map(mapLiveContentReport);
}

/** Admin/governor-only: move a report to "open" | "reviewed" | "dismissed". */
export async function resolveLiveContentReport(
  ctx: FeatureBackendContext,
  id: string,
  status: string,
): Promise<LiveContentReport> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const report = await unwrapCandid(actor.resolve_content_report(id, status), "Resolve content report");
  return mapLiveContentReport(report);
}

// ---------------------------------------------------------------------------
// Admin: chat photo gallery reminder sweep ("run now" + future timer).
// ---------------------------------------------------------------------------

export interface LiveChatPhotoReminderRunResult {
  scanned: number;
  posted: number;
  skipped: number;
}

export async function runLiveChatPhotoGalleryReminders(
  ctx: FeatureBackendContext,
  nowMs: number,
  windowStartHours: number,
  windowEndHours: number,
  cooldownDays: number,
): Promise<LiveChatPhotoReminderRunResult> {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const row = await unwrapCandid(
    actor.run_chat_photo_gallery_reminders(
      BigInt(Math.trunc(nowMs)),
      windowStartHours,
      windowEndHours,
      cooldownDays,
    ),
    "Run chat photo gallery reminders",
  );
  return {
    scanned: Number(row.scanned),
    posted: Number(row.posted),
    skipped: Number(row.skipped),
  };
}

export async function getLiveMiniLeagueChat(ctx: FeatureBackendContext, clubId: string, leagueId: string) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const row = (await unwrapCandid(actor.get_mini_league_chat(clubId, leagueId), "League chat"))[0];
  return row ? { id: row.conversation_id } : null;
}
export async function ensureLiveMiniLeagueChat(ctx: FeatureBackendContext, clubId: string, leagueId: string, name: string, members: string[]) {
  const { actor } = await connectLiveMessagingDomain(ctx.target, ctx.identity);
  const audience = [...new Set([...members.map(m => m.replace(/^principal:/, '')), ctx.identity.getPrincipal().toText()])].map(m => Principal.fromText(m));
  const row = await unwrapCandid(actor.ensure_mini_league_chat(clubId, leagueId, name, audience), "Create league chat");
  return { id: row.conversation_id };
}
