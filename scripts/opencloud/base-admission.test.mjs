import {test} from 'node:test';
import assert from 'node:assert/strict';
import {basePlan} from './base-admission.mjs';
const config={environment:'opencloud-prod',groups:[{maxClubs:100,heapBudgetBytes:'1000'}]};
const base={id:'base',accepting:false,target_alias:config.environment,min_cycles:0n,
  heap_budget_bytes:1000n,max_clubs:100,assigned_clubs:1};
const g2={...base,id:'g2'};
const plan=(a=base,b=g2,heap=100n)=>basePlan({groups:[a,b],next_cursor:[]},config,heap,0n);
test('only open production base with available capacity',()=>{
  assert.deepEqual(plan(),{...base,accepting:true});
  assert.deepEqual(plan(plan()),plan());
  assert.equal(g2.accepting,false);
});
test('refuse wrong target, reserve opening, missing health and rollover thresholds',()=>{
  for(const delta of [{target_alias:'opencloud-dev'},{assigned_clubs:80},{max_clubs:200},{heap_budget_bytes:999n}])
    assert.throws(()=>plan({...base,...delta}));
  assert.throws(()=>plan(base,{...g2,accepting:true}));
  assert.throws(()=>plan(base,base));
  for (const heap of [0n,800n]) assert.throws(()=>plan(base,g2,heap));
});
