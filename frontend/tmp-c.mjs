import { HttpAgent, Actor } from '@icp-sdk/core/agent';
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import { idlFactory } from './src/lab/generated-contracts/club_domain/declarations/club_domain.did.js';
const id = Ed25519KeyIdentity.generate();
const agent = await HttpAgent.create({ host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', identity: id });
const j = x => JSON.stringify(x, (k, v) => typeof v === 'bigint' ? v.toString() : (v && v._isPrincipal ? v.toText() : v));
for (const c of ['fndr2-iyaaa-aaac5-aaeda-cai','ggvhz-oaaaa-aaac5-aaejq-cai']) {
  const a = Actor.createActor(idlFactory, { agent, canisterId: c });
  try { const r = await a.list_clubs(...JSON.parse(process.argv[2])); console.log(c, j(r).slice(0,1500)); } catch (e) { console.log(c, 'err', String(e).slice(0,300)); }
}
