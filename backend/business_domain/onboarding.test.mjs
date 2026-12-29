import assert from "node:assert/strict";
import {processSetups} from "../../supabase/functions/ignite-marketplace/onboarding.mjs";
const account = "acct_fixture";
const grants = JSON.stringify({old:{account,admin:"admin"}});
const map = new Map([["old",account]]);
const url = "https://connect.stripe.com/setup/s/fixture";
for (const mode of ["valid","foreign","missing","wrong-admin","complete","host","expired"]) {
  const replies = [], links = [];
  const actor = {
    payout_requests:async()=>[[3n,"old",{toText:()=>mode==="wrong-admin"?"other":"admin"}]],
    payout_reply:async(...args)=>replies.push(args),
  };
  const stripe = {
    accounts:{retrieve:async()=>({id:account,details_submitted:mode==="complete",metadata:{platform:"ignite",club_id:mode==="foreign"?"other":"old"}})},
    accountLinks:{create:async(...args)=>{
      links.push(args);
      return {url:mode==="host"?"https://example.org/setup/s/fake":url,expires_at:mode==="expired"?0:Date.now()/1000+900};
    }},
  };
  const failed=await processSetups(actor,stripe,mode==="missing"?new Map():map,grants);
  const invalid=["host","expired"].includes(mode);
  assert.equal(failed,invalid?1:0);
  assert.deepEqual(replies,invalid?[]:[[3n,mode==="valid"?url:""]]);
  assert.equal(links.length,invalid||mode==="valid"?1:0);
  if(links.length){
    assert.equal(links[0][0].account,account);
    assert.equal(links[0][0].type,"account_onboarding");
    assert.equal(links[0][0].return_url,"https://igniteclubhq.com/business?portal=club&setup=returned");
    assert.equal(links[0][1].idempotencyKey,"ignite-onboard-acct_fixture-3");
  }
}
