import { isChatJumpActive } from "./chatJumpActive";
import { isViewportTouching, isViewportUserActive } from "./chatScrollIntent";
import { markChatScrollWrite } from "./chatScrollWriteLock";

const BOTTOM_TOLERANCE_PX = 24;

/** Preserve the latest message on viewport resize and the reading area when the composer grows. */
export function observeChatViewportBottom(viewport: HTMLElement, initialComposerHeight: number) {
  let previousHeight = viewport.clientHeight;
  let previousBottom = Math.max(0, viewport.scrollHeight - previousHeight);
  let previousComposerHeight = initialComposerHeight;

  const sync = (composerGrowth = 0) => {
    const height = viewport.clientHeight;
    const bottom = Math.max(0, viewport.scrollHeight - height);
    const heightChanged = previousHeight > 0 && height > 0 && height !== previousHeight;
    const wasAtBottom = previousBottom - viewport.scrollTop <= BOTTOM_TOLERANCE_PX;
    previousHeight = height;
    previousBottom = bottom;

    if ((!heightChanged && composerGrowth <= 4) || height <= 0 || isChatJumpActive()) return;
    const adjustsHistory = !wasAtBottom && composerGrowth > 4;
    // Selecting Reply after a long press leaves the scroll-intent cooldown
    // active. The measured history adjustment may still run after touch ends.
    if (isViewportUserActive(viewport) && (!adjustsHistory || isViewportTouching(viewport))) return;

    // A reply or edit banner covers additional history. Move by its measured
    // growth once, even if the keyboard generated a separate viewport resize.
    const target = wasAtBottom ? bottom : Math.min(bottom, viewport.scrollTop + composerGrowth);
    if (Math.abs(target - viewport.scrollTop) <= 1) return;
    viewport.scrollTop = target;
    markChatScrollWrite();
  };

  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => sync());
  const trackScroll = () => {
    // A scroll within the same geometry can follow a change to row heights.
    if (viewport.clientHeight === previousHeight) {
      previousBottom = Math.max(0, viewport.scrollHeight - previousHeight);
    }
  };
  observer?.observe(viewport);
  viewport.addEventListener("scroll", trackScroll, { passive: true });

  return {
    updateComposerHeight(height: number) {
      const growth = previousComposerHeight > 0 ? height - previousComposerHeight : 0;
      previousComposerHeight = height;
      if (growth > 4) sync(growth);
    },
    disconnect() {
      observer?.disconnect();
      viewport.removeEventListener("scroll", trackScroll);
    },
  };
}
