import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { useEventDutyMutations } from "./useEventDutyMutations";

const state = vi.hoisted(() => ({ assign: vi.fn(), create: vi.fn(), toast: vi.fn(), supabase: vi.fn() }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => true }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_area: string, handlers: { icp: (ctx: object) => unknown }) => handlers.icp({}),
}));
vi.mock("@/live/features/events", () => ({ assignLiveEventDuty: state.assign, createLiveOpenDuty: state.create }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: state.toast }) }));
const key = ["event-duties", "evt-1"];
const duty = { id: "open:slot-a", event_id: "evt-1", name: "Canteen", assigned_to: null, status: "open", profiles: null };

function hook(selected: typeof duty & { pending?: boolean } = duty, rows = [selected]) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  client.setQueryData(key, rows);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const setAssignDialogOpen = vi.fn();
  const { result } = renderHook(() => useEventDutyMutations({
    supabase: { from: state.supabase }, useIcpLab: false, id: "evt-1", localIcpPersona: "", event: { club_id: "club-1" },
    duties: rows, user: { id: "staff" }, profile: null, selectedDutyId: selected.id,
    setNewDutyName: vi.fn(), setSelectedPresetDuty: vi.fn(), setAddDutyOpen: vi.fn(), setAssignDialogOpen,
    setSelectedDutyId: vi.fn(), setSelectedUserId: vi.fn(),
  }), { wrapper });
  return { result, client, setAssignDialogOpen };
}

beforeEach(() => {
  vi.resetAllMocks();
  state.supabase.mockImplementation(() => { throw new Error("ICP used Supabase"); });
});

it("saves an exact open slot in one ICP call and reconciles the receipt", async () => {
  state.assign.mockResolvedValue({ slot_id: ["slot-a"], assigned_to: ["member-a"] });
  const { result, client, setAssignDialogOpen } = hook();
  await act(async () => result.current.assignDutyMutation.mutateAsync("member-a"));
  expect(state.assign).toHaveBeenCalledExactlyOnceWith({}, {
    eventId: "evt-1", slotId: "slot-a", previous: null, duty: "Canteen", assignee: "member-a",
  });
  expect(client.getQueryData(key)).toEqual([{ ...duty, id: "evt-1:member-a:Canteen", assigned_to: "member-a" }]);
  expect(setAssignDialogOpen).toHaveBeenCalledWith(false);
  expect(state.supabase).not.toHaveBeenCalled();
});

it("keeps the picker open and exposes the error when a pending or stale duty cannot be assigned", async () => {
  const { result, setAssignDialogOpen } = hook({ ...duty, id: "pending-1", pending: true });
  act(() => result.current.assignDutyMutation.mutate("member-a"));
  await waitFor(() => expect(result.current.assignDutyMutation.error?.message).toContain("The duty changed"));
  expect(state.assign).not.toHaveBeenCalled();
  expect(state.supabase).not.toHaveBeenCalled();
  expect(setAssignDialogOpen).not.toHaveBeenCalled();
});

it("replaces a newly created duty placeholder with the authoritative slot ID", async () => {
  state.create.mockResolvedValue({ id: "new-slot", event_id: "evt-1", duty: "Snacks" });
  const { result, client } = hook(duty, []);
  await act(async () => result.current.addDutyMutation.mutateAsync({ dutyName: "Snacks" }));
  expect(client.getQueryData(key)).toEqual([expect.objectContaining({ id: "open:new-slot", name: "Snacks" })]);
});
