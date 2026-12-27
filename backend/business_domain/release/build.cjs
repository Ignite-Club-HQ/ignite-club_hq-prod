// Run from backend/business_domain. No output is installed or published.
const fs = require("node:fs");
const mo = require("motoko");
const {gzipSync} = require("node:zlib");
const {createHash} = require("node:crypto");
const {execFileSync} = require("node:child_process");
const assert = require("node:assert/strict");
const {previous,candidate} = require("./pins.json");
const source = fs.readFileSync("production/main.mo","utf8");
const next = execFileSync("patch",["--batch","--fuzz=0","--silent","-o","-","production/main.mo","release/packages.patch"],{encoding:"utf8"});
mo.loadPackage(require("motoko/packages/latest/core.json"));
function build(text, pin) {
  mo.write("main.mo",text);
  const did = mo.candid("main.mo");
  const bytes = gzipSync(mo.wasm("main.mo","ic").wasm,{level:9});
  assert.equal(createHash("sha256").update(bytes).digest("hex"),pin);
  return {did,bytes};
}
if(require.main===module) {
  fs.mkdirSync(process.argv[2],{recursive:true});
  const live=process.argv[2]+"/"+previous+".wasm.gz";
  execFileSync(process.execPath,["compiler/build.cjs",live]);
  assert.equal(createHash("sha256").update(fs.readFileSync(live)).digest("hex"),previous);
  const rc = build(next,candidate);
  assert.equal(rc.did.replace(/^   (active_placements|package_pro):.*\n/gm,"")
    .replace("club_placements: (_club:", "club_placements: (club:"),fs.readFileSync("production/business.did","utf8"));
  fs.writeFileSync(process.argv[2]+"/"+candidate+".wasm.gz",rc.bytes);
  console.log("Both builds match pins. Existing Candid methods preserved.");
}
module.exports={source,next};
