import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const KEY = 'legal_document_release';
const PREVIOUS_RELEASE = '2026-11-13';
// The owner's approval binds this date to the reviewed Terms and Privacy pair.
const APPROVED_RELEASE = '2026-12-21';
const DEV_GROUPS = ['him2v-zqaaa-aaac5-aadta-cai', 'ed2mw-7iaaa-aaac5-aadzq-cai'];

export async function reconcileLegalRelease(actors, mode) {
  if (mode !== 'check' && mode !== 'publish') throw Error('Choose check or publish');
  if (actors.length !== DEV_GROUPS.length) throw Error('Both pinned DEV groups are required');

  const read = () => Promise.all(actors.map(async actor => {
    const [value] = await actor.get_app_config(KEY);
    if (value !== PREVIOUS_RELEASE && value !== APPROVED_RELEASE) {
      throw Error('An OpenCloud DEV group has an unexpected legal release');
    }
    return value;
  }));
  const before = await read();
  if (mode === 'check') return { before, after: before };

  for (let index = 0; index < actors.length; index++) {
    const current = await read();
    if (current[index] === APPROVED_RELEASE) continue;
    // If the update outcome is uncertain, stop. A later run reads both groups
    // before attempting anything and skips a group already at the target.
    const result = await actors[index].set_app_config(KEY, APPROVED_RELEASE);
    if (!('Ok' in result)) throw Error(`DEV group ${index + 1} refused the legal release`);
    const updated = await read();
    if (updated[index] !== APPROVED_RELEASE) {
      throw Error(`DEV group ${index + 1} did not confirm the approved release`);
    }
  }
  const after = await read();
  if (!after.every(value => value === APPROVED_RELEASE)) throw Error('DEV groups disagree after publication');
  return { before, after };
}

async function run(mode) {
  if (mode !== 'check' && mode !== 'publish') throw Error('Choose check or publish');
  const { guard, MANAGEMENT_PROXY } = await import('./dev-auto.mjs');
  const config = JSON.parse(readFileSync('deploy/opencloud/dev.json'));
  const peer = JSON.parse(readFileSync('deploy/opencloud/prod.json'));
  guard({ config, peer, branch: process.env.GITHUB_REF_NAME });
  const ids = config.groups.map(group => group.canisterIds.club_domain);
  if (JSON.stringify(ids) !== JSON.stringify(DEV_GROUPS) || config.apiHost !== `https://${MANAGEMENT_PROXY}.icp.net`) {
    throw Error('Unexpected OpenCloud DEV group IDs or gateway');
  }

  const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
  const { HttpAgent, Actor } = require('@icp-sdk/core/agent');
  const { IDL } = require('@icp-sdk/core/candid');
  let identity;
  if (mode === 'publish') {
    const { identityFromPem } = await import('../prod-connection-check.mjs');
    const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
    const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
    identity = identityFromPem(readFileSync(process.env.GOVERNOR_PEM_FILE, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
    if (identity.getPrincipal().toText() !== config.controllers.governor) throw Error('Wrong DEV governor');
  }
  const agent = await HttpAgent.create({ host: config.apiHost, identity, shouldFetchRootKey: false });
  const idl = () => IDL.Service({
    get_app_config: IDL.Func([IDL.Text], [IDL.Opt(IDL.Text)], ['query']),
    set_app_config: IDL.Func([IDL.Text, IDL.Text], [IDL.Variant({ Ok: IDL.Null, Err: IDL.Text })], []),
  });
  const actors = ids.map(canisterId => Actor.createActor(idl, { agent, canisterId }));
  const result = await reconcileLegalRelease(actors, mode);
  console.log(JSON.stringify({ mode, approved: APPROVED_RELEASE, ...result }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run(process.argv[2]);
}
