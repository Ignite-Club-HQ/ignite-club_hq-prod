import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AuthMethodChoice } from "./AuthMethodChoice";

const props = {
  value: "supabase" as const,
  onChange: vi.fn(),
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("sign-in method choice", () => {
  it.each([
    ["supabase", "icp"],
    ["icp", "supabase"],
  ] as const)("switches from %s to %s without prompting", (value, next) => {
    render(<AuthMethodChoice {...props} value={value} />);
    fireEvent.click(screen.getByRole("button", { name: "Use a different sign-in method" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith(next);
  });
  it("does not switch providers while sign-in is busy", () => {
    render(<AuthMethodChoice {...props} disabled />);
    fireEvent.click(screen.getByRole("button", { name: "Use a different sign-in method" }));
    expect(props.onChange).not.toHaveBeenCalled();
  });
});
