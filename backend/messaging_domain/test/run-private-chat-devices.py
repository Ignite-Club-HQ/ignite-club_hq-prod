"""Execute compiled pure Motoko cryptography assertions, NOT replica/DEV acceptance.

Requires Python wasmtime==51.0.0. All network/message calls fail closed.
The input must be a compiled pure test module, never a service WASM.
"""
import argparse
import time
import wasmtime

parser = argparse.ArgumentParser()
parser.add_argument("wasm")
args = parser.parse_args()
config = wasmtime.Config()
config.wasm_memory64 = True
config.consume_fuel = True
engine = wasmtime.Engine(config)
store = wasmtime.Store(engine)
budget = 100_000_000_000
store.set_fuel(budget)
module = wasmtime.Module.from_file(engine, args.wasm)
linker = wasmtime.Linker(engine)
stable = bytearray()


def handler(name):
    def invoke(caller, *values):
        memory = caller.get("mem")
        if name in ("trap", "debug_print"):
            data = bytes(memory.read(caller, values[0], values[0] + values[1])).decode("utf8", "replace")
            if name == "trap":
                raise wasmtime.Trap(data)
            print(data)
        elif name == "stable64_size":
            return len(stable) // 65536
        elif name == "stable64_grow":
            old = len(stable) // 65536
            if values[0] < 0 or old + values[0] > 1024:
                raise wasmtime.Trap("test stable-memory budget exceeded")
            stable.extend(bytes(values[0] * 65536))
            return old
        elif name == "stable64_write":
            offset, source, size = values
            if min(offset, source, size) < 0 or offset + size > len(stable):
                raise wasmtime.Trap("stable write bounds")
            stable[offset:offset + size] = memory.read(caller, source, source + size)
        elif name == "stable64_read":
            dest, offset, size = values
            if min(dest, offset, size) < 0 or offset + size > len(stable):
                raise wasmtime.Trap("stable read bounds")
            memory.write(caller, stable[offset:offset + size], dest)
        elif name in ("canister_self_size", "msg_caller_size"):
            return 1
        elif name in ("canister_self_copy", "msg_caller_copy"):
            if values[1] != 0 or values[2] != 1:
                raise wasmtime.Trap("unexpected fixture principal copy")
            memory.write(caller, b"\x04", values[0])
        elif name in ("msg_arg_data_size", "time", "performance_counter"):
            return 0
        elif name == "msg_arg_data_copy":
            if values[2] != 0:
                raise wasmtime.Trap("unexpected argument copy")
        else:
            raise wasmtime.Trap("unsupported test-host call: " + name)
        return None
    return invoke


for item in module.imports:
    if item.module != "ic0" or not isinstance(item.type, wasmtime.FuncType):
        raise RuntimeError("unexpected test import")
    linker.define_func(item.module, item.name, item.type, handler(item.name), access_caller=True)
started = time.monotonic()
instance = linker.instantiate(store, module)
instance.exports(store)["canister_init"](store)
print(f"Pure compiled cryptography assertions passed: {time.monotonic() - started:.2f}s; fuel={budget - store.get_fuel()}")
print("No replica, live service, account, release or performance acceptance is claimed.")