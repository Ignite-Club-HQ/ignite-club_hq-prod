// Fixed local pinned engine; never load an engine selected by a URL or settings.
import init, { DevMlsDevice } from './pkg/ignite_dev_private_chat_mls.js';

const ready = init();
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