import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { VaultSourcePhotos } from "./VaultSourcePhotos";

const route = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: route }));
vi.mock("@/components/chat/ChatMediaViewer", () => ({
  ChatMediaViewer: ({ chatType, chatId, clubId }: { chatType: string; chatId: string; clubId: string }) =>
    <output>{[chatType, chatId, clubId].join("/")}</output>,
}));
const club = { type: "club", clubId: "c", clubName: "Club" } as const;
const team = { ...club, type: "team", teamId: "t", teamName: "Team" } as const;
afterEach(() => { cleanup(); route.mockReturnValue(true); });

it.each([
  [club, "/media?club=c", "club/c/c"],
  [team, "/media?club=c&team=t", "team/t/c"],
] as const)("opens the scoped originals on demand for %o", async (view, href, chat) => {
  render(<MemoryRouter><VaultSourcePhotos view={view} /></MemoryRouter>);
  expect(screen.getByRole("link", { name: "Gallery photos" })).toHaveAttribute("href", href);
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /chat photos/i }));
  expect(await screen.findByText(chat)).toBeInTheDocument();
});

it("keeps email mode and restricted subfolders unchanged", () => {
  route.mockReturnValue(false);
  const page = render(<MemoryRouter><VaultSourcePhotos view={club} /></MemoryRouter>);
  expect(page.container).toBeEmptyDOMElement();
  route.mockReturnValue(true);
  page.rerender(<MemoryRouter><VaultSourcePhotos view={{ ...team, folderId: "private" }} /></MemoryRouter>);
  expect(page.container).toBeEmptyDOMElement();
});
