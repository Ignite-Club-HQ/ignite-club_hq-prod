import assert from "node:assert/strict";
import test from "node:test";
import {fixture} from "./stripe-fixture.mjs";
import {readFileSync} from "node:fs";

function setup(base=70000,legacy=false,feeOverride) {
  const fee=BigInt(feeOverride ?? Math.floor((base+5)/10));
  const listing={id:1n,revision:4n,club:"old",fee,
    offer:{title:"Gold",gross:BigInt(base)+(legacy?0n:fee)}};
  const state={id:1n,revision:4n,account:"",state:"Reserved",version:0n};
  const actor={
    marketplace_status:async()=>({production:false}),
    sandbox_order:async()=>({destination:feeOverride === undefined ? [] : [true],listing,created:0n,reference:[]}),
    sandbox_status:async()=>({...state}),
    begin_checkout:async(id,rev,account)=>Object.assign(state,{account,state:"Creating"}),
    bind_checkout:async(id,rev,session)=>Object.assign(state,{session,state:"Open"}),
    sandbox_receipt:async(id,session,gross,commission)=>{
      assert.equal(gross,listing.offer.gross);
      assert.equal(commission,fee);
      state.state="Paid";
    },
    reconcile_adjustment:async(id,version,session,refund,returned)=>{
      if (refund===listing.offer.gross && returned===fee) state.state="Refunded";
    }
  };
  return {...fixture(actor,()=>0,{base,legacy,feeOverride}),listing,state};
}

test("AUD 700 club + 70 Ignite, platform bears processing and reverses the transfer on refund",async()=>{
  const {worker,requests,session,charge,fee,event,state}=setup();
  await worker.create(1n);
  const {body,options}=requests[0];
  assert.equal(options.stripeAccount,undefined);
  assert.deepEqual(body.line_items.map(l=>l.price_data.unit_amount),[70000,7000]);
  assert.equal(body.payment_intent_data.transfer_data.destination,"acct_dev");
  assert.equal(body.payment_intent_data.application_fee_amount,7000);
  assert.equal(session.amount_total,77000);
  session.payment_status="paid"; session.status="complete";
  await assert.rejects(event({account:"acct_dev"}));
  charge.transfer_data.destination="acct_other";
  await assert.rejects(event(),/Unconfirmed/);
  assert.equal(state.state,"Open");
  charge.transfer_data.destination="acct_dev";
  session.payment_intent.transfer_data.amount=77000;
  fee.charge="ch_connected";
  fee.originating_transaction="ch_wrong";
  await assert.rejects(event(),/Fee mismatch/);
  fee.originating_transaction=charge.id;
  await event();
  assert.equal(state.state,"Paid");
  state.state="Refund approved";
  await worker.refundApproved(1n);
  assert.deepEqual(requests[1].body,{charge:"ch_test",reverse_transfer:true,refund_application_fee:true});
  assert.equal(state.state,"Refunded");
});

test("old direct charges keep the existing account, total and refund route",async()=>{
  const {worker,requests,session,event,state}=setup(70000,true);
  await worker.create(1n);
  assert.equal(requests[0].options.stripeAccount,"acct_dev");
  assert.equal(requests[0].body.line_items.length,1);
  assert.equal(requests[0].body.line_items[0].price_data.unit_amount,70000);
  session.status="complete"; session.payment_status="paid";
  await event();
  assert.equal(state.state,"Paid");
  state.state="Refund approved";
  await worker.refundApproved(1n);
  assert.equal(requests[1].options.stripeAccount,"acct_dev");
  assert.equal(requests[1].body.reverse_transfer,undefined);
});
test("bounds, half cents, invalid quotes, missing transfers and deployed worker parity",async()=>{
  for(const base of [100,104,105,90909090]){
    const {worker,requests}=setup(base);
    await worker.create(1n);
    assert.equal(requests[0].body.line_items[0].price_data.unit_amount,base);
  }
  await assert.rejects(setup(90909091).worker.create(1n));
  const {listing,worker,seller,requests}=setup();
  listing.fee++;
  await assert.rejects(worker.create(1n));
  listing.fee--;
  seller.capabilities.transfers="pending";
  await assert.rejects(worker.create(1n));
  assert.equal(requests.length,0);
  assert.equal(readFileSync(new URL("./package-checkout.mjs",import.meta.url),"utf8"),
    readFileSync(new URL("../../supabase/functions/ignite-marketplace/package-checkout.mjs",import.meta.url),"utf8"));
});

test("policy marker overrides old fee formulas, including zero fees and refunds",async()=>{
  for (const fee of [0,3500,7778,10500]) {
    const {worker,requests,session,event,state}=setup(70000,false,fee);
    await worker.create(1n);
    const body=requests[0].body;
    assert.equal(body.line_items.length,fee?2:1);
    assert.equal(body.payment_intent_data.application_fee_amount,fee||undefined);
    assert.equal(body.payment_intent_data.transfer_data.destination,"acct_dev");
    session.status="complete";
    session.payment_status="paid";
    await event();
    assert.equal(state.state,"Paid");
    state.state="Refund approved";
    await worker.refundApproved(1n);
    assert.equal(requests[1].body.refund_application_fee,fee?true:undefined);
    assert.equal(state.state,"Refunded");
  }
});
