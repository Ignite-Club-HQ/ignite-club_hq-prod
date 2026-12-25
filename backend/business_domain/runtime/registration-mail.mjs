// Set only the public canister binding. Never read or log secret values.
import inventory from './edge-inventory.json' with {type:"json"};
const ref="yabcfiuntwqjwvschnji";
const id="cqb7g-hyaaa-aaac5-aaera-cai";
const env=process.env;
async function request(path,body) {
  const r=await fetch("https://api.supabase.com/v1/projects/"+ref+"/"+path,{
    method:body?"POST":"GET",redirect:"error",signal:AbortSignal.timeout(20000),
    headers:{Authorization:"Bearer "+env.SUPABASE_ACCESS_TOKEN,"Content-Type":"application/json"},
    body:body&&JSON.stringify(body)
  });
  if(!r.ok) throw Error();
  if(!body) return r.json();
}
async function enable() {
  if(env.GITHUB_REF!=="refs/heads/prod" || env.GITHUB_EVENT_NAME!=="workflow_dispatch" ||
     env.CONFIRM!=="OPEN REGISTRATION ONLY" || env.PROD_REF!==ref || !env.SUPABASE_ACCESS_TOKEN) throw Error();
  const active=(await request("functions")).filter(f=>f.status==="ACTIVE");
  // Supabase increments every version when a project secret changes.
  if(active.length!==inventory.length || !inventory.every(x=>active.some(f=>
    f.slug===x.slug && f.verify_jwt===x.verify_jwt && f.ezbr_sha256===x.ezbr_sha256))) throw Error();
  const names=new Set((await request("secrets")).map(s=>s.name));
  if(names.has("IGNITE_MARKETPLACE_RELEASE") || !names.has("RESEND_API_KEY") ||
     !names.has("ICP_EMAIL_FROM")) throw Error();
  if(!names.has("IGNITE_MAIL_RELEASE")) await request("secrets",[{name:"IGNITE_MAIL_RELEASE",value:id}]);
  for(let i=0;i<12;i++){
    const status=await fetch("https://"+ref+".supabase.co/functions/v1/ignite-marketplace/contact",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(8000)
    });
    if(status.status===400) return;
    await new Promise(resolve=>setTimeout(resolve,5000));
  }
  throw Error();
}
enable().catch(()=>{console.error("Contact endpoint not ready. Registration remains on hold.");process.exitCode=1;});
