// Live-follow model adapted from T3 Code (https://github.com/pingdotgg/t3code, MIT License,
// Copyright (c) 2026 T3 Tools Inc.) at commit 130f4a2457172eb62bfd53ae9f5fa16cae8be5d5:
// apps/web/src/components/ChatView.tsx (scroll mode, gesture cancel, scrollToEnd) and
// apps/web/src/components/chat/MessagesTimeline(.logic).ts (end threshold, maintain options).
//
// LegendList keeps the view pinned to the end only while live follow is on. Any gesture that can
// actually move the viewport away from the end turns follow off, so new messages never steal the
// reader's place. Scrolling back within the re-arm band, or sending a message, turns it on again.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  LegendListRef,
  LegendListState,
  MaintainScrollAtEndOptions,
} from "@legendapp/list/react";
import { isTimelineScrollTarget } from "@/lib/timeline-scroll-target";

const FOLLOW_REARM_THRESHOLD_PX = 40;
const JUMP_BUTTON_DELAY_MS = 150;

export const MAINTAIN_SCROLL_AT_END = {
  animated: false,
  on: { dataChange: true, footerLayout: false, itemLayout: true, layout: true },
} as const satisfies MaintainScrollAtEndOptions;
export const MAINTAIN_SCROLL_AT_END_SMOOTH = {
  ...MAINTAIN_SCROLL_AT_END,
  animated: true,
} as const satisfies MaintainScrollAtEndOptions;

export const MAINTAIN_VISIBLE_CONTENT_POSITION = { data: true, size: true } as const;

export function isTimelineAtEnd(state: LegendListState | undefined): boolean | undefined {
  if (!state) return undefined;
  const { contentLength, scroll, scrollLength } = state;
  if (contentLength === undefined || scroll === undefined || scrollLength === undefined)
    return state.isAtEnd;
  return contentLength - scroll - scrollLength <= FOLLOW_REARM_THRESHOLD_PX;
}

// Content shorter than the viewport cannot scroll, so nothing there should break follow.
function contentScrolls(state: LegendListState | undefined) {
  return Boolean(state && state.contentLength - state.scrollLength > 1);
}

const rememberedPositions = new Map<string, { offset: number; following: boolean }>();

export function useTimelineFollow(
  viewKey?: string,
  ready = true,
  smoothFollow = false,
  openAtLatest = false,
) {
  const saved = useRef(viewKey ? rememberedPositions.get(viewKey) : undefined).current;
  const listRef = useRef<LegendListRef | null>(null);
  const followRef = useRef(saved?.following ?? true);
  const navigating = useRef(false);
  const gesture = useRef<"older" | "latest" | "scrollbar" | null>(null);
  const previousScroll = useRef(saved?.offset ?? 0);
  const followFrame = useRef(0);
  const navigationGeneration = useRef(0);
  const [following, setFollowingState] = useState(saved?.following ?? true);
  const [showJump, setShowJump] = useState(false);
  const [scrollNode, setScrollNode] = useState<HTMLElement | null>(null);
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The reader just left the end by their own gesture, so the button has nothing to wait out.
  const leftByGesture = useRef(false);
  const smoothScrolling = useRef(false);
  const smoothFollowRef = useRef(smoothFollow);
  useLayoutEffect(() => {
    smoothFollowRef.current = smoothFollow;
  }, [smoothFollow]);

  const setFollowing = useCallback((value: boolean) => {
    followRef.current = value;
    setFollowingState(value);
  }, []);

  const hideJump = useCallback(() => {
    clearTimeout(jumpTimer.current);
    jumpTimer.current = undefined;
    setShowJump(false);
  }, []);

  const cancelFollow = useCallback(() => {
    navigationGeneration.current++;
    cancelAnimationFrame(followFrame.current);
    if (!followRef.current) return;
    setFollowing(false);
    leftByGesture.current = true;
    // Halts a smooth scroll still in flight, as T3 does. Writing the offset otherwise lands in the
    // middle of a touch drag or fling, which stalls it on mobile.
    if (!smoothScrolling.current && !smoothFollowRef.current) return;
    smoothScrolling.current = false;
    const node = listRef.current?.getScrollableNode();
    if (node) node.scrollTo({ top: node.scrollTop, left: node.scrollLeft, behavior: "instant" });
  }, [setFollowing]);

  const pauseFollow = useCallback(() => {
    // A request jump starts at the end. Ignore incidental layout scroll events
    // there until the reader scrolls again or explicitly chooses latest.
    navigating.current = true;
    cancelFollow();
  }, [cancelFollow]);

  const onScroll = useCallback(() => {
    const node = listRef.current?.getScrollableNode();
    const towardEnd = Boolean(node && node.scrollTop > previousScroll.current);
    if (node) previousScroll.current = node.scrollTop;
    if (viewKey) {
      const node = listRef.current?.getScrollableNode();
      if (node)
        rememberedPositions.set(viewKey, { offset: node.scrollTop, following: followRef.current });
      if (rememberedPositions.size > 50)
        rememberedPositions.delete(rememberedPositions.keys().next().value!);
    }
    const atEnd = isTimelineAtEnd(listRef.current?.getState());
    if (atEnd === undefined) return;
    if (atEnd) {
      hideJump();
      smoothScrolling.current = false;
      if (
        !followRef.current &&
        !navigating.current &&
        (gesture.current === "latest" || (gesture.current === "scrollbar" && towardEnd))
      )
        setFollowing(true);
    } else if (!followRef.current) {
      // The delay only keeps the button from flashing while a restored or switched thread settles.
      // It must not restart on every scroll event, or the button waits for the scrolling to stop.
      if (leftByGesture.current) {
        clearTimeout(jumpTimer.current);
        jumpTimer.current = undefined;
        setShowJump(true);
      } else if (jumpTimer.current === undefined) {
        jumpTimer.current = setTimeout(() => {
          jumpTimer.current = undefined;
          setShowJump(true);
        }, JUMP_BUTTON_DELAY_MS);
      }
    }
  }, [hideJump, setFollowing, viewKey]);

  const scrollToEnd = useCallback(
    (animated = false) => {
      navigating.current = false;
      gesture.current = "latest";
      leftByGesture.current = false;
      setFollowing(true);
      hideJump();
      smoothScrolling.current = animated;
      cancelAnimationFrame(followFrame.current);
      const generation = navigationGeneration.current;
      followFrame.current = requestAnimationFrame(() => {
        if (followRef.current && generation === navigationGeneration.current)
          void listRef.current?.scrollToEnd({ animated });
      });
    },
    [hideJump, setFollowing],
  );

  useEffect(() => {
    leftByGesture.current = false;
    if (!ready) {
      setScrollNode(null);
      return;
    }
    let frame = 0;
    let attempts = 12;
    const lookup = () => {
      const node = listRef.current?.getScrollableNode() ?? null;
      if (node) {
        setScrollNode((current) => (current === node ? current : node));
        return;
      }
      setScrollNode(null);
      if (attempts > 0) {
        attempts -= 1;
        frame = requestAnimationFrame(lookup);
      }
    };
    lookup();
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(followFrame.current);
      clearTimeout(jumpTimer.current);
      jumpTimer.current = undefined;
    };
  }, [ready, viewKey]);

  // The mini chat reuses a mounted timeline. Opening it or restoring it from compact
  // mode starts a new viewing session, even if the reader previously left live follow.
  useLayoutEffect(() => {
    if (openAtLatest && scrollNode) scrollToEnd(false);
  }, [openAtLatest, scrollNode, scrollToEnd]);

  useEffect(() => {
    const node = scrollNode;
    if (!node) return;
    const state = () => listRef.current?.getState();
    const awayFromEnd = () => isTimelineAtEnd(state()) === false;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || !isTimelineScrollTarget(event.target, node, event.deltaY)) return;
      if (!event.ctrlKey) {
        navigating.current = false;
        gesture.current =
          event.deltaY < 0 ? "older" : event.deltaY > 0 ? "latest" : gesture.current;
      }
      if (!event.ctrlKey && event.deltaY < 0 && contentScrolls(state())) cancelFollow();
    };
    let touchY: number | undefined;
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches.length === 1 ? event.touches[0].clientY : undefined;
    };
    const onTouchEnd = () => {
      touchY = undefined;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1 || touchY === undefined) return;
      const nextY = event.touches[0].clientY;
      const delta = nextY - touchY;
      touchY = nextY;
      if (!isTimelineScrollTarget(event.target, node, -delta)) return;
      navigating.current = false;
      if (delta > 0) gesture.current = "older";
      else if (delta < 0) gesture.current = "latest";
      // Observe intent before the browser scrolls, including the first drag inside the end band.
      if ((delta > 0 && contentScrolls(state())) || awayFromEnd()) cancelFollow();
    };
    // Scrollbar drags are the only pointerdowns that target the scroll node itself.
    const onPointerDown = (event: PointerEvent) => {
      gesture.current = event.target === node ? "scrollbar" : null;
      if (event.target === node) navigating.current = false;
      if (event.target === node ? contentScrolls(state()) : awayFromEnd()) cancelFollow();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || (!node.contains(target) && target !== document.body)) return;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"]')
      )
        return;
      const direction = ["PageUp", "Home", "ArrowUp"].includes(event.key) ? -1 : 1;
      if (node.contains(target) && !isTimelineScrollTarget(target, node, direction)) return;
      if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(event.key))
        navigating.current = false;
      if (["PageUp", "Home", "ArrowUp"].includes(event.key)) {
        gesture.current = "older";
        if (contentScrolls(state())) cancelFollow();
      } else if (["PageDown", "End", "ArrowDown"].includes(event.key)) {
        gesture.current = "latest";
        if (awayFromEnd()) cancelFollow();
      }
    };
    node.addEventListener("wheel", onWheel, { passive: true });
    node.addEventListener("touchstart", onTouchStart, { passive: true });
    node.addEventListener("touchmove", onTouchMove, { passive: true });
    node.addEventListener("touchend", onTouchEnd, { passive: true });
    node.addEventListener("touchcancel", onTouchEnd, { passive: true });
    node.addEventListener("pointerdown", onPointerDown, { passive: true });
    document.addEventListener("keydown", onKeyDown);
    return () => {
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("touchstart", onTouchStart);
      node.removeEventListener("touchmove", onTouchMove);
      node.removeEventListener("touchend", onTouchEnd);
      node.removeEventListener("touchcancel", onTouchEnd);
      node.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      clearTimeout(jumpTimer.current);
      jumpTimer.current = undefined;
    };
  }, [cancelFollow, scrollNode]);

  return {
    listRef,
    following,
    showJump,
    onScroll,
    scrollToEnd,
    pauseFollow,
    initialScrollOffset: saved?.following === false ? saved.offset : undefined,
  };
}
