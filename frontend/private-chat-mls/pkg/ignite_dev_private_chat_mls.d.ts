/* tslint:disable */
/* eslint-disable */

export class DevMlsDevice {
    free(): void;
    [Symbol.dispose](): void;
    add_member(wire: Uint8Array | number[], member: Uint8Array | number[]): Uint8Array;
    add_members(wires: Uint8Array | number[], members: Uint8Array | number[]): Uint8Array;
    create_group(): void;
    decrypt(ciphertext: Uint8Array | number[], header: Uint8Array | number[], roster: Uint8Array | number[]): Uint8Array;
    encrypt(plaintext: Uint8Array | number[], header: Uint8Array | number[], roster: Uint8Array | number[]): Uint8Array;
    fork_conversation(scope: Uint8Array | number[]): void;
    join(welcome: Uint8Array | number[], roster: Uint8Array | number[]): void;
    key_package(): Uint8Array;
    constructor(scope: Uint8Array | number[]);
    static restore(scope: Uint8Array | number[], snapshot: Uint8Array | number[]): DevMlsDevice;
    sign_approval(payload: Uint8Array | number[]): Uint8Array;
    sign_enrollment(payload: Uint8Array | number[]): Uint8Array;
    signing_public_key(): Uint8Array;
    snapshot(): Uint8Array;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_devmlsdevice_free: (a: number, b: number) => void;
    readonly devmlsdevice_add_member: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly devmlsdevice_add_members: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly devmlsdevice_create_group: (a: number) => [number, number];
    readonly devmlsdevice_decrypt: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly devmlsdevice_encrypt: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly devmlsdevice_fork_conversation: (a: number, b: number, c: number) => [number, number];
    readonly devmlsdevice_join: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly devmlsdevice_key_package: (a: number) => [number, number, number, number];
    readonly devmlsdevice_new: (a: number, b: number) => [number, number, number];
    readonly devmlsdevice_restore: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly devmlsdevice_sign_approval: (a: number, b: number, c: number) => [number, number, number, number];
    readonly devmlsdevice_sign_enrollment: (a: number, b: number, c: number) => [number, number, number, number];
    readonly devmlsdevice_signing_public_key: (a: number) => [number, number, number, number];
    readonly devmlsdevice_snapshot: (a: number) => [number, number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
