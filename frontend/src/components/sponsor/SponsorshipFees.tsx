import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCallback, useEffect, useState } from "react";
import { withFeatureBackend } from "@/live/featureRouter";
import {
  market,
  serviceFee,
  type FeePolicy,
} from "@/live/features/marketplace";

function connect() {
  return withFeatureBackend<Awaited<ReturnType<typeof market>>>("admin", {
    icp: market,
    supabase: async () => {
      throw Error("Internet Identity required");
    },
  });
}

const dollars = (n: bigint) => "A$" + (Number(n) / 100).toFixed(2);
const decimal = (n: bigint) => (Number(n) / 100).toFixed(2);
const description = (p: FeePolicy) =>
  decimal(p.bps) +
  "% · min " +
  dollars(p.minimum) +
  " · " +
  (p.maximum.length ? "max " + dollars(p.maximum[0]) : "no cap") +
  (p.payments ? " · checkout allowed" : " · checkout paused");
const parse = (v: string) =>
  /^\d{1,6}(\.\d{1,2})?$/.test(v)
    ? BigInt(v.split(".")[0]) * 100n +
      BigInt((v.split(".")[1] ?? "").padEnd(2, "0"))
    : -1n;

type History = Awaited<
  ReturnType<Awaited<ReturnType<typeof market>>["fee_history"]>
>;
export function SponsorshipFees() {
  const [policy, setPolicy] = useState<FeePolicy>();
  const [history, setHistory] = useState<History>([]);
  const [rate, setRate] = useState("");
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [payments, setPayments] = useState(false);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const refresh = useCallback(async (input?: FeePolicy) => {
    setBusy(true);
    setMessage("");
    try {
      const actor = await connect();
      if (input) await actor.update_fees(input);
      const changes = await actor.fee_history();
      const current = changes[0]?.policy ?? (await actor.sponsorship_fees());
      setHistory(changes);
      setPolicy(current);
      setRate(decimal(current.bps));
      setMin(decimal(current.minimum));
      setMax(current.maximum.length ? decimal(current.maximum[0]) : "");
      setPayments(current.payments);
      if (input) setMessage("Settings saved.");
    } catch {
      setPolicy(undefined);
      setHistory([]);
      setMessage(
        "Fee editing is unavailable. The marketplace must support fee settings and your account needs fee administrator access.",
      );
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const draft: FeePolicy = {
    bps: parse(rate),
    minimum: parse(min),
    maximum: max ? [parse(max)] : [],
    payments,
    version: policy?.version ?? 0n,
  };
  const cap = draft.maximum[0] ?? 99999899n;
  const valid =
    draft.bps >= 0n &&
    draft.bps <= 10000n &&
    draft.minimum >= 0n &&
    cap >= draft.minimum &&
    cap <= 99999899n &&
    (draft.bps !== 0n || !draft.minimum);
  const fee = serviceFee(70000n, draft);
  return (
    <>
      {busy && <p role="status">Checking settings…</p>}
      <p role="status">{message}</p>
      {!policy && !busy && (
        <Button variant="outline" onClick={() => void refresh()}>
          Reload
        </Button>
      )}
      {policy && (
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <p>The website adds the Ignite fee to the club price.</p>
          <p>Current settings · {description(policy)}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            {(
              [
                ["Commission (%)", rate, setRate],
                ["Minimum (AUD)", min, setMin],
                ["Maximum (AUD)", max, setMax],
              ] as const
            ).map(([label, value, set]) => (
              <label key={label}>
                {label}
                <Input
                  className="mt-1"
                  value={value}
                  inputMode="decimal"
                  placeholder={label === "Maximum (AUD)" ? "No cap" : undefined}
                  onChange={(e) => set(e.target.value)}
                />
              </label>
            ))}
          </div>
          <label className="block">
            <input
              type="checkbox"
              checked={payments}
              onChange={(e) => setPayments(e.target.checked)}
            />{" "}
            Allow new checkouts when payments are available
          </label>
          <p className="text-sm">
            Prices apply to new and edited packages. Pausing leaves existing
            Stripe sessions open.
          </p>
          {valid ? (
            <div className="rounded-lg bg-muted p-3" aria-live="polite">
              Club receives A$700.00 · Sponsor pays {dollars(70000n + fee)} ·
              Ignite earns {dollars(fee)} before Stripe fees.
              {fee === 0n && (
                <p role="alert">
                  Ignite will cover processing without earning a fee.
                </p>
              )}
            </div>
          ) : (
            <p role="alert">
              Use 0–100% and up to two decimals. Minimum must be zero for 0% and
              cannot exceed the cap.
            </p>
          )}
          <Button
            className="w-full sm:w-auto"
            disabled={!valid || description(policy) === description(draft)}
            onClick={() => {
              if (
                window.confirm(
                  "Apply sponsorship settings? " + description(draft),
                )
              )
                void refresh(draft);
            }}
          >
            Save changes
          </Button>
          <details>
            <summary>Change history</summary>
            {history.length === 0 && <p>No changes yet.</p>}
            {history.map(({ policy: p, by, at }) => (
              <p className="break-all py-2 text-sm" key={String(p.version)}>
                {new Date(Number(at / 1000000n)).toLocaleString()} ·{" "}
                {description(p)} · {by.toText()}
              </p>
            ))}
          </details>
        </fieldset>
      )}
    </>
  );
}
