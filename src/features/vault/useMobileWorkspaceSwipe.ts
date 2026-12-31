import { useLayoutEffect, useRef, type RefObject } from "react";

type Action = "back" | "open-outline" | "close-outline";
interface SwipeTarget {
  action: Action;
  element: HTMLElement;
}

const modalSelector = '[data-slot="alert-dialog-content"][data-open], [data-slot="dialog-content"][data-open], [role="menu"][data-open], [role="listbox"][data-open], [data-slot="popover-content"][data-open]';
export function workspaceModal() {
  return Array.from(document.querySelectorAll<HTMLElement>(modalSelector)).at(-1);
}

function ownsTouch(target: Element, root: HTMLElement) {
  if (target.closest('input, select, [role="slider"], [data-no-swipe], .settings-tabs, [data-slot="scroll-area-scrollbar"]')) return true;
  const selection = window.getSelection();
  if (target.closest("[contenteditable]") && selection && !selection.isCollapsed) return true;
  const text = target.closest("textarea");
  if (text && (!text.matches(".source-editor, .typora-web-source") || text.selectionStart !== text.selectionEnd)) return true;
  for (let node: Element | null = target; node && node !== root; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1 && /^(auto|scroll)$/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

const IOS_BACK_EDGE = 30;
const IOS_FORWARD_EDGE = 24;
const SWIPE_SLOP = 10;
const EDGE_TAP_MAX_MS = 350;
const edgeControlSelector = 'button, a[href], label, input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="button"], [role="menuitem"], [role="option"], [role="checkbox"], [role="switch"], [role="tab"], [tabindex]';

function activateEdgeControl(target: Element) {
  const control = target.closest(edgeControlSelector);
  if (!(control instanceof HTMLElement) || !control.isConnected
    || control.matches(':disabled, [aria-disabled="true"]') || control.closest("[inert]")) return;
  if (control.matches("input, textarea, select") || control.isContentEditable) control.focus();
  control.click();
}

const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));

export function useMobileWorkspaceSwipe(
  root: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  visitKey: number,
  actions: {
    targets: () => SwipeTarget[];
    canStart: (visitKey: number) => boolean;
    commit: (action: Action) => void;
  }
) {
  const clickBlockedUntil = useRef(0);
  const latest = useRef(actions);
  latest.current = actions;

  useLayoutEffect(() => {
    const host = root.current;
    if (!enabled || !host) return;
    const handoff = host.dataset.swipeCommit;
    let handoffFrame = 0;
    if (handoff) {
      handoffFrame = requestAnimationFrame(() => {
        handoffFrame = requestAnimationFrame(() => { delete host.dataset.swipeCommit; });
      });
    }
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
      || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    // On iOS, portalled dialogs and their backdrops can also cover the back edge.
    const touchSurface = ios ? document : host;
    let finger: { id: number; x: number; y: number; time: number; origin: number } | null = null;
    let edgeTap: { id: number; x: number; y: number; time: number; target: Element; blocked: boolean } | null = null;
    let active: SwipeTarget | undefined;
    let phase: "idle" | "pending" | "tracking" | "settling" | "committing" = "idle";
    let samples: Array<{ x: number; time: number }> = [];
    let distance = 0;
    let width = 0;
    let frame = 0;
    let timer = 0;
    let composing = false;
    let committed = false;
    const reset = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      frame = timer = 0;
      finger = null;
      edgeTap = null;
      active = undefined;
      phase = "idle";
      committed = false;
      delete host.dataset.swipe;
      host.style.removeProperty("--swipe-progress");
      host.style.removeProperty("--swipe-duration");
    };
    const writeProgress = () => {
      frame = 0;
      host.style.setProperty("--swipe-progress", String(width ? distance / width : 0));
    };
    const sign = () => active?.action === "open-outline" ? -1 : 1;
    const sample = (x: number) => {
      const time = performance.now();
      samples = samples.filter((point) => time - point.time <= 90);
      samples.push({ x, time });
    };
    const start = (event: TouchEvent) => {
      edgeTap = null;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const insideWorkspace = host.contains(target);
      const touch = event.touches[0];
      const backEdge = ios && event.touches.length === 1 && touch.clientX <= IOS_BACK_EDGE && visitKey !== 0;
      if (!insideWorkspace && !(backEdge && workspaceModal())) return;
      if (backEdge && event.cancelable && !event.defaultPrevented) {
        // WebKit decides whether to start native back navigation before touchmove.
        event.preventDefault();
        if (phase === "idle") {
          edgeTap = {
            id: touch.identifier, x: touch.clientX, y: touch.clientY, time: performance.now(), target,
            blocked: !latest.current.canStart(visitKey)
          };
        }
      }
      if (phase === "committing") return;
      if (phase === "idle") clickBlockedUntil.current = 0;
      if (event.touches.length !== 1) {
        reset();
        return;
      }
      if (ios && (touch.clientX >= window.innerWidth - IOS_FORWARD_EDGE || (backEdge && !event.cancelable))) {
        // An edge swipe can begin while the previous app swipe is settling.
        if (phase !== "idle") reset();
        return;
      }
      if (!insideWorkspace || composing || !latest.current.canStart(visitKey)
        || ownsTouch(target, host)) return;
      const time = performance.now();
      finger = { id: touch.identifier, x: touch.clientX, y: touch.clientY, time, origin: touch.clientX };
      samples = [{ x: touch.clientX, time }];
      if (phase === "settling" && active && !committed) {
        const transform = getComputedStyle(active.element).transform;
        const offset = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41;
        window.clearTimeout(timer);
        distance = clamp(active.action === "open-outline" ? width - offset : offset, width);
        finger.origin = touch.clientX - sign() * distance;
        host.style.setProperty("--swipe-duration", "0ms");
        writeProgress();
        phase = "tracking";
      } else {
        phase = "pending";
      }
    };
    const move = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (event.touches.length !== 1) {
        edgeTap = null;
        return;
      }
      if (edgeTap?.id === touch.identifier
        && Math.hypot(touch.clientX - edgeTap.x, touch.clientY - edgeTap.y) >= SWIPE_SLOP) edgeTap = null;
      if (finger?.id !== touch.identifier) return;
      if (phase === "pending") {
        const dx = touch.clientX - finger.x;
        const dy = touch.clientY - finger.y;
        if (Math.hypot(dx, dy) < SWIPE_SLOP) return;
        if (Math.abs(dy) >= Math.abs(dx) * 0.85 || performance.now() - finger.time >= 400
          || event.defaultPrevented || !event.cancelable || !latest.current.canStart(visitKey)) {
          reset();
          return;
        }
        active = latest.current.targets().find(({ action }) => dx < 0 ? action === "open-outline" : action !== "open-outline");
        if (!active) {
          reset();
          return;
        }
        host.style.setProperty("--swipe-duration", "0ms");
        host.style.setProperty("--swipe-progress", "0");
        host.dataset.swipe = active.action;
        active.element.getAnimations?.().forEach((animation) => {
          if (animation.id === "mobile-note-transition") animation.cancel();
        });
        width = active.element.offsetWidth;
        if (!width) {
          reset();
          return;
        }
        finger.origin += sign() * SWIPE_SLOP;
        phase = "tracking";
      }
      if (phase !== "tracking") return;
      if (event.defaultPrevented || !event.cancelable) {
        reset();
        return;
      }
      event.preventDefault();
      sample(touch.clientX);
      distance = clamp(sign() * (touch.clientX - finger.origin), width);
      if (!frame) frame = requestAnimationFrame(writeProgress);
    };
    const finish = (event: TouchEvent) => {
      const canceled = event.type === "touchcancel";
      if (edgeTap) {
        const tap = edgeTap;
        const touch = Array.from(event.changedTouches).find((item) => item.identifier === tap.id);
        if (canceled || touch) edgeTap = null;
        if (!canceled && touch && (phase === "idle" || phase === "pending")
          && Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) < SWIPE_SLOP
          && performance.now() - tap.time < EDGE_TAP_MAX_MS
          && (tap.blocked || latest.current.canStart(visitKey))) {
          reset();
          activateEdgeControl(tap.target);
          return;
        }
      }
      if (!finger) return;
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === finger?.id);
      if (!touch && !canceled) return;
      if (!touch || phase !== "tracking" || !active) {
        reset();
        return;
      }
      distance = clamp(sign() * (touch.clientX - finger.origin), width);
      sample(touch.clientX);
      finger = null;
      cancelAnimationFrame(frame);
      writeProgress();
      const first = samples[0];
      const last = samples[samples.length - 1];
      const velocity = sign() * (last.x - first.x) / Math.max(1, last.time - first.time);
      const shouldCommit = !canceled && ((velocity >= 0.45 && distance > 24)
        || (distance >= width * 0.36 && velocity > -0.25));
      const remaining = shouldCommit ? width - distance : distance;
      const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0
        : Math.max(110, Math.min(250, remaining / Math.max(0.55, Math.abs(velocity))));
      clickBlockedUntil.current = performance.now() + 350;
      phase = "settling";
      host.style.setProperty("--swipe-duration", `${duration}ms`);
      host.style.setProperty("--swipe-progress", shouldCommit ? "1" : "0");
      timer = window.setTimeout(() => {
        if (!active || !shouldCommit || !latest.current.canStart(visitKey)) {
          reset();
          return;
        }
        const { action } = active;
        phase = "committing";
        committed = true;
        host.dataset.swipeCommit = action;
        latest.current.commit(action);
        timer = window.setTimeout(() => {
          delete host.dataset.swipeCommit;
          reset();
        }, 350);
      }, duration);
    };
    const interruptedByHistory = () => {
      if (phase !== "committing") reset();
    };
    const suppressClick = (event: MouseEvent) => {
      if (!event.detail || (event instanceof PointerEvent && event.pointerType === "mouse")
        || performance.now() >= clickBlockedUntil.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const compositionStart = () => { composing = true; reset(); };
    const compositionEnd = () => { composing = false; };
    const touchListeners = [
      ["touchstart", start, !ios],
      ["touchmove", move, false],
      ["touchend", finish, true],
      ["touchcancel", finish, true]
    ] as const;
    for (const [type, listener, passive] of touchListeners) {
      touchSurface.addEventListener(type, listener as EventListener, { passive });
    }
    host.addEventListener("compositionstart", compositionStart);
    host.addEventListener("compositionend", compositionEnd);
    window.addEventListener("popstate", interruptedByHistory);
    host.addEventListener("click", suppressClick, true);
    return () => {
      reset();
      cancelAnimationFrame(handoffFrame);
      for (const [type, listener] of touchListeners) {
        touchSurface.removeEventListener(type, listener as EventListener);
      }
      host.removeEventListener("compositionstart", compositionStart);
      host.removeEventListener("compositionend", compositionEnd);
      window.removeEventListener("popstate", interruptedByHistory);
      host.removeEventListener("click", suppressClick, true);
    };
  }, [root, enabled, visitKey]);
}
