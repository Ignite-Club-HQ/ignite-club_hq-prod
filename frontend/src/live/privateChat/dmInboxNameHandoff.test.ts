import { afterEach, expect, it, vi } from "vitest";
import { retirePrivateProfileSession, PRIVATE_PROFILE_DISPLAY_LIFETIME_MS } from "../privateProfileSession";
import { beginDmInboxNameHandoff, clearDmInboxName, dmInboxHasMessages, readDmInboxName } from "./dmInboxNameHandoff";

afterEach(() => { retirePrivateProfileSession(); vi.useRealTimers(); });

it("uses the real name only for the matching mailbox, conversation and peer", () => {
  vi.useFakeTimers();
  const handOff = beginDmInboxNameHandoff();
  handOff("mailbox", "dm", "peer", "Alex Smith");
  expect(readDmInboxName("mailbox", "dm", "peer")?.display_name).toBe("Alex Smith");
  expect(readDmInboxName("other", "dm", "peer")).toBeUndefined();
  expect(readDmInboxName("mailbox", "other", "peer")).toBeUndefined();
  expect(readDmInboxName("mailbox", "dm", "other")).toBeUndefined();
  vi.advanceTimersByTime(PRIVATE_PROFILE_DISPLAY_LIFETIME_MS - 1);
  handOff("mailbox", "dm", "peer", undefined, true);
  vi.advanceTimersByTime(1);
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


it("shares recent activity separately from a verified name and clears both on sign-out", () => {
  const handOff = beginDmInboxNameHandoff();
  handOff("mailbox", "dm", "peer", undefined, true);
  expect(dmInboxHasMessages("mailbox", "dm")).toBe(true);
  expect(dmInboxHasMessages("other", "dm")).toBe(false);
  expect(readDmInboxName("mailbox", "dm", "peer")).toBeUndefined();
  handOff("mailbox", "dm", "peer", "Alex Smith");
  expect(readDmInboxName("mailbox", "dm", "peer")?.display_name).toBe("Alex Smith");
  expect(dmInboxHasMessages("mailbox", "dm")).toBe(true);
  retirePrivateProfileSession();
  handOff("mailbox", "dm", "peer", "Alex Smith", true);
  expect(dmInboxHasMessages("mailbox", "dm")).toBe(false);
  expect(readDmInboxName("mailbox", "dm", "peer")).toBeUndefined();
});
