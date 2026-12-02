import { HttpAgent, Actor } from '@icp-sdk/core/agent';
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import { idlFactory } from './src/lab/generated-contracts/pii_access_control/declarations/pii_access_control.did.js';
const id = Ed25519KeyIdentity.generate();
const agent = await HttpAgent.create({ host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', identity: id });
const j = x => JSON.stringify(x, (k, v) => typeof v === 'bigint' ? v.toString() : (v && v._isPrincipal ? v.toText() : v));
for (const c of process.argv.slice(2)) {
  const a = Actor.createActor(idlFactory, { agent, canisterId: c });
  try { console.log(c, 'lifecycle', j(await a.read_private_club_name_lifecycle(id.getPrincipal(), '11111111-2222-4333-8444-555555555555', []))); } catch (e) { console.log(c, 'err', String(e).slice(0,300)); }
}
