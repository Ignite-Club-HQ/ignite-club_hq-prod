import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClubPlanTabs } from "./ClubPlanTabs";

const proContent = <div>Pro details</div>;
const footballContent = <div>Football details</div>;
const proTab = () => screen.getByRole("tab", { name: /^Ignite Pro/ });
const footballTab = () => screen.getByRole("tab", { name: /^Ignite Football Pro/ });

describe("Club plan tabs", () => {
  it.each(["pro", "pro_football"] as const)(
    "opens the active %s plan and allows switching away and back",
    async (activeTier) => {
      const user = userEvent.setup();
      render(<ClubPlanTabs {...{ activeTier, proContent, footballContent }} />);

      const active = activeTier === "pro" ? proTab() : footballTab();
      const other = activeTier === "pro" ? footballTab() : proTab();
      expect(active).toHaveAttribute("aria-selected", "true");
      expect(active).toHaveTextContent("✓");
      expect(other).not.toHaveTextContent("✓");
      expect(active).toBeEnabled();
      expect(other).toBeEnabled();

      await user.click(other);
      expect(other).toHaveAttribute("aria-selected", "true");
      expect(active).toHaveTextContent("✓");
      expect(other).not.toHaveTextContent("✓");

      await user.click(active);
      expect(active).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("tabpanel", { name: activeTier === "pro" ? /^Ignite Pro/ : /^Ignite Football Pro/ }))
        .toHaveTextContent(activeTier === "pro" ? "Pro details" : "Football details");
    },
  );

  it("defaults to Ignite Pro without an active plan and follows a late Football subscription", () => {
    const { rerender } = render(<ClubPlanTabs activeTier={null} {...{ proContent, footballContent }} />);
    expect(proTab()).toHaveAttribute("aria-selected", "true");
    expect(proTab()).not.toHaveTextContent("✓");
    expect(footballTab()).not.toHaveTextContent("✓");

    rerender(<ClubPlanTabs activeTier="pro_football" {...{ proContent, footballContent }} />);
    expect(footballTab()).toHaveAttribute("aria-selected", "true");
    expect(footballTab()).toHaveTextContent("✓");
  });

  it("preserves a deliberate tab choice when subscription data updates", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ClubPlanTabs activeTier={null} {...{ proContent, footballContent }} />);
    await user.click(footballTab());

    rerender(<ClubPlanTabs activeTier="pro" {...{ proContent, footballContent }} />);
    expect(footballTab()).toHaveAttribute("aria-selected", "true");
    expect(proTab()).toHaveTextContent("✓");
    expect(footballTab()).not.toHaveTextContent("✓");
  });

  it("uses the next club's active plan when the scope key changes", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ClubPlanTabs key="first" activeTier="pro" {...{ proContent, footballContent }} />);
    await user.click(footballTab());

    rerender(<ClubPlanTabs key="second" activeTier="pro" {...{ proContent, footballContent }} />);
    expect(proTab()).toHaveAttribute("aria-selected", "true");
  });
});
