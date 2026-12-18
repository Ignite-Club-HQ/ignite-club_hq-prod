import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReportAd } from "./ReportAd";

const mocks = vi.hoisted(() => ({ pause: vi.fn(), submit: vi.fn(), insert: vi.fn(), email: false, identity: "account" }));
vi.mock("./AdMobPrivacy", () => ({ useCommercialPrivacy: () => ({ account: "account", commercial: true, pause: mocks.pause }) }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_: string, handlers: { icp: (ctx: unknown) => unknown; supabase: () => unknown }) =>
    mocks.email ? handlers.supabase() : handlers.icp({ identity: { getPrincipal: () => ({ toText: () => mocks.identity }) } }),
}));
vi.mock("@/live/features/insights", () => ({ submitLiveFeedback: mocks.submit }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({ insert: mocks.insert }) } }));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.email = false;
  mocks.identity = "account";
});
afterEach(cleanup);

function send() {
  fireEvent.click(screen.getByText("Report ad"));
  expect(mocks.submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Send report and pause ads"));
}

it("submits a bounded first-party report without Google IDs, club names or messages", async () => {
  render(<ReportAd source="Google" placement="chat-thread" reference="must-not-be-sent" />);
  send();
  await waitFor(() => expect(mocks.pause).toHaveBeenCalledWith(true));
  expect(mocks.submit).toHaveBeenCalledOnce();
  const [, kind, title, message, url] = mocks.submit.mock.calls[0];
  expect([kind, title, url]).toEqual(["bug", "Inappropriate advertisement", null]);
  expect(message).toContain("Google · chat-thread");
  expect(message).not.toContain("must-not-be-sent");
  expect(mocks.insert).not.toHaveBeenCalled();
});

it("shows an unconfirmed save without claiming success on email", async () => {
  mocks.email = true;
  mocks.insert.mockResolvedValue({ error: new Error("failed") });
  render(<ReportAd source="Website" placement="home" reference="booking-42" />);
  send();
  expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t confirm");
  expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
    user_id: "account", description: expect.stringContaining("booking-42"),
  }));
  expect(mocks.pause).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Pause ads without reporting"));
  expect(mocks.pause).toHaveBeenCalledWith(true);
  expect(mocks.insert).toHaveBeenCalledOnce();
});

it("does not submit across accounts", async () => {
  mocks.identity = "different";
  render(<ReportAd source="Ignite" placement="events" />);
  send();
  await screen.findByRole("alert");
  expect(mocks.submit).not.toHaveBeenCalled();
});
