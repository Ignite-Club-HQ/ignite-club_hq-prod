import { describe, expect, it, vi } from "vitest";
import { EncryptedScreenSession } from "./screenSession";
import { DmAccessError, type EncryptedDmMessage, type VetKeysDmTransport } from "./vetkeysDmTransport";

const message = (sequence: bigint): EncryptedDmMessage => ({
  sequence, id: String(sequence), author: "alice", sentAtMs: Number(sequence), body: "Message", delivery: "confirmed",
});

function thread() {
  const wire = { prepare: vi.fn(), send: vi.fn(), find: vi.fn(), readPage: vi.fn(), invalidate: vi.fn() };
  const refused = vi.fn();
  const session = new EncryptedScreenSession({ principal: "alice", conversationId: "dm", mailbox: "test" }, wire as unknown as VetKeysDmTransport, refused);
  return { session, wire, refused };
}

describe("native DM screen session", () => {
  it("loads latest, older and incremental pages without replaying history", async () => {
    const { session, wire } = thread();
    wire.readPage.mockResolvedValueOnce({ messages: [message(10000n)], next: 10000n })
      .mockResolvedValueOnce({ messages: [message(9999n)] })
      .mockResolvedValueOnce({ messages: [message(10001n)] });
    await session.refresh();
    await session.loadOlder();
    await session.refresh();
    expect(wire.readPage.mock.calls).toEqual([[{ latest: null }], [{ before: 10000n }], [{ after: 10000n }]]);
    expect(session.getSnapshot().messages.map(row => row.sequence)).toEqual([9999n, 10000n, 10001n]);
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
