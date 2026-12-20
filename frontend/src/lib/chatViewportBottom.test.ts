import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeChatViewportBottom } from "./chatViewportBottom";

const mocks = vi.hoisted(() => ({
  jump: vi.fn(() => false),
  userActive: vi.fn(() => false),
  touching: vi.fn(() => false),
  markWrite: vi.fn(),
}));
vi.mock("./chatJumpActive", () => ({ isChatJumpActive: mocks.jump }));
vi.mock("./chatScrollIntent", () => ({
  isViewportUserActive: mocks.userActive,
  isViewportTouching: mocks.touching,
}));
vi.mock("./chatScrollWriteLock", () => ({ markChatScrollWrite: mocks.markWrite }));

let notifyResize: () => void;
const disconnect = vi.fn();
const removeListener = vi.fn();

function viewportAt(scrollTop: number) {
  return {
    clientHeight: 720,
    scrollHeight: 1272,
    scrollTop,
    addEventListener: vi.fn(),
    removeEventListener: removeListener,
  };
}

describe("chat keyboard viewport resize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.jump.mockReturnValue(false);
    mocks.userActive.mockReturnValue(false);
    mocks.touching.mockReturnValue(false);
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { notifyResize = callback; }
      observe() {}
      disconnect = disconnect;
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the tail aligned at each stage of a keyboard open and close", () => {
    const view = viewportAt(552);
    const stop = observeChatViewportBottom(view as unknown as HTMLElement, 56);
    for (const height of [470, 450, 462, 442, 720]) {
      view.clientHeight = height;
      view.scrollTop = Math.min(view.scrollTop, view.scrollHeight - height);
      notifyResize();
      expect(view.scrollTop).toBe(view.scrollHeight - height);
    }
    stop.disconnect();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(removeListener).toHaveBeenCalledWith("scroll", expect.any(Function));
  });

  it("preserves history and allows deliberate scrolling during the resize", () => {
    const view = viewportAt(552);
    observeChatViewportBottom(view as unknown as HTMLElement, 56);
    view.clientHeight = 470;
    notifyResize();
    expect(view.scrollTop).toBe(802);
    mocks.userActive.mockReturnValue(true);
    view.scrollTop -= 100;
    view.clientHeight = 450;
    notifyResize();
    expect(view.scrollTop).toBe(702);
    mocks.userActive.mockReturnValue(false);
    view.clientHeight = 442;
    notifyResize();
    expect(view.scrollTop).toBe(702);
  });

  it.each([true, false])("adjusts for reply banner growth once with resize first = %s", resizeFirst => {
    const view = viewportAt(240);
    const anchor = observeChatViewportBottom(view as unknown as HTMLElement, 56);
    if (resizeFirst) {
      view.clientHeight = 676;
      notifyResize();
      expect(view.scrollTop).toBe(240);
    }

    anchor.updateComposerHeight(100);
    expect(view.scrollTop).toBe(284);
    view.clientHeight = 676;
    notifyResize();
    anchor.updateComposerHeight(100);
    expect(view.scrollTop).toBe(284);
    expect(mocks.markWrite).toHaveBeenCalledOnce();
  });

  it("still adjusts for Reply when a long press just ended", () => {
    const view = viewportAt(240);
    const anchor = observeChatViewportBottom(view as unknown as HTMLElement, 56);
    mocks.userActive.mockReturnValue(true);
    anchor.updateComposerHeight(100);
    expect(view.scrollTop).toBe(284);
  });

  it("does not reposition history if a touch gesture is still active", () => {
    const view = viewportAt(240);
    const anchor = observeChatViewportBottom(view as unknown as HTMLElement, 56);
    mocks.userActive.mockReturnValue(true);
    mocks.touching.mockReturnValue(true);
    anchor.updateComposerHeight(100);
    expect(view.scrollTop).toBe(240);
  });

  it("leaves an active notification or search jump alone", () => {
    const view = viewportAt(552);
    observeChatViewportBottom(view as unknown as HTMLElement, 56);
    mocks.jump.mockReturnValue(true);
    view.clientHeight = 450;
    notifyResize();
    expect(view.scrollTop).toBe(552);
    expect(mocks.markWrite).not.toHaveBeenCalled();
  });
});
