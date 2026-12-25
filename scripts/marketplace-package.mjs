// Package only the isolated Edge runtime. Keep Node workers and credentials out.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const base = fileURLToPath(new URL('../', import.meta.url));
const dest = base + 'supabase/functions/ignite-marketplace/';
const files = ['index.ts','deno.json','edge.mjs','platform.mjs','connect-policy.mjs','worker-idl.mjs','package-checkout.mjs','mail-delivery.mjs','delivery.mjs'];
const write = process.argv[2] === '--write';
if (write) mkdirSync(dest,{recursive:true});
for (const name of files) {
  const source = readFileSync(base+'backend/business_domain/'+name);
  if (write) writeFileSync(dest+name, source);
  assert.deepEqual(readFileSync(dest+name), source, 'Stale Edge package '+name);
}
assert.deepEqual(readdirSync(dest).sort(),files.sort());
