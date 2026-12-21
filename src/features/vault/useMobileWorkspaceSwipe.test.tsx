import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMobileNavigation } from "./useMobileNavigation";
import { useMobileWorkspaceSwipe, workspaceModal } from "./useMobileWorkspaceSwipe";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let swipeSurface: HTMLDivElement;

function Workspace() {
  const shell = useRef<HTMLDivElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const mobile = useMobileNavigation({
    enabled: true,
    canNavigate: () => !workspaceModal(),
    onBlockedBack: () => {},
    noteExists: () => true,
    leaveNote: async () => true,
    showNote: async () => true
  });
  useMobileWorkspaceSwipe(shell, true, mobile.visitKey, {
    canStart: (key) => mobile.isCurrentVisit(key) && !workspaceModal(),
    targets: () => note.current ? [{ action: "back", element: note.current }] : [],
    commit: mobile.back
  });
  return <div ref={shell} data-page={mobile.page.kind}>
    <button onClick={() => mobile.openNote("note")}>Open note</button>
    <div ref={note} />
    <button onClick={mobile.back}><span>Back</span></button>
    <input aria-label="Title" />
  </div>;
}

function swipeEvent(type: "touchstart" | "touchmove" | "touchend" | "touchcancel", x: number, cancelable = true, target: Element = swipeSurface) {
  const point = { identifier: 1, clientX: x, clientY: 180 };
  const event = new Event(type, { bubbles: true, cancelable });
  Object.defineProperties(event, {
    touches: { value: type === "touchend" || type === "touchcancel" ? [] : [point] },
    changedTouches: { value: [point] }
  });
  target.dispatchEvent(event);
  return event;
}

function settleAppSwipe() {
  swipeEvent("touchstart", 110);
  expect(swipeEvent("touchmove", 280).defaultPrevented).toBe(true);
  swipeEvent("touchend", 300);
}

async function renderWorkspace() {
  await act(async () => root.render(<Workspace />));
  swipeSurface = container.querySelector("button + div")!;
  Object.defineProperty(swipeSurface, "offsetWidth", { value: 390 });
}

async function openNote() {
  await renderWorkspace();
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

  it.each(["iPhone", "iPad desktop mode"])("intercepts the left edge at touchstart and commits one app swipe on %s", async (device) => {
    if (device === "iPad desktop mode") {
      vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
      vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
      vi.spyOn(window.navigator, "maxTouchPoints", "get").mockReturnValue(5);
    }
    await openNote();
    expect(swipeEvent("touchstart", 28).defaultPrevented).toBe(true);
    expect(swipeEvent("touchmove", 220).defaultPrevented).toBe(true);
    swipeEvent("touchend", 245);
    vi.advanceTimersByTime(300);

    expect(swipeSurface.parentElement?.dataset.swipeCommit).toBe("back");
    expect(window.history.back).toHaveBeenCalledOnce();
  });

  it("can resume a settling swipe from the left edge", async () => {
    await openNote();
    settleAppSwipe();
    swipeSurface.style.transform = "none";

    expect(swipeEvent("touchstart", 12).defaultPrevented).toBe(true);
    vi.advanceTimersByTime(300);
    expect(window.history.back).not.toHaveBeenCalled();
    expect(swipeEvent("touchmove", 220).defaultPrevented).toBe(true);
    swipeEvent("touchend", 245);
    vi.advanceTimersByTime(300);
    expect(window.history.back).toHaveBeenCalledOnce();
  });

  it("leaves the home back edge and the right edge available to the browser", async () => {
    await renderWorkspace();
    expect(swipeEvent("touchstart", 12).defaultPrevented).toBe(false);
    swipeEvent("touchend", 12);
    await act(async () => container.querySelector("button")!.click());
    expect(swipeEvent("touchstart", window.innerWidth - 12).defaultPrevented).toBe(false);
  });

  it("replays short edge taps on inputs and back buttons", async () => {
    await openNote();
    const title = container.querySelector("input")!;
    expect(swipeEvent("touchstart", 18, true, title).defaultPrevented).toBe(true);
    swipeEvent("touchend", 18, true, title);
    expect(document.activeElement).toBe(title);

    const backIcon = container.querySelector("button span")!;
    expect(swipeEvent("touchstart", 18, true, backIcon).defaultPrevented).toBe(true);
    await act(async () => { swipeEvent("touchend", 18, true, backIcon); });
    expect(window.history.back).toHaveBeenCalledOnce();
  });

  it("does not replay an edge tap after movement, cancellation or a newly opened menu", async () => {
    await openNote();
    const backIcon = container.querySelector("button span")!;
    swipeEvent("touchstart", 18, true, backIcon);
    swipeEvent("touchmove", 2, true, backIcon);
    swipeEvent("touchend", 18, true, backIcon);
    swipeEvent("touchstart", 18, true, backIcon);
    swipeEvent("touchcancel", 18, true, backIcon);
    swipeEvent("touchend", 18, true, backIcon);

    swipeEvent("touchstart", 18, true, backIcon);
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.setAttribute("data-open", "");
    container.append(menu);
    swipeEvent("touchend", 18, true, backIcon);
    expect(swipeEvent("touchstart", 18, true, menu).defaultPrevented).toBe(true);
    swipeEvent("touchmove", 220, true, menu);
    swipeEvent("touchend", 245, true, menu);
    vi.advanceTimersByTime(300);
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
