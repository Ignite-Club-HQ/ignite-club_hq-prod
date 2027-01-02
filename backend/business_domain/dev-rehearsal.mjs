// Only simulated Stripe services. All writes go to the pinned Dev actor.
import {Actor,HttpAgent} from '@icp-sdk/core/agent';
import {Ed25519KeyIdentity} from '@icp-sdk/core/identity';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {workerIdl} from './worker-idl.mjs';
import {fixture} from './stripe-fixture.mjs';

const [stage, path] = process.argv.slice(2);
const identity = Ed25519KeyIdentity.fromJSON(readFileSync(path,'utf8'));
const agent = await HttpAgent.create({host:'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',identity});
const actor = Actor.createActor(workerIdl,{agent,canisterId:'cxazs-kaaaa-aaac5-aaerq-cai'});
assert.deepEqual(await actor.marketplace_status(),{production:false,open:false});
const club='c843a3de-4f72-49b6-9b15-8c7f43e1d902';
const {listing} = await actor.sandbox_order(1n);
assert.equal(listing.club,club);
assert.equal(listing.offer.title,'Gold');
assert.equal(listing.offer.gross,10005n);
assert.equal(listing.fee,1001n);
assert.equal(listing.revision,2n);
const {worker,session,event,charge,fee,requests}=fixture(actor,Date.now,{club,revision:2,legacy:true});
const status=()=>actor.sandbox_status(1n);
const before=await status();
if(stage==='pay'){
  if(before.state==='Reserved'||before.state==='Creating') await worker.create(1n);
  assert.equal((await status()).state,'Open');
  session.payment_status='paid';
  session.status='complete';
  await event();
  const paid=await status();
  assert.equal(paid.state,'Paid');
  await event();
  assert.deepEqual(await status(),paid);
} else {
  assert.equal(before.session,session.id);
  session.payment_status='paid';
  session.status='complete';
  if(stage==='refund'){
    assert.equal(before.state,'Paid');
    // Synthetic provider-initiated refund notification, no outbound refund request.
    charge.amount_refunded=charge.amount;
    fee.amount_refunded=fee.amount;
    await event({type:'charge.refunded',data:{object:{...charge,metadata:session.payment_intent.metadata}}});
    await event();
    assert.equal(requests.length,0);
    assert.equal((await status()).state,'Refunded');
  } else {
    assert.ok(['dispute','restore'].includes(stage));
    charge.disputed=stage==='dispute';
    await worker.reconcile(1n);
    assert.equal((await status()).state,charge.disputed?'Disputed':'Paid');
  }
}
console.log(stage,(await status()).state);
