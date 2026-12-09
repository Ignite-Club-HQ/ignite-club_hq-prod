import { expect, it, vi } from "vitest";
import { DmKeyCache } from "./vetkeysDmCache";

it("joins the original DM unlock while the cache fills around it", async () => {
  const cache = new DmKeyCache<string>();
  let finish: (key: string) => void = () => undefined;
  const held = new Promise<string>(resolve => { finish = resolve; });
  const load = vi.fn(() => held);
  const first = cache.get("original", load);
  await Promise.resolve();
  const competing = Array.from({ length: 64 }, (_, index) =>
    cache.get(`other-${index}`, async () => "other key"));
  const settled = Promise.allSettled(competing);
  const repeated = cache.get("original", load);
  const all = Promise.allSettled([first, repeated]);
  const others = await settled;
  finish("verified key");

  expect(others.every(result => result.status === "fulfilled")).toBe(true);
  expect((await all).every(result => result.status === "fulfilled")).toBe(true);
  expect(repeated).toBe(first);
  expect(load).toHaveBeenCalledOnce();
  expect(cache.peek("other-0")).toBeUndefined();
  expect(cache.peek("original")).toBe(first);
});

it("discards an invalidated unlock even if a replacement for the same DM has started", async () => {
  const cache = new DmKeyCache<string>();
  let finish: (key: string) => void = () => undefined;
  const held = new Promise<string>(resolve => { finish = resolve; });
  const first = cache.get("dm", () => held);
  await Promise.resolve();
  cache.invalidate("dm");
  const replacement = cache.get("dm", async () => "new verified key");
  const outcome = expect(first).rejects.toThrow("DM key session ended");
  finish("retired key");

  await outcome;
  await expect(replacement).resolves.toBe("new verified key");
  expect(cache.peek("dm")).toBe(replacement);
});
