import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatThreadLoadingRows, ChatMessageSettlingRows } from "./ChatThreadLoadingRows";
import { ChatPageSkeleton } from "./ChatPageSkeleton";
import { JumpHydrationSkeleton } from "./chatVirtuosoRows";
import { withChatMessageDecryption } from "@/lib/chatMessageLoading";

describe("chat opening loading status", () => {
  it("keeps the status present through the page, read, and visual-settle skeletons", () => {
    const { rerender, container } = render(<ChatPageSkeleton title="Team chat" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading messages…");
    rerender(<ChatThreadLoadingRows />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading messages…");
    rerender(<JumpHydrationSkeleton />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading messages…");
    expect(container.querySelector(".animate-pulse")).toBeInTheDocument();
    rerender(<ChatMessageSettlingRows />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading messages…");
    rerender(<div>Messages ready</div>);
    expect(screen.queryByRole("status")).toBeNull();
    expect(container.querySelector(".animate-pulse")).toBeNull();
  });

  it("stays present when decrypting ends before the visual reveal", async () => {
    render(<ChatThreadLoadingRows accountId="viewer" conversationId="conversation" />);
    let release!: () => void;
    let pending!: Promise<void>;
    act(() => {
      pending = withChatMessageDecryption("viewer", "conversation", () => new Promise<void>(resolve => { release = resolve; }));
    });
    expect(screen.getByRole("status")).toHaveTextContent("Decrypting messages…");
    await act(async () => { release(); await pending; });
    expect(screen.getByRole("status")).toHaveTextContent("Loading messages…");
  });

  it("does not announce a hidden or fading duplicate jump mask", () => {
    const { rerender } = render(<JumpHydrationSkeleton announce={false} />);
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<JumpHydrationSkeleton />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading messages…");
    rerender(<JumpHydrationSkeleton visible={false} />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
