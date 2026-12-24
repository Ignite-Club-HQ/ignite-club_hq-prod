import { render, screen, fireEvent } from "@testing-library/react";
import { it, expect } from "vitest";
import { PilotReport } from "./PilotReport";

it("shows sandbox totals, treats missing evidence as unknown and clears stale data on invalid import", async () => {
  const report = {
    format: "ignite-sandbox-v1",
    generated: "2026-08-10T00:00:00.000Z",
    referrals: {
      nominations: 3,
      accepted: 2,
      businesses: 1,
      acquired: 1,
      active: null,
      introducers: null,
    },
    sandbox: {
      reservations: 1,
      expired: 0,
      paid: 1,
      refunded: 0,
      needsReview: 0,
      pending: 0,
      paidGrossCents: "100000",
      paidFeeCents: "10000",
      returnedCents: "0",
      returnedFeeCents: "0",
    },
    costPerActiveClubCents: null,
  };
  render(<PilotReport />);
  const input = screen.getByLabelText("Open pilot report");
  const upload = (data: unknown) =>
    fireEvent.change(input, {
      target: {
        files: [{ size: 500, text: async () => JSON.stringify(data) }],
      },
    });
  upload(report);
  await screen.findByText(/AUD\s*100\.00/);
  expect(screen.getAllByText("Unknown")).toHaveLength(3);
  upload({ ...report, club: "unexpected" });
  await screen.findByRole("alert");
  expect(screen.queryByText(/AUD\s*100\.00/)).toBeNull();
});
