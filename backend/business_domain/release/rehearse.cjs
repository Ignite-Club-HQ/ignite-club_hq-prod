// Local replica only. Run from backend/business_domain.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {createHash} = require("node:crypto");
const {gunzipSync} = require("node:zlib");
const {PocketIc, PocketIcServer, createIdentity} = require("@dfinity/pic");
const {IDL:I} = require("@icp-sdk/core/candid");
const mo = require("motoko");
const {mock,idlFactory} = require("../test.cjs");
const requests = process.argv[3] === "--requests";
const payout = requests || process.argv[3] === "--payout";
const {source,next} = requests ? require("./request-build.cjs") : payout ? require("./payout-build.cjs") : require("./build.cjs");
const pins = require("./pins.json");
const {previous,candidate} = requests ? require("./request-pins.json") : payout
  ? require("./payout-rehearsal.json")
  : pins;
assert.equal(previous,requests ? require("./payout-rehearsal.json").candidate : pins.previous);
assert.match(candidate,/^[a-f0-9]{64}$/);
function exact(hash) {
  const bytes=readFileSync(process.argv[2]+"/"+hash+".wasm.gz");
  assert.equal(createHash("sha256").update(bytes).digest("hex"),hash);
  return gunzipSync(bytes);
}
const [gov,owner,seller,worker,mail]=["gov","business","club","service","mailer"].map(createIdentity);
const sender=gov.getPrincipal();
const profile={name:"Fixture",contact:"owner@example.invalid",industry:"Sport",region:"WA",website:""};
const offer={title:"Gold",gross:10005n,days:30n,sport:"Football",region:"WA",benefits:"Adult newsletter"};
async function run(pic, mapped) {
  const {actor:auth,canisterId:directory}=await pic.setupCanister({wasm:mock,idlFactory:()=>I.Service({
    setAdmin:I.Func([I.Principal],[],[]),setPro:I.Func([I.Bool],[],[]),delivered:I.Func([],[I.Text,I.Text,I.Text],["query"])
  })});
  await auth.setAdmin(seller.getPrincipal());
  const canisterId=await pic.createCanister({sender});
  const arg=I.encode([I.Principal,I.Principal],[directory,mail.getPrincipal()]);
  function remap(text) {
    // PocketIC lacks the OpenCloud subnet. Only local addresses change.
    mo.write("main.mo",text.replaceAll("cqb7g-hyaaa-aaac5-aaera-cai",canisterId.toText())
      .replaceAll("fyeax-jqaaa-aaac5-aaeaq-cai",directory.toText())
      .replaceAll("ynolw-eyaaa-aaaaj-qspkq-cai",directory.toText())
      .replaceAll("fndr2-iyaaa-aaac5-aaeda-cai",directory.toText())
      .replaceAll("ggvhz-oaaaa-aaac5-aaejq-cai",empty.toText()));
    return mo.wasm("main.mo","ic").wasm;
  }
  mo.write("empty.mo",'persistent actor { public query func get_club_profile(_id:Text):async {#Ok:?None;#Err:Text}{#Ok(null)} }');
  const empty=mapped ? (await pic.setupCanister({wasm:mo.wasm("empty.mo","ic").wasm,idlFactory:()=>I.Service({})})).canisterId : null;
  const original=mapped?remap(source):exact(previous);
  await pic.installCode({canisterId,sender,arg,wasm:original});
  const a=pic.createActor({idlFactory,canisterId});
  const as=u=>{a.setIdentity(u);return a};
  await as(gov).commission_marketplace(worker.getPrincipal());
  if(!mapped) await a.set_club_domains([directory]);
  await a.configure(true,[]);
  await as(owner).workspace("",0n,{create:profile});
  await a.workspace("1",1n,{request_code:null});
  const code=mapped?(await auth.delivered())[1]:"a".repeat(32);
  if(!mapped) await as(mail).issue_code("1",code);
  const verified=await as(owner).workspace("1",1n,{verify:code});
  assert(verified.businesses[0].verified);
  const leads=await a.portfolio("1",0n,0n,{add:{target:{name:requests?"Club":"Local Club",sport:"Football",region:"WA",existing:false,campaign:"pilot",club:""},details:{amountMinor:50000n,currency:"AUD",renewal:"2027-01-01"}}});
  await as(gov).review_brand({id:"1",name:profile.name,industry:profile.industry},true);
  await as(worker).attest_destinations([["old","acct_mock"]]);
  async function order(id,title) {
    const net = requests && id===4n;
    const draft=await as(seller)[net?"club_package_net":"club_package"]("old",0n,0n,
      {create:{...offer,title,gross:net?70000n:offer.gross}});
    if(net) {
      assert.equal(draft.offer.gross-draft.fee,70000n);
      assert.equal(draft.offer.gross,77000n);
    }
    assert.equal(draft.fee,net?7000n:1001n);
    await as(gov).review_package(id,1n,true);
    await as(owner).reserve_package(id,2n,"1");
    await as(worker).begin_checkout(id,2n,"acct_mock");
    await a.bind_checkout(id,2n,"cs_live_fixture"+id,"https://checkout.stripe.com/c/pay/cs_live_fixture"+id);
  }
  await order(1n,"Gold");
  await a.sandbox_receipt(1n,"cs_live_fixture1",10005n,1001n);
  await order(2n,"Silver");
  const orders=await as(owner).package_orders("1");
  await as(seller).club_package("old",0n,0n,{create:{...offer,title:"Platinum"}});
  await as(gov).review_package(3n,1n,true);
  const catalog=await a.published_packages();
  assert.equal(catalog.length,1);
  const journal=await a.settlement_log(0n);
  assert(journal.length>0);
  const upgrade={canisterId,sender,arg,wasm:mapped?remap(next):exact(candidate),
    upgradeModeOptions:{skip_pre_upgrade:[false],wasm_memory_persistence:[{keep:null}]}};
  if(mapped) {
    await assert.rejects(pic.upgradeCanister(upgrade));
    assert.equal(await as(gov).is_live(),true);
  }
  await as(gov).configure(false,[]);
  assert.equal(await a.is_live(),false);
  await pic.upgradeCanister(upgrade);
  assert.deepEqual(await a.marketplace_status(),{production:true,open:false});
  await assert.rejects(as(owner).configure(true,[]));
  await assert.rejects(as(owner).workspace("",0n,{open:null}));
  // Restage while closed. Only older releases support reverting to the old schema.
  assert.deepEqual(await as(gov).settlement_log(0n),journal);
  if (!requests) {
    await pic.upgradeCanister({...upgrade,wasm:original});
  } else {
    // A pre-request binary cannot represent the new stable ledger.
    await pic.advanceTime(3600000);
    await pic.tick(50);
  }
  assert.equal(await a.is_live(),false);
  assert.deepEqual(await a.settlement_log(0n),journal);
  await pic.upgradeCanister(upgrade);
  assert.deepEqual(await a.settlement_log(0n),journal);
  assert.equal(await a.is_live(),false);
  await a.configure(true,[]);
  assert.deepEqual(await a.published_packages(),[]);
  if (payout) {
    await assert.rejects(as(owner).club_payout("old", true));
    assert.equal((await as(seller).club_payout("old", true)).state,"Pending");
    const [[serial]] = await as(worker).payout_requests();
    const now = BigInt(Math.floor(Number(await pic.getTime())/1000));
    await assert.rejects(a.payout_reply(serial,"https://connect.stripe.com/setup/s/test",now));
    await a.payout_reply(serial,"https://connect.stripe.com/setup/s/test",now+90n);
    assert.equal((await as(seller).club_payout("old",false)).state,"Continue");
    await pic.advanceTime(91000);
    assert.equal((await a.club_payout("old",false)).state,"Required");
    assert.deepEqual(await a.published_packages(),[]);
  }
  await assert.rejects(as(owner).attest_destinations([["old","acct_mock"]]));
  await as(worker).attest_destinations([["old","acct_mock"]]);
  assert.deepEqual(await a.published_packages(),catalog);
  assert.deepEqual(await a.marketplace_status(),{production:true,open:true});
  assert.deepEqual((await as(owner).workspace("",0n,{open:null})).businesses,verified.businesses);
  assert.deepEqual((await a.portfolio("1",0n,0n,{list:null})).items,leads.items);
  assert.deepEqual(await a.package_orders("1"),orders);
  assert.equal((await a.checkout_status(1n)).state,"Paid");
  assert.equal((await a.checkout_status(2n)).state,"Open");
  assert.equal((await a.active_placements("old")).length,1);
  await assert.rejects(as(owner).package_pro("old"));
  assert.equal(await as(seller).package_pro("old"),true);
  await as(worker).sandbox_receipt(2n,"cs_live_fixture2",10005n,1001n);
  await auth.setPro(false);
  assert.equal(await as(seller).package_pro("old"),false);
  assert.deepEqual(await a.active_placements("old"),[]);
  await assert.rejects(a[requests?"club_package_net":"club_package"]("old",0n,0n,{create:{...offer,title:"Bronze"}}),/Club Pro required/);
  await assert.rejects(as(owner).attest_destinations([["old","acct_mock"]]));
  await as(worker).attest_destinations([["old","acct_mock"]]);
  await order(4n,"Club · Newsletter");
  await a.sandbox_receipt(4n,"cs_live_fixture4",requests?77000n:10005n,requests?7000n:1001n);
  await auth.setPro(true);
  assert.deepEqual((await as(seller).active_placements("old")).map(x=>x.id),[1n,2n]);
  if(requests) {
    await auth.setPro(true);
    await as(worker).attest_destinations([["old","acct_mock"]]);
    const {token}=await as(owner).portfolio("1",1n,1n,{issue:null});
    await as(seller).respond(token,{accept:"old"});
    await assert.rejects(as(owner).request_targets("old"));
    assert.equal((await as(seller).request_targets("old")).length,1);
    await as(seller).request_payment(3n,2n,1n,14n);
    await assert.rejects(as(seller).request_payment(3n,2n,1n,14n));
    assert.equal((await a.published_packages()).length,0);
    assert.equal((await as(owner).payment_requests("","1")).length,1);
    const pending=await as(owner).payment_requests("","1");
    const recovery=mapped?remap(require("./recovery-build.cjs").recovery):exact(require("./recovery-pin.json").recovery);
    const history=await as(gov).settlement_log(0n);
    const priorOrders=await as(owner).package_orders("1");
    await as(gov).configure(false,[]);
    async function restage(wasm) {
      assert.equal(await as(gov).is_live(),false);
      await pic.advanceTime(3600000);
      await pic.tick(50);
      await pic.upgradeCanister({...upgrade,wasm});
      assert.equal(await a.is_live(),false);
      assert.deepEqual(await a.settlement_log(0n),history);
    }
    async function inspect() {
      await as(gov).configure(true,[]);
      await as(worker).attest_destinations([["old","acct_mock"]]);
      assert.deepEqual(await as(owner).payment_requests("","1"),pending);
      assert.deepEqual(await as(seller).payment_requests("old",""),pending);
      assert.deepEqual(await as(owner).package_orders("1"),priorOrders);
      assert.equal((await a.published_packages()).length,0);
    }
    const snapshot=await pic.takeCanisterSnapshot({canisterId,sender});
    await restage(recovery);
    // Exercise restoration only in an isolated replica before accepting any writes.
    await pic.stopCanister({canisterId,sender});
    await pic.loadCanisterSnapshot({canisterId,sender,snapshotId:snapshot.id});
    await pic.startCanister({canisterId,sender});
    assert.equal(await as(gov).is_live(),false);
    assert.deepEqual(await a.settlement_log(0n),history);
    await inspect();
    await as(gov).configure(false,[]);
    await restage(recovery);
    await inspect();
    await assert.rejects(as(owner).reserve_package(3n,3n,"1"),/Private requests paused/);
    await assert.rejects(as(seller).request_payment(3n,3n,1n,14n),/Private requests paused/);
    await as(gov).configure(false,[]);
    await restage(upgrade.wasm);
    await inspect();
    await as(owner).close_request(3n,3n,"1");
    await as(gov).review_package(3n,4n,true);
    await as(seller).request_payment(3n,5n,1n,14n);
    await as(owner).reserve_package(3n,6n,"1");
    assert.equal((await as(owner).payment_requests("","1")).length,0);
    await as(worker).begin_checkout(3n,6n,"acct_mock");
    await a.bind_checkout(3n,6n,"cs_live_fixture3","https://checkout.stripe.com/c/pay/cs_live_fixture3");
    await a.sandbox_receipt(3n,"cs_live_fixture3",10005n,1001n);
    const report=await as(seller).payment_lines("old","");
    assert.deepEqual(report,await as(owner).payment_lines("","1"));
    assert.equal(report.find(x=>x.id===3n).state,"Paid");
    assert.equal(await as(owner).request_reminders("1",[]),false);
  }
  console.log(mapped?"Address-remapped production guards passed":"Exact artifacts passed");
}
(async()=>{
  const server=await PocketIcServer.start();
  try {
    for(const mapped of [false,true]) {
      const pic=await PocketIc.create(server.getUrl());
      try {await run(pic,mapped)} finally {await pic.tearDown()}
    }
  } finally {await server.stop()}
})().catch(err=>{console.error(err);process.exitCode=1});
