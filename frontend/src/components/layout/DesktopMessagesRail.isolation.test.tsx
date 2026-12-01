import { act, render, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IcpTargetConfig } from "@/live/targetRegistry";
const state = vi.hoisted(() => ({ icp: false, fetching: false, queries: [] as any[], dms: [] as any[], from: vi.fn(), rpc: vi.fn(),
  target: { alias: "test", provider: "icp", networkKind: "cloud_engine", deploymentClass: "cloud_engine",
    status: "active", host: "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net", canisterIds: {
      identity_access: "h5lly-yyaaa-aaac5-aadqq-cai", messaging_domain: "gzgek-byaaa-aaac5-aadwq-cai",
      pii_access_control: "ekzhk-jaaaa-aaac5-aadya-cai",
    } } satisfies IcpTargetConfig,
}));
vi.mock("@tanstack/react-query", async original => ({
  ...await original<typeof import("@tanstack/react-query")>(),
  useQuery: (options: any) => {
    state.queries.push(options);
    return options.queryKey[0] === "dm-conversations" ? { data: state.dms, isFetching: state.fetching } : {};
  },
  useQueryClient: () => ({ getQueryData: () => undefined }),
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "paul" }, initialized: true }),
  useOptionalAuth: () => null,
}));
vi.mock("@/hooks/useClubTheme", () => ({ useClubTheme: () => ({ activeClubFilter: "club-1", activeClubTeamIds: [] }) }));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => state.icp, tryGetActiveIcpTarget: () => state.target }));
vi.mock("@/features/messaging/inbox/useIcpDmInboxUpdates", () => ({ useIcpDmInboxUpdates: () => undefined }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: state.from, rpc: state.rpc } }));
import { DesktopMessagesRail } from "./DesktopMessagesRail";
import { addPendingEncryptedSend, clearEncryptedPreviews, encryptedDmMailbox, rememberEncryptedPreview } from "@/live/privateChat/encryptedPreviewMemory";
beforeEach(() => { vi.clearAllMocks(); state.icp = false; state.fetching = false; state.queries = []; state.dms = []; });
afterEach(() => { cleanup(); clearEncryptedPreviews(); });
describe("queued desktop inbox reads during secure sign-in restoration", () => {
  it.each(["desktop-rail-dms", "desktop-rail-groups", "desktop-rail-teams", "desktop-rail-clubs", "desktop-rail-club-scope"])(
    "retires %s before legacy storage access", async key => {
      render(<DesktopMessagesRail />);
      state.icp = true;
      const options = state.queries.find(q => q.queryKey[0] === key);
      expect(options).toBeDefined();
      await expect(options.queryFn()).rejects.toThrow("Your sign-in changed");
      expect(state.from).not.toHaveBeenCalled(); expect(state.rpc).not.toHaveBeenCalled();
    },
  );
});

describe("desktop encrypted DM previews", () => {
  const peer = { id: "bob", display_name: "Bob", avatar_url: null };
  const age = new Date(2_000).toISOString();
  const mailbox = () => encryptedDmMailbox(state.target, "paul");

  it("shows a reply on the first paint of the conversation, even when cached metadata is available early", () => {
    state.icp = true;
    state.fetching = true;
    state.dms = [{ id: "dm-1", updated_at: age, other_user: peer,
      last_message: { text: "", created_at: age, encrypted_message_count: 2, encrypted_preview_loading: true } }];
    render(<DesktopMessagesRail />);
    const options = state.queries.find(q => q.queryKey[0] === "dm-conversations");
    expect(options.refetchOnMount({ state: { data: state.dms } })).toBe("always");
    expect(screen.getByRole("status", { name: "Loading messages" })).toBeTruthy();
    expect(screen.queryByText("Encrypted message")).toBeNull();
    expect(screen.queryByRole("button", { name: /Bob/ })).toBeNull();
    act(() => rememberEncryptedPreview(mailbox(), "dm-1", { text: "Previous reply", sentAtMs: 1_000, authorId: "bob" }));
    expect(screen.getByText("Bob: Previous reply")).toBeTruthy();
    act(() => rememberEncryptedPreview(mailbox(), "dm-1", { text: "Latest reply", sentAtMs: 2_000, authorId: "bob" }));
    expect(screen.getByText("Bob: Latest reply")).toBeTruthy();
    expect(screen.queryByText("Encrypted message")).toBeNull();
    expect(state.from).not.toHaveBeenCalled();
  });

  it("shows the first still-sending message with its own text and thread link", () => {
    state.icp = true;
    state.fetching = true;
    render(<DesktopMessagesRail />);
    act(() => addPendingEncryptedSend(mailbox(), "dm-1", peer,
      { id: "first", body: "First outgoing reply", sentAtMs: 2_000, status: "sending" }));
    expect(screen.getByRole("button", { name: /Bob.*First outgoing reply.*Sending/ })).toBeTruthy();
  });
});
