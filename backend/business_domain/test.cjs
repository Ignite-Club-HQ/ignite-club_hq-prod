// Run with node test.cjs using motoko 5.12, @dfinity/pic 0.25 and @icp-sdk/core.
const mo = require("motoko");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { PocketIc, PocketIcServer, createIdentity } = require("@dfinity/pic");
const { IDL: I } = require("@icp-sdk/core/candid");
mo.loadPackage(require("motoko/packages/latest/core.json"));
mo.write("main.mo", fs.readFileSync(__dirname + "/main.mo", "utf8"));
assert.equal(
  fs.readFileSync(__dirname + "/business.did", "utf8"),
  mo.candid("main.mo"),
);
const wasm = mo.wasm("main.mo", "ic").wasm;
mo.write(
  "mock.mo",
  `import Principal "mo:core/Principal";
persistent actor {
  var suspended = false;
  public func suspend() : async () { suspended := true };
  public shared func read_member_admission(p : Principal) : async {
    #Ok : {eligibility : {subject : Principal; decision : {#Eligible; #Denied}};
           account : ?{id : Text; status : {#Active; #Suspended}; principals : [Principal]}};
    #Err : Text
  } {
    #Ok({eligibility = {subject=p;decision=#Eligible};account=?{id=p.toText();status=if (suspended) #Suspended else #Active;principals=[p]}})
  }
}`,
);
const mock = mo.wasm("mock.mo", "ic").wasm;
const t = I.Text,
  n = I.Null,
  role = I.Variant({ manager: n, viewer: n });
const profile = I.Record({
  name: t,
  contact: t,
  region: t,
  industry: t,
  website: t,
});
const grant = { account: t, role };
const action = I.Variant({
  open: n,
  create: profile,
  edit: profile,
  verify: t,
  invite: I.Record(grant),
  remove: t,
  accept: n,
  decline: n,
});
const view = I.Record({
  id: t,
  name: t,
  verified: I.Bool,
  role: t,
  revision: I.Nat,
  grants: I.Vec(I.Record({ ...grant, pending: I.Bool })),
  profile: I.Opt(profile),
});
const idlFactory = () =>
  I.Service({
    configure: I.Func([I.Bool, I.Vec(I.Principal)], [], []),
    issue_code: I.Func([t, t], [t], []),
    can_enter: I.Func([], [I.Bool], []),
    is_live: I.Func([], [I.Bool], ["query"]),
    workspace: I.Func(
      [t, I.Nat, action],
      [I.Record({ account: t, businesses: I.Vec(view), notice: t })],
      [],
    ),
  });
async function test() {
  const server = await PocketIcServer.start();
  let pic;
  try {
    pic = await PocketIc.create(server.getUrl());
    const users = ["admin", "owner", "manager", "other", "verifier"].map(
      createIdentity,
    );
    const [admin, owner, manager, other, verifier] = users;
    const principal = (u) => u.getPrincipal();
    const { canisterId, actor: auth } = await pic.setupCanister({
      wasm: mock,
      idlFactory: () => I.Service({ suspend: I.Func([], [], []) }),
    });
    const arg = I.encode(
      [I.Principal, I.Principal],
      [canisterId, principal(verifier)],
    );
    const { actor: a } = await pic.setupCanister({
      sender: principal(admin),
      wasm,
      idlFactory,
      arg,
    });
    const act = (u) => {
      a.setIdentity(u);
      return a;
    };
    const run = async (u, action = { open: null }, rev = 0) =>
      (await act(u).workspace("1", BigInt(rev), action)).businesses;
    assert.equal(await a.is_live(), false);
    await assert.rejects(run(owner));
    await assert.rejects(act(other).configure(true, []));
    await act(admin).configure(false, [owner, manager, other].map(principal));
    assert.equal(await act(owner).can_enter(), true);
    const p = {
      name: "Example",
      contact: "test@example.invalid",
      region: "WA",
      industry: "Sport",
      website: "",
    };
    assert.equal((await run(owner, { create: p }))[0].role, "owner");
    await assert.rejects(run(owner, { create: p }));
    assert.deepEqual(await run(other), []);
    const code = "a".repeat(32);
    await assert.rejects(act(other).issue_code("1", code));
    assert.equal(await act(verifier).issue_code("1", code), p.contact);
    assert.equal((await run(owner, { verify: "wrong" }, 1))[0].verified, false);
    assert.equal((await run(owner, { verify: code }, 2))[0].verified, true);
    await assert.rejects(run(owner, { verify: code }, 3));
    const account = principal(manager).toText();
    await run(owner, { invite: { account, role: { manager: null } } }, 3);
    assert.deepEqual((await run(manager))[0].profile, []);
    await assert.rejects(run(manager, { edit: p }, 4));
    await run(manager, { accept: null }, 4);
    await assert.rejects(
      run(manager, { edit: { ...p, contact: "other@example.invalid" } }, 5),
    );
    await run(manager, { edit: { ...p, name: "Edited" } }, 5);
    await assert.rejects(run(owner, { remove: account }, 5));
    await run(owner, { remove: account }, 6);
    assert.deepEqual(await run(manager), []);
    assert.equal(
      (
        await run(owner, { edit: { ...p, contact: "next@example.invalid" } }, 7)
      )[0].verified,
      false,
    );
    await act(verifier).issue_code("1", code);
    await pic.advanceTime(901000);
    await pic.tick();
    await assert.rejects(run(owner, { verify: code }, 8));
    await act(verifier).issue_code("1", code);
    for (let i = 0; i < 5; i++) await run(owner, { verify: "wrong" }, 8 + i);
    await assert.rejects(run(owner, { verify: code }, 13));
    await auth.suspend();
    await assert.rejects(run(owner));
    await act(admin).configure(false, []);
    await assert.rejects(run(owner));
    console.log(
      "Business preview, identity, verification, grants, isolation and shutdown passed",
    );
  } finally {
    await pic?.tearDown();
    await server.stop();
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
