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
  it("switches directly to the selected provider", () => {
    render(<AuthMethodChoice {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Use a different sign-in method" }));
    expect(screen.getByRole("dialog", { name: "Choose how to sign in" })).toBeInTheDocument();
    expect(screen.getByText("Passkey, Google, Apple or Microsoft")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Sign in with Internet Identity/ }));
    expect(props.onChange).toHaveBeenCalledWith("icp");
  });
  it("keeps email sign-in separate", () => {
    render(<AuthMethodChoice {...props} value="icp" />);
    fireEvent.click(screen.getByRole("button", { name: "Use a different sign-in method" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in with email" }));
    expect(props.onChange).toHaveBeenCalledWith("supabase");
  });
  it("does not switch providers while sign-in is busy", () => {
    render(<AuthMethodChoice {...props} disabled />);
    fireEvent.click(screen.getByRole("button", { name: "Use a different sign-in method" }));
    expect(props.onChange).not.toHaveBeenCalled();
  });
});
