import test from "node:test";
import assert from "node:assert/strict";
import { destinations } from "../../supabase/functions/ignite-marketplace/connect-policy.mjs";
import { refreshDestinations } from "../../supabase/functions/ignite-marketplace/platform.mjs";

test("explicit empty mapping clears previous payouts without contacting a seller", async () => {
  let attested;
  const actor = { attest_destinations: async pairs => { attested = pairs; } };
  assert.equal(await refreshDestinations(actor, {}, destinations("{}")), 0);
  assert.deepEqual(attested, []);
  for (const input of [undefined, "", "null", "[]", '{"a":"acct_A","b":"acct_A"}',
    JSON.stringify(Object.fromEntries(Array.from({length:251}, (_,i)=>[String(i),"acct_"+i])))])
    assert.throws(() => destinations(input));
});
test("only a matching payment-ready club is attested", async () => {
  const accounts = destinations('{"alpha":"acct_A","beta":"acct_B","gamma":"acct_C"}');
  const stripe = {accounts:{retrieve:async id=>({
    id, metadata:{platform:"ignite",club_id:id==="acct_B"?"beta":"alpha"},
    capabilities:{card_payments:"active",transfers:"active"},details_submitted:true,
    charges_enabled:true,payouts_enabled:id!=="acct_B",
  })}};
  const actor = {attest_destinations:async pairs=>assert.deepEqual(pairs,[["alpha","acct_A"]])};
  assert.equal(await refreshDestinations(actor,stripe,accounts),2);
});

test("approved unfinished onboarding is pending, not a failed payment destination", async () => {
  const approvals = new Map([["alpha",{account:"acct_A",admin:"verified"}]]);
  const accounts = destinations('{"alpha":"acct_A","beta":"acct_B"}');
  const seller = {id:"acct_A",metadata:{platform:"ignite",club_id:"alpha"},details_submitted:false};
  const ready = {id:"acct_B",metadata:{platform:"ignite",club_id:"beta"},details_submitted:true,
    charges_enabled:true,payouts_enabled:true,capabilities:{card_payments:"active",transfers:"active"}};
  const actor = {attest_destinations: async pairs => assert.deepEqual(pairs,[["beta","acct_B"]])};
  const sweep = (candidate, grants=approvals) => refreshDestinations(actor,
    {accounts:{retrieve:async id=>id==="acct_B"?ready:candidate}},accounts,grants);
  assert.equal(await sweep(seller),0);
  assert.equal(await sweep(seller,new Map()),1);
  assert.equal(await sweep({...seller,deleted:true}),1);
  assert.equal(await sweep({...seller,requirements:{disabled_reason:"rejected.fraud"}}),1);
  assert.equal(await sweep({...seller,metadata:ready.metadata}),1);
  assert.equal(await sweep({...seller,details_submitted:true}),1);
  assert.equal(await sweep(null),1);
});
