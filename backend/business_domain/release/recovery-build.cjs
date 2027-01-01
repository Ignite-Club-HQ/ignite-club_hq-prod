// Forward-only recovery. Keep the request schema and pending records intact.
// Existing buyers retain checkout status, and either party can close a request.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {createHash} = require("node:crypto");
const {gzipSync} = require("node:zlib");
const mo = require("motoko");
const {next} = require("./request-build.cjs");
function replaceOnce(text, pattern, replacement) {
  assert.equal(text.split(pattern).length,2);
  return text.replace(pattern, replacement);
}
const stop = 'throw Error.reject("Private requests paused")';
const start = "  public shared ({caller}) func request_payment(";
const end = "  public shared ({caller}) func payment_requests(";
const body = next.slice(next.indexOf(start),next.indexOf(end));
assert(body.startsWith(start) && body.includes("requests :="));
const paused = replaceOnce(next,body,body.slice(0,body.indexOf("{\n")+2)+"    "+stop+"\n  };\n");
const recovery = replaceOnce(paused, 'let privateOffer = l.state == "Requested"',
  'if (l.state == "Requested") '+stop+';\n    let privateOffer = l.state == "Requested"');
module.exports = {recovery};
if (require.main === module) {
  const dir=process.argv[2];
  const {candidate}=require("./request-pins.json");
  const hash=b=>createHash("sha256").update(b).digest("hex");
  assert.equal(hash(fs.readFileSync(dir+"/"+candidate+".wasm.gz")),candidate);
  mo.write("main.mo",recovery);
  assert.equal(mo.candid("main.mo"),fs.readFileSync(dir+"/"+candidate+".did","utf8"));
  const bytes=gzipSync(mo.wasm("main.mo","ic").wasm,{level:9});
  const digest=hash(bytes);
  assert.equal(digest,require("./recovery-pin.json").recovery);
  console.log(digest);
  fs.writeFileSync(dir+"/"+digest+".wasm.gz",bytes);
}
