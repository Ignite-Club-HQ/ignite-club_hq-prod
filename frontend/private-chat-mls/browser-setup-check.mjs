import { Principal, DevBrowserChatSetup, BrowserDeviceVault, enrollmentSigningBytes, openState } from './verification.js';
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const equal = (a, b) => a.length === b.length && Array.from(a).every((v, i) => v === b[i]);

// Exact service-shaped fixture, NOT signed-in users or an installed canister.
export async function verifyBrowserSetup(base, automatic = false, sameDevice = false) {
  const owners = (sameDevice ? [51, 52] : automatic ? [31, 32] : [21, 22]).map(n => Principal.fromUint8Array(new Uint8Array([n, 2, 3, 2])));
  const scopes = owners.map(principal => ({ ...base, conversationId: sameDevice ? 'offline-one-device-dm' : automatic ? 'offline-automatic-dm' : 'offline-browser-setup', principal: principal.toText(), deviceId: 'browser-setup-slot' }));
  const registries = owners.map(() => ({ revision: 0n, devices: [], pending: [] }));
  const offers = new Map();
  const receipts = []; let session; let loseWelcome = true; let verifiedSignatures = 0; let welcomes = 0;
  let packageWrites = 0; let prepares = 0; let denied = false; let holdPage;
  const metadata = () => ({ ...session, records: [] });
  const service = index => {
    const owner = owners[index], registry = registries[index];
    const bound = device => session && session.members.some(m => m.owner.toText() === owner.toText() && m.device_id === device);
    return {
      read_private_chat_setup: async id => {
        assert(id === scopes[index].conversationId, 'setup scope');
        return { Ok: { enabled: true, empty: receipts.length === 0, session: session ? [metadata()] : [],
          packages: session ? session.members.map(member => {
            const i = owners.findIndex(p => p.toText() === member.owner.toText());
            const device = registries[i].devices.find(d => d.device_id === member.device_id);
            assert(device && registries[i].revision === member.registry_revision, 'current device package registry');
            return { owner: member.owner, device_id: device.device_id, key_package_digest: offers.get(member.owner.toText())?.key_package_digest ?? device.key_package_digest };
          }) : [] } };
      },
      read_private_chat_devices: async () => ({ Ok: registry }),
      claim_private_chat_package: async id => {
        assert(id === scopes[index].conversationId, 'exact participant claim scope');
        // This fixture has no prepublished spares; wait for peer publication.
        const remote = offers.get(owners[1 - index].toText());
        return remote ? { Ok: remote } : { Err: 'No unused peer package' };
      },
      publish_private_chat_package: async (id, offer) => {
        packageWrites++;
        assert(id === scopes[index].conversationId && offer.owner.toText() === owner.toText(), 'caller-bound package publication');
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', offer.key_package));
        assert(equal(digest, offer.key_package_digest), 'public package exact digest');
        const previous = offers.get(owner.toText());
        if (previous) assert(equal(previous.key_package, offer.key_package), 'immutable one-conversation package');
        offers.set(owner.toText(), offer); return { Ok: offer };
      },
      read_private_chat_packages: async id => {
        assert(id === scopes[index].conversationId, 'participant-only package discovery');
        return { Ok: [...offers.values()] };
      },
      begin_private_chat_device_enrollment: async (request, expected) => {
        assert(expected === registry.revision && registry.devices.length === 0, 'fresh exact first-device revision');
        const challenge = { owner, authority: Principal.fromText(base.messagingCanister), revision: ++registry.revision,
          request, nonce: crypto.getRandomValues(new Uint8Array(32)), expires_at_ms: BigInt(Date.now() + 60000) };
        registry.pending = [challenge]; return { Ok: { challenge, signing_bytes: enrollmentSigningBytes(challenge) } };
      },
      complete_private_chat_device_enrollment: async (challenge, signature, approval) => {
        assert(challenge === registry.pending[0] && approval.length === 0, 'exact pending first-device challenge');
        const key = await crypto.subtle.importKey('raw', challenge.request.signing_key, 'Ed25519', false, ['verify']);
        assert(await crypto.subtle.verify('Ed25519', key, signature, enrollmentSigningBytes(challenge)), 'actual worker signature verifies against enrolled public key');
        verifiedSignatures++;
        const device = { device_id: challenge.request.device_id, signing_key: challenge.request.signing_key,
          key_package_digest: challenge.request.key_package_digest, enrolled_at_ms: BigInt(Date.now()), revoked_at_ms: [] };
        registry.devices.push(device); registry.pending = []; registry.revision++; return { Ok: device };
      },
      prepare_private_chat: async (_id, members) => {
        prepares++;
        for (const member of members) {
          const i = owners.findIndex(p => p.toText() === member.owner.toText());
          assert(i >= 0 && member.registry_revision === registries[i].revision, 'exact roster owner/revision');
          assert(equal(member.signing_key, registries[i].devices[0].signing_key), 'registered worker signer');
        }
        if (!session) session = { conversation_id: base.conversationId === scopes[index].conversationId ? base.conversationId : scopes[index].conversationId,
          revision: 1n, epoch: 1n, members, accepted: [owner], welcome: [], records: [], next_sequence: 1n };
        else assert(session.members.every((m, i) => m.owner.toText() === members[i].owner.toText() && m.device_id === members[i].device_id), 'exact idempotent prepare');
        return { Ok: metadata() };
      },
      accept_private_chat: async (_id, device, revision) => {
        assert(bound(device) && revision === session.revision, 'caller-bound consent');
        if (!session.accepted.some(p => p.toText() === owner.toText())) session.accepted.push(owner);
        return { Ok: metadata() };
      },
      publish_private_chat_welcome: async (_id, device, revision, welcome) => {
        assert(bound(device) && session.accepted.length === 2 && session.accepted[0].toText() === owner.toText() && revision === 1n, 'both consent and creator');
        if (session.welcome.length) assert(equal(welcome, session.welcome[0]), 'immutable exact Welcome');
        else { session.welcome = [welcome.slice()]; welcomes++; }
        if (loseWelcome) { loseWelcome = false; throw new Error('fixture lost Welcome reply'); }
        return { Ok: metadata() };
      },
      read_private_chat_state: async (_id, device) => { assert(!denied && bound(device), 'current own device'); return { Ok: metadata() }; },
      send_private_chat_ciphertext: async (_id, envelope) => {
        assert(bound(envelope.header.sender_device_id) && envelope.header.sender.toText() === owner.toText(), 'caller-bound ciphertext sender');
        assert(Object.keys(envelope).sort().join(',') === 'ciphertext,header', 'ciphertext-only service record');
        const receipt = { envelope, sequence: session.next_sequence++, created_at_ms: BigInt(Date.now()) };
        receipts.push(receipt); return { Ok: receipt };
      },
      read_private_chat_ciphertext: async (_id, device, id) => { assert(bound(device), 'exact reader'); return { Ok: receipts.filter(r => r.envelope.header.message_id === id) }; },
      read_private_chat_ciphertext_page: async (_id, device, after, limit) => {
        if (holdPage) await holdPage;
        assert(bound(device), 'current page reader');
        const remaining = receipts.filter(r => r.sequence > after), page = remaining.slice(0, Number(limit));
        return { Ok: { records: page, next_sequence: remaining.length > page.length ? [page.at(-1).sequence] : [] } };
      },
    };
  };
  let signedIn = -1;
  const make = i => {
    const endpoints = service(i);
    const actor = sameDevice ? Object.fromEntries(Object.entries(endpoints).map(([name, call]) => [name, async (...args) => {
      assert(signedIn === i, 'only the currently signed-in account can call the service');
      return call(...args);
    }])) : endpoints;
    return new DevBrowserChatSetup(scopes[i], actor, undefined, automatic);
  };
  if (sameDevice) {
    let current;
    const switchTo = async i => {
      const previous = current;
      previous?.close(); signedIn = i;
      if (previous) {
        let refused = false; try { await previous.advance(); } catch (error) { refused = error.stage === 'session'; }
        assert(refused, 'signed-out account cannot reuse its encryption connection');
      }
      current = make(i); return current;
    };
    try {
      // Only one account/worker session is active, all using this page's same
      // origin and IndexedDB. No second context, storage partition or codes.
      let ready = false;
      const readyAccounts = new Set();
      for (let turn = 0; turn < 12; turn++) {
        const index = turn % 2;
        const setup = await switchTo(index);
        let progress;
        try { progress = await setup.advance(); }
        catch (error) {
          assert(error.stage === 'delivery' && welcomes === 1 && !loseWelcome, 'only the injected lost-Welcome reply is recoverable');
          continue;
        }
        if (progress.kind === 'setup') assert(progress.code === '' && progress.waiting, 'switching never requires codes or plaintext fallback');
        if (progress.kind === 'ready') readyAccounts.add(index);
        if (index === 0 && readyAccounts.size === 2) { ready = true; break; }
      }
      assert(ready && verifiedSignatures === 2 && welcomes === 1, 'alternating sign-in establishes two distinct accounts without new devices');
      const readySetup = await current.advance();
      await readySetup.session.refresh();
      assert(await readySetup.session.send('One phone: A sends encrypted ⚽'), 'A sends after sequential setup');
      const writes = packageWrites, prepared = prepares;
      const expected = ['One phone: A sends encrypted ⚽'];
      for (let turn = 0; turn < 4; turn++) {
        const index = turn % 2 ? 0 : 1;
        const setup = await switchTo(index), progress = await setup.advance();
        assert(progress.kind === 'ready', 'each account restores its own sealed ratchet');
        await progress.session.refresh();
        assert(JSON.stringify(progress.session.getSnapshot().messages.map(m => m.body)) === JSON.stringify(expected), 'newly signed-in account decrypts all exact queued text');
        const text = `One phone: account ${index} reply ${turn} ⚽`;
        assert(await progress.session.send(text), 'switched account sends encrypted reply'); expected.push(text);
      }
      const final = await (await switchTo(1)).advance(); await final.session.refresh();
      assert(JSON.stringify(final.session.getSnapshot().messages.map(m => m.body)) === JSON.stringify(expected), 'receiver reads final reply after another sign-in');
      assert(verifiedSignatures === 2 && welcomes === 1 && packageWrites === writes && prepares === prepared, 'switching preserves enrolled keys and never repeats group setup');
      const vaults = await Promise.all(scopes.map(scope => BrowserDeviceVault.open(scope)));
      try {
        const records = await Promise.all(vaults.map(vault => vault.read()));
        assert(records.every(record => record && !record.key.extractable), 'both accounts retain nonextractable sealed keys in one browser');
        let refused = false; try { await vaults[1].unlock(records[0]); } catch (error) { refused = error.stage === 'scope'; }
        assert(refused, 'B cannot unlock A device record after switching');
        assert(!equal(registries[0].devices[0].signing_key, registries[1].devices[0].signing_key), 'same physical device has separate account signing keys');
      } finally { vaults.forEach(vault => vault.close()); }
      assert(receipts.length === 5 && receipts.every(r => !new TextDecoder().decode(r.envelope.ciphertext).includes('One phone:')), 'all five same-device messages are stored only as ciphertext');
      return { verifiedSignatures, welcomes, messages: receipts.length, sameBrowser: true, offlineOnly: true };
    } finally { current?.close(); signedIn = -1; }
  }
  let a = make(0), b = make(1);
  try {
    if (automatic) {
      for (let i = 0; i < 2; i++) {
        const bootstrap = new DevBrowserChatSetup({ ...scopes[i], conversationId: 'device-bootstrap' }, service(i));
        try { await bootstrap.initializeDevice(); } finally { bootstrap.close(); }
      }
      assert(verifiedSignatures === 2, 'two accounts enroll at sign-in before opening their DM');
      const pending = await a.advance();
      assert(pending.kind === 'setup' && pending.waiting && pending.code === '', 'no code or plaintext while waiting for peer');
      assert((await b.advance()).waiting, 'automatic peer consent waits');
      assert((await a.advance()).waiting, 'automatic joiner waits for Welcome');
    } else {
      const aCode = await a.advance(), bCode = await b.advance();
      assert(aCode.kind === 'setup' && bCode.kind === 'setup', 'two durable browser setups');
      assert((await b.advance(aCode.code)).waiting, 'creator waits for second account consent');
      assert((await a.advance(bCode.code)).waiting, 'joiner waits for encrypted Welcome');
    }
    let lost = false; try { await b.advance(); } catch { lost = true; }
    assert(lost && welcomes === 1, 'unknown Welcome reply preserves one exact setup');
    const bReady = await b.advance(), aReady = await a.advance();
    assert(aReady.kind === 'ready' && bReady.kind === 'ready', 'both coordinators ready after exact Welcome readback');
    assert(verifiedSignatures === 2 && welcomes === 1, 'no replacement credentials or duplicate Welcome');
    assert(!equal(registries[0].devices[0].signing_key, registries[1].devices[0].signing_key), 'accounts enroll distinct worker signing keys');
    await Promise.all([aReady.session.refresh(), bReady.session.refresh()]);
    assert(await aReady.session.send('Browser account A says hello ⚽'), 'first encrypted send');
    await bReady.session.refresh();
    assert(bReady.session.getSnapshot().messages.at(-1).body === 'Browser account A says hello ⚽', 'second account reads decrypted text');
    assert(await bReady.session.send('Browser account B replies privately'), 'encrypted reply');
    await aReady.session.refresh();
    assert(aReady.session.getSnapshot().messages.at(-1).body === 'Browser account B replies privately', 'first account decrypts reply');
    const writesBeforeWarmReopen = packageWrites, preparesBeforeWarmReopen = prepares;
    const [warmA, concurrentA] = await Promise.all([a.advance(), a.advance()]);
    assert(warmA.session === aReady.session && concurrentA.session === aReady.session, 'warm concurrent reopening retains one account-bound connection');
    assert(packageWrites === writesBeforeWarmReopen && prepares === preparesBeforeWarmReopen, 'warm reopen performs no package/consent writes');
    assert(warmA.session.getSnapshot().messages.length === 2, 'warm history appears before ciphertext synchronization');
    let releasePage; holdPage = new Promise(resolve => { releasePage = resolve; });
    const slowRefresh = warmA.session.refresh();
    for (let i = 0; i < 100 && warmA.session.getSnapshot().phase !== 'loading'; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert(warmA.session.getSnapshot().messages.length === 2, 'saved encrypted history stays visible during slow delivery reads');
    releasePage(); holdPage = undefined; await slowRefresh;
    const vault = await BrowserDeviceVault.open(scopes[0]);
    const record = await vault.read(); assert(record && !record.key.extractable, 'structured-cloned key remains nonextractable');
    let exportRefused = false; try { await crypto.subtle.exportKey('raw', record.key); } catch { exportRefused = true; }
    assert(exportRefused, 'browser storage key cannot be exported');
    const payload = await vault.unlock(record); assert(payload.chatInitialized && payload.snapshot.length === 0, 'initial signer snapshot pruned after ratchet initialization');
    vault.close();
    const peerVault = await BrowserDeviceVault.open(scopes[1]);
    try {
      const peerRecord = await peerVault.read(); assert(peerRecord && !peerRecord.key.extractable, 'peer has its own sealed nonextractable key');
      let wrongKeyRefused = false;
      try { await openState(peerRecord.scope, peerRecord.sealed.revision, record.key, peerRecord.sealed); } catch { wrongKeyRefused = true; }
      assert(wrongKeyRefused, 'first account storage key cannot decrypt second account device state');
    } finally { peerVault.close(); }
    a.close(); b.close();
    a = make(0); b = make(1);
    const aRestored = await a.advance(), bRestored = await b.advance();
    assert(aRestored.kind === 'ready' && bRestored.kind === 'ready', 'browser keys and encrypted ratchets survive reopening');
    assert(aRestored.session.getSnapshot().messages.length === 2, 'sealed history loads before cold-reopen delivery reads');
    assert(packageWrites === writesBeforeWarmReopen && prepares === preparesBeforeWarmReopen, 'cold reopen does not replay automatic package or consent writes');
    await Promise.all([aRestored.session.refresh(), bRestored.session.refresh()]);
    assert(aRestored.session.getSnapshot().messages.length === 2 && bRestored.session.getSnapshot().messages.length === 2, 'both reopened histories agree');
    assert(await aRestored.session.send('After reopening, still encrypted'), 'restored sender works');
    await bRestored.session.refresh();
    assert(bRestored.session.getSnapshot().messages.at(-1).body === 'After reopening, still encrypted', 'restored recipient decrypts next message');
    assert(verifiedSignatures === 2 && welcomes === 1, 'reopen did not enroll or bootstrap again');
    assert(receipts.every(r => !new TextDecoder().decode(r.envelope.ciphertext).includes('Browser account')), 'service fixture stores no readable message bodies');
    denied = true; await aRestored.session.refresh();
    assert(aRestored.session.getSnapshot().phase === 'error' && aRestored.session.getSnapshot().messages.length === 0, 'denied fresh authority erases cached visible history');
    return { verifiedSignatures, welcomes, messages: receipts.length, offlineOnly: true };
  } finally { a.close(); b.close(); }
}