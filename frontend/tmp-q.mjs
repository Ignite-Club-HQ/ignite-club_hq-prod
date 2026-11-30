import { HttpAgent, Actor } from '@icp-sdk/core/agent';
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import { Principal } from '@icp-sdk/core/principal';
import { idlFactory } from './src/lab/generated-contracts/pii_access_control/declarations/pii_access_control.did.js';
const id = Ed25519KeyIdentity.generate();
const other = Ed25519KeyIdentity.generate().getPrincipal().toText();
const agent = await HttpAgent.create({ host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', identity: id });
const a = Actor.createActor(idlFactory, { agent, canisterId: 'gpwmf-yiaaa-aaac5-aaeia-cai' });
const scope = { resource: '0daae828-b3f3-4185-8ebc-22684f5c2241', kind: 'club', authority: Principal.fromText('fndr2-iyaaa-aaac5-aaeda-cai'), profile_revision: 0n };
try { console.log('names', JSON.stringify(await a.get_private_profile_names_batch([other], scope))); } catch (e) { console.log('err', String(e).slice(0,400)); }
