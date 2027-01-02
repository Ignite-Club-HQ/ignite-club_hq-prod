import { it, expect, vi } from "vitest";
import { render, fireEvent, screen, waitFor } from "@testing-library/react";
import { SponsorshipFees } from "./SponsorshipFees";
const actor = vi.hoisted(() => ({
  sponsorship_fees: vi.fn(async () => ({
    bps: 1000n,
    minimum: 0n,
    maximum: [],
    payments: true,
    version: 2n,
  })),
  fee_history: vi.fn(async () => []),
  update_fees: vi.fn(),
}));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: async () => actor,
}));
it("previews capped fees, warns for free promotions and requires confirmation", async () => {
  const confirm = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  try {
    render(<SponsorshipFees />);
    await screen.findByText(/Sponsor pays A\$770.00/);
    const change = (label: RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change(/Maximum/, "20");
    screen.getByText(/Sponsor pays A\$720.00/);
    change(/Commission/, "0");
    screen.getByText(/without earning a fee/);
    fireEvent.click(screen.getByText("Save changes"));
    expect(actor.update_fees).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Save changes"));
    await waitFor(() =>
      expect(actor.update_fees).toHaveBeenCalledWith({
        version: 2n,
        bps: 0n,
        minimum: 0n,
        maximum: [2000n],
        payments: true,
      }),
    );
    await screen.findByText("Settings saved.");
  } finally {
    confirm.mockRestore();
  }
});

it("never offers a default rate or save action when fee settings are unavailable", async () => {
  actor.fee_history.mockRejectedValueOnce(new Error("Method unavailable"));
  const view = render(<SponsorshipFees />);
  await view.findByText(/Fee editing is unavailable/);
  expect(view.queryByText("Save changes")).toBeNull();
  expect(view.queryByText(/Sponsor pays/)).toBeNull();
});
