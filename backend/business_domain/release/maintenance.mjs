// Deliberately no credentials, workflow triggers or network transport here.
// A production adapter must bind each operation to the reviewed governor.
import pins from "./request-pins.json" with {type:"json"};
import assert from "node:assert/strict";
export const target="cqb7g-hyaaa-aaac5-aaera-cai";
import recovery from "./recovery-pin.json" with {type:"json"};
export function releasePair(route) {
  if(route==="requests") return {...pins};
  if(route==="recovery") return {previous:pins.candidate,candidate:recovery.recovery};
  throw Error("Unknown release");
}
export async function transition(action, io) {
  const {previous,candidate}=releasePair(io.route ?? "requests");
  const {actor,verify,upgrade,ready}=io;
  async function check(hash,open) {
    await verify(target,hash);
    assert.deepEqual(await actor.marketplace_status(),{production:true,open});
    assert.equal(await actor.registration_only(),false);
    assert.equal(await actor.is_live(),open);
    const d=await actor.deployment_status();
    assert.equal(d.identityService.toText(),"fyeax-jqaaa-aaac5-aaeaq-cai");
    assert.deepEqual(d.clubs.map(p=>p.toText()),["fndr2-iyaaa-aaac5-aaeda-cai","ggvhz-oaaaa-aaac5-aaejq-cai"]);
    assert.equal(d.mailConfigured,true);
  }
  switch(action) {
    case "CHECK PACKAGE SIGNING":
      return check(previous,true);
    case "PAUSE FOR PACKAGE UPGRADE":
      await check(previous,true);
      assert.equal(await ready("drained"),true);
      await actor.configure(false,[]);
      return check(previous,false);
    case "INSTALL WHILE CLOSED":
      await check(previous,false);
      assert.equal(await ready("checkpoint"),true);
      await upgrade(target,previous,candidate);
      return check(candidate,false);
    case "REOPEN VERIFIED RELEASE": {
      const hash=candidate;
      await check(hash,false);
      assert.equal(await ready("restore",hash),true);
      await check(hash,false);
      try {
        await actor.configure(true,[]);
        await check(hash,true);
        assert.equal(await ready("catalogue",hash),true);
      } catch(error) {
        await actor.configure(false,[]);
        await check(hash,false);
        throw error;
      }
      return;
    }
    default: throw Error("Unknown maintenance action");
  }
}
