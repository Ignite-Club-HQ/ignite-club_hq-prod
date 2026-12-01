import type { RetainedMessage } from './historyRecovery';
import { createDeviceKey } from './deviceKeyCustody';
import { Principal } from '@icp-sdk/core/principal';
import type { _SERVICE } from '../../lab/bindings/messaging_domain/declarations/messaging_domain.did.js';
import { BrowserDeviceVault, type SetupPayload } from './browserDeviceVault';
import { BrowserMlsWorker } from './mlsWorkerClient';
import { DevEncryptedChat } from './devEncryptedChat';
import { CanisterCiphertextTransport } from './canisterTransport';
import { EncryptedScreenSession } from './screenSession';
import { IndexedDbStateStore } from './sealedState';
import { conversationKey, decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import { decodeSetupOffer, encodeSetupOffer, packageDigest, sameBytes, type SetupOffer } from './setupCode';
import type { MlsRoster, MlsWorkerFactory, MlsWorkerPort } from './workerProtocol';
import { decodeEnrollmentApproval, decodeEnrollmentChallenge, encodeEnrollmentApproval, encodeEnrollmentChallenge } from './enrollmentApproval';

export type SetupService = Partial<Pick<_SERVICE, 'read_private_chat_device_setup' | 'publish_private_chat_device_package' | 'activate_private_chat_devices' | 'begin_private_chat_device_replacement' | 'renew_private_chat' | 'read_private_chat_history_state' | 'read_private_chat_history_page'>> & Pick<_SERVICE, 'read_private_chat_setup' | 'read_private_chat_devices' |
  'begin_private_chat_device_enrollment' | 'complete_private_chat_device_enrollment' | 'prepare_private_chat' |
  'accept_private_chat' | 'publish_private_chat_welcome' | 'read_private_chat_state' |
  'send_private_chat_ciphertext' | 'read_private_chat_ciphertext' | 'read_private_chat_ciphertext_page'>;
type Setup = Extract<Awaited<ReturnType<SetupService['read_private_chat_setup']>>, { Ok: unknown }>['Ok'];
type Session = Extract<Awaited<ReturnType<SetupService['prepare_private_chat']>>, { Ok: unknown }>['Ok'];
type Challenge = Parameters<SetupService['complete_private_chat_device_enrollment']>[0];
type DevicePlan = Extract<Awaited<ReturnType<_SERVICE['read_private_chat_device_setup']>>, { Ok: unknown }>['Ok'];
type DeviceRecord = NonNullable<Awaited<ReturnType<BrowserDeviceVault['read']>>>;
export type PublicPackage = { owner: Principal; device_id: string; signing_key: Uint8Array | number[];
  registry_revision: bigint; key_package: Uint8Array | number[]; key_package_digest: Uint8Array | number[] };
export type AutomaticSetupService = SetupService & {
  publish_private_chat_package(id: string, offer: PublicPackage): Promise<{ Ok: PublicPackage } | { Err: string }>;
  read_private_chat_packages(id: string): Promise<{ Ok: PublicPackage[] } | { Err: string }>;
  claim_private_chat_package(id: string): Promise<{ Ok: PublicPackage } | { Err: string }>;
  publish_private_chat_spares(offers: PublicPackage[]): Promise<{ Ok: bigint } | { Err: string }>;
  read_private_chat_spare_count(): Promise<bigint>;
};
/** Spare packages kept on the server so others can start a DM while this app is closed. */
export const SPARE_TARGET = 3;
export type SetupProgress = Readonly<{ kind: 'setup'; code: string; waiting: boolean }> |
  Readonly<{ kind: 'ready'; session: EncryptedScreenSession }>;

function ok<T>(result: { Ok: T } | { Err: string }): T {
  if ('Ok' in result) return result.Ok;
  console.warn('[private-chat] setup refused:', result.Err);
  throw new PrivateChatError('scope');
}
function hex(value: ArrayLike<number>): string { return Array.from(value, b => b.toString(16).padStart(2, '0')).join(''); }
export function enrollmentSigningBytes(challenge: Challenge): Uint8Array {
  return new TextEncoder().encode(['ignite-private-device-enrollment-v1', challenge.authority.toText(), challenge.owner.toText(),
    challenge.revision.toString(), challenge.request.device_id, hex(challenge.request.signing_key),
    hex(challenge.request.key_package_digest), challenge.request.approving_device_id.length ? `device:${challenge.request.approving_device_id[0]}` : 'none',
    hex(challenge.nonce), challenge.expires_at_ms.toString()].join('\n'));
}

// One new DEV DM and one fresh browser credential per participant. This does
// not replace/restore an existing enrolled device or export signer material.
export class DevBrowserChatSetup {
  private readonly lifetime = new AbortController();
  private vault?: BrowserDeviceVault;
  private messageStore?: IndexedDbStateStore;
  private screen?: EncryptedScreenSession;
  private readonly activeWorkers = new Set<MlsWorkerPort>();
  private running = false;
  private advancing?: Promise<SetupProgress>;
  private generation = '1';
  private workingBase(): PrivateChatScope { return this.generation === '1' ? this.base : { ...this.base, generation: this.generation }; }

  constructor(private readonly base: PrivateChatScope, private readonly service: SetupService,
    private readonly workers: MlsWorkerFactory = () => new BrowserMlsWorker(), private readonly automatic = false) { scopeKey(base); }

  close(): void {
    this.lifetime.abort(); this.screen?.close();
    for (const worker of this.activeWorkers) worker.dispose();
    this.activeWorkers.clear(); this.vault?.close(); this.messageStore?.close();
  }
  binding(): PrivateChatScope { return { ...this.base }; }
  private check(): void { if (this.lifetime.signal.aborted) throw new PrivateChatError('session'); }
  private async locked<T>(scope: PrivateChatScope, run: () => Promise<T>): Promise<T> {
    this.check();
    if (typeof navigator !== 'undefined' && navigator.locks) {
      return navigator.locks.request(scopeKey({ ...scope, deviceId: 'browser-setup-slot' }),
        { signal: this.lifetime.signal }, async () => { this.check(); return run(); });
    }
    return run(); // IndexedDB CAS remains mandatory where Web Locks is absent.
  }
  private async call<T>(operation: string, run: () => Promise<T>): Promise<T> {
    this.check();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: () => void = () => {};
    try {
      const result = await new Promise<T>((resolve, reject) => {
        cancel = () => reject(new PrivateChatError('session'));
        this.lifetime.signal.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => reject(new PrivateChatError('delivery', `${operation}/timeout`)), 30_000);
        run().then(resolve, reject);
      });
      this.check(); return result;
    } catch (error) {
      if (error instanceof PrivateChatError) throw error;
      // A timeout/lost reply is unknown, never an instruction to retry a write.
      const message = error instanceof Error ? error.message : '';
      const reasons: [RegExp, string][] = [
        [/Account admission denied or unavailable/i, 'admission'],
        [/Conflicting account protection configuration/i, 'account-config'],
        [/Account removal fenced or operation capacity reached/i, 'fence-or-capacity'],
        [/Account removal fenced/i, 'account-fenced'],
        [/Direct conversation not found/i, 'not-found'],
        [/Exact participant-only DM required|Direct conversation peer required/i, 'participant'],
        [/Direct conversation authorization changed|Exact active direct conversation required/i, 'authorization-changed'],
        [/Encrypted conversation audience changed/i, 'audience-changed'],
        [/Encrypted conversation device revoked or changed|Current device required|Conversation package changed/i, 'device-changed'],
        [/has no update method|method not found|no such method/i, 'method-missing'],
        [/Unexpected request status|processing/i, 'request-status'],
        [/timeout|timed out/i, 'transport-timeout'],
        [/reject|trap/i, 'canister-rejection'],
        [/fetch|network|HTTP/i, 'network'],
      ];
      const reason = reasons.find(([pattern]) => pattern.test(message))?.[1] ?? 'unknown';
      console.warn('[private-chat] setup call unavailable', operation, reason);
      throw new PrivateChatError(reason === 'device-changed' ? 'peerChanged' : 'delivery', `${operation}/${reason}`);
    } finally { clearTimeout(timer); this.lifetime.signal.removeEventListener('abort', cancel); }
  }
  private recentOpening?: { at: number; setup: Setup };
  async inspect(): Promise<Setup> {
    const setup = ok(await this.call('read_private_chat_setup', () => this.service.read_private_chat_setup(this.base.conversationId)));
    if (!setup.enabled) throw new PrivateChatError('held');
    this.recentOpening = { at: Date.now(), setup };
    return setup;
  }
  // Reuse a server answer read moments ago (single use) instead of paying
  // another consensus round trip; every later write is still server-checked.
  private async openingSetup(): Promise<Setup> {
    const recent = this.recentOpening; this.recentOpening = undefined;
    if (recent && Date.now() - recent.at < 3_000) return recent.setup;
    return this.inspect();
  }
  private async withWorker<T>(snapshot: Uint8Array | undefined, scope: PrivateChatScope,
    run: (worker: MlsWorkerPort) => Promise<T>): Promise<T> {
    this.check(); const worker = this.workers(); this.activeWorkers.add(worker);
    try {
      await worker.request(snapshot ? { kind: 'restore', scope, snapshot } : { kind: 'create', scope }, this.lifetime.signal);
      this.check(); return await run(worker);
    } finally { worker.dispose(); this.activeWorkers.delete(worker); }
  }
  private async loadDevice(): Promise<{ record: DeviceRecord; payload: SetupPayload }> {
    if (!this.vault) {
      const vault = await BrowserDeviceVault.open(this.workingBase());
      if (this.lifetime.signal.aborted) { vault.close(); throw new PrivateChatError('session'); }
      this.vault = vault;
    }
    this.check();
    let record = await this.vault.read(); this.check();
    if (!record) {
      const scope = { ...this.workingBase(), deviceId: crypto.randomUUID() };
      const key = await createDeviceKey(this.vault.slotId);
      const payload = await this.withWorker(undefined, scope, async worker => {
        const signingKey = await worker.request({ kind: 'signingKey' }, this.lifetime.signal);
        const keyPackage = await worker.request({ kind: 'keyPackage' }, this.lifetime.signal);
        const snapshot = await worker.request({ kind: 'snapshot' }, this.lifetime.signal);
        return { version: 1 as const, stage: 'device' as const, signingKey, keyPackage, snapshot };
      });
      try { record = await this.vault.save(scope, key, null, payload, this.lifetime.signal); }
      finally { payload.snapshot.fill(0); }
    }
    const payload = await this.vault.unlock(record); this.check();
    return { record, payload };
  }
  private async save(record: DeviceRecord, payload: SetupPayload): Promise<DeviceRecord> {
    this.check(); if (!this.vault) throw new PrivateChatError('storage');
    return this.vault.save(record.scope, record.key, record.sealed.revision, payload, this.lifetime.signal);
  }
  async initializeDevice(): Promise<void> {
    return this.locked(this.base, () => this.initializeDeviceUnlocked());
  }
  private async initializeDeviceUnlocked(): Promise<void> {
    this.check();
    if (this.base.conversationId !== 'device-bootstrap' || this.running) throw new PrivateChatError('scope');
    this.running = true;
    let payload: SetupPayload | undefined;
    try {
      const loaded = await this.loadDevice(); payload = loaded.payload;
      await this.enroll(loaded.record, payload);
    } finally { payload?.snapshot.fill(0); this.running = false; }
  }
  /** Keep a few spare packages published (bootstrap only; best-effort). */
  async replenishSpares(): Promise<number> {
    if (this.base.conversationId !== 'device-bootstrap') throw new PrivateChatError('scope');
    const service = this.service as AutomaticSetupService;
    return this.locked(this.base, async () => {
      const have = Number(await this.call('read_private_chat_spare_count', () => service.read_private_chat_spare_count()));
      if (have >= SPARE_TARGET) return have;
      const loaded = await this.loadDevice();
      let payload: SetupPayload | undefined = loaded.payload;
      try {
        const record = await this.enroll(loaded.record, payload);
        const revision = payload.registryRevision;
        if (!revision) throw new PrivateChatError('link');
        const current = payload;
        const out = await this.withWorker(current.snapshot, record.scope, async worker => {
          const packages: Uint8Array[] = [];
          for (let i = have; i < SPARE_TARGET; i++) packages.push(await worker.request({ kind: 'keyPackage' }, this.lifetime.signal));
          return { packages, snapshot: await worker.request({ kind: 'snapshot' }, this.lifetime.signal) };
        });
        // Retain the private halves locally before anyone can claim them.
        current.snapshot.fill(0); current.snapshot = out.snapshot;
        await this.save(record, current);
        const offers: PublicPackage[] = [];
        for (const keyPackage of out.packages) offers.push({ owner: Principal.fromText(record.scope.principal), device_id: record.scope.deviceId,
          signing_key: new Uint8Array(current.signingKey), registry_revision: decimal(revision), key_package: keyPackage,
          key_package_digest: await packageDigest(keyPackage) });
        return Number(ok(await this.call('publish_private_chat_spares', () => service.publish_private_chat_spares(offers))));
      } finally { payload?.snapshot.fill(0); payload = undefined; }
    });
  }
  private async loadAutomaticDevice(claimedOwn?: (deviceId: string) => Promise<PublicPackage | undefined>): Promise<{ record: DeviceRecord; payload: SetupPayload }> {
    if (!this.vault) {
      const vault = await BrowserDeviceVault.open(this.workingBase());
      if (this.lifetime.signal.aborted) { vault.close(); throw new PrivateChatError('session'); }
      this.vault = vault;
    }
    const existing = await this.vault.read(); this.check();
    if (existing) return { record: existing, payload: await this.vault.unlock(existing) };
    // Someone else started this DM while we were offline and reserved one of
    // our spare packages; its private half lives in the bootstrap state.
    const bootstrap = new DevBrowserChatSetup({ ...this.base, conversationId: 'device-bootstrap' }, this.service, this.workers);
    const cancel = () => bootstrap.close();
    this.lifetime.signal.addEventListener('abort', cancel, { once: true });
    let source: SetupPayload | undefined;
    try {
      const loaded = await bootstrap.locked(bootstrap.base, async () => {
        const loaded = await bootstrap.loadDevice();
        try { return { record: await bootstrap.enroll(loaded.record, loaded.payload), payload: loaded.payload }; }
        catch (error) { loaded.payload.snapshot.fill(0); throw error; }
      });
      source = loaded.payload;
      const enrolled = loaded.record; this.check();
      const claimed = claimedOwn ? await claimedOwn(enrolled.scope.deviceId) : undefined; this.check();
      const scope = { ...this.workingBase(), deviceId: enrolled.scope.deviceId };
      const payload = await bootstrap.withWorker(source.snapshot, enrolled.scope, async worker => {
        await worker.request({ kind: 'forkConversation', scope }, this.lifetime.signal);
        if (claimed && (claimed.device_id !== enrolled.scope.deviceId || !sameBytes(claimed.signing_key, source?.signingKey ?? []) ||
          claimed.registry_revision > decimal(source?.registryRevision ?? '0'))) throw new PrivateChatError('peerChanged');
        const keyPackage = claimed ? new Uint8Array(claimed.key_package) : await worker.request({ kind: 'keyPackage' }, this.lifetime.signal);
        const snapshot = await worker.request({ kind: 'snapshot' }, this.lifetime.signal);
        return { version: 1 as const, stage: 'device' as const, signingKey: source?.signingKey ?? new Uint8Array(),
          keyPackage, snapshot, registryRevision: claimed?.registry_revision.toString() ?? source?.registryRevision };
      });
      try {
        const record = await this.saveNew(scope, enrolled.key, payload, bootstrap.vault?.slotId);
        return { record, payload: await this.vault.unlock(record) };
      } finally { payload.snapshot.fill(0); }
    } finally {
      source?.snapshot.fill(0); bootstrap.close(); this.lifetime.signal.removeEventListener('abort', cancel);
    }
  }
  private async saveNew(scope: PrivateChatScope, key: CryptoKey, payload: SetupPayload, nativeKeySlot?: string): Promise<DeviceRecord> {
    this.check(); if (!this.vault) throw new PrivateChatError('storage');
    return this.vault.save(scope, key, null, payload, this.lifetime.signal, nativeKeySlot);
  }
  private async enroll(record: DeviceRecord, payload: SetupPayload, confirmedReplacement = false): Promise<DeviceRecord> {
    const digest = await packageDigest(payload.keyPackage);
    let registry = ok(await this.call('read_private_chat_devices', () => this.service.read_private_chat_devices()));
    const matching = () => registry.devices.find(d => d.device_id === record.scope.deviceId && d.revoked_at_ms.length === 0 &&
      sameBytes(d.signing_key, payload.signingKey) && sameBytes(d.key_package_digest, digest));
    if (!matching()) {
      if (payload.registryRevision !== undefined) {
        // A newer browser/app took over this account (owner policy): stop, never take it back.
        const own = registry.devices.find(d => d.device_id === record.scope.deviceId);
        throw new PrivateChatError(own && own.revoked_at_ms.length > 0 ? 'replaced' : 'link');
      }
      // Automatic enrollment must not silently revoke a working device on
      // another browser origin. Explicit device transfer is a separate action.
      if (!confirmedReplacement && registry.devices.some(d => d.revoked_at_ms.length === 0)) {
        throw new PrivateChatError('replacement');
      }
      // Explicit enrollment retains the existing server takeover policy.
      const request = { device_id: record.scope.deviceId, signing_key: payload.signingKey, key_package_digest: digest,
        approving_device_id: [] as [] };
      let challenge = registry.pending[0];
      if (!challenge || challenge.expires_at_ms <= BigInt(Date.now()) || challenge.request.device_id !== request.device_id ||
          !sameBytes(challenge.request.signing_key, request.signing_key) || !sameBytes(challenge.request.key_package_digest, digest) || confirmedReplacement) {
        const replacement = this.service.begin_private_chat_device_replacement;
        if (confirmedReplacement && !replacement) throw new PrivateChatError('held');
        const result = ok(await this.call('begin_private_chat_device_enrollment', () => confirmedReplacement && replacement
          ? replacement(request, registry.revision) : this.service.begin_private_chat_device_enrollment(request, registry.revision)));
        challenge = result.challenge;
        if (!sameBytes(result.signing_bytes, enrollmentSigningBytes(challenge))) throw new PrivateChatError('link');
      }
      const now = BigInt(Date.now());
      if (challenge.owner.toText() !== record.scope.principal || challenge.authority.toText() !== record.scope.messagingCanister ||
        challenge.request.device_id !== record.scope.deviceId || !sameBytes(challenge.request.signing_key, payload.signingKey) ||
        !sameBytes(challenge.request.key_package_digest, digest) || challenge.request.approving_device_id.length !== 0 ||
        challenge.nonce.length !== 32 || challenge.expires_at_ms <= now || challenge.expires_at_ms - now > 60_000n) throw new PrivateChatError('link');
      const enrollment = challenge;
      const signature = await this.withWorker(payload.snapshot, record.scope,
        worker => worker.request({ kind: 'signEnrollment', payload: enrollmentSigningBytes(enrollment) }, this.lifetime.signal));
      ok(await this.call('complete_private_chat_device_enrollment', () => this.service.complete_private_chat_device_enrollment(enrollment, signature, [])));
      registry = ok(await this.call('read_private_chat_devices', () => this.service.read_private_chat_devices()));
      if (!matching()) throw new PrivateChatError('link');
    }
    const revision = registry.revision.toString(); decimal(revision);
    if (payload.registryRevision !== undefined && decimal(payload.registryRevision) > registry.revision) throw new PrivateChatError('conflict');
    if (payload.registryRevision === undefined || (this.base.conversationId === 'device-bootstrap' && payload.registryRevision !== revision)) {
      payload.registryRevision = revision; return this.save(record, payload);
    }
    return record;
  }
  private async offer(scope: PrivateChatScope, payload: SetupPayload): Promise<SetupOffer> {
    if (!payload.registryRevision) throw new PrivateChatError('link');
    return { version: 1, conversation: conversationKey(scope), principal: scope.principal, deviceId: scope.deviceId,
      registryRevision: payload.registryRevision, signingKey: Array.from(payload.signingKey), keyPackage: Array.from(payload.keyPackage),
      keyPackageDigest: Array.from(await packageDigest(payload.keyPackage)) };
  }
  private validateSession(session: Session, own: SetupOffer, peer: SetupOffer, additional: readonly SetupOffer[] = []): MlsRoster {
    const offers = [own, peer, ...additional];
    if (session.conversation_id !== this.base.conversationId || session.members.length !== offers.length || session.members.length > 6 || session.records.length !== 0 ||
      session.epoch !== 1n || session.revision.toString() !== this.generation || session.accepted.length > 2) throw new PrivateChatError('scope');
    for (const offer of offers) {
      const member = session.members.find(m => m.owner.toText() === offer.principal && m.device_id === offer.deviceId);
      if (!member || member.registry_revision.toString() !== offer.registryRevision || !sameBytes(member.signing_key, offer.signingKey)) throw new PrivateChatError('scope');
    }
    return { revision: session.revision.toString(), members: session.members.map(m => ({
      principal: m.owner.toText(), deviceId: m.device_id, signingKey: Array.from(m.signing_key),
    })) };
  }
  async advance(peerCode?: string): Promise<SetupProgress> {
    if (this.automatic && this.advancing) return this.advancing;
    const work = this.locked(this.base, () => this.advanceUnlocked(peerCode));
    if (this.automatic) this.advancing = work;
    try { return await work; }
    finally { if (this.advancing === work) this.advancing = undefined; }
  }
  private async advanceUnlocked(peerCode?: string): Promise<SetupProgress> {
    this.check(); if (this.running) throw new PrivateChatError('conflict');
    this.running = true; let payload: SetupPayload | undefined;
    const deadline = setTimeout(() => this.close(), 120_000);
    try {
      let opening = await this.openingSetup();
      let devicePlan: DevicePlan | undefined;
      if (this.automatic && this.base.environment === 'opencloud-dev' && this.service.read_private_chat_device_setup) {
        try {
          devicePlan = ok(await this.call('read_private_chat_device_setup', () => this.service.read_private_chat_device_setup?.(this.base.conversationId) ?? Promise.reject(new PrivateChatError('held'))));
        } catch (error) {
          // Older deployed actors keep their authoritative two-device encryption.
          // Only a confirmed missing method permits this compatibility path.
          if (!(error instanceof PrivateChatError) || !error.operation?.endsWith('/method-missing')) throw error;
        }
        if (devicePlan?.needed && (opening.session[0]?.revision !== devicePlan.generation || !opening.session[0]?.members.length)) {
          if (this.generation !== devicePlan.generation.toString()) { this.vault?.close(); this.vault = undefined; this.generation = devicePlan.generation.toString(); }
          const pending = await this.loadAutomaticDevice(async deviceId => devicePlan?.packages.find(o => o.owner.toText() === this.base.principal && o.device_id === deviceId));
          try {
            const o = await this.offer(pending.record.scope, pending.payload);
            const publish = this.service.publish_private_chat_device_package;
            if (!publish) throw new PrivateChatError('held');
            ok(await this.call('publish_private_chat_device_package', () => publish(this.base.conversationId, devicePlan?.generation ?? 0n, {
              owner: Principal.fromText(o.principal), device_id: o.deviceId, signing_key: new Uint8Array(o.signingKey), registry_revision: decimal(o.registryRevision),
              key_package: new Uint8Array(o.keyPackage), key_package_digest: new Uint8Array(o.keyPackageDigest),
            })));
            devicePlan = ok(await this.call('read_private_chat_device_setup', () => this.service.read_private_chat_device_setup?.(this.base.conversationId) ?? Promise.reject(new PrivateChatError('held'))));
            if (!devicePlan.ready) {
              const oldMember = opening.session[0]?.members.some(m => m.owner.toText() === this.base.principal && m.device_id === pending.record.scope.deviceId);
              if (!oldMember || opening.renewal_required) return { kind: 'setup', code: '', waiting: true };
              this.vault?.close(); this.vault = undefined; this.generation = opening.session[0]?.revision.toString() ?? '1';
              devicePlan = undefined; // Existing devices keep their current working session.
            } else {
              const activate = this.service.activate_private_chat_devices;
              if (!activate) throw new PrivateChatError('held');
              ok(await this.call('activate_private_chat_devices', () => activate(this.base.conversationId, pending.record.scope.deviceId, devicePlan?.generation ?? 0n)));
              opening = await this.inspect();
            }
          } finally { pending.payload.snapshot.fill(0); }
        }
      }
      if (this.screen && !opening.renewal_required && (opening.session[0]?.revision.toString() ?? '1') === (this.screen.scope.generation ?? '1')) {
        await this.screen.loadSavedHistory();
        this.check(); return { kind: 'ready', session: this.screen };
      }
      if (this.screen) { this.screen.close(); this.screen = undefined; }
      if (this.automatic && opening.renewal_required && !devicePlan?.needed) {
        const bootstrap = new DevBrowserChatSetup({ ...this.base, conversationId: 'device-bootstrap' }, this.service, this.workers, true);
        try {
          await bootstrap.initializeDevice();
          const loaded = await bootstrap.loadDevice();
          try {
            const renew = this.service.renew_private_chat;
            const current = opening.session[0];
            if (!renew || !current) throw new PrivateChatError('held');
            // The CAS refuses a concurrently replaced generation. A lost reply
            // is resolved by the next setup read, never by blindly repeating it.
            ok(await this.call('renew_private_chat', () => renew(this.base.conversationId, loaded.record.scope.deviceId, current.revision)));
          } finally { loaded.payload.snapshot.fill(0); }
        } finally { bootstrap.close(); }
        opening = await this.inspect();
      }
      const generation = opening.session[0]?.revision.toString() ?? '1';
      if (this.generation !== generation) { this.vault?.close(); this.vault = undefined; this.generation = generation; }
      if (!opening.empty && opening.session.length === 0) throw new PrivateChatError('scope');
      const loaded = this.automatic ? await this.loadAutomaticDevice(opening.session.length === 0 || opening.session[0]?.members.length === 0 ? undefined : async deviceId => {
        const offers = devicePlan?.needed ? devicePlan.packages : ok(await this.call('read_private_chat_packages', () => (this.service as AutomaticSetupService).read_private_chat_packages(this.base.conversationId)));
        return offers.find(o => o.owner.toText() === this.base.principal && o.device_id === deviceId);
      }) : await this.loadDevice();
      let record = loaded.record; payload = loaded.payload;
      // A committed chat reopens from its sealed ratchet/history. Never replay
      // package publication, consent, Welcome creation or device enrollment.
      if (payload.chatInitialized) {
        if (payload.stage !== 'group' || opening.session.length !== 1) throw new PrivateChatError('storage');
        if (this.automatic) {
          const bootstrap = new DevBrowserChatSetup({ ...this.base, conversationId: 'device-bootstrap' }, this.service, this.workers, true);
          try { await bootstrap.initializeDevice(); } finally { bootstrap.close(); }
        }
        return await this.openScreen(record, payload);
      }
      if (!this.automatic) record = await this.enroll(record, payload);
      const own = await this.offer(record.scope, payload);
      const code = this.automatic ? '' : encodeSetupOffer(own);
      let additional: SetupOffer[] = payload.additional ?? [];
      if (devicePlan?.needed) {
        const remote = devicePlan.packages.find(o => o.owner.toText() !== own.principal);
        if (!remote || !devicePlan.ready) return { kind: 'setup', code: '', waiting: true };
        const convert = (o: PublicPackage): SetupOffer => ({ version: 1, conversation: conversationKey(record.scope), principal: o.owner.toText(), deviceId: o.device_id,
          registryRevision: o.registry_revision.toString(), signingKey: Array.from(o.signing_key), keyPackage: Array.from(o.key_package), keyPackageDigest: Array.from(o.key_package_digest) });
        peerCode = encodeSetupOffer(convert(remote));
        additional = devicePlan.packages.filter(o => !(o.owner.toText() === own.principal && o.device_id === own.deviceId) && !(o.owner.toText() === remote.owner.toText() && o.device_id === remote.device_id)).map(convert);
        if (payload.additional && JSON.stringify(payload.additional) !== JSON.stringify(additional)) throw new PrivateChatError('conflict');
        if (!payload.additional) { payload.additional = additional; record = await this.save(record, payload); }
      } else if (this.automatic) {
        const service = this.service as AutomaticSetupService;
        ok(await this.call('publish_private_chat_package', () => service.publish_private_chat_package(record.scope.conversationId, {
          owner: Principal.fromText(own.principal), device_id: own.deviceId, signing_key: new Uint8Array(own.signingKey),
          registry_revision: decimal(own.registryRevision), key_package: new Uint8Array(own.keyPackage),
          key_package_digest: new Uint8Array(own.keyPackageDigest),
        })));
        const offers = ok(await this.call('read_private_chat_packages', () => service.read_private_chat_packages(record.scope.conversationId)));
        if (offers.length > 2 || offers.filter(o => o.owner.toText() === own.principal).length !== 1) throw new PrivateChatError('scope');
        let remote = offers.find(o => o.owner.toText() !== own.principal);
        if (!remote) {
          // The other person's app may be closed: reserve one of their spares.
          const claim = await this.call('claim_private_chat_package', () => service.claim_private_chat_package(record.scope.conversationId));
          if ('Err' in claim) return { kind: 'setup', code: '', waiting: true };
          if (claim.Ok.owner.toText() === own.principal) throw new PrivateChatError('scope');
          remote = claim.Ok;
        }
        peerCode = encodeSetupOffer({ version: 1, conversation: conversationKey(record.scope), principal: remote.owner.toText(),
          deviceId: remote.device_id, registryRevision: remote.registry_revision.toString(), signingKey: Array.from(remote.signing_key),
          keyPackage: Array.from(remote.key_package), keyPackageDigest: Array.from(remote.key_package_digest) });
      }
      if (peerCode) {
        const peer = await decodeSetupOffer(peerCode.trim(), record.scope);
        if (payload.peer && encodeSetupOffer(payload.peer) !== encodeSetupOffer(peer)) throw new PrivateChatError('conflict');
        if (!payload.peer) { payload.peer = peer; record = await this.save(record, payload); }
      }
      const peer = payload.peer;
      if (!peer) return { kind: 'setup', code, waiting: false };
      // Deterministic roster order makes concurrent exact prepares idempotent.
      const members = [own, peer, ...additional].sort((a, b) => a.principal < b.principal ? -1 : 1).map(o => ({
        owner: Principal.fromText(o.principal), device_id: o.deviceId, signing_key: new Uint8Array(o.signingKey), registry_revision: decimal(o.registryRevision),
      }));
      const prepared = devicePlan?.needed ? opening.session[0] : ok(await this.call('prepare_private_chat', () => this.service.prepare_private_chat(record.scope.conversationId, members)));
      if (!prepared) throw new PrivateChatError('scope');
      let session = prepared;
      let roster = this.validateSession(session, own, peer, additional);
      if (!session.accepted.some(p => p.toText() === own.principal)) {
        session = ok(await this.call('accept_private_chat', () => this.service.accept_private_chat(record.scope.conversationId, record.scope.deviceId, session.revision)));
        roster = this.validateSession(session, own, peer, additional);
      }
      // The first participant creates the session with only one acceptance.
      // Wait for both consents before requiring the session's package metadata;
      // a read started before prepare can legitimately predate that session.
      if (session.accepted.length !== 2) return { kind: 'setup', code, waiting: true };
      const setup = await this.inspect();
      for (const offer of [own, peer, ...additional]) {
        const pkg = setup.packages.find(p => p.owner.toText() === offer.principal && p.device_id === offer.deviceId);
        if (!pkg || !sameBytes(pkg.key_package_digest, offer.keyPackageDigest)) throw new PrivateChatError('link');
      }
      const initiator = session.accepted[0].toText() === own.principal && session.members.find(m => m.owner.toText() === own.principal)?.device_id === own.deviceId;
      if (payload.stage === 'device') {
        if (!initiator && session.welcome.length === 0) return { kind: 'setup', code, waiting: true };
        const output = await this.withWorker(payload.snapshot, record.scope, async worker => {
          let welcome: Uint8Array | undefined = session.welcome[0] ? new Uint8Array(session.welcome[0]) : undefined;
          if (initiator) {
            await worker.request({ kind: 'createGroup' }, this.lifetime.signal);
            welcome = additional.length ? await worker.request({ kind: 'addMembers', packages: [peer, ...additional].map(o => ({ keyPackage: new Uint8Array(o.keyPackage),
              member: { principal: o.principal, deviceId: o.deviceId, signingKey: o.signingKey } })) }, this.lifetime.signal) :
              await worker.request({ kind: 'addMember', keyPackage: new Uint8Array(peer.keyPackage), member: { principal: peer.principal, deviceId: peer.deviceId, signingKey: peer.signingKey } }, this.lifetime.signal);
          } else {
            if (!welcome) throw new PrivateChatError('scope');
            await worker.request({ kind: 'join', welcome, roster }, this.lifetime.signal);
          }
          return { snapshot: await worker.request({ kind: 'snapshot' }, this.lifetime.signal), welcome };
        });
        payload.snapshot.fill(0); payload.snapshot = output.snapshot; payload.welcome = output.welcome; payload.stage = 'group';
        if (!payload.welcome || payload.welcome.length > 16_384) throw new PrivateChatError('scope');
        [, record] = await Promise.all([this.inspect(), this.save(record, payload)]); // exact Welcome + candidate before publication
      }
      if (!payload.welcome) throw new PrivateChatError('storage');
      if (initiator && session.welcome.length === 0) {
        session = ok(await this.call('publish_private_chat_welcome', () => this.service.publish_private_chat_welcome(record.scope.conversationId, record.scope.deviceId, session.revision, payload.welcome ?? new Uint8Array())));
      } else {
        session = ok(await this.call('read_private_chat_state', () => this.service.read_private_chat_state(record.scope.conversationId, record.scope.deviceId)));
      }
      this.validateSession(session, own, peer, additional);
      if (session.welcome.length !== 1 || !sameBytes(session.welcome[0], payload.welcome)) throw new PrivateChatError('scope');
      return await this.openScreen(record, payload);
    } finally { clearTimeout(deadline); payload?.snapshot.fill(0); this.running = false; }
  }

  /** Explicit confirmation is collected by the existing DM page before calling. */
  async registeredDevices() {
    if (this.base.environment !== 'opencloud-dev') throw new PrivateChatError('held');
    return ok(await this.call('read_private_chat_devices', () => this.service.read_private_chat_devices())).devices;
  }
  async beginDeviceAddition(approver: string): Promise<string> {
    if (this.base.environment !== 'opencloud-dev' || this.base.conversationId !== 'device-bootstrap') throw new PrivateChatError('held');
    return this.locked(this.base, async () => {
      const { record, payload } = await this.loadDevice();
      try {
        if (payload.registryRevision !== undefined) throw new PrivateChatError('link');
        const registry = ok(await this.call('read_private_chat_devices', () => this.service.read_private_chat_devices()));
        if (approver === record.scope.deviceId || !registry.devices.some(d => d.device_id === approver && d.revoked_at_ms.length === 0)) throw new PrivateChatError('link');
        const digest = await packageDigest(payload.keyPackage);
        const result = ok(await this.call('begin_private_chat_device_enrollment', () => this.service.begin_private_chat_device_enrollment({
          device_id: record.scope.deviceId, signing_key: payload.signingKey, key_package_digest: digest, approving_device_id: [approver],
        }, registry.revision)));
        if (!sameBytes(result.signing_bytes, enrollmentSigningBytes(result.challenge))) throw new PrivateChatError('link');
        return encodeEnrollmentChallenge(result.challenge);
      } finally { payload.snapshot.fill(0); }
    });
  }
  async approveDevice(code: string): Promise<string> {
    if (this.base.environment !== 'opencloud-dev' || this.base.conversationId !== 'device-bootstrap') throw new PrivateChatError('held');
    return this.locked(this.base, async () => {
      const { record, payload } = await this.loadDevice();
      try {
        await this.enroll(record, payload);
        const challenge = decodeEnrollmentChallenge(code, record.scope);
        if (challenge.request.approving_device_id[0] !== record.scope.deviceId) throw new PrivateChatError('link');
        const registry = ok(await this.call('read_private_chat_devices', () => this.service.read_private_chat_devices()));
        if (!registry.pending[0] || encodeEnrollmentChallenge(registry.pending[0]) !== encodeEnrollmentChallenge(challenge)) throw new PrivateChatError('conflict');
        const signature = await this.withWorker(payload.snapshot, record.scope, worker => worker.request({ kind: 'signApproval', payload: enrollmentSigningBytes(challenge) }, this.lifetime.signal));
        return encodeEnrollmentApproval(challenge, signature);
      } finally { payload.snapshot.fill(0); }
    });
  }
  async completeDeviceAddition(code: string): Promise<void> {
    if (this.base.environment !== 'opencloud-dev' || this.base.conversationId !== 'device-bootstrap') throw new PrivateChatError('held');
    await this.locked(this.base, async () => {
      const { record, payload } = await this.loadDevice();
      try {
        const { challenge, signature } = decodeEnrollmentApproval(code, record.scope);
        if (challenge.request.device_id !== record.scope.deviceId || !sameBytes(challenge.request.signing_key, payload.signingKey) ||
          !sameBytes(challenge.request.key_package_digest, await packageDigest(payload.keyPackage))) throw new PrivateChatError('link');
        const own = await this.withWorker(payload.snapshot, record.scope, worker => worker.request({ kind: 'signEnrollment', payload: enrollmentSigningBytes(challenge) }, this.lifetime.signal));
        try {
          ok(await this.call('complete_private_chat_device_enrollment', () => this.service.complete_private_chat_device_enrollment(challenge, own, [signature])));
        } catch (error) {
          // Unknown completion is reconciled by exact immutable credential readback.
          // Never replay the signed enrollment or replace another device.
          const registry = ok(await this.call('read_private_chat_devices', () => this.service.read_private_chat_devices()));
          if (!registry.devices.some(d => d.device_id === record.scope.deviceId && d.revoked_at_ms.length === 0 &&
            sameBytes(d.signing_key, payload.signingKey) && sameBytes(d.key_package_digest, challenge.request.key_package_digest))) throw error;
        }
        await this.enroll(record, payload);
      } finally { payload.snapshot.fill(0); }
    });
    window.dispatchEvent(new CustomEvent('ignite-private-chat-device-ready', { detail: this.base.principal }));
  }
  async revokeDevice(deviceId: string): Promise<void> {
    if (this.base.environment !== 'opencloud-dev') throw new PrivateChatError('held');
    const service = this.service as SetupService & Pick<_SERVICE, 'revoke_private_chat_device'>;
    const registry = ok(await this.call('read_private_chat_devices', () => service.read_private_chat_devices()));
    ok(await this.call('revoke_private_chat_device', () => service.revoke_private_chat_device(deviceId, registry.revision)));
    window.dispatchEvent(new CustomEvent('ignite-private-chat-device-ready', { detail: this.base.principal }));
  }

  /** Explicit confirmation is collected by the existing DM page before calling. */
  async replaceDevice(): Promise<void> {
    if (this.base.conversationId !== 'device-bootstrap') throw new PrivateChatError('scope');
    return this.locked(this.base, async () => {
      const loaded = await this.loadDevice(); let payload = loaded.payload; let record = loaded.record;
      try {
        const registry = ok(await this.call('read_private_chat_devices', () => this.service.read_private_chat_devices()));
        const current = registry.devices.find(d => d.device_id === record.scope.deviceId && d.revoked_at_ms.length === 0 && sameBytes(d.signing_key, payload.signingKey));
        if (current) { await this.enroll(record, payload); return; }
        if (payload.registryRevision !== undefined) {
          const scope = { ...this.base, deviceId: crypto.randomUUID() };
          const fresh = await this.withWorker(undefined, scope, async worker => ({ version: 1 as const, stage: 'device' as const,
            signingKey: await worker.request({ kind: 'signingKey' }, this.lifetime.signal),
            keyPackage: await worker.request({ kind: 'keyPackage' }, this.lifetime.signal),
            snapshot: await worker.request({ kind: 'snapshot' }, this.lifetime.signal) }));
          payload.snapshot.fill(0); payload = fresh;
          if (!this.vault) throw new PrivateChatError('storage');
          record = await this.vault.replace(record, scope, payload, this.lifetime.signal);
        }
        await this.enroll(record, payload, true);
      } finally { payload.snapshot.fill(0); }
    });
  }
  private async retainedHistory(): Promise<RetainedMessage[]> {
    if (!this.messageStore) throw new PrivateChatError('storage');
    const history = new Map<string, RetainedMessage>();
    // Earlier generation state stays sealed under its original device key.
    // Missing keys cannot be recovered by the service; personal backup is separate.
    for (let generation = Number(this.generation) - 1; generation >= 1; generation--) {
      const scope = { ...this.base, ...(generation === 1 ? {} : { generation: String(generation) }) };
      const vault = await BrowserDeviceVault.open(scope);
      let payload: SetupPayload | undefined; let old: DevEncryptedChat | undefined;
      try {
        const record = await vault.read(); if (!record) continue;
        payload = await vault.unlock(record); if (!payload.chatInitialized) continue;
        old = new DevEncryptedChat(record.scope, record.key, this.messageStore,
          new CanisterCiphertextTransport(record.scope, this.service, 30_000, true), this.workers);
        for (let page = 0; page < 8; page++) if (await old.sync() < 32) break;
        for (const message of await old.view()) if (message.delivery === 'confirmed' && !history.has(message.id)) {
          history.set(message.id, { id: message.id, author: message.author, body: message.body, sentAtMs: message.sentAtMs });
        }
        // Each successful renewal carries forward the preceding confirmed history.
        break;
      } finally { payload?.snapshot.fill(0); old?.close(); vault.close(); }
    }
    return [...history.values()].sort((a, b) => a.sentAtMs - b.sentAtMs);
  }
  private async openScreen(record: DeviceRecord, payload: SetupPayload): Promise<SetupProgress> {
    if (!this.messageStore) {
      const store = await IndexedDbStateStore.open();
      if (this.lifetime.signal.aborted) { store.close(); throw new PrivateChatError('session'); }
      this.messageStore = store;
    }
    this.check();
    const chat = new DevEncryptedChat(record.scope, record.key, this.messageStore,
      new CanisterCiphertextTransport(record.scope, this.service), this.workers);
    try {
      const existing = await this.messageStore.read(scopeKey(record.scope));
      if (!existing) {
        if (payload.chatInitialized) throw new PrivateChatError('storage');
        const metadata = ok(await this.call('read_private_chat_state', () => this.service.read_private_chat_state(record.scope.conversationId, record.scope.deviceId)));
        const history = this.generation === '1' ? [] : await this.retainedHistory();
        const setup = await this.inspect();
        if (setup.session[0]?.revision !== metadata.revision) throw new PrivateChatError('conflict');
        await chat.initialize(payload.snapshot, history, (setup.generation_start_sequence ?? 0n).toString());
      }
      if (!payload.chatInitialized) {
        payload.chatInitialized = true;
        payload.snapshot.fill(0); payload.snapshot = new Uint8Array();
        await this.save(record, payload);
      }
      this.check();
      const screen = new EncryptedScreenSession(record.scope, chat);
      await screen.loadSavedHistory(); this.check();
      this.screen = screen;
      return { kind: 'ready', session: screen };
    } catch (error) { chat.close(); throw error; }
  }
}