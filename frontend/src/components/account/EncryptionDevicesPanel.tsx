import { useEffect, useRef, useState } from 'react';
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import { Capacitor } from '@capacitor/core';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { getCurrentInternetIdentityConfirmed } from '@/live/internetIdentityAuth';
import { tryGetActiveIcpTarget } from '@/live/loadBackendRouting';
import { connectAccountEncryptionPilot, sameBytes, type AccountEncryptionPilot } from '@/live/accountEncryptionPilot';
import { deviceApprovalCode, parseDeviceApproval, recoveryCode, recoverySeed } from '@/live/accountEncryptionDeviceCodes';
import { clearDeviceVaultMaterial, createBrowserVaultBinding, forgetBrowserEncryptionVault, forgetNativeEncryptionVault,
  openBrowserEncryptionVault, openNativeEncryptionVault, saveBrowserEncryptionVault, saveNativeEncryptionVault,
  type BrowserVaultBinding, type EncryptionVaultScope } from '@/live/accountEncryptionDeviceVault';
import type { MyEncryptionDevices } from '@/lab/bindings/identity_access/declarations/identity_access.did.js';
import { clearTrustedEncryptionDevice, copyTrustedEncryptionDeviceSeed, getTrustedEncryptionDevice, keepTrustedEncryptionDevice } from '@/live/trustedEncryptionDevice';

const newSeed = () => crypto.getRandomValues(new Uint8Array(32));
const signerFor = (seed: Uint8Array) => Ed25519KeyIdentity.generate(seed);
const publicKey = (signer: Ed25519KeyIdentity) => signer.getPublicKey().toRaw();
const fingerprint = (bytes: Uint8Array | number[]) => Array.from(bytes).slice(0, 6).map(byte => byte.toString(16).padStart(2, '0')).join('');

type RecoveryDraft = { freshRecovery: Uint8Array; currentRecovery?: Uint8Array; action: 'initialize' | 'recover' | 'rotate' };

export default function EncryptionDevicesPanel({ principal, onClose }: { principal: string; onClose: () => void }) {
  const [connection, setConnection] = useState<{ client: AccountEncryptionPilot; scope: EncryptionVaultScope }>();
  const [registry, setRegistry] = useState<MyEncryptionDevices['registry']>();
  const [device, setDevice] = useState<Uint8Array>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [newCode, setNewCode] = useState('');
  const [savedCode, setSavedCode] = useState(false);
  const [requestCode, setRequestCode] = useState('');
  const [binding, setBinding] = useState<BrowserVaultBinding>();
  const [revoke, setRevoke] = useState<Uint8Array>();
  const mounted = useRef(false);
  const locked = useRef(false);
  const seed = useRef<Uint8Array>();
  const recovery = useRef<RecoveryDraft>();
  const recoverInput = useRef<HTMLInputElement>(null);
  const approvalInput = useRef<HTMLTextAreaElement>(null);
  const native = Capacitor.isNativePlatform();

  function clearRecovery() {
    recovery.current?.freshRecovery.fill(0);
    recovery.current?.currentRecovery?.fill(0);
    recovery.current = undefined;
  }

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let client: AccountEncryptionPilot | undefined;
    void (async () => {
      const target = tryGetActiveIcpTarget();
      const identity = await getCurrentInternetIdentityConfirmed(2, 500);
      if (disposed || !target || identity?.getPrincipal().toText() !== principal) throw new Error('Sign in again to manage encryption devices');
      const existing = getTrustedEncryptionDevice(principal);
      client = existing?.pilot ?? await connectAccountEncryptionPilot({ target, identity });
      if (disposed) { if (!existing) client.close(); return; }
      const state = await client.refresh();
      const scope = await client.deviceVaultScope();
      if (!disposed) {
        if (existing && state.registry.devices.some(row => row.enrolled_by.toText() === principal && sameBytes(row.public_key, publicKey(existing.signer)))) {
          seed.current = copyTrustedEncryptionDeviceSeed(principal);
          setDevice(publicKey(existing.signer));
        } else if (existing) clearTrustedEncryptionDevice(principal, false);
        setConnection({ client, scope });
        setRegistry(state.registry);
      }
    })().catch(() => {
      if (client && getTrustedEncryptionDevice(principal)?.pilot !== client) client.close();
      if (!disposed) setError('Encryption device testing is unavailable for this account.');
    });
    return () => {
      disposed = true;
      mounted.current = false;
      if (client && getTrustedEncryptionDevice(principal)?.pilot !== client) client.close();
      seed.current?.fill(0);
      seed.current = undefined;
      clearRecovery();
    };
  }, [principal]);

  function active() {
    if (!mounted.current || !connection) throw new Error('Encryption device session ended');
    return connection;
  }

  function currentSigner() {
    if (!seed.current) throw new Error('Unlock this device first');
    return signerFor(seed.current);
  }

  function pendingSigner() {
    seed.current ??= newSeed();
    return currentSigner();
  }

  function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setWorking(true);
    setError('');
    setStatus('');
    void action().catch(err => {
      if (mounted.current) setError(err instanceof Error ? err.message : 'Encryption device operation failed');
    }).finally(() => {
      locked.current = false;
      if (mounted.current) setWorking(false);
    });
  }

  async function refresh() {
    const { client } = active();
    const { registry: next } = await client.refresh();
    active();
    setRegistry(next);
    const key = seed.current && publicKey(currentSigner());
    const known = key && next.devices.some(row => row.enrolled_by.toText() === principal && sameBytes(row.public_key, key));
    setDevice(known ? key : undefined);
    if (known && seed.current) {
      keepTrustedEncryptionDevice(principal, client, currentSigner(), seed.current);
      setRequestCode('');
    } else if (getTrustedEncryptionDevice(principal)?.pilot === client) {
      // Keep the settings connection so the caller can recover here.
      clearTrustedEncryptionDevice(principal, false);
    }
    return next;
  }

  function beginRecovery(action: RecoveryDraft['action']) {
    run(async () => {
      const input = recoverInput.current;
      const previous = action === 'recover' ? recoverySeed(input?.value ?? '') : undefined;
      if (input) input.value = '';
      clearRecovery();
      recovery.current = { action, freshRecovery: newSeed(), currentRecovery: previous };
      setSavedCode(false);
      setNewCode(recoveryCode(recovery.current.freshRecovery));
    });
  }

  async function finishRecovery() {
    const { client } = active();
    const draft = recovery.current;
    if (!draft || !savedCode) return;
    const signer = draft.action === 'rotate' ? currentSigner() : pendingSigner();
    const deviceKey = publicKey(signer);
    const recoveryKey = publicKey(signerFor(draft.freshRecovery));
    const current = await refresh();
    // An interrupted reply may already have committed. Recover by reading the
    // exact device and replacement public recovery key before a second write.
    if (!current.recovery_key[0] || !sameBytes(current.recovery_key[0], recoveryKey) ||
        !current.devices.some(row => row.enrolled_by.toText() === principal && sameBytes(row.public_key, deviceKey))) {
      if (draft.action === 'initialize') await client.change({ Initialize: { device: deviceKey, recovery_key: recoveryKey } }, signer);
      else if (draft.action === 'rotate') await client.change({ RotateRecovery: { new_recovery_key: recoveryKey } }, signer);
      else await client.change({ Recover: { device: deviceKey, new_recovery_key: recoveryKey } }, signerFor(draft.currentRecovery!), signer);
    }
    await refresh();
    clearRecovery();
    setNewCode('');
    setSavedCode(false);
    setStatus(draft.action === 'rotate' ? 'Recovery code replaced.' : 'This device is trusted for this session.');
  }

  async function openSaved() {
    const { scope, client } = active();
    const material = await (native ? openNativeEncryptionVault(scope) : openBrowserEncryptionVault(scope));
    let copy: Uint8Array | undefined;
    try {
      active();
      copy = Uint8Array.from(material.signerSeed);
      const signer = await client.restoreDeviceVault(material);
      await client.enablePiiDeviceCache(signer);
      active();
      seed.current?.fill(0);
      seed.current = copy;
      copy = undefined;
      await refresh();
      setStatus('This device is unlocked.');
    } finally {
      copy?.fill(0);
      clearDeviceVaultMaterial(material);
    }
  }

  async function saveDevice() {
    const { scope, client } = active();
    if (!seed.current) throw new Error('Unlock this device first');
    if (!native) {
      if (!binding) { setBinding(await createBrowserVaultBinding()); return; }
      const selectedBinding = binding;
      await saveBrowserEncryptionVault(scope, selectedBinding, async () => {
        active();
        return client.prepareDeviceVault(seed.current!);
      });
      setBinding(undefined);
    } else {
      const material = await client.prepareDeviceVault(seed.current);
      try { active(); await saveNativeEncryptionVault(scope, material); }
      finally { clearDeviceVaultMaterial(material); }
    }
    active();
    await client.enablePiiDeviceCache(currentSigner());
    setStatus('Saved with device protection.');
  }

  async function requestApproval(approver: Uint8Array) {
    const request = await active().client.requestDeviceApproval(pendingSigner(), approver);
    active();
    setRequestCode(deviceApprovalCode(request));
  }

  async function approve() {
    const input = approvalInput.current;
    const request = parseDeviceApproval(input?.value ?? '');
    await active().client.approveDevice(request, currentSigner());
    if (input) input.value = '';
    await refresh();
    setStatus('Device approved. Refresh the device list on the new device.');
  }

  async function revokeDevice() {
    if (!revoke) return;
    const own = device && sameBytes(device, revoke);
    const { client, scope } = active();
    const current = await refresh();
    if (current.devices.some(row => sameBytes(row.public_key, revoke))) await client.change({ Revoke: { device: revoke } }, currentSigner());
    if (own) {
      clearTrustedEncryptionDevice(principal, false);
      seed.current?.fill(0);
      seed.current = undefined;
      if (native) await forgetNativeEncryptionVault(scope);
      else forgetBrowserEncryptionVault(scope);
    }
    await refresh();
    setRevoke(undefined);
    setStatus('Device revoked.');
  }

  const disabled = working || !!newCode || !!revoke;
  return <Card>
    <CardHeader><CardTitle>Encryption devices</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {status && <p role="status" className="text-sm">{status}</p>}
      {!registry && !error && <p role="status" className="text-sm">Checking pilot access…</p>}
      {newCode && <div className="space-y-3 rounded-md border p-3">
        <p className="text-sm">Store this recovery code somewhere private and offline. It can replace all trusted devices.</p>
        <output aria-label="New recovery code" className="block break-all font-mono text-sm">{newCode}</output>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={savedCode} disabled={working} onChange={event => setSavedCode(event.target.checked)} /> I saved this code</label>
        <div className="flex flex-wrap gap-2">
          <Button disabled={working || !savedCode} onClick={() => run(finishRecovery)}>Confirm recovery code</Button>
          <Button variant="outline" disabled={working} onClick={() => { clearRecovery(); setNewCode(''); }}>Cancel</Button>
        </div>
      </div>}
      {registry?.revision === 0n && <Button disabled={disabled} onClick={() => beginRecovery('initialize')}>Trust this device</Button>}
      {registry && registry.revision > 0n && <>
        <ul aria-label="Trusted devices" className="space-y-2 text-sm">
          {registry.devices.map(row => {
            const id = fingerprint(row.public_key);
            const key = Uint8Array.from(row.public_key);
            return <li key={Array.from(key).join('-')} className="flex flex-wrap items-center justify-between gap-2">
              <span>{device && sameBytes(device, key) ? 'This device' : `Device ${id}`}</span>
              {device ? <Button size="sm" variant="outline" disabled={disabled} onClick={() => setRevoke(key)}>Revoke</Button>
                : row.enrolled_by.toText() === principal && <Button size="sm" variant="outline" disabled={disabled} onClick={() => run(() => requestApproval(key))}>Request approval</Button>}
            </li>;
          })}
        </ul>
        {requestCode && <div className="space-y-2 text-sm"><p>Paste this request on the selected trusted device within 90 seconds.</p><Textarea aria-label="Device request code" readOnly value={requestCode} /></div>}
        {revoke && <div className="space-y-2 text-sm"><p>Revoke device {fingerprint(revoke)} and rotate your account key?</p><div className="flex flex-wrap gap-2"><Button variant="destructive" disabled={working} onClick={() => run(revokeDevice)}>Confirm revoke</Button><Button variant="outline" disabled={working} onClick={() => setRevoke(undefined)}>Cancel</Button></div></div>}
        {device ? <>
          <p className="text-sm text-muted-foreground">This device can stay trusted during the current session. Saving it requires device protection.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={disabled} onClick={() => run(saveDevice)}>{binding ? 'Save with device verification' : 'Save this trusted device'}</Button>
            <Button variant="outline" disabled={disabled} onClick={() => run(async () => { await active().client.unlock(currentSigner()); active(); setStatus('Account encryption key verified.'); })}>Test key unlock</Button>
            <Button variant="outline" disabled={disabled} onClick={() => beginRecovery('rotate')}>Replace recovery code</Button>
          </div>
          <label className="block space-y-1 text-sm">Approval request from another device<Textarea ref={approvalInput} autoComplete="off" maxLength={205} /></label>
          <Button variant="outline" disabled={disabled} onClick={() => run(approve)}>Approve new device</Button>
        </> : <>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={disabled} onClick={() => run(openSaved)}>Unlock saved device</Button>
            <Button variant="outline" disabled={disabled} onClick={() => run(async () => { await refresh(); })}>Refresh trusted devices</Button>
          </div>
          <label className="block space-y-1 text-sm">Recovery code<Input ref={recoverInput} type="password" autoComplete="off" maxLength={56} /></label>
          <Button variant="outline" disabled={disabled} onClick={() => beginRecovery('recover')}>Recover with code</Button>
        </>}
      </>}
      <Button variant="ghost" onClick={onClose}>Close device settings</Button>
    </CardContent>
  </Card>;
}
