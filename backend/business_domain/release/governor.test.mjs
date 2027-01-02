import {readFileSync} from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,verify} from "node:crypto";
import {IDL as I} from "@icp-sdk/core/candid";
import {Ed25519KeyIdentity} from "@icp-sdk/core/identity";
import {identityFromPem} from "../../../scripts/prod-connection-check.mjs";
import {capacity,guard,signer,upgrade,windowRun,bindings} from "./governor.mjs";
import {hash,ledger,sweep,endpoints} from "./evidence.mjs";
import {target} from "./maintenance.mjs";
import pins from "./request-pins.json" with {type:"json"};

const env={RELEASE_ROUTE:"requests",
  GITHUB_WORKFLOW_REF:"Ignite-Club-HQ/ignite-club_hq-prod/.github/workflows/marketplace-maintenance.yml@refs/heads/prod",
  GITHUB_REF:"refs/heads/prod",GITHUB_EVENT_NAME:"workflow_dispatch",GITHUB_RUN_ATTEMPT:"1",
  GITHUB_SHA:"a".repeat(40),REVIEWED_SHA:"a".repeat(40),PROD_REF:"yabcfiuntwqjwvschnji",
  CONFIRM:"CHECK PACKAGE SIGNING",SUPABASE_ACCESS_TOKEN:"fixture"
};
test("reject branch, workflow, project, SHA, action and replay drift",()=>{
  assert.equal(guard(env),false);
  for(const key of Object.keys(env)) assert.throws(()=>guard({...env,[key]:""}));
  const apply={...env,CONFIRM:"PAUSE UPGRADE AND REOPEN VERIFIED PACKAGES"};
  assert.throws(()=>guard(apply));
  assert.throws(()=>guard({...apply,APP_READY:"true"}));
  assert.equal(guard({...apply,APP_READY:"true",PREFLIGHT_RUN:"123456789"}),true);
});
test("ephemeral signing round-trip, unrelated governor and controller set rejected",async()=>{
  const {privateKey,publicKey}=generateKeyPairSync("ed25519");
  const pem=privateKey.export({type:"pkcs8",format:"pem"});
  const key=identityFromPem(pem,{Ed25519KeyIdentity});
  const msg=Buffer.from("local rehearsal only");
  assert(verify(null,msg,publicKey,Buffer.from(await key.sign(msg))));
  assert.throws(()=>signer(pem),/Governor mismatch/);
  assert.throws(()=>bindings(new Map([["controllers",[key.getPrincipal()]],["module_hash",pins.previous]]),pins.previous));
});
test("decode the actual candidate upgrade envelope without transport",async()=>{
  const dir=process.env.RUNNER_TEMP+"/marketplace-build";
  let calls=0;
  for(const route of ["requests","recovery"]) {
    const {candidate}=releasePair(route);
    await upgrade({},dir,candidate,(_,options)=>{
      assert.equal(options.canisterId,"s53an-5aaaa-aaac5-aaaaa-cai");
      return {proxy:async req=>{
        calls++;
        assert.equal(req.method,"install_code");
        assert.equal(req.canister_id.toText(),"aaaaa-aa");
        assert.equal(req.cycles,0n);
        const bytes=I.Vec(I.Nat8);
        const mode=I.Variant({upgrade:I.Opt(I.Record({skip_pre_upgrade:I.Opt(I.Bool),
          wasm_memory_persistence:I.Opt(I.Variant({keep:I.Null,replace:I.Null}))}))});
        const [payload]=I.decode([I.Record({mode,canister_id:I.Principal,wasm_module:bytes,arg:bytes})],req.args);
        assert.equal(payload.canister_id.toText(),target);
        assert.deepEqual(payload.mode,{upgrade:[{skip_pre_upgrade:[false],wasm_memory_persistence:[{keep:null}]}]});
        assert.equal(hash(payload.wasm_module),candidate);
        const [identity,worker]=I.decode([I.Principal,I.Principal],payload.arg);
        assert.equal(identity.toText(),"fyeax-jqaaa-aaac5-aaeaq-cai");
        assert(worker.isAnonymous());
        return {Ok:{result:[]}};
      }};
    },route);
  }
  assert.equal(calls,2);
  await assert.rejects(upgrade({},dir,releasePair("recovery").candidate),{code:"ERR_ASSERTION"});
  await assert.rejects(upgrade({},dir,pins.previous));
  const intermediate = JSON.parse(readFileSync(new URL("./pins.json", import.meta.url)));
  await assert.rejects(upgrade({},dir,intermediate.previous));
  await assert.rejects(upgrade({},dir,intermediate.candidate));
});
function fixture(){
  const state={open:true,hash:pins.previous,writes:[],journal:[],catalogue:[{id:1n,revision:2n}]};
  const principal=s=>({toText:()=>s});
  const io={
    actor:{
      marketplace_status:async()=>({production:true,open:state.open}),
      is_live:async()=>state.open,registration_only:async()=>false,
      deployment_status:async()=>({mailConfigured:true,identityService:principal("fyeax-jqaaa-aaac5-aaeaq-cai"),
        clubs:["fndr2-iyaaa-aaac5-aaeda-cai","ggvhz-oaaaa-aaac5-aaejq-cai"].map(principal)}),
      settlement_log:async()=>state.journal,published_packages:async()=>state.open?state.catalogue:[],
      configure:async(value,list)=>{assert.deepEqual(list,[]);state.open=value;state.writes.push(value)}
    },
    verify:async(id,hash)=>{assert.equal(id,target);assert.equal(hash,state.hash)},
    install:async()=>{assert(!state.open);state.writes.push("upgrade");state.hash=pins.candidate},
    snapshot:async()=>({idHash:"a".repeat(64),bytes:"10",taken:"42"}),fresh:async()=>true,health:async()=>{},refresh:async()=>{},record:()=>{}
  };
  return {state,io};
}
test("preflight never changes gates, release orders operations once",async()=>{
  const {state,io}=fixture();
  await windowRun(io,false);
  assert.deepEqual(state.writes,[]);
  await windowRun(io,true);
  assert.deepEqual(state.writes,[false,"upgrade",true]);
  await assert.rejects(windowRun(io,true));
  assert.equal(state.writes.length,3);
});
test("unresolved orders block pause, draining rechecks ledger across pages",async()=>{
  const {state,io}=fixture();
  state.journal=[{id:1n,state:"Open"}];
  await assert.rejects(windowRun(io,true));
  assert.deepEqual(state.writes,[]);
  const rows=Array.from({length:50},(_,i)=>({id:BigInt(i),state:"Paid"}));
  await assert.rejects(ledger({settlement_log:async offset=>offset?state.journal:rows}));
});
test("failed or ambiguous operations never retry automatically",async()=>{
  const {state,io}=fixture();
  io.install=async()=>{state.writes.push("uncertain");throw Error()};
  await assert.rejects(windowRun(io,true));
  assert.deepEqual(state.writes,[false,"uncertain"]);
});
test("catalogue or worker drift closes checkout",async()=>{
  for(const fail of [true,false]){
    const {state,io}=fixture();
    io.refresh=async()=>{if(fail) throw Error();state.catalogue=[]};
    await assert.rejects(windowRun(io,true));
    assert.deepEqual(state.writes,[false,"upgrade",true,false]);
  }
});
test("no authenticated sweep is triggered and logs must be fresh and successful",async()=>{
  const now=Date.now();
  const log=(status_code,timestamp)=>async(url,opts)=>{
    assert.equal(url.hostname,"api.supabase.com");
    assert(url.pathname.endsWith("/analytics/endpoints/logs"));
    const sql=url.searchParams.get("sql");
    assert(sql.includes("toUnixTimestamp64Micro(timestamp) as observed_us"));
    assert(sql.includes("order by timestamp desc limit 1"));
    assert(!sql.includes("= 204"));
    assert(!opts.method || opts.method==="GET");
    return {ok:true,json:async()=>({result:[{status_code:String(status_code),observed_us:String(timestamp)}]})};
  };
  assert(await sweep("fixture",now-1000,log(204,now*1000),now));
  await assert.rejects(sweep("fixture",now-1000,log(204,(now-2000)*1000),now));
  await assert.rejects(sweep("fixture",now-1000,log(503,now*1000),now));
  await assert.rejects(endpoints(async url=>({status:url.endsWith("/destination")?503:url.endsWith("/sweep")?401:400})),/Unexpected worker gate/);
  await endpoints(async(url,options)=>{
    assert(!options.headers && !options.body);
    return {status:url.endsWith("/sweep")?401:400};
  });
});

test("check the scheduled sweep before the unsigned probe and block missing evidence",async()=>{
  const {state,io}=fixture();
  let last=204;
  io.health=async()=>{last=401};
  io.fresh=async()=>last===204;
  await windowRun(io,false);
  assert.equal(last,401);
  await assert.rejects(windowRun(io,true),/No recent scheduled sweep/);
  assert.deepEqual(state.writes,[]);
});

test("capacity reads only the pinned marketplace and refuses missing evidence",async()=>{
  const fake=(_idl,options)=>({proxy:async req=>{
    assert.equal(options.canisterId,"s53an-5aaaa-aaac5-aaaaa-cai");
    assert.equal(req.method,"canister_status");
    assert.equal(req.cycles,0n);
    assert.equal(req.canister_id.toText(),"aaaaa-aa");
    const [payload]=I.decode([I.Record({canister_id:I.Principal})],req.args);
    assert.equal(payload.canister_id.toText(),target);
    const status=I.Record({memory_size:I.Nat,cycles:I.Nat,idle_cycles_burned_per_day:I.Nat,
      settings:I.Record({wasm_memory_limit:I.Nat,freezing_threshold:I.Nat}),extra:I.Text});
    return {Ok:{result:I.encode([status],[{memory_size:100n,cycles:2n**60n,
      idle_cycles_burned_per_day:10n,settings:{wasm_memory_limit:500n,freezing_threshold:30n},extra:"omit"}])}};
  }});
  assert.deepEqual(await capacity({},fake),{memoryBytes:"100",cycles:String(2n**60n),
    dailyIdleBurn:"10",wasmLimit:"500",freezeSeconds:"30"});
  await assert.rejects(capacity({},()=>({proxy:async()=>({Err:null})})));
});

import {checkpoint,snapshotClient} from "./checkpoint.mjs";
import {releasePair} from "./maintenance.mjs";

test("checkpoint targets only the marketplace and requires fresh, confirmed metadata",async()=>{
  const bytes=I.Vec(I.Nat8);
  const type=I.Record({id:bytes,total_size:I.Nat64,taken_at_timestamp:I.Nat64});
  const row={id:Uint8Array.of(1,2),total_size:10n,taken_at_timestamp:42n};
  function mock(before,after){
    let i=0;
    return snapshotClient({update:async (id,req)=>{
      assert.equal(id.toText(),"aaaaa-aa");
      assert.equal(req.effectiveTarget.canisterId.toText(),target);
      const take=++i===2;
      assert.equal(req.methodName,take?"take_canister_snapshot":"list_canister_snapshots");
      const fields=take?{replace_snapshot:I.Opt(bytes),uninstall_code:I.Opt(I.Bool)}:{};
      const [arg]=I.decode([I.Record({canister_id:I.Principal,...fields})],req.arg);
      assert.equal(arg.canister_id.toText(),target);
      if(take){
        assert.deepEqual(arg.replace_snapshot,[]);
        assert.deepEqual(arg.uninstall_code,[false]);
      }
      return {reply:I.encode([take?type:I.Vec(type)],[take?row:i===1?before:after])};
    }});
  }
  assert.deepEqual(await checkpoint(mock([],[row])),{idHash:hash(row.id),bytes:"10",taken:"42"});
  await assert.rejects(checkpoint(mock([row],[row])),/reused/);
  await assert.rejects(checkpoint(mock([],[])),/not confirmed/);
  await assert.rejects(checkpoint(mock([],[{...row,total_size:11n}])),/not confirmed/);
  await assert.rejects(checkpoint(snapshotClient({update:async()=>{throw Error("refused")}})),/refused/);
});

test("no installation after missing checkpoint, gate drift or settlement drift",async()=>{
  for(const issue of ["missing","invalid","unknown","ledger","opened"]){
    const {state,io}=fixture();
    io.snapshot=async()=>{
      assert(!state.open);
      if(issue==="invalid") return {};
      if(issue==="missing") throw Error("no snapshot");
      if(issue==="unknown") state.hash="unknown";
      if(issue==="opened") state.open=true;
      if(issue==="ledger") state.journal.push({id:1n,state:"Paid"});
      return {idHash:"a".repeat(64),bytes:"10",taken:"42"};
    };
    await assert.rejects(windowRun(io,true));
    assert(!state.writes.includes("upgrade"));
  }
});

test("recovery only starts on the reviewed request module",async()=>{
  const {state,io}=fixture();
  const pair=releasePair("recovery");
  assert.equal(pair.previous,pins.candidate);
  assert.throws(()=>releasePair("rollback"));
  io.route="recovery";
  await assert.rejects(windowRun(io,true));
  assert.deepEqual(state.writes,[]);
  state.hash=pair.previous;
  io.install=async()=>{assert(!state.open);state.hash=pair.candidate};
  await windowRun(io,true);
  assert.equal(state.hash,pair.candidate);
  assert(state.open);
  await assert.rejects(windowRun(io,true));
});

test("ambiguous reopen acknowledgement triggers a protective close",async()=>{
  const {state,io}=fixture();
  const configure=io.actor.configure;
  io.actor.configure=async(open,list)=>{
    await configure(open,list);
    if(open) throw Error("lost acknowledgement");
  };
  await assert.rejects(windowRun(io,true),/lost acknowledgement/);
  assert.deepEqual(state.writes,[false,"upgrade",true,false]);
  assert.equal(state.open,false);
});
