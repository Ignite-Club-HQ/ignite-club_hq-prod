// Reproduce the baseline and package intermediate before building the guarded release.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {gzipSync} = require("node:zlib");
const mo = require("motoko");
const {source, next: packages} = require("./build.cjs");
const {previous} = require("./pins.json");
const dev = fs.readFileSync("main.mo", "utf8");
const start = dev.indexOf("  // Keep Stripe's single-use links");
const end = dev.indexOf("  func payment(id : Nat)", start);
assert(start > 0 && end > start);
const marker = "  func payment(id : Nat)";
assert.equal(packages.split(marker).length, 2);
// The live actor must remain downgrade-compatible. Its epoch advances on
// every pinned upgrade and reopen. Pair epoch and counter so a previous
// worker response or Stripe idempotency key cannot match a new request.
const block = dev.slice(start,end);
assert(block.includes("var setupSerial : Nat = 0;") && block.includes("serial=setupSerial;"));
const compatible = block
  .replace("var setupSerial : Nat = 0;", "transient var setupSerial : Nat = 0;")
  .replace("setupSerial += 1;", `setupSerial += 1;
    let sum = start + setupSerial;
    let serial = (sum * (sum + 1)) / 2 + setupSerial;`)
  .replace("serial=setupSerial;", "serial=serial;");
const next = packages.replace(marker, () => compatible + marker);
module.exports = {source, next};
if (require.main === module) {
  const dir = process.argv[2];
  fs.mkdirSync(dir, {recursive:true});
  function compile(text) {
    mo.write("main.mo",text);
    const did = mo.candid("main.mo");
    const bytes = gzipSync(mo.wasm("main.mo","ic").wasm,{level:9});
    const hash = createHash("sha256").update(bytes).digest("hex");
    fs.writeFileSync(dir+"/"+hash+".wasm.gz",bytes);
    return {did,hash};
  }
  // The pinned compiler builds the live module in a separate process.
  const live = dir+"/"+previous+".wasm.gz";
  require("node:child_process").execFileSync(process.execPath,["compiler/build.cjs",live]);
  assert.equal(createHash("sha256").update(fs.readFileSync(live)).digest("hex"),previous);
  const base = compile(packages);
  assert.equal(base.hash,require("./pins.json").candidate);
  const rc = compile(next);
  let existing = rc.did;
  for(const method of ["club_payout","payout_requests","payout_reply"]) {
    const pattern = new RegExp("^   "+method+": [\\s\\S]*?;\\n(?=   [a-z_]+: |\\})","m");
    const signature = fs.readFileSync("business.did","utf8").match(pattern)?.[0];
    assert(signature && existing.includes(signature),method);
    existing = existing.replace(signature,"");
  }
  assert.equal(existing,base.did);
  assert.deepEqual({previous,candidate:rc.hash},require("./payout-rehearsal.json"));
  console.log("Local payout candidate",rc.hash);
  fs.writeFileSync(dir+"/payout-candidate.json",JSON.stringify({previous,candidate:rc.hash}));
}
