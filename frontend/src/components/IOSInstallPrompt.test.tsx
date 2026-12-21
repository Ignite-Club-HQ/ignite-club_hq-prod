import { act, fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IOSInstallPrompt } from "./IOSInstallPrompt";

const prompt = "Get the Ignite Club HQ App";

function elapsePromptDelay() {
  act(() => vi.advanceTimersByTime(2000));
}

describe("app install prompt during account entry", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    "/auth",
    "/complete-profile/",
    "/join/team-invite",
    "/join/p/guardian-invite",
    "/join-club/club-invite",
    "/i/short-invite",
    "/j/short-invite",
  ])("keeps %s clear after the prompt delay", (path) => {
    render(<MemoryRouter initialEntries={[path]}><IOSInstallPrompt /></MemoryRouter>);
    elapsePromptDelay();
    expect(screen.queryByRole("heading", { name: prompt })).not.toBeInTheDocument();
  });

  it("shows the prompt on Home after account entry", () => {
    render(
      <MemoryRouter initialEntries={["/join-club/club-invite"]}>
        <Link to="/">Home</Link>
        <IOSInstallPrompt />
      </MemoryRouter>,
    );
    elapsePromptDelay();
    expect(screen.queryByRole("heading", { name: prompt })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Home" }));
    expect(screen.getByRole("heading", { name: prompt })).toBeInTheDocument();
  });
});
