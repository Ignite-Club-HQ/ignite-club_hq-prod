import assert from "node:assert/strict";
import {processSetups, sweepMarketplace} from "../../supabase/functions/ignite-marketplace/onboarding.mjs";
const account = "acct_fixture";
const expires = Math.floor(Date.now()/1000)+900;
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
      return {url:mode==="host"?"https://example.org/setup/s/fake":url,expires_at:mode==="expired"?0:expires};
    }},
  };
  const failed=await processSetups(actor,stripe,mode==="missing"?new Map():map,new Map(Object.entries(JSON.parse(grants))));
  const invalid=["host","expired"].includes(mode);
  assert.equal(failed,invalid?1:0);
  assert.deepEqual(replies,invalid?[]:[[3n,mode==="valid"?url:"",mode==="valid"?BigInt(expires):0n]]);
  assert.equal(links.length,invalid||mode==="valid"?1:0);
  if(links.length){
    assert.equal(links[0][0].account,account);
    assert.equal(links[0][0].type,"account_onboarding");
    assert.equal(links[0][0].return_url,"https://igniteclubhq.com/business?portal=club&setup=returned");
    assert.equal(links[0][1].idempotencyKey,"ignite-onboard-acct_fixture-3");
  }
}

// Check the actual status returned to the authenticated sweep route.
for (const mode of ["pending", "link-issued", "provider-down", "worker-error", "malformed", "disabled"]) {
  let reconciled = false;
  const actor = {
    attest_destinations: async rows => assert.deepEqual(rows, []),
    payout_requests: async () => mode === "pending" ? [[2n,"old",{toText:()=>"admin"}]] : [],
    payout_reply: async (...args) => assert.deepEqual(args,[2n,url,BigInt(expires)]),
  };
  const stripe = {
    accounts: {retrieve: async () => {
      if (mode === "provider-down") throw Error("offline");
      return {id:account,metadata:{platform:"ignite",club_id:"old"},details_submitted:false};
    }},
    accountLinks: {create: async () => ({url,expires_at:expires})},
  };
  const worker = {sweep: async () => {
    reconciled = true;
    return mode === "worker-error" ? ["failed"] : [];
  }};
  const status = await sweepMarketplace(actor,stripe,map,worker,
    mode === "malformed" ? "{" : mode === "disabled" ? undefined : grants);
  assert.equal(reconciled,true);
  assert.equal(status,["pending","link-issued"].includes(mode) ? 204 : 503);
}
