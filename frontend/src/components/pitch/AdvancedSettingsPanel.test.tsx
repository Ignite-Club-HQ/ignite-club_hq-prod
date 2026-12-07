import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AdvancedSettingsPanel } from "./AdvancedSettingsPanel";

const renderPanel = (overrides = {}, readOnly = false, target = 5) => {
  const onChange = vi.fn();
  render(
    <AdvancedSettingsPanel
      open
      onToggle={vi.fn()}
      overrides={overrides}
      readOnly={readOnly}
      onChange={onChange}
      defaultMaxSpreadMinutes={target}
    />,
  );
  return onChange;
};

describe("AdvancedSettingsPanel", () => {
  it("shows the automatic target for short games and the practical shift floor", () => {
    renderPanel({}, false, 1);
    expect(screen.getByLabelText("Max playing-time spread")).toHaveValue("60");
    expect(screen.getByLabelText("Allow short cameos vs protect player shifts")).toHaveValue("120");
  });

  it("updates only the adjusted expert control", () => {
    const onChange = renderPanel();

    fireEvent.change(
      screen.getByLabelText("Fairer minutes vs fewer stoppages"),
      { target: { value: "360" } },
    );

    expect(onChange).toHaveBeenCalledWith({ standardTargetIntervalSec: 360 });
  });

  it("resets an individual override without changing the remaining settings", () => {
    const onChange = renderPanel({
      standardTargetIntervalSec: 360,
      minShiftSeconds: 240,
    });

    fireEvent.click(screen.getAllByRole("button", { name: "reset" })[0]);

    expect(onChange).toHaveBeenCalledWith({ minShiftSeconds: 240 });
  });

  it("does not mutate parent-controlled overrides", () => {
    const onChange = renderPanel({ standardTargetIntervalSec: 360 }, true);

    fireEvent.change(
      screen.getByLabelText("Fairer minutes vs fewer stoppages"),
      { target: { value: "300" } },
    );

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText("These thresholds are controlled by the parent screen and can't be changed here.")).toBeInTheDocument();
  });
});
