// Content-free, read-only DEV diagnostics using the existing governor in CI.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { identityFromPem } from '../prod-connection-check.mjs';
import { guard } from './dev-auto.mjs';
import { idlFactory } from '../../frontend/src/lab/bindings/identity_access/declarations/identity_access.did.js';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { HttpAgent, Actor, CanisterStatus } = require('@icp-sdk/core/agent');
const { Principal } = require('@icp-sdk/core/principal');
const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
const config = JSON.parse(fs.readFileSync(new URL('../../deploy/opencloud/dev.json', import.meta.url)));
const peer = JSON.parse(fs.readFileSync(new URL('../../deploy/opencloud/prod.json', import.meta.url)));
guard({ config, peer, branch: process.env.GITHUB_REF_NAME });
const identity = identityFromPem(fs.readFileSync(process.env.GOVERNOR_PEM_FILE, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
if (identity.getPrincipal().toText() !== config.controllers.governor) throw Error('Wrong DEV governor');
const agent = await HttpAgent.create({ host: config.apiHost, identity, shouldFetchRootKey: false });
const canisterId = Principal.fromText(config.shared.identity_access);
const actor = Actor.createActor(idlFactory, { agent, canisterId });
const bounded = async operation => {
  let timer;
  try { return await Promise.race([operation, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Account read deadline exceeded')), 30_000); })]); }
  finally { clearTimeout(timer); }
};
const status = await bounded(CanisterStatus.request({ agent, canisterId, paths: ['module_hash', 'candid'] }));
const expected = fs.readFileSync(new URL('../../backend/identity_access/identity_access.did', import.meta.url), 'utf8');
if (status.get('candid') !== expected) throw Error('Deployed account interface differs from source');
console.log('Certified DEV identity interface matches; module', status.get('module_hash'));
let after = [], pages = 0, current = 0, deleted = 0, encrypted = 0, missing = 0;
const seen = new Set();
try {
  do {
    if (++pages > 100) throw Error('Directory exceeded diagnostic page budget');
    const response = await bounded(actor.list_admin_accounts('', after, 100));
    if ('Err' in response) throw Error(response.Err);
    for (const row of response.Ok.items) {
      if (seen.has(row.account_id)) throw Error('Directory repeated an account');
      seen.add(row.account_id);
      if (row.deleted.length) deleted++; else current++;
      if (!row.profile.length) missing++;
      else if (row.profile[0].display_name.startsWith('pii-display-name:')) encrypted++;
    }
    after = response.Ok.next;
  } while (after.length);
  console.log(JSON.stringify({ environment: config.environment, pages, current, deleted, encryptedNameReferences: encrypted, missingProfiles: missing, accountSetHash: createHash('sha256').update([...seen].sort().join('\n')).digest('hex'), accountDataChanged: false }));
} catch (error) {
  // No response rows, names, principals, credentials or general replica logs.
  const raw = error instanceof Error ? error.message : String(error);
  const known = ['Authenticated user required', 'App admin required', 'Account read deadline exceeded', 'Directory exceeded diagnostic page budget', 'Directory repeated an account'];
  console.error('DEV directory read failed:', known.find(value => raw.includes(value)) ?? (raw.includes('trap') ? 'Canister trapped during account read' : 'Read failed; inspect certified interface and execution status'));
  // Replica trap text is diagnostic only; extract instruction/storage categories.
  console.error('Failure categories:', JSON.stringify({ stableMemory: /stable|memory|read.only|write/i.test(raw), decoding: /decode|candid|deserialize/i.test(raw), instructionLimit: /instruction.*limit/i.test(raw), trap: /trap/i.test(raw) }));
  process.exitCode = 1;
}