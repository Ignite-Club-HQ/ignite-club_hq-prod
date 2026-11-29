// Fixed local pinned engine; never load an engine selected by a URL or settings.
import init, { DevMlsDevice } from './pkg/ignite_dev_private_chat_mls.js';

// Explicit pinned WASM input also gives this policy-corrected worker a fresh
// content hash: immutable old worker URLs retain their original CSP in caches.
const ready = init({ module_or_path: new URL('./pkg/ignite_dev_private_chat_mls_bg.wasm', import.meta.url) });
const encode = value => new TextEncoder().encode(JSON.stringify(value));
let device;
let busy = false;
self.onmessage = async ({ data }) => {
  if (busy || !data || !Number.isSafeInteger(data.id) || data.id < 1) {
    self.postMessage({ id: data?.id, ok: false }); self.close(); return;
  }
  busy = true;
  const operation = data.operation;
  const buffers = [];
  try {
    await ready;
    let result;
    if (!operation || typeof operation.kind !== 'string') throw new Error();
    switch (operation.kind) {
      case 'create':
        if (device) throw new Error();
        device = new DevMlsDevice(encode(operation.scope)); result = new Uint8Array(); break;
      case 'signingKey':
        if (!device) throw new Error(); result = device.signing_public_key(); break;
      case 'keyPackage':
        if (!device) throw new Error(); result = device.key_package(); break;
      case 'forkConversation':
        if (!device) throw new Error(); device.fork_conversation(encode(operation.scope)); result = new Uint8Array(); break;
      case 'signEnrollment':
        if (!device || !(operation.payload instanceof Uint8Array)) throw new Error();
        result = device.sign_enrollment(operation.payload); break;
      case 'createGroup':
        if (!device) throw new Error(); device.create_group(); result = new Uint8Array(); break;
      case 'addMember':
        if (!device || !(operation.keyPackage instanceof Uint8Array)) throw new Error();
        result = device.add_member(operation.keyPackage, encode(operation.member)); break;
      case 'join':
        if (!device || !(operation.welcome instanceof Uint8Array)) throw new Error();
        device.join(operation.welcome, encode(operation.roster)); result = new Uint8Array(); break;
      case 'restore':
        if (device || !(operation.snapshot instanceof Uint8Array)) throw new Error();
        buffers.push(operation.snapshot);
        device = DevMlsDevice.restore(encode(operation.scope), operation.snapshot);
        result = new Uint8Array(); break;
      case 'encrypt':
        if (!device || !(operation.plaintext instanceof Uint8Array)) throw new Error();
        buffers.push(operation.plaintext);
        result = device.encrypt(operation.plaintext, encode(operation.header), encode(operation.roster)); break;
      case 'decrypt':
        if (!device || !(operation.envelope?.ciphertext instanceof Uint8Array)) throw new Error();
        result = device.decrypt(operation.envelope.ciphertext, encode(operation.envelope.header), encode(operation.roster)); break;
      case 'snapshot':
        if (!device) throw new Error();
        result = device.snapshot(); break;
      default: throw new Error();
    }
    self.postMessage({ id: data.id, ok: true, bytes: result }, [result.buffer]);
  } catch {
    device?.free(); device = undefined;
    self.postMessage({ id: data.id, ok: false });
    self.close();
  } finally {
    for (const buffer of buffers) buffer.fill(0);
    busy = false;
  }
};