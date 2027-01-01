import test from "node:test";
import assert from "node:assert/strict";
import pins from "./request-pins.json" with {type:"json"};
import {target,transition} from "./maintenance.mjs";
function fixture(){
  const state={hash:pins.previous,open:true,blocked:""};
  const principal=id=>({toText:()=>id});
  const io={
    actor:{
      marketplace_status:async()=>({production:true,open:state.open}),
      is_live:async()=>state.open,
      registration_only:async()=>false,
      deployment_status:async()=>({mailConfigured:true,identityService:principal("fyeax-jqaaa-aaac5-aaeaq-cai"),
        clubs:["fndr2-iyaaa-aaac5-aaeda-cai","ggvhz-oaaaa-aaac5-aaejq-cai"].map(principal)}),
      configure:async(open,preview)=>{assert.deepEqual(preview,[]);state.open=open}
    },
    verify:async(id,hash)=>{assert.equal(id,target);assert.equal(hash,state.hash)},
    ready:async(stage)=>stage!==state.blocked,
    upgrade:async(id,from,to)=>{await io.verify(id,from);assert(!state.open);state.hash=to}
  };
  return {state,run:a=>transition(a,io)};
}
const pause="PAUSE FOR PACKAGE UPGRADE",install="INSTALL WHILE CLOSED",open="REOPEN VERIFIED RELEASE";
test("only the expected open release can pause, only a drained closed release can install",async()=>{
  const {state,run}=fixture();
  await assert.rejects(run(install));
  state.blocked="drained";
  await assert.rejects(run(pause));
  assert(state.open);
  state.hash="unknown";
  state.blocked="";
  await assert.rejects(run(pause));
  assert(state.open);
  state.hash=pins.previous;
  await run(pause);
  state.blocked="checkpoint";
  await assert.rejects(run(install));
  assert.equal(state.hash,pins.previous);
  assert(!state.open);
});
test("failed worker or catalogue checks leave checkout closed",async()=>{
  const {state,run}=fixture();
  await run(pause);await run(install);
  for(const gate of ["restore","catalogue"]){
    state.blocked=gate;
    await assert.rejects(run(open));
    assert(!state.open);
  }
  state.blocked="";
  await run(open);
  assert(state.open);
  await assert.rejects(run("ROLL BACK BEFORE REOPEN"));
});
test("never downgrade to the actor without request storage",async()=>{
  const {state,run}=fixture();
  await run(pause);await run(install);
  await assert.rejects(run("ROLL BACK BEFORE REOPEN"));
  await assert.rejects(run("RESTORE PREVIOUS SERVICE"));
  assert.equal(state.hash,pins.candidate);
  assert(!state.open);
});
