import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ upkeep: vi.fn(), groups: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "caller" } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: (_feature: string, handlers: { icp: (ctx: object) => unknown }) => handlers.icp({}) }));
vi.mock("@/live/defaultClubChats", () => ({ ensureLiveDefaultClubChats: reads.upkeep }));
vi.mock("@/live/features/messaging", () => ({ listLiveGroupsByClub: reads.groups, listLiveGroupsByTeam: reads.groups, softDeleteLiveGroup: vi.fn() }));

import ChatGroupsList from "./ChatGroupsList";
afterEach(cleanup);

it("shows authorized club groups without waiting for optional staff-chat setup", async () => {
  let complete: ((value: string[]) => void) | undefined;
  reads.upkeep.mockImplementation(() => new Promise<string[]>(resolve => { complete = resolve; }));
  reads.groups.mockResolvedValue([{ conversationId: "existing", name: "Existing group", clubId: "club", teamId: null }]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    render(<QueryClientProvider client={client}><MemoryRouter><ChatGroupsList clubId="club" /></MemoryRouter></QueryClientProvider>);
    await screen.findByText("Existing group");
    expect(client.getQueryData(["chat-groups", { clubId: "club", teamId: undefined }])).toEqual([
      expect.objectContaining({ id: "existing", name: "Existing group" }),
    ]);
    expect(reads.upkeep).toHaveBeenCalledOnce();
  } finally { complete?.([]); client.clear(); }
});