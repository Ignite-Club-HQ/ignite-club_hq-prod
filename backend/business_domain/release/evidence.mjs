import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";

const project="yabcfiuntwqjwvschnji";
const worker="https://"+project+".supabase.co/functions/v1/ignite-marketplace/";
const api="https://api.supabase.com/v1/projects/"+project+"/analytics/endpoints/logs.all";
export const hash=value=>createHash("sha256").update(value).digest("hex");
const digest=rows=>hash(JSON.stringify(rows,(_,v)=>typeof v==="bigint"?v.toString():v));

export async function ledger(actor) {
  const rows=[],latest=new Map();
  for(let page=0;page<100;page++){
    const batch=await actor.settlement_log(BigInt(rows.length));
    assert(batch.length<=50);
    for(const entry of batch) {
      latest.set(entry.id,entry.state);
      rows.push(entry);
    }
    if(batch.length<50) {
      for(const state of latest.values()) assert(["Paid","Expired","Refunded"].includes(state),"Unresolved settlement");
      return digest(rows);
    }
  }
  throw Error("Journal exceeds reviewed window");
}
export async function catalogue(actor){
  return digest((await actor.published_packages()).map(x=>[x.id,x.revision]));
}
export async function endpoints(request=fetch){
  for(const [route,status] of [["contact",400],["connect",400],["sweep",401]]) {
    const result=await request(worker+route,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000)});
    assert.equal(result.status,status,"Unexpected worker gate");
  }
}

// Observe only the normal scheduled sweep. Never issue a sweep ticket or
// select headers, payment metadata or identities from the logs.
export async function sweep(token,since,request=fetch,now=Date.now()){
  assert(token && since<now && now-since<=305000);
  const url=new URL(api);
  url.searchParams.set("iso_timestamp_start",new Date(since).toISOString());
  url.searchParams.set("iso_timestamp_end",new Date(now).toISOString());
  url.searchParams.set("sql",`select timestamp, r.status_code as status_code
    from function_edge_logs as e cross join unnest(e.metadata) as m
    cross join unnest(m.request) as q cross join unnest(m.response) as r
    where q.method = 'POST' and q.pathname = '/functions/v1/ignite-marketplace/sweep'
    and timestamp > ${since*1000} order by timestamp desc limit 1`);
  const res=await request(url,{headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(10000)});
  assert(res.ok,"Sweep evidence unavailable");
  const data=await res.json();
  assert(!data.error && Array.isArray(data.result));
  if(!data.result.length) return false;
  const row=data.result[0];
  assert.equal(Number(row.status_code),204,"Worker sweep failed");
  const time=typeof row.timestamp==="string" && row.timestamp.includes("T")
    ? Date.parse(row.timestamp)*1000 : Number(row.timestamp);
  assert(Number.isSafeInteger(time) && time>since*1000 && time<=(now+1000)*1000,"Stale sweep");
  return true;
}
export async function awaitRefresh(token,after){
  const until=after+210000;
  while(Date.now()<until){
    await wait(10000);
    if(await sweep(token,after)) return;
  }
  throw Error("No fresh worker confirmation");
}
