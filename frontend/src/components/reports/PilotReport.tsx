import { useState } from "react";
import { z } from "zod";

const count = z.number().int().nonnegative().safe();
const cents = z.string().regex(/^(0|[1-9]\d{0,14})$/);
const snapshot = z
  .object({
    format: z.literal("ignite-sandbox-v1"),
    generated: z.string().datetime(),
    referrals: z
      .object({
        nominations: count,
        accepted: count,
        businesses: count,
        acquired: count,
        active: count.nullable(),
        introducers: count.nullable(),
      })
      .strict(),
    sandbox: z
      .object({
        reservations: count,
        expired: count,
        paid: count,
        refunded: count,
        needsReview: count,
        pending: count,
        paidGrossCents: cents,
        paidFeeCents: cents,
        returnedCents: cents,
        returnedFeeCents: cents,
      })
      .strict(),
    costPerActiveClubCents: cents.nullable(),
  })
  .strict();
const money = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  currencyDisplay: "code",
});
const amount = (value: string | null) =>
  value === null ? "Unknown" : money.format(Number(value) / 100);

export function PilotReport() {
  const [data, setData] = useState<z.infer<typeof snapshot>>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const r = data?.referrals,
    s = data?.sandbox;
  return (
    <details className="rounded-lg border p-4">
      <summary className="cursor-pointer font-semibold">
        Sponsorship pilot · Sandbox
      </summary>
      <p className="my-2 text-sm">
        All clubs, independent of the filters below. Open an aggregate report
        locally. Figures are unverified test data and exclude processing fees.
      </p>
      <input
        type="file"
        accept=".json"
        aria-label="Open pilot report"
        disabled={busy}
        onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          if (!file) return;
          e.currentTarget.value = "";
          setError(false);
          setData(undefined);
          setBusy(true);
          try {
            if (file.size > 16384) throw Error();
            setData(snapshot.parse(JSON.parse(await file.text())));
          } catch {
            setError(true);
          } finally {
            setBusy(false);
          }
        }}
      />
      {error && (
        <p role="alert">Choose a valid Ignite sandbox report under 16 KiB.</p>
      )}
      {data && r && s && (
        <>
          <p className="my-3">
            Generated {new Date(data.generated).toLocaleString()}
          </p>
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Object.entries({
              Nominations: r.nominations,
              "Businesses with nominations": r.businesses,
              "Accepted links": r.accepted,
              "New clubs attributed": r.acquired,
              "Active clubs": r.active,
              "Businesses introducing active clubs": r.introducers,
              "Cost per active club": amount(data.costPerActiveClubCents),
              Reservations: s.reservations,
              Pending: s.pending,
              Expired: s.expired,
              Paid: s.paid,
              Refunded: s.refunded,
              "Review required": s.needsReview,
              "Paid packages": amount(s.paidGrossCents),
              "Ignite fees on paid packages": amount(s.paidFeeCents),
              Refunds: amount(s.returnedCents),
              "Fees returned": amount(s.returnedFeeCents),
            }).map(([label, value]) => (
              <div key={label}>
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="font-semibold">{value ?? "Unknown"}</dd>
              </div>
            ))}
          </dl>
          <button
            type="button"
            className="mt-3 underline"
            onClick={() => setData(undefined)}
          >
            Clear report
          </button>
        </>
      )}
    </details>
  );
}
