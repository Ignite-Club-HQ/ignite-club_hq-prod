// Minimal Candid binding for the restricted sandbox service principal.
export const workerIdl = ({ IDL: I }) => {
  const n = I.Nat,
    t = I.Text;
  const status = I.Record({
    id: n,
    revision: n,
    version: n,
    account: t,
    session: t,
    state: t,
  });
  const listing = I.Record({
    id: n,
    revision: n,
    fee: n,
    club: t,
    offer: I.Record({ title: t, gross: n }),
  });
  const order = I.Record({ listing, created: I.Int, reference: I.Opt(t) });
  return I.Service({
    is_live: I.Func([], [I.Bool], ["query"]),
    sandbox_order: I.Func([n], [order], []),
    sandbox_status: I.Func([n], [status], []),
    sandbox_queue: I.Func([], [I.Vec(n)], []),
    begin_checkout: I.Func([n, n, t], [status], []),
    bind_checkout: I.Func([n, n, t, t], [], []),
    expire_checkout: I.Func([n, n, t], [], []),
    sandbox_receipt: I.Func([n, t, n, n], [], []),
    reconcile_adjustment: I.Func([n, n, t, n, n, I.Bool], [], []),
  });
};
