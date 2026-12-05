import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { EventDutyTeamAssignment } from "./DutyTeamPicker";

const state = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), routes: vi.fn(), toast: vi.fn() }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => true }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (area: string, handlers: { icp: (ctx: object) => unknown }, scope: unknown) => {
    state.routes(area, scope);
    return handlers.icp({});
  },
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => { throw new Error("ICP used Supabase"); } } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock("@/live/features/events", () => ({ getLiveEventDutyTeam: state.read, setLiveEventDutyTeam: state.write }));
vi.mock("@/live/features/membership", () => ({
  listLiveMembershipTeams: async () => ([{ id: "team-a", name: "Team A", is_active: true }]),
}));
vi.mock("@/components/ui/select", () => ({
  Select: ({ children, value, onValueChange, disabled }: { children: ReactNode; value: string; onValueChange: (s: string) => void; disabled: boolean }) => (
    <select aria-label="Team on duty" value={value} onChange={event => onValueChange(event.target.value)} disabled={disabled}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => <option value={value}>{children}</option>,
}));

beforeEach(async () => {
  vi.resetAllMocks();
  state.read.mockResolvedValue(null);
  await Promise.all([import("@/live/features/events"), import("@/live/features/membership")]);
});

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <EventDutyTeamAssignment eventId="evt-1" clubId="club-1" canEdit />
  </QueryClientProvider>);
  return client;
}

it("shows the pending team and commits from the ICP acknowledgement without waiting for a second read", async () => {
  let confirm!: () => void;
  state.write.mockImplementationOnce(() => new Promise<void>(resolve => { confirm = resolve; }));
  const client = open();
  await screen.findByRole("option", { name: "Team A" }, { timeout: 5000 });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "team-a" } });
  expect(screen.getByRole("combobox")).toHaveValue("team-a");
  expect(screen.getByRole("status")).toHaveTextContent("Saving duty team");
  expect(state.toast).not.toHaveBeenCalled();
  await waitFor(() => expect(state.write).toHaveBeenCalledWith({}, "evt-1", "team-a"));
  expect(state.routes).toHaveBeenCalledWith("events", expect.objectContaining({ attempts: 1, clubId: "club-1", eventId: "evt-1" }));
  await act(async () => confirm());
  expect(state.read).toHaveBeenCalledOnce();
  expect(client.getQueryData(["event-duty-team", "evt-1"])).toBe("team-a");
  expect(screen.getByRole("combobox")).toBeEnabled();
});

it("restores the confirmed team when the ICP write is refused", async () => {
  state.write.mockRejectedValueOnce(new Error("Could not validate duty team"));
  open();
  await screen.findByRole("option", { name: "Team A" }, { timeout: 5000 });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "team-a" } });
  await waitFor(() => expect(state.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not update duty team" })));
  expect(screen.getByRole("combobox")).toHaveValue("__no_team__");
  expect(state.read).toHaveBeenCalledOnce();
});
