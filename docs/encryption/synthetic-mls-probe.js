import {createApplicationMessage,createCommit,createGroup,joinGroup,processPrivateMessage,getCiphersuiteImpl,getCiphersuiteFromName,defaultCapabilities,defaultLifetime,emptyPskIndex,generateKeyPackage,encodeMlsMessage,decodeMlsMessage,zeroOutUint8Array} from 'ts-mls';
const start=performance.now();
const impl=await getCiphersuiteImpl(getCiphersuiteFromName('MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519'));
// Synthetic basic credentials ONLY, not verified Ignite identities.
const text=new TextEncoder();
const make=label=>generateKeyPackage({credentialType:'basic',identity:text.encode(label)},defaultCapabilities(),defaultLifetime,[],impl);
const [alice,bob,eve]=await Promise.all([make('synthetic-a'),make('synthetic-b'),make('synthetic-outsider')]);
const groupId=text.encode('synthetic-feasibility-only');
let a=await createGroup(groupId,alice.publicPackage,alice.privatePackage,[],impl);
const added=await createCommit({state:a,cipherSuite:impl},{extraProposals:[{proposalType:'add',add:{keyPackage:bob.publicPackage}}]});a=added.newState;
added.consumed.forEach(zeroOutUint8Array);
if(!added.welcome)throw Error('No welcome');
let b=await joinGroup(added.welcome,bob.publicPackage,bob.privatePackage,emptyPskIndex,impl,a.ratchetTree);
const outsider=await createGroup(groupId,eve.publicPackage,eve.privatePackage,[],impl);
const setupMs=performance.now()-start;
const times=[];let outsiderDenied=false,tamperDenied=false,replayDenied=false;let wireBytes=0;
for(let i=0;i<60;i++){
 const plain=text.encode(`Synthetic message ${i}: `+'x'.repeat(480));const s=performance.now();
 const sent=await createApplicationMessage(a,plain,impl);a=sent.newState;sent.consumed.forEach(zeroOutUint8Array);
 const bytes=encodeMlsMessage({privateMessage:sent.privateMessage,wireformat:'mls_private_message',version:'mls10'});wireBytes+=bytes.length;
 const tuple=decodeMlsMessage(bytes,0);const msg=tuple?.[0];if(!msg||msg.wireformat!=='mls_private_message')throw Error('Wrong message');
 if(i===59){
  try{await processPrivateMessage(outsider,msg.privateMessage,emptyPskIndex,impl);}catch{outsiderDenied=true;}
  const bad=bytes.slice();bad[bad.length-1]^=1;
  try{const decoded=decodeMlsMessage(bad,0)?.[0];if(!decoded||decoded.wireformat!=='mls_private_message')throw Error('Invalid');await processPrivateMessage(b,decoded.privateMessage,emptyPskIndex,impl);}catch{tamperDenied=true;}
 }
 const read=await processPrivateMessage(b,msg.privateMessage,emptyPskIndex,impl);if(read.kind==='newState')throw Error('Not application text');
 if(new TextDecoder().decode(read.message)!==new TextDecoder().decode(plain))throw Error('Roundtrip mismatch');
 b=read.newState;read.consumed.forEach(zeroOutUint8Array);times.push(performance.now()-s);
 if(i===59){try{await processPrivateMessage(b,msg.privateMessage,emptyPskIndex,impl);}catch{replayDenied=true;}}
}
if(!outsiderDenied||!replayDenied||!tamperDenied)throw Error('Negative crypto check failed');
const sorted=times.toSorted((x,y)=>x-y);const p=q=>sorted[Math.ceil(sorted.length*q)-1];
window.probeResult={library:'ts-mls@1.6.4',productionApproved:false,syntheticOnly:true,messages:60,setupMs,p50RoundtripCryptoMs:p(.5),p95RoundtripCryptoMs:p(.95),meanWireBytes:wireBytes/60,outsiderDenied,replayDenied,tamperDenied,vetKeyCalls:0};
document.body.textContent='Synthetic MLS feasibility: 60 messages opened; outsider, replay and tamper checks refused. '+JSON.stringify(window.probeResult);
