// Run with node test.cjs using motoko 5.12, @dfinity/pic 0.25 and @icp-sdk/core.
const mo = require("motoko");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { PocketIc, PocketIcServer, createIdentity } = require("@dfinity/pic");
const { IDL: I } = require("@icp-sdk/core/candid");
mo.loadPackage(require("motoko/packages/latest/core.json"));
if (require.main === module) {
  mo.write("main.mo", fs.readFileSync(__dirname + "/main.mo", "utf8"));
  assert.equal(
    fs.readFileSync(__dirname + "/business.did", "utf8"),
    mo.candid("main.mo"),
  );
}
const simulate = process.env.TEST_REMINDER_CLOCK === "1";
if (simulate && require.main === module) {
  // Instrument only the PocketIC build. Keep the timer and real eligibility checks.
  mo.write("clock.mo", fs.readFileSync(__dirname + "/main.mo","utf8")
    .replace(/transient let remindersOn = [^;]+;/, "transient let remindersOn = true;")
    .replaceAll("not relayReady()", "false")
    .replace("let ok = await* sendTicket(ticket);", "let ok = attempt.count > 1;")
    .replace("transient let reminderTimer", `public shared func test_reminder() : async Text {
      if (reminderAttempts.size()==0) return "none";
      let a=reminderAttempts[0];
      (if(a.late) "late" else "soon") # Nat.toText(a.count) # (if(a.accepted) "sent" else "retry")
    };
    transient let reminderTimer`));
}
const wasm = require.main === module ? mo.wasm(simulate ? "clock.mo" : "main.mo", "ic").wasm : null;
mo.write(
  "mock.mo",
  `import Principal "mo:core/Principal";
import Time "mo:core/Time";
import Text "mo:core/Text";
import Nat64 "mo:core/Nat64";
import Int "mo:core/Int";
persistent actor {
 var captured : (Text,Text,Text) = ("","","");
 public shared({caller}) func http_request(req:{url:Text;body:?Blob;is_replicated:?Bool;method:{#post}}):async {status:Nat} {
   assert req.url == "https://ecsdwrarzfexssxtrymj.supabase.co/functions/v1/ignite-dev-business-contact" and req.is_replicated == ?false;
   let ?body = req.body else return {status=400};
   let ?ticket = Text.decodeUtf8(body) else return {status=400};
   let backend : actor {contact_delivery:shared query Text -> async ?{id:Text;code:Text;address:Text}} = actor(Principal.toText(caller));
   let ?job = await backend.contact_delivery(ticket) else return {status=403};
   captured := (ticket,job.code,job.address);
   {status=204}
 };
 public query func delivered():async (Text,Text,Text) {captured};
 public shared({caller}) func proxy(req:{canister_id:Principal;method:Text;cycles:Nat;args:Blob}):async {#Ok:{result:Blob}} {
   assert req.method == "http_request" and req.canister_id == Principal.fromText("aaaaa-aa");
   let ?http : ?{url:Text;body:?Blob;is_replicated:?Bool;method:{#post}} = from_candid(req.args) else return #Ok({result=to_candid({status=400:Nat})});
   assert (http.url == "https://yabcfiuntwqjwvschnji.supabase.co/functions/v1/ignite-marketplace/contact") and http.is_replicated == ?false;
   let ?body = http.body else return #Ok({result=to_candid({status=400:Nat})});
   let ?ticket = Text.decodeUtf8(body) else return #Ok({result=to_candid({status=400:Nat})});
   let backend : actor {contact_delivery:shared query Text -> async ?{id:Text;code:Text;address:Text}} = actor(Principal.toText(caller));
   let ?job = await backend.contact_delivery(ticket) else return #Ok({result=to_candid({status=403:Nat})});
   captured := (ticket,job.code,job.address);
   #Ok({result=to_candid({status=204:Nat})})
 };
 var paid = true;
 public func setPro(value:Bool):async () {paid:=value};
 type Sub={club_id:Text;plan:Text;is_pro:Bool;is_pro_football:Bool;admin_pro_override:Bool;admin_pro_football_override:Bool};
 public query func get_club_subscription(id:Text):async {#Ok:?Sub;#Err:Text}{
   #Ok(if (paid) ?{club_id=id;plan="standard";is_pro=true;is_pro_football=false;admin_pro_override=false;admin_pro_football_override=false} else null)
 };
 var admins:[Principal]=[];
 var created:Nat64=0;
 public func create():async () {created:=Nat64.fromNat(Int.abs(Time.now())/1_000_000)};
 public func setAdmin(p:Principal):async () {admins:=[p]};
 public query func list_club_admins(_id:Text):async [Principal]{admins};
 type Club={id:Text;name:Text;is_active:Bool;deleted_at_ms:?Nat64;created_at_ms:Nat64};
 public query func get_club_profile(id:Text):async {#Ok:?Club;#Err:Text}{
 #Ok(?{id;name=if(id=="old") "Club" else if(id=="new") "New Club" else "Unknown";is_active=true;deleted_at_ms=null;created_at_ms=if(id=="old") (0:Nat64) else created})
 };
  var suspended = false;
  public func suspend() : async () { suspended := true };
  public shared func read_member_admission(p : Principal) : async {
    #Ok : {eligibility : {subject : Principal; decision : {#Eligible; #Denied}};
           account : ?{id : Text; status : {#Active; #Suspended}; principals : [Principal]}};
    #Err : Text
  } {
    #Ok({eligibility = {subject=p;decision=#Eligible};account=?{id=p.toText();status=if (suspended) #Suspended else #Active;principals=[p]}})
  }
}`,
);
const mock = mo.wasm("mock.mo", "ic").wasm;
const t = I.Text,
  n = I.Null,
  role = I.Variant({ manager: n, viewer: n });
const profile = I.Record({
  name: t,
  contact: t,
  region: t,
  industry: t,
  website: t,
});
const grant = { account: t, role };
const action = I.Variant({
  open: n,
  create: profile,
  edit: profile,
  request_code: n,
  verify: t,
  invite: I.Record(grant),
  remove: t,
  accept: n,
  decline: n,
});
const prefs = I.Record({sport:t,region:t,objective:t,revision:I.Nat,budgetMinor:I.Opt(I.Nat)});
const view = I.Record({
  id: t,
  name: t,
  verified: I.Bool,
  role: t,
  revision: I.Nat,
  grants: I.Vec(I.Record({ ...grant, pending: I.Bool })),
  profile: I.Opt(profile),
});
const target = I.Record({
  name: t,
  sport: t,
  region: t,
  club: t,
  existing: I.Bool,
  campaign: t,
});
const details = I.Record({ amountMinor: I.Nat, currency: t, renewal: t });
const receipt = I.Record({ club: t, accepted: I.Int, acquired: I.Bool });
const summary = I.Record({
  key: I.Nat,
  target,
  details,
  created: I.Int,
  receipt: I.Opt(receipt),
  status: t,
  revision: I.Nat,
});
const change = I.Variant({
  list: n,
  add: I.Record({ target, details }),
  update: details,
  issue: n,
  cancel: n,
  archive: n,
});
const referrals = {
  set_club_domains: I.Func([I.Vec(I.Principal)], [], []),
  portfolio: I.Func(
    [t, I.Nat, I.Nat, change],
    [I.Record({ items: I.Vec(summary), token: t })],
    [],
  ),
  respond: I.Func(
    [t, I.Variant({ inspect: n, start: n, accept: t, decline: t })],
    [I.Record({ sponsor: t, name: t, club: t })],
    [],
  ),
  referral_report: I.Func(
    [I.Nat],
    [
      I.Vec(
        I.Record({
          business: t,
          campaign: t,
          key: I.Nat,
          status: t,
          existing: I.Bool,
          created: I.Int,
          receipt: I.Opt(receipt),
        }),
      ),
    ],
    [],
  ),
};
const offer = I.Record({
  title: t,
  benefits: t,
  region: t,
  sport: t,
  days: I.Nat,
  gross: I.Nat,
});
const offerType = offer;
const listing = I.Record({
  id: I.Nat,
  revision: I.Nat,
  club: t,
  name: t,
  offer,
  fee: I.Nat,
  state: t,
});
const order = I.Record({
  listing,
  business: t,
  created: I.Int,
  reference: I.Opt(t),
});
const brand = I.Record({id:t,name:t,industry:t});
const packageMethods = {
  request_targets:I.Func([t],[I.Vec(I.Record({key:I.Nat,name:t}))],[]),
  request_reminders:I.Func([t,I.Opt(I.Bool)],[I.Bool],[]),
  test_reminder:I.Func([], [I.Text], []),
  request_payment:I.Func([I.Nat,I.Nat,I.Nat,I.Nat],[],[]),
  payment_requests:I.Func([t,t],[I.Vec(I.Record({listing,sponsor:t,due:I.Int,overdue:I.Bool}))],[]),
  payment_lines:I.Func([t,t],[I.Vec(I.Record({id:I.Nat,name:t,title:t,gross:I.Nat,fee:I.Nat,state:t,refunded:I.Nat,feeReturned:I.Nat}))],[]),
  close_request:I.Func([I.Nat,I.Nat,t],[],[]),
  brand_ready:I.Func([t],[I.Bool],[]),
  review_brand:I.Func([brand,I.Bool],[],[]),
  brand_review_queue:I.Func([],[I.Vec(brand)],[]),
  package_pro:I.Func([t],[I.Bool],[]),
  active_placements:I.Func([t],[I.Vec(I.Record({id:I.Nat,revision:I.Nat,club:t,tier:t,name:t,ends:I.Int}))],[]),
  club_package_net: I.Func(
    [t, I.Nat, I.Nat, I.Variant({ create: offer, edit: offer, withdraw: n })],
    [listing],
    [],
  ),
  club_package: I.Func(
    [t, I.Nat, I.Nat, I.Variant({ create: offer, edit: offer, withdraw: n })],
    [listing],
    [],
  ),
  package_catalog: I.Func([t], [I.Vec(listing)], []),
  reserve_package: I.Func([I.Nat, I.Nat, t], [order], []),
  package_orders: I.Func([t], [I.Vec(order)], []),
};
const idlFactory = () =>
  I.Service({
    ...referrals,
    ...packageMethods,
    review_package: I.Func([I.Nat, I.Nat, I.Bool], [], []),
    checkout_status: I.Func(
      [I.Nat],
      [I.Record({ state: t, url: t, refunded: I.Nat })],
      [],
    ),
    approve_test_refund: I.Func([I.Nat, I.Nat, t], [], []),
    settlement_log: I.Func(
      [I.Nat],
      [I.Vec(I.Record({ state: t, refunded: I.Nat, feeReturned: I.Nat }))],
      [],
    ),
    set_sandbox_worker: I.Func([I.Opt(I.Principal)], [], []),
    sandbox_receipt: I.Func([I.Nat, t, I.Nat, I.Nat], [], []),
    begin_checkout: I.Func([I.Nat, I.Nat, t], [I.Record({ state: t })], []),
    bind_checkout: I.Func([I.Nat, I.Nat, t, t], [], []),
    rotate_mail_worker: I.Func([I.Principal], [], []),
    commission_marketplace: I.Func([I.Principal], [], []),
    rotate_marketplace_worker: I.Func([I.Opt(I.Principal)], [], []),
    club_payout: I.Func([t,I.Bool],[I.Record({state:t,url:t})],[]),
    payout_requests: I.Func([],[I.Vec(I.Tuple(I.Nat,t,I.Principal))],[]),
    payout_reply: I.Func([I.Nat,t,I.Nat],[],[]),
    attest_destinations: I.Func([I.Vec(I.Tuple(t, t))], [], []),
    marketplace_status: I.Func(
      [],
      [I.Record({ production: I.Bool, open: I.Bool })],
      [],
    ),
    published_packages: I.Func(
      [],
      [I.Vec(I.Record({ id: I.Nat, name: t }))],
      ["query"],
    ),
    configure: I.Func([I.Bool, I.Vec(I.Principal)], [], []),
    contact_delivery: I.Func([I.Text],[I.Opt(I.Record({id:I.Text,code:I.Text,address:I.Text}))],["query"]),
    pending_codes: I.Func([], [I.Vec(t)], []),
    issue_code: I.Func([t, t], [t], []),
    can_enter: I.Func([], [I.Bool], []),
    registration_only: I.Func([], [I.Bool], ["query"]),
    start_registration: I.Func([], [], []),
    is_live: I.Func([], [I.Bool], ["query"]),
    trial_access:I.Func([t],[t],[]),
    trial_manage:I.Func([I.Variant({list:n,issue:t,revoke:I.Nat})],[I.Record({entries:I.Vec(I.Record({id:I.Nat})),token:t})],[]),
    sponsor_preferences: I.Func([t,I.Opt(prefs)],[prefs],[]),
    register_sponsor: I.Func([profile,t],[I.Record({account:t,businesses:I.Vec(view),notice:t})],[]),
    workspace: I.Func(
      [t, I.Nat, action],
      [I.Record({ account: t, businesses: I.Vec(view), notice: t })],
      [],
    ),
  });
async function test() {
  const server = await PocketIcServer.start();
  let pic;
  try {
    pic = await PocketIc.create(server.getUrl());
    const users = ["admin", "owner", "manager", "other", "verifier"].map(
      createIdentity,
    );
    const [admin, owner, manager, other, verifier] = users;
    const paymentWorker = createIdentity("sandbox-payments");
    const principal = (u) => u.getPrincipal();
    const { canisterId, actor: auth } = await pic.setupCanister({
      wasm: mock,
      idlFactory: () =>
        I.Service({
          create: I.Func([], [], []),
          setPro:I.Func([I.Bool],[],[]),
          setAdmin: I.Func([I.Principal], [], []),
          delivered: I.Func([], [I.Text,I.Text,I.Text], ["query"]),
          suspend: I.Func([], [], []),
        }),
    });
    const arg = I.encode(
      [I.Principal, I.Principal],
      [canisterId, principal(verifier)],
    );
    const { actor: a, canisterId: businessId } = await pic.setupCanister({
      sender: principal(admin),
      wasm,
      idlFactory,
      arg,
    });
    const act = (u) => {
      a.setIdentity(u);
      return a;
    };
    const run = async (u, action = { open: null }, rev = 0) =>
      (await act(u).workspace("1", BigInt(rev), action)).businesses;
    assert.equal(await a.is_live(), false);
    await assert.rejects(run(owner));
    await assert.rejects(act(other).configure(true, []));
    await act(admin).configure(false, [owner, manager, other].map(principal));
    assert.equal(await act(owner).can_enter(), true);
    const p = {
      name: "Example",
      contact: "test@example.invalid",
      region: "WA",
      industry: "Sport",
      website: "",
    };
    await assert.rejects(act(owner).register_sponsor(p,"unknown"));
    assert.equal((await act(owner).register_sponsor(p,"pilot")).businesses[0].role,"owner");
    const initial = await act(owner).sponsor_preferences("1",[]);
    const prefChange = {...initial,region:"WA",sport:"Hockey",budgetMinor:[25000n]};
    await assert.rejects(act(other).sponsor_preferences("1",[]));
    await assert.rejects(act(other).sponsor_preferences("1",[prefChange]));
    await assert.rejects(act(owner).sponsor_preferences("1",[{...prefChange,budgetMinor:[100000001n]}]));
    await act(owner).sponsor_preferences("1",[prefChange]);
    await assert.rejects(act(owner).sponsor_preferences("1",[prefChange]));
    assert.deepEqual(await act(owner).sponsor_preferences("1",[]),{...prefChange,revision:1n});
    await assert.rejects(run(owner, { create: p }));
    assert.deepEqual(await run(other), []);
    const code = "a".repeat(32);
    await assert.rejects(act(other).issue_code("1", code));
    await assert.rejects(act(verifier).issue_code("1", code));
    await run(owner, { request_code: null }, 1);
    await assert.rejects(act(other).pending_codes());
    assert.deepEqual(await act(verifier).pending_codes(), ["1"]);
    assert.equal(await act(verifier).issue_code("1", code), p.contact);
    assert.deepEqual(await act(verifier).pending_codes(), []);
    await assert.rejects(act(verifier).issue_code("1", code));
    assert.equal((await run(owner, { verify: "wrong" }, 1))[0].verified, false);
    assert.equal((await run(owner, { verify: code }, 2))[0].verified, true);
    await assert.rejects(run(owner, { verify: code }, 3));
    await act(admin).set_club_domains([canisterId]);
    await auth.setAdmin(principal(other));
    const offer = {
      title: "Gold",
      benefits: "Adult newsletter",
      sport: "Football",
      region: "WA",
      gross: 10005n,
      days: 30n,
    };
    await assert.rejects(
      act(owner).club_package_net("old", 0n, 0n, { create: offer }),
    );
    const brandRow={id:"1",name:p.name,industry:p.industry};
    await assert.rejects(act(other).club_package_net("old",0n,0n,{create:{...offer,title:"Community partner"}}));
    await assert.rejects(act(owner).review_brand(brandRow,true));
    await assert.rejects(act(admin).review_brand({...brandRow,name:"Other"},true));
    await auth.setPro(false);
    await assert.rejects(act(other).club_package_net("old",0n,0n,{create:offer}),/Club Pro required/);
    await auth.setPro(true);
    const draft = await act(other).club_package_net("old", 0n, 0n, {
      create: offer,
    });
    assert.equal(draft.fee, 1001n);
    assert.equal(draft.offer.gross,11006n);
    assert.equal(draft.offer.gross-draft.fee,10005n);
    await assert.rejects(act(other).club_package_net("old",0n,0n,{create:{...offer,title:"Silver",gross:90909091n}}));
    const service = createIdentity("settlements");
    await assert.rejects(act(admin).commission_marketplace(principal(service)));
    // Dev tickets require preview access. Use a synthetic OpenCloud proxy.
    mo.write("devmail.mo", fs.readFileSync(__dirname + "/main.mo","utf8")
      .replace(/transient let testSubject = [^;]+;/, 'transient let testSubject : ?Text = ?"'+principal(owner).toText()+'";')
      .replace(/transient let trialEnd = [\s\S]+?\n  };/, "let trialEnd : Int = Time.now() + 60_000_000_000;")
      .replace(/transient let devRelay = [^;]+;/, "transient let devRelay = true;")
      .replace('} = actor "aaaaa-aa";', '} = actor "' + canisterId.toText() + '";'));
    const devWasm=mo.wasm("devmail.mo","ic").wasm;
    const trial = (await pic.setupCanister({
      sender:principal(admin), wasm:devWasm, idlFactory,arg
    })).actor;
    trial.setIdentity(other);
    await assert.rejects(trial.trial_manage({list:null}));
    await assert.rejects(trial.trial_access("invalid"));
    trial.setIdentity(owner);
    assert.equal(await trial.trial_access(""),"organiser");
    const invite = await trial.trial_manage({issue:p.contact});
    assert.equal(invite.token.length,64);
    await assert.rejects(trial.trial_manage({issue:p.contact}));
    trial.setIdentity(manager);
    assert.equal(await trial.trial_access(invite.token),"guest");
    assert.equal(await trial.trial_access(""),"guest");
    trial.setIdentity(other);
    await assert.rejects(trial.trial_access(invite.token));
    trial.setIdentity(manager);
    await assert.rejects(trial.trial_manage({issue:p.contact}));
    await assert.rejects(trial.workspace("",0n,{create:{...p,contact:"wrong@example.invalid"}}));
    await trial.register_sponsor(p,"pilot");
    await assert.rejects(trial.sponsor_preferences("1",[]));
    await trial.workspace("1",1n,{request_code:null});
    const [,trialCode]=await auth.delivered();
    await trial.workspace("1",1n,{verify:trialCode});
    await trial.sponsor_preferences("1",[prefChange]);
    await assert.rejects(trial.workspace("1",2n,{invite:{account:"other",role:{manager:null}}}));
    await assert.rejects(trial.reserve_package(1n,1n,"1"));
    const privateEntry={target:{name:"Sample",sport:"Netball",region:"WA",club:"",existing:false,campaign:""},details:{amountMinor:10000n,currency:"AUD",renewal:""}};
    await trial.portfolio("1",0n,0n,{add:privateEntry});
    await assert.rejects(trial.portfolio("1",1n,1n,{issue:null}));
    trial.setIdentity(owner);
    const second=await trial.trial_manage({issue:"new@example.invalid"});
    trial.setIdentity(other);
    await trial.trial_access(second.token);
    assert.deepEqual((await trial.workspace("",0n,{open:null})).businesses,[]);
    await assert.rejects(trial.sponsor_preferences("1",[]));
    await assert.rejects(trial.portfolio("1",0n,0n,{list:null}));
    trial.setIdentity(owner);
    await trial.trial_manage({revoke:invite.entries[0].id});
    trial.setIdentity(manager);
    assert.equal(await trial.can_enter(),false);
    await assert.rejects(trial.workspace("",0n,{open:null}));
    await pic.advanceTime(60001);
    await pic.tick();
    trial.setIdentity(other);
    assert.equal(await trial.can_enter(),false);
    console.log("Dev guest access, contact binding, verification, isolation, private nominations, revocation and expiry passed");
    const {actor:devMail}=await pic.setupCanister({
      sender:principal(admin), wasm:devWasm, idlFactory,arg
    });
    devMail.setIdentity(admin);
    await devMail.configure(false,[principal(owner)]);
    devMail.setIdentity(owner);
    await devMail.workspace("",0n,{create:p});
    const receipt=await devMail.workspace("1",1n,{request_code:null});
    assert.match(receipt.notice,/accepted for delivery/);
    const [devTicket,devCode]=await auth.delivered();
    assert.deepEqual(await devMail.contact_delivery(devTicket),[]);
    assert.equal((await devMail.workspace("1",1n,{verify:devCode})).businesses[0].verified,true);
    assert.equal(await devMail.is_live(),false);
    // Exercise the pinned flow with a local proxy instead of an external email provider.
    mo.write("push.mo", fs.readFileSync(__dirname + "/main.mo","utf8")
      .replace("let pushMail = pinned or devRelay;", "let pushMail = true;")
      .replace("ynolw-eyaaa-aaaaj-qspkq-cai", canisterId.toText()));
    const {actor: push} = await pic.setupCanister({
      sender: principal(admin), wasm: mo.wasm("push.mo","ic").wasm, idlFactory, arg,
    });
    push.setIdentity(admin);
    await push.commission_marketplace(principal(service));
    await push.set_club_domains([canisterId]);
    push.setIdentity(owner);
    await assert.rejects(push.start_registration());
    push.setIdentity(admin);
    await push.start_registration();
    assert.equal(await push.registration_only(), true);
    assert.equal(await push.is_live(), false);
    assert.deepEqual(await push.marketplace_status(), {production:true,open:false});
    await assert.rejects(push.configure(true, []));
    await assert.rejects(push.rotate_marketplace_worker([]));
    push.setIdentity(service);
    await assert.rejects(push.attest_destinations([["old","acct_mock"]]));
    await assert.rejects(push.begin_checkout(1n,1n,"acct_mock"));
    push.setIdentity(other);
    await assert.rejects(push.club_package_net("old",0n,0n,{create:offer}));
    assert.deepEqual(await push.published_packages(), []);
    push.setIdentity(owner);
    await push.workspace("",0n,{create:p});
    assert.deepEqual(await push.contact_delivery("a".repeat(32)), []);
    const request = await push.workspace("1",1n,{request_code:null});
    assert.match(request.notice,/accepted for delivery/);
    const [ticket, deliveredCode, recipient] = await auth.delivered();
    assert.equal(recipient,p.contact);
    assert.notEqual(ticket,deliveredCode);
    assert.match(deliveredCode,/^[a-f0-9]{32}$/);
    assert.deepEqual(await push.contact_delivery(ticket),[]);
    await assert.rejects(push.workspace("1",1n,{request_code:null}));
    push.setIdentity(verifier);
    await assert.rejects(push.issue_code("1",code));
    await assert.rejects(push.pending_codes());
    push.setIdentity(owner);
    assert.equal((await push.workspace("1",1n,{verify:deliveredCode})).businesses[0].verified,true);
    const nomination = await push.portfolio("1",0n,0n,{add:{
      target:{name:"New Club",sport:"Football",region:"WA",club:"",existing:false,campaign:"pilot"},
      details:{amountMinor:50000n,currency:"AUD",renewal:"2027-01-01"}
    }});
    assert.equal(nomination.items.length,1);
    await assert.rejects(push.reserve_package(1n,1n,"1"));
    await assert.rejects(push.package_catalog(""));
    push.setIdentity(admin);
    await push.configure(false,[]);
    assert.equal(await push.registration_only(),false);
    push.setIdentity(owner);
    await assert.rejects(push.workspace("",0n,{open:null}));
    console.log("Registration, contact verification, private nomination, payment isolation and pause passed");
    const { actor: prod } = await pic.setupCanister({
      sender: principal(admin),
      wasm,
      idlFactory,
      arg,
    });
    prod.setIdentity(owner);
    await assert.rejects(prod.rotate_mail_worker(principal(other)));
    await assert.rejects(prod.commission_marketplace(principal(service)));
    prod.setIdentity(admin);
    await assert.rejects(prod.commission_marketplace(principal(verifier)));
    await assert.rejects(prod.rotate_mail_worker(principal(admin)));
    await assert.rejects(prod.rotate_mail_worker(canisterId));
    await prod.rotate_mail_worker(principal(other));
    await assert.rejects(prod.commission_marketplace(principal(other)));
    await prod.commission_marketplace(principal(service));
    // Commissioning is permanent, but must not release the marketplace.
    assert.deepEqual(await prod.marketplace_status(), {production:true, open:false});
    assert.equal(await prod.is_live(), false);
    await assert.rejects(prod.commission_marketplace(principal(service)));
    assert.deepEqual(await prod.marketplace_status(), {production:true, open:false});
    await assert.rejects(prod.rotate_mail_worker(principal(service)));
    await prod.rotate_mail_worker(principal(verifier));
    await assert.rejects(prod.set_sandbox_worker([principal(verifier)]));
    await assert.rejects(prod.configure(true, []));
    await prod.set_club_domains([canisterId]);
    await assert.rejects(prod.configure(true, [principal(owner)]));
    await prod.configure(true, []);
    await assert.rejects(prod.rotate_mail_worker(principal(other)));
    assert.equal((await prod.marketplace_status()).open, true);
    prod.setIdentity(other);
    await prod.club_package_net("old", 0n, 0n, { create: offer });
    assert.equal((await prod.published_packages()).length, 0);
    assert.equal((await prod.club_payout("old",false)).state,"Required");
    assert.equal((await prod.club_payout("old",true)).state,"Pending");
    await assert.rejects(prod.payout_requests());
    prod.setIdentity(owner);
    await assert.rejects(prod.club_payout("old",true));
    prod.setIdentity(service);
    const [[serial,club,who]]=await prod.payout_requests();
    assert.equal(club,"old");
    assert.equal(who.toText(),principal(other).toText());
    await assert.rejects(prod.payout_reply(serial,"https://example.org/setup/invalid",0n));
    const hosted="https://connect.stripe.com/setup/s/fixture";
    const expiry = BigInt(Math.floor(Number(await pic.getTime())/1000)) + 90n;
    await assert.rejects(prod.payout_reply(serial,hosted,expiry - 89n));
    await prod.payout_reply(serial,hosted,expiry);
    prod.setIdentity(other);
    assert.equal((await prod.club_payout("old",false)).state,"Continue");
    await pic.advanceTime(91000);
    assert.equal((await prod.club_payout("old",false)).state,"Required");
    await prod.club_payout("old",true);
    prod.setIdentity(service);
    const [[freshSerial]]=await prod.payout_requests();
    assert.notEqual(freshSerial,serial);
    await prod.payout_reply(freshSerial,hosted,expiry+200n);
    await assert.rejects(prod.payout_reply(freshSerial,hosted,expiry+200n));
    prod.setIdentity(other);
    assert.deepEqual(await prod.club_payout("old",false),{state:"Continue",url:""});
    assert.equal((await prod.club_payout("old",true)).url,hosted);
    assert.equal((await prod.club_payout("old",false)).url,"");
    prod.setIdentity(admin);
    await assert.rejects(prod.review_package(1n, 1n, true));
    await assert.rejects(prod.attest_destinations([["old", "acct_mock"]]));
    prod.setIdentity(service);
    await prod.attest_destinations([["old", "acct_mock"]]);
    prod.setIdentity(other);
    assert.equal((await prod.club_payout("old",false)).state,"Ready");
    prod.setIdentity(admin);
    await prod.review_package(1n, 1n, true);
    assert.equal((await prod.published_packages()).length, 1);
    prod.setIdentity(owner);
    await prod.workspace("", 0n, { create: p });
    prod.setIdentity(verifier);
    await assert.rejects(prod.issue_code("1", code));
    prod.setIdentity(other);
    await assert.rejects(prod.workspace("1", 1n, { request_code: null }));
    prod.setIdentity(owner);
    await prod.workspace("1", 1n, { request_code: null });
    await assert.rejects(prod.workspace("1", 1n, { request_code: null }));
    await assert.rejects(prod.pending_codes());
    prod.setIdentity(verifier);
    assert.deepEqual(await prod.pending_codes(), ["1"]);
    await prod.issue_code("1", code);
    await assert.rejects(prod.issue_code("1", code));
    assert.deepEqual(await prod.pending_codes(), []);
    prod.setIdentity(owner);
    await prod.workspace("1", 1n, { verify: code });
    await pic.advanceTime(301000);
    await pic.tick();
    assert.equal((await prod.published_packages()).length, 0);
    await assert.rejects(prod.reserve_package(1n, 2n, "1"));
    prod.setIdentity(service);
    await prod.attest_destinations([["old", "acct_mock"]]);
    prod.setIdentity(owner);
    await assert.rejects(prod.reserve_package(1n,2n,"1"));
    prod.setIdentity(admin);
    await prod.review_brand(brandRow,true);
    prod.setIdentity(owner);
    await prod.reserve_package(1n, 2n, "1");
    assert.equal((await prod.published_packages()).length, 0);
    prod.setIdentity(service);
    await assert.rejects(prod.begin_checkout(1n, 2n, "acct_wrong"));
    await prod.begin_checkout(1n, 2n, "acct_mock");
    await assert.rejects(
      prod.bind_checkout(
        1n,
        2n,
        "cs_test_a",
        "https://checkout.stripe.com/c/pay/cs_test_a",
      ),
    );
    await prod.bind_checkout(
      1n,
      2n,
      "cs_live_fake",
      "https://checkout.stripe.com/c/pay/cs_live_fake",
    );
    prod.setIdentity(admin);
    await assert.rejects(prod.rotate_marketplace_worker([]));
    await prod.configure(false, []);
    prod.setIdentity(owner);
    await assert.rejects(prod.package_catalog(""));
    prod.setIdentity(service);
    await prod.sandbox_receipt(1n, "cs_live_fake", 11006n, 1001n);
    prod.setIdentity(admin);
    await assert.rejects(prod.approve_test_refund(1n, 2n, "cs_live_fake"));
    await prod.rotate_marketplace_worker([]);
    prod.setIdentity(service);
    await assert.rejects(
      prod.sandbox_receipt(1n, "cs_live_fake", 11006n, 1001n),
    );
    console.log(
      "Synthetic production ledger isolation, catalogue and pause passed",
    );
    assert.deepEqual(await act(owner).package_catalog(""), []);
    await assert.rejects(act(other).review_package(1n, 1n, true));
    await act(admin).review_package(1n, 1n, true);
    await act(other).club_package_net("old", 1n, 2n, { edit: offer });
    await assert.rejects(act(owner).reserve_package(1n, 2n, "1"));
    await act(admin).review_package(1n, 3n, true);
    assert.equal((await act(owner).package_catalog(""))[0].state, "Available");
    await assert.rejects(act(other).reserve_package(1n, 4n, "1"));
    await assert.rejects(act(owner).reserve_package(1n,4n,"1"));
    await act(admin).review_brand(brandRow,true);
    assert.equal(await act(owner).brand_ready("1"),true);
    assert.equal(await act(other).brand_ready("1"),false);
    await auth.setPro(false);
    await assert.rejects(act(owner).reserve_package(1n,4n,"1"),/Club Pro required/);
    await auth.setPro(true);
    await act(owner).reserve_package(1n, 4n, "1");
    assert.deepEqual(await act(other).active_placements("old"),[]);
    await assert.rejects(act(owner).reserve_package(1n, 4n, "1"));
    await assert.rejects(
      act(owner).sandbox_receipt(1n, "cs_test_a", 11006n, 1001n),
    );
    await assert.rejects(act(admin).set_sandbox_worker([principal(verifier)]));
    await assert.rejects(act(admin).set_sandbox_worker([principal(owner)]));
    await act(admin).set_sandbox_worker([principal(paymentWorker)]);
    await assert.rejects(
      act(paymentWorker).sandbox_receipt(1n, "cs_test_a", 11006n, 0n),
    );
    await assert.rejects(
      act(paymentWorker).sandbox_receipt(1n, "cs_live_a", 11006n, 1001n),
    );
    const { workerIdl } = await import("./worker-idl.mjs");
    const { fixture } = await import("./stripe-fixture.mjs");
    const signed = pic.createActor({
      idlFactory: workerIdl,
      canisterId: businessId,
    });
    signed.setIdentity(paymentWorker);
    const now = await pic.getTime();
    const { worker, event, session, charge, requests } = fixture(signed, () =>
      Number(now),
    );
    const { reportIdl, pilotReport } = await import("./pilot-report.mjs");
    const reporting = pic.createActor({
      idlFactory: reportIdl,
      canisterId: businessId,
    });
    reporting.setIdentity(owner);
    await assert.rejects(pilotReport(reporting));
    reporting.setIdentity(admin);
    await auth.setAdmin(principal(manager));
    await assert.rejects(worker.create(1n));
    assert.equal(requests.length, 0);
    await auth.setAdmin(principal(other));
    assert.deepEqual(await worker.sweep(), []);
    await assert.rejects(act(other).checkout_status(1n));
    const open = await act(owner).checkout_status(1n);
    assert.equal(open.state, "Open");
    assert.equal(open.url, session.url);
    await assert.rejects(worker.create(1n));
    session.payment_status = "paid";
    session.status = "complete";
    await event();
    await event();
    assert.equal((await act(owner).checkout_status(1n)).state, "Paid");
    const ads=await act(other).active_placements("old");
    assert.equal(ads.length,1);
    await auth.setPro(false);
    assert.deepEqual(await act(other).active_placements("old"),[]);
    await auth.setPro(true);
    assert.equal(ads[0].tier,"gold");
    assert.equal(ads[0].name,"Example");
    assert.deepEqual(await act(other).active_placements("unrelated"),[]);
    await act(admin).review_brand(brandRow,false);
    assert.deepEqual(await act(other).active_placements("old"),[]);
    await act(admin).review_brand(brandRow,true);
    await assert.rejects(worker.refundApproved(1n));
    await assert.rejects(act(owner).approve_test_refund(1n, 4n, session.id));
    assert.equal((await pilotReport(reporting)).sandbox.paidFeeCents, 1001n);
    assert.equal((await pilotReport(reporting)).sandbox.clubShareCents, 10005n);
    charge.disputed = true;
    await worker.reconcile(1n);
    assert.equal((await act(owner).checkout_status(1n)).state, "Disputed");
    assert.deepEqual(await act(other).active_placements("old"),[]);
    await assert.rejects(act(admin).approve_test_refund(1n, 4n, session.id));
    assert.equal((await pilotReport(reporting)).sandbox.paidFeeCents, 0n);
    charge.disputed = false;
    await worker.reconcile(1n);
    assert.deepEqual(await act(other).active_placements("old"),ads);
    await pic.advanceTime(31 * 86400000);
    await pic.tick();
    assert.deepEqual(await act(other).active_placements("old"),[]);
    await act(admin).approve_test_refund(1n, 4n, session.id);
    await worker.refundApproved(1n);
    await event();
    await assert.rejects(worker.refundApproved(1n));
    assert.equal(requests.length, 2);
    assert.equal(requests[1].body.refund_application_fee, true);
    assert.equal(requests[1].body.reverse_transfer,true);
    assert.equal((await act(owner).checkout_status(1n)).state, "Refunded");
    assert.deepEqual(await act(other).active_placements("old"),[]);
    const logs = await act(admin).settlement_log(0n);
    assert.equal(logs.at(-1).refunded, 11006n);
    assert.equal(logs.at(-1).feeReturned, 1001n);
    await assert.rejects(act(owner).settlement_log(0n));
    await act(other).club_package_net("old", 0n, 0n, {
      create: { ...offer, title: "Silver" },
    });
    await act(admin).review_package(2n, 1n, true);
    await act(owner).reserve_package(2n, 2n, "1");
    await pic.advanceTime(901000);
    await pic.tick();
    await signed.expire_checkout(2n, 2n, "");
    assert.equal((await act(other).package_catalog("old"))[1].state, "Review");
    console.log(
      "Integrated checkout, signed replay, disputes, operator refund and expiry passed",
    );
    assert.equal(
      (await act(owner).package_orders("1"))[0].reference[0],
      "cs_test_a",
    );
    console.log(
      "Package review, immutable pricing, fee rounding, reservation and test receipts passed",
    );
    const target = {
      name: "Club",
      sport: "Football",
      region: "WA",
      club: "",
      existing: true,
      campaign: "ignored",
    };
    const details = {
      amountMinor: 50000n,
      currency: "AUD",
      renewal: "2027-01-01",
    };
    const change = (who, op, key = 1, rev = 1) =>
      act(who).portfolio("1", BigInt(key), BigInt(rev), op);
    await change(owner, { add: { target, details } });
    await assert.rejects(
      change(owner, {
        add: { target: { ...target, name: " CLUB " }, details },
      }),
    );
    await assert.rejects(change(other, { list: null }));
    const { token } = await change(owner, { issue: null });
    assert.equal(token.length, 96);
    const info = await act(other).respond(token, { inspect: null });
    assert.deepEqual(info, { sponsor: "Example", name: "Club", club: "" });
    await assert.rejects(act(owner).respond(token, { accept: "old" }));
    await assert.rejects(act(other).respond(token, { accept: "wrong" }));
    await act(other).respond(token, { accept: "old" });
    await assert.rejects(act(other).respond(token, { accept: "old" }));
    assert.equal(
      (await change(owner, { list: null })).items[0].receipt[0].acquired,
      false,
    );
    await change(owner, {
      add: {
        target: { ...target, name: "New Club", existing: false },
        details,
      },
    });
    const link = await change(owner, { issue: null }, 2);
    await act(other).respond(link.token, { start: null });
    await pic.advanceTime(2500);
    await pic.tick();
    await auth.create();
    await act(other).respond(link.token, { accept: "new" });
    await assert.rejects(act(other).referral_report(0n));
    const report = await act(admin).referral_report(0n);
    assert.equal(report[1].receipt[0].acquired, true);
    assert.equal(report[1].campaign, "pilot");
    await change(owner, {
      add: { target: { ...target, name: "Third" }, details },
    });
    const old = await change(owner, { issue: null }, 3);
    const fresh = await change(owner, { issue: null }, 3, 2);
    await assert.rejects(act(other).respond(old.token, { inspect: null }));
    await change(owner, { cancel: null }, 3, 3);
    await assert.rejects(act(other).respond(fresh.token, { inspect: null }));
    const expiring = await change(owner, { issue: null }, 3, 4);
    await pic.advanceTime(8 * 86400000);
    await pic.tick();
    await assert.rejects(act(other).respond(expiring.token, { inspect: null }));
    await pic.upgradeCanister({
      upgradeModeOptions: {
        skip_pre_upgrade: [],
        wasm_memory_persistence: [{ keep: null }],
      },
      canisterId: businessId,
      wasm,
      arg,
      sender: principal(admin),
    });
    assert.equal(await act(owner).is_live(), false);
    assert.equal((await act(owner).checkout_status(1n)).state, "Refunded");
    assert.deepEqual(await act(other).active_placements("old"),[]);
    assert.equal((await change(owner, { list: null })).items.length, 3);
    assert.deepEqual(
      (await act(admin).referral_report(0n)).slice(0, 2),
      report,
    );
    await assert.rejects(act(other).respond(link.token, { inspect: null }));
    const summary = await pilotReport(reporting, {
      campaigns: ["pilot"],
      activeClubs: ["new"],
    });
    assert.equal(summary.campaigns[0].acquired, 1);
    assert.equal(summary.referrals.active, 1);
    assert.equal(summary.sandbox.expired, 1);
    assert.equal(summary.sandbox.refunded, 1);
    assert.equal(summary.sandbox.returnedFeeCents, 1001n);
    assert.equal(summary.sandbox.paidFeeCents, 0n);
    console.log("Controller report, referral and upgrade tests passed");
    await auth.setPro(false);
    const offline = {...offer,title:"Club · Local jerseys"};
    const slot = await act(other).club_package_net("old",0n,0n,{create:offline});
    await assert.rejects(act(other).club_package_net("old",slot.id,1n,{edit:offer}));
    await act(admin).review_package(slot.id,1n,true);
    const seller = () => act(other);
    assert.deepEqual(await seller().request_targets("old"),[{key:1n,name:"Example"}]);
    await assert.rejects(act(owner).request_targets("old"));
    await assert.rejects(seller().payment_lines("old","1"));
    await assert.rejects(seller().payment_requests("","1"));
    await assert.rejects(act(owner).payment_lines("old",""));
    await assert.rejects(seller().request_payment(slot.id,2n,2n,14n));
    await assert.rejects(seller().request_payment(slot.id,2n,1n,0n));
    await seller().request_payment(slot.id,2n,1n,14n);
    await assert.rejects(seller().request_payment(slot.id,2n,1n,14n));
    assert(!(await act(owner).package_catalog("")).some(l=>l.id===slot.id));
    await assert.rejects(act(owner).reserve_package(slot.id,2n,"1"));
    await assert.rejects(seller().close_request(slot.id,3n,"1"));
    await act(owner).close_request(slot.id,3n,"1");
    assert.equal((await seller().payment_requests("old","")).length,0);
    await act(admin).review_package(slot.id,4n,true);
    await seller().request_payment(slot.id,5n,1n,1n);
    assert.equal((await act(owner).payment_requests("","1"))[0].overdue,false);
    await assert.rejects(seller().request_reminders("1",[true]));
    assert.equal(await act(owner).request_reminders("1",[]),false);
    const tickReminder=async minutes=>{await pic.advanceTime(minutes*60000);await pic.tick(12);return act(owner).test_reminder()};
    if (simulate) assert.equal(await tickReminder(6),"none");
    assert.equal(await act(owner).request_reminders("1",[true]),true);
    if (simulate) {
      assert.equal(await tickReminder(6),"soon1retry");
      assert.equal(await tickReminder(6),"soon1retry");
      assert.equal(await tickReminder(16),"soon2sent");
      assert.equal(await tickReminder(30),"soon2sent");
    }
    await pic.advanceTime(2*86400000);
    await pic.tick();
    assert.equal((await seller().payment_requests("old",""))[0].overdue,true);
    if (simulate) assert.equal(await tickReminder(6),"late1retry");
    const rule=I.Record({bps:I.Nat,minimum:I.Nat,maximum:I.Opt(I.Nat),payments:I.Bool,version:I.Nat});
    const feesFor = who=>{
      const client=pic.createActor({canisterId:businessId,idlFactory:()=>I.Service({
        set_fee_admins:I.Func([I.Vec(I.Principal)],[],[]),
        update_fees:I.Func([rule],[rule],[]),
        sponsorship_fees:I.Func([],[rule],[]),
        fee_history:I.Func([],[I.Vec(I.Record({policy:rule,by:I.Principal,at:I.Int}))],[]),
        club_package_net:I.Func([t,I.Nat,I.Nat,I.Variant({create:offerType}),I.Opt(I.Nat)],[listing],[])
      })});
      client.setIdentity(who);
      return client;
    };
    const editor=feesFor(manager);
    const original=await editor.sponsorship_fees();
    assert.equal(original.bps,1000n);
    await assert.rejects(editor.set_fee_admins([principal(manager)]));
    await assert.rejects(editor.update_fees(original));
    await feesFor(admin).set_fee_admins([principal(manager)]);
    await assert.rejects(editor.update_fees({...original,minimum:300n,maximum:[200n]}));
    const paused=await editor.update_fees({...original,bps:525n,payments:false,maximum:[250n]});
    await assert.rejects(editor.update_fees(original));
    await assert.rejects(act(owner).reserve_package(slot.id,6n,"1"));
    const capped=await editor.update_fees({...paused,payments:true});
    const create=version=>feesFor(other).club_package_net("old",0n,0n,{create:{...offline,title:"Club · Policy "+version}},[version]);
    await assert.rejects(create(0n));
    assert.equal((await create(capped.version)).fee,250n);
    const floor=await editor.update_fees({...capped,minimum:900n,maximum:[]});
    assert.equal((await create(floor.version)).fee,900n);
    const free=await editor.update_fees({...floor,bps:0n,minimum:0n});
    assert.equal((await create(free.version)).fee,0n);
    assert.equal((await editor.fee_history()).length,4);
    await feesFor(admin).set_fee_admins([]);
    await assert.rejects(editor.fee_history());
    await assert.rejects(editor.update_fees(free));
    await act(owner).reserve_package(slot.id,6n,"1");
    await assert.rejects(seller().close_request(slot.id,6n,""));
    await assert.rejects(act(owner).reserve_package(slot.id,6n,"1"));
    assert.deepEqual(await seller().payment_requests("old",""),[]);
    assert.deepEqual((await signed.sandbox_order(slot.id)).destination,[true]);
    await signed.begin_checkout(slot.id,6n,"acct_example");
    await signed.bind_checkout(slot.id,6n,"cs_test_club","https://checkout.stripe.com/c/pay/cs_test_club");
    await signed.sandbox_receipt(slot.id,"cs_test_club",11006n,1001n);
    assert.equal((await act(owner).checkout_status(slot.id)).state,"Paid");
    const paidLine=(await seller().payment_lines("old","")).find(l=>l.id===slot.id);
    assert.equal(paidLine.state,"Paid");
    assert.equal(paidLine.fee,1001n);
    if (simulate) assert.equal(await tickReminder(20),"late1retry");
    assert.equal(await act(owner).request_reminders("1",[false]),false);
    assert.deepEqual((await act(owner).payment_lines("","1")).find(l=>l.id===slot.id),paidLine);
    console.log("Private request, access boundaries, decline, overdue and payment lines passed");
    await auth.setPro(true);
    assert.deepEqual(await act(other).active_placements("old"),[]);
    console.log("Free club payment without app placement passed");
    const account = principal(manager).toText();
    await run(owner, { invite: { account, role: { manager: null } } }, 3);
    assert.deepEqual((await run(manager))[0].profile, []);
    await assert.rejects(run(manager, { edit: p }, 4));
    await run(manager, { accept: null }, 4);
    await assert.rejects(
      run(manager, { edit: { ...p, contact: "other@example.invalid" } }, 5),
    );
    await run(manager, { edit: { ...p, name: "Edited" } }, 5);
    await assert.rejects(run(owner, { remove: account }, 5));
    await run(owner, { remove: account }, 6);
    assert.deepEqual(await run(manager), []);
    assert.equal(
      (
        await run(owner, { edit: { ...p, contact: "next@example.invalid" } }, 7)
      )[0].verified,
      false,
    );
    await run(owner, { request_code: null }, 8);
    await act(verifier).issue_code("1", code);
    await pic.advanceTime(901000);
    await pic.tick();
    await assert.rejects(run(owner, { verify: code }, 8));
    await run(owner, { request_code: null }, 8);
    await act(verifier).issue_code("1", code);
    for (let i = 0; i < 5; i++) await run(owner, { verify: "wrong" }, 8 + i);
    await assert.rejects(run(owner, { verify: code }, 13));
    await auth.suspend();
    await assert.rejects(run(owner));
    await act(admin).configure(false, []);
    await assert.rejects(run(owner));
    console.log(
      "Business preview, identity, verification, grants, isolation and shutdown passed",
    );
  } finally {
    await pic?.tearDown();
    await server.stop();
  }
}
module.exports = {mock, idlFactory};
if (require.main === module) test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
