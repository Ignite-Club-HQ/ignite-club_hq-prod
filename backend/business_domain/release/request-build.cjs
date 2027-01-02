// Offline candidate only. The deployed payout actor remains the upgrade source.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {createHash} = require("node:crypto");
const {gzipSync} = require("node:zlib");
const mo = require("motoko");
const {next: source} = require("./payout-build.cjs");
const dev = fs.readFileSync("main.mo","utf8");
const reserve = "  public shared ({caller}) func reserve_package(";
const orders = "  public shared ({caller}) func package_orders(";
function section(text,start,end) {
  const a=text.indexOf(start), b=text.indexOf(end);
  assert(a>=0 && a<b && a===text.lastIndexOf(start) && b===text.lastIndexOf(end));
  return text.slice(a,b);
}
// Keep the scheduler inert until a production relay and consent policy are approved.
const block = section(dev,"  // A connected business",orders)
  .replace("(x.verified or (testing(caller) and simulated(x)))","x.verified")
  .replace(/transient let remindersOn = [^;]+;/,"transient let remindersOn = false;")
  .replaceAll("relayReady()", "(pinned and production and enabled)");
assert(!/testing\(|simulated\(|devRelay|IGNITE_DEV|testSubject/.test(block));
assert(block.includes("x.verified and x.owner == user"));
assert(block.includes("transient let remindersOn = false;"));
const pricing = ["  func quote(", "  public query func published_packages("];
const next = source.replace(section(source,reserve,orders),()=>block)
  .replace(section(source,...pricing),()=>section(dev,"  type FeePolicy =",pricing[1]))
  .replace("if (epoch != start or not worker(caller) or s.revision","if (not policy.payments or epoch != start or not worker(caller) or s.revision")
  .replace(section(source,"  public shared ({caller}) func sandbox_order(","  public shared ({caller}) func sandbox_receipt("),
    ()=>section(dev,"  public shared ({caller}) func sandbox_order(","  public shared ({caller}) func sandbox_receipt("));
assert(next.includes("not policy.payments or epoch != start"));
module.exports = {source,next};
if(require.main===module) {
  const dir=process.argv[2];
  fs.mkdirSync(dir,{recursive:true});
  function compile(text) {
    mo.write("main.mo",text);
    const did=mo.candid("main.mo");
    const bytes=gzipSync(mo.wasm("main.mo","ic").wasm,{level:9});
    const hash=createHash("sha256").update(bytes).digest("hex");
    fs.writeFileSync(dir+"/"+hash+".wasm.gz",bytes);
    fs.writeFileSync(dir+"/"+hash+".did",did);
    return hash;
  }
  assert.equal(compile(require("./build.cjs").next), require("./pins.json").candidate);
  const previous=compile(source);
  assert.equal(previous,require("./payout-rehearsal.json").candidate);
  const candidate=compile(next);
  assert.deepEqual({previous,candidate},require("./request-pins.json"));
  console.log({previous,candidate});
}
