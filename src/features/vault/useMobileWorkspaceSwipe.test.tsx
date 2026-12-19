import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMobileNavigation } from "./useMobileNavigation";
import { useMobileWorkspaceSwipe } from "./useMobileWorkspaceSwipe";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let swipeSurface: HTMLDivElement;

function Workspace() {
  const shell = useRef<HTMLDivElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const mobile = useMobileNavigation({
    enabled: true,
    canNavigate: () => true,
    onBlockedBack: () => {},
    noteExists: () => true,
    leaveNote: async () => true,
    showNote: async () => true
  });
  useMobileWorkspaceSwipe(shell, true, mobile.visitKey, {
    canStart: mobile.isCurrentVisit,
    targets: () => note.current ? [{ action: "back", element: note.current }] : [],
    commit: mobile.back
  });
  return <div ref={shell} data-page={mobile.page.kind}>
    <button onClick={() => mobile.openNote("note")}>Open note</button>
    <div ref={note} />
  </div>;
}

function swipeEvent(type: "touchstart" | "touchmove" | "touchend", x: number, cancelable = true) {
  const point = { identifier: 1, clientX: x, clientY: 180 };
  const event = new Event(type, { bubbles: true, cancelable });
  Object.defineProperties(event, {
    touches: { value: type === "touchend" ? [] : [point] },
    changedTouches: { value: [point] }
  });
  swipeSurface.dispatchEvent(event);
  return event;
}

function settleAppSwipe() {
  swipeEvent("touchstart", 110);
  expect(swipeEvent("touchmove", 280).defaultPrevented).toBe(true);
  swipeEvent("touchend", 300);
}

async function openNote() {
  await act(async () => root.render(<Workspace />));
  swipeSurface = container.querySelector("button + div")!;
  Object.defineProperty(swipeSurface, "offsetWidth", { value: 390 });
  const homeState: unknown = window.history.state;
  await act(async () => container.querySelector("button")!.click());
  return homeState;
}

describe("mobile workspace return gestures", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone)");
    vi.spyOn(window.history, "back").mockImplementation(() => {});
    vi.spyOn(window.history, "go").mockImplementation(() => {});
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["iPhone", "iPad desktop mode"])("reserves the system edge and cancels an earlier swipe on %s", async (device) => {
    if (device === "iPad desktop mode") {
      vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
      vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
      vi.spyOn(window.navigator, "maxTouchPoints", "get").mockReturnValue(5);
    }
    await openNote();
    settleAppSwipe();
    expect(swipeSurface.parentElement?.dataset.swipe).toBe("back");

    expect(swipeEvent("touchstart", 24).defaultPrevented).toBe(false);
    expect(swipeEvent("touchmove", 220).defaultPrevented).toBe(false);
    swipeEvent("touchend", 245);
    vi.advanceTimersByTime(300);

    expect(swipeSurface.parentElement?.dataset.swipe).toBeUndefined();
    expect(window.history.back).not.toHaveBeenCalled();
  });

  it("commits a swipe from the middle when the history entry is unchanged", async () => {
    await openNote();
    settleAppSwipe();
    vi.advanceTimersByTime(300);
    expect(window.history.back).toHaveBeenCalledOnce();
  });

  it("does not call back again if the browser history changes before popstate", async () => {
    const homeState = await openNote();
    settleAppSwipe();
    window.history.replaceState(homeState, "");

    vi.advanceTimersByTime(300);
    expect(window.history.back).not.toHaveBeenCalled();
    const popstate = Object.assign(new Event("popstate"), { state: homeState });
    await act(async () => { window.dispatchEvent(popstate); });
    expect(swipeSurface.parentElement?.dataset.page).toBe("home");
  });

  it("cancels a tracked swipe when the browser takes over the touch", async () => {
    await openNote();
    swipeEvent("touchstart", 110);
    expect(swipeEvent("touchmove", 270).defaultPrevented).toBe(true);
    expect(swipeEvent("touchmove", 285, false).defaultPrevented).toBe(false);
    swipeEvent("touchend", 300);

    vi.advanceTimersByTime(300);
    expect(swipeSurface.parentElement?.dataset.swipe).toBeUndefined();
    expect(window.history.back).not.toHaveBeenCalled();
  });
});
