import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("retired routes respond without credentials, request access or I/O", async () => {
  const source = readFileSync(new URL("./runtime/retirement/index.ts", import.meta.url), "utf8");
  let handler;
  vm.runInNewContext(source, {Response, Deno: {serve: fn => {handler = fn;}}});
  const response = await handler(new Proxy({}, {get() {throw Error("unexpected request read");}}));
  assert.equal(response.status, 410);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.body, null);
});
