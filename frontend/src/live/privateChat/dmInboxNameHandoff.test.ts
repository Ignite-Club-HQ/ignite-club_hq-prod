import { afterEach, expect, it, vi } from "vitest";
import { retirePrivateProfileSession, PRIVATE_PROFILE_DISPLAY_LIFETIME_MS } from "../privateProfileSession";
import { beginDmInboxNameHandoff, clearDmInboxName, readDmInboxName } from "./dmInboxNameHandoff";

afterEach(() => { retirePrivateProfileSession(); vi.useRealTimers(); });

it("uses the real name only for the matching mailbox, conversation and peer", () => {
  vi.useFakeTimers();
  const handOff = beginDmInboxNameHandoff();
  handOff("mailbox", "dm", "peer", "Alex Smith");
  expect(readDmInboxName("mailbox", "dm", "peer")?.display_name).toBe("Alex Smith");
  expect(readDmInboxName("other", "dm", "peer")).toBeUndefined();
  expect(readDmInboxName("mailbox", "other", "peer")).toBeUndefined();
  expect(readDmInboxName("mailbox", "dm", "other")).toBeUndefined();
  vi.advanceTimersByTime(PRIVATE_PROFILE_DISPLAY_LIFETIME_MS);
  expect(readDmInboxName("mailbox", "dm", "peer")).toBeUndefined();
});

it("discards the handoff on access loss and prevents stale inbox work after account retirement", () => {
  const handOff = beginDmInboxNameHandoff();
  handOff("mailbox", "dm", "peer", "Alex Smith");
  clearDmInboxName("mailbox", "dm");
  expect(readDmInboxName("mailbox", "dm", "peer")).toBeUndefined();
  retirePrivateProfileSession();
  handOff("mailbox", "dm", "peer", "Alex Smith");
  expect(readDmInboxName("mailbox", "dm", "peer")).toBeUndefined();
});
