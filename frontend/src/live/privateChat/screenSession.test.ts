import { describe, expect, it, vi } from "vitest";
import { EncryptedScreenSession, encryptedReactionRows } from "./screenSession";
import { DmAccessError, type EncryptedDmMessage, type EncryptedDmReaction, type VetKeysDmTransport } from "./vetkeysDmTransport";

const message = (sequence: bigint): EncryptedDmMessage => ({
  sequence, id: String(sequence), author: "alice", sentAtMs: Number(sequence), body: "Message", delivery: "confirmed",
});

function thread() {
  const wire = { prepare: vi.fn(), send: vi.fn(), find: vi.fn(), readPage: vi.fn(), invalidate: vi.fn(),
    setReaction: vi.fn(), readReactions: vi.fn() };
  const refused = vi.fn();
  const session = new EncryptedScreenSession({ principal: "alice", conversationId: "dm", mailbox: "test" }, wire as unknown as VetKeysDmTransport, refused);
  return { session, wire, refused };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const reaction = (revision: bigint, emoji: string | null, author = "alice"): EncryptedDmReaction =>
  ({ messageId: "1", author, revision, emoji });
const visible = (session: EncryptedScreenSession) => encryptedReactionRows(session.getSnapshot(), "1", "alice")
  .map(row => [row.user_id, row.reaction_type]);

describe("native DM screen session", () => {
  it("loads latest, older and incremental pages without replaying history", async () => {
    const { session, wire } = thread();
    wire.readPage.mockResolvedValueOnce({ messages: [message(10000n)], lastSequence: 10000n, next: 10000n })
      .mockResolvedValueOnce({ messages: [message(9999n)] })
      .mockResolvedValueOnce({ messages: [message(10001n)] });
    await session.refresh();
    await session.loadOlder();
    await session.refresh();
    expect(wire.readPage.mock.calls).toEqual([[{ latest: null }], [{ before: 10000n }], [{ after: 10000n }]]);
    expect(session.getSnapshot().messages.map(row => row.sequence)).toEqual([9999n, 10000n, 10001n]);
  });

  it("advances past unavailable device-protected history without blocking newer messages", async () => {
    const { session, wire } = thread();
    wire.readPage.mockResolvedValueOnce({ messages: [], lastSequence: 5n, hasDeviceProtectedHistory: true })
      .mockResolvedValueOnce({ messages: [message(6n)], lastSequence: 6n });
    await session.refresh();
    await session.refresh();
    expect(wire.readPage.mock.calls).toEqual([[{ latest: null }], [{ after: 5n }]]);
    expect(session.getSnapshot()).toMatchObject({ phase: "ready", hasDeviceProtectedHistory: true, messages: [message(6n)] });
  });

  it("retries an unknown delivery with the identical encrypted envelope", async () => {
    const { session, wire } = thread();
    const envelope = { message_id: "1", ciphertext: new Uint8Array([1]), version: 1n };
    wire.prepare.mockResolvedValue(envelope);
    wire.send.mockRejectedValueOnce(new Error("Lost reply")).mockResolvedValueOnce(message(1n));
    expect(await session.send("1", "Message")).toBe(true);
    expect(wire.prepare).toHaveBeenCalledOnce();
    expect(wire.send.mock.calls).toEqual([[envelope], [envelope]]);
    expect(session.getSnapshot().messages).toEqual([message(1n)]);
  });

  it("checks the same ID before repeating a manually retried send", async () => {
    const { session, wire } = thread();
    wire.find.mockResolvedValueOnce(message(1n));
    expect(await session.send("1", "Message", true)).toBe(true);
    expect(wire.find).toHaveBeenCalledWith("1");
    expect(wire.prepare).not.toHaveBeenCalled();
    expect(wire.send).not.toHaveBeenCalled();
  });

  it("requires a retried reply to match the original reply target", async () => {
    const { session, wire } = thread();
    wire.find.mockResolvedValue({ ...message(1n), replyTo: "original" });
    expect(await session.send("1", "Message", true, undefined, "different")).toBe(false);
    expect(await session.send("1", "Message", true, undefined, "original")).toBe(true);
    expect(wire.send).not.toHaveBeenCalled();
  });

  it("updates and removes a reaction without changing message history or restoring a stale reaction", async () => {
    const { session, wire } = thread();
    const reaction = { messageId: "1", author: "alice", revision: 1n, emoji: "👍" };
    const removed = { ...reaction, revision: 2n, emoji: null };
    wire.readPage.mockResolvedValue({ messages: [message(1n)], reactions: [] });
    wire.setReaction.mockResolvedValueOnce(reaction).mockResolvedValueOnce(removed);
    await session.refresh();
    expect(await session.toggleReaction("1", "👍")).toBe(true);
    expect(await session.toggleReaction("1", "👍")).toBe(true);
    expect(wire.setReaction.mock.calls).toEqual([["1", 1n, "👍"], ["1", 2n, null]]);
    wire.readReactions.mockResolvedValue([reaction]);
    expect(session.refreshReaction(1n)).toBe(true);
    await vi.waitFor(() => expect(wire.readReactions).toHaveBeenCalledWith("1"));
    expect(session.getSnapshot().reactions.get("1")).toEqual([removed]);
    expect(session.getSnapshot().messages).toEqual([message(1n)]);
    session.invalidate();
    expect(session.getSnapshot().reactions.size).toBe(0);
  });

  it("shows a tap immediately without advancing the server revision", async () => {
    const { session, wire } = thread();
    wire.readPage.mockResolvedValue({ messages: [message(1n)], reactions: [] });
    const saving = deferred<EncryptedDmReaction>();
    wire.setReaction.mockReturnValue(saving.promise);
    await session.refresh();

    const update = session.toggleReaction("1", "👍");
    expect(visible(session)).toEqual([["alice", "👍"]]);
    expect(session.getSnapshot().reactions.size).toBe(0);
    expect(wire.setReaction).toHaveBeenCalledExactlyOnceWith("1", 1n, "👍");
    saving.resolve(reaction(1n, "👍"));
    await expect(update).resolves.toBe(true);
    expect(visible(session)).toEqual([["alice", "👍"]]);
    expect(session.getSnapshot().pendingReactions.size).toBe(0);
  });

  it("shows removal and a replacement instantly while serializing writes for the same message", async () => {
    const { session, wire } = thread();
    wire.readPage.mockResolvedValue({ messages: [message(1n)], reactions: [reaction(5n, "👍")] });
    const removing = deferred<EncryptedDmReaction>();
    wire.setReaction.mockReturnValueOnce(removing.promise).mockResolvedValueOnce(reaction(7n, "❤️"));
    await session.refresh();

    const update = session.toggleReaction("1", "👍");
    expect(visible(session)).toEqual([]);
    await session.toggleReaction("1", "❤️");
    expect(visible(session)).toEqual([["alice", "❤️"]]);
    expect(wire.setReaction).toHaveBeenCalledExactlyOnceWith("1", 6n, null);
    removing.resolve(reaction(6n, null));
    await expect(update).resolves.toBe(true);
    expect(wire.setReaction.mock.calls).toEqual([["1", 6n, null], ["1", 7n, "❤️"]]);
    expect(visible(session)).toEqual([["alice", "❤️"]]);
  });

  it("rolls back a failed emoji promptly and keeps a peer's live reaction", async () => {
    const { session, wire } = thread();
    const original = reaction(4n, "👍");
    const peer = reaction(1n, "👏", "bob");
    wire.readPage.mockResolvedValue({ messages: [message(1n)], reactions: [original], lastSequence: 1n });
    const saving = deferred<EncryptedDmReaction>();
    const recovery = deferred<EncryptedDmReaction[]>();
    wire.setReaction.mockReturnValue(saving.promise);
    wire.readReactions.mockResolvedValueOnce([original, peer]).mockReturnValueOnce(recovery.promise);
    await session.refresh();

    const update = session.toggleReaction("1", "❤️");
    session.refreshReaction(1n);
    await vi.waitFor(() => expect(visible(session)).toEqual([["bob", "👏"], ["alice", "❤️"]]));
    saving.reject(new Error("Network error"));
    await vi.waitFor(() => expect(visible(session)).toContainEqual(["alice", "👍"]));
    expect(visible(session)).toContainEqual(["bob", "👏"]);
    recovery.resolve([original, peer]);
    await expect(update).resolves.toBe(false);
  });

  it("recognizes a saved reaction after a lost receipt and clears delayed updates at logout", async () => {
    const { session, wire } = thread();
    wire.readPage.mockResolvedValue({ messages: [message(1n)], reactions: [] });
    wire.setReaction.mockRejectedValueOnce(new Error("Lost reply"));
    wire.readReactions.mockResolvedValueOnce([reaction(1n, "👍")]);
    await session.refresh();
    await expect(session.toggleReaction("1", "👍")).resolves.toBe(true);
    expect(visible(session)).toEqual([["alice", "👍"]]);

    const saving = deferred<EncryptedDmReaction>();
    wire.setReaction.mockReturnValueOnce(saving.promise);
    const update = session.toggleReaction("1", "❤️");
    session.close();
    saving.resolve(reaction(2n, "❤️"));
    await expect(update).resolves.toBe(false);
    expect(visible(session)).toEqual([]);
    expect(session.getSnapshot().phase).toBe("closed");
  });

  it("clears decrypted rows and invalidates the key on access denial", async () => {
    const { session, wire, refused } = thread();
    wire.readPage.mockResolvedValueOnce({ messages: [message(1n)] }).mockRejectedValueOnce(new DmAccessError());
    await session.refresh();
    await session.refresh();
    expect(session.getSnapshot()).toMatchObject({ phase: "error", messages: [] });
    expect(wire.invalidate).toHaveBeenCalledOnce();
    expect(refused).toHaveBeenCalledOnce();
  });

  it("reports failed encryption without calling the send path", async () => {
    const { session, wire } = thread();
    wire.prepare.mockRejectedValue(new Error("Key unavailable"));
    expect(await session.send("1", "Message")).toBe(false);
    expect(wire.send).not.toHaveBeenCalled();
  });
});
