const HOLD_MS = 450;
const MOVE_SLOP = 10;
const DRAG_SLOP = 24;
const CLICK_WINDOW_MS = 650;

export type RowTouchDrag = {
  move: (x: number, y: number) => void;
  finish: (drop?: { x: number; y: number }) => void;
};

// Keep the guard on window because the row may move or unmount at drop time.
function suppressReleaseClick(pointerId: number) {
  const clear = () => {
    window.clearTimeout(timer);
    window.removeEventListener("click", click, true);
    window.removeEventListener("pointerdown", clear, true);
  };
  const click = (event: MouseEvent) => {
    if (event.detail === 0) return;
    const clickPointer = "pointerId" in event ? event.pointerId : undefined;
    // Older browsers emit a MouseEvent. A new pointerdown clears the guard in either case.
    if (typeof clickPointer === "number" && clickPointer > 0 && clickPointer !== pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clear();
  };
  const timer = window.setTimeout(clear, CLICK_WINDOW_MS);
  window.addEventListener("click", click, true);
  window.addEventListener("pointerdown", clear, true);
}

const blockingDialog = ':is([role="dialog"][aria-modal="true"], [role="alertdialog"]):not([hidden], [data-closed])';

export function startRowTouchHold(
  row: HTMLElement,
  down: PointerEvent,
  openMenu: () => void,
  closeMenu: () => void,
  startDrag?: () => RowTouchDrag | undefined
) {
  const { pointerId, clientX, clientY } = down;
  let holdX = clientX;
  let holdY = clientY;
  let held = false;
  let drag: RowTouchDrag | undefined;
  let disposed = false;

  const blocked = () => {
    return !row.isConnected || Array.from(document.querySelectorAll(blockingDialog)).some((dialog) => !dialog.contains(row));
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.clearTimeout(timer);
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancelPointer, true);
    window.removeEventListener("pointerdown", cancel, true);
    window.removeEventListener("touchmove", touchMove, true);
    window.removeEventListener("scroll", scrolled, true);
    window.removeEventListener("keydown", keyDown, true);
    window.removeEventListener("blur", cancel);
    if (drag && row.hasPointerCapture?.(pointerId)) row.releasePointerCapture(pointerId);
  };
  const cancel = () => {
    if (disposed) return;
    dispose();
    if (held) {
      suppressReleaseClick(pointerId);
      closeMenu();
    }
    drag?.finish();
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    if (blocked()) {
      cancel();
      return;
    }
    if (!held) {
      if (Math.hypot(event.clientX - clientX, event.clientY - clientY) > MOVE_SLOP) dispose();
      else {
        holdX = event.clientX;
        holdY = event.clientY;
      }
      return;
    }
    if (!drag && Math.hypot(event.clientX - holdX, event.clientY - holdY) > DRAG_SLOP) {
      drag = startDrag?.();
      if (drag) {
        closeMenu();
        try { row.setPointerCapture?.(pointerId); } catch { /* The pointer may already have been cancelled. */ }
      }
    }
    drag?.move(event.clientX, event.clientY);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    if (blocked()) {
      cancel();
      return;
    }
    dispose();
    if (held) suppressReleaseClick(pointerId);
    drag?.finish({ x: event.clientX, y: event.clientY });
  };
  const cancelPointer = (event: PointerEvent) => {
    if (event.pointerId === pointerId) {
      // A menu-only row still allows native scrolling after the menu opens.
      if (held && !startDrag) dispose();
      else cancel();
    }
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (drag) {
      event.preventDefault();
      event.stopPropagation();
    }
    cancel();
  };
  const touchMove = (event: TouchEvent) => {
    if (held && startDrag && event.cancelable) event.preventDefault();
  };
  const scrolled = () => {
    if (!held) dispose();
  };
  const timer = window.setTimeout(() => {
    if (blocked()) {
      dispose();
      return;
    }
    held = true;
    openMenu();
  }, HOLD_MS);
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancelPointer, true);
  window.addEventListener("pointerdown", cancel, true);
  window.addEventListener("touchmove", touchMove, { capture: true, passive: false });
  window.addEventListener("scroll", scrolled, true);
  window.addEventListener("keydown", keyDown, true);
  window.addEventListener("blur", cancel);
  return cancel;
}
