import { cloneElement, useEffect, useId, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { overlayFont } from "./overlayFont";
import { startRowTouchHold, type RowTouchDrag } from "./rowTouchHold";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu";

type RowElement = ReactElement<ComponentProps<"div">>;
type MenuActions = { runAfterContextClose: (action: () => void) => void };
export type RowMenuItems = (Item: typeof DropdownMenuItem, Separator: typeof DropdownMenuSeparator, menu: MenuActions) => ReactNode;

const editable = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const isEditing = (target: EventTarget | null) => target instanceof Element && target.closest(editable) !== null;

export function RowActionMenu({ row, items, label, onOpen, className = "context-menu", contextDisabled, startTouchDrag }: {
  row: RowElement;
  items: RowMenuItems;
  label: string;
  onOpen?: () => void;
  className?: string;
  contextDisabled?: boolean;
  startTouchDrag?: (row: HTMLElement) => RowTouchDrag | undefined;
}) {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  // Keep the position and portal container stable until the close animation finishes.
  const [menu, setMenu] = useState<{
    anchor: NonNullable<ComponentProps<typeof DropdownMenuContent>["anchor"]>;
    font: ReturnType<typeof overlayFont>;
    container: HTMLElement | undefined;
  } | null>(null);
  const cancelTouch = useRef<(() => void) | null>(null);
  const pointerType = useRef("");
  const returnFocus = useRef<HTMLElement | null>(null);
  const keyboardOpen = useRef(false);
  const pendingAction = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelTouch.current?.(), [contextDisabled]);
  useEffect(() => {
    if (!open || contextDisabled) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      // A sidebar drawer also listens for Escape. Close its row menu first.
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      returnFocus.current?.focus({ preventScroll: true });
    };
    // Dismiss on the new press so the underlying control can handle the same tap.
    const dismissOnOutsidePress = (event: PointerEvent) => {
      const popup = document.getElementById(menuId);
      if (popup && !event.composedPath().includes(popup)) setOpen(false);
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("pointerdown", dismissOnOutsidePress, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("pointerdown", dismissOnOutsidePress, true);
    };
  }, [contextDisabled, menuId, open]);

  if (contextDisabled) return row;

  const openAt = (rowElement: HTMLElement, target: EventTarget | null, x: number, y: number, keyboard = false) => {
    pendingAction.current = null;
    keyboardOpen.current = keyboard;
    returnFocus.current = target instanceof HTMLElement && target.matches("button, [tabindex]")
      ? target
      : rowElement.querySelector("button, [tabindex]");
    onOpen?.();
    setMenu({
      anchor: { contextElement: rowElement, getBoundingClientRect: () => new DOMRect(x, y, 0, 0) },
      font: overlayFont(target),
      container: rowElement.closest<HTMLElement>('[role="dialog"]') ?? undefined
    });
    setOpen(true);
  };

  return <DropdownMenu open={open} modal={false} onOpenChange={setOpen} onOpenChangeComplete={(opened) => {
    if (opened) {
      if (keyboardOpen.current) {
        document.getElementById(menuId)?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
          ?.focus({ preventScroll: true });
      }
      return;
    }
    const action = pendingAction.current;
    pendingAction.current = null;
    if (!action) return;
    const dialog = menu?.container;
    if (!dialog) {
      queueMicrotask(action);
      return;
    }
    // The drawer restores its own focus on the next frame when the focused menu item unmounts.
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      if (dialog.isConnected && !dialog.matches("[hidden], [data-closed]")) action();
    }));
  }}>
    {cloneElement(row, {
      className: `${row.props.className ?? ""} row-context-trigger`,
      onPointerDown: (event) => {
        row.props.onPointerDown?.(event);
        cancelTouch.current?.();
        pointerType.current = event.pointerType;
        if (event.defaultPrevented || event.pointerType !== "touch" || !event.isPrimary || isEditing(event.target)) return;
        const { target, currentTarget, nativeEvent, clientX, clientY } = event;
        const canDrag = !(target instanceof Element && target.closest("[data-no-drag]")) && startTouchDrag;
        cancelTouch.current = startRowTouchHold(
          currentTarget, nativeEvent, () => openAt(currentTarget, target, clientX, clientY),
          () => setOpen(false), canDrag ? () => canDrag(currentTarget) : undefined
        );
      },
      onContextMenu: (event) => {
        if (isEditing(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        if (pointerType.current === "touch" || ("pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch")) return;
        const { currentTarget, target, clientX, clientY } = event;
        openAt(currentTarget, target, clientX, clientY);
      },
      onKeyDown: (event) => {
        if (!isEditing(event.target) && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          openAt(event.currentTarget, event.target, rect.left + 12, rect.bottom, true);
        } else row.props.onKeyDown?.(event);
      },
      onDragStart: (event) => {
        if (pointerType.current === "touch") event.preventDefault();
        else row.props.onDragStart?.(event);
      }
    })}
    <DropdownMenuContent id={menuId} className={`${className} row-context-menu`} style={menu?.font} aria-label={label}
      anchor={menu?.anchor} portalContainer={menu?.container} positionMethod="fixed" side="right" alignOffset={4} sideOffset={0}
      finalFocus={false}>
      <DropdownMenuGroup>{items(DropdownMenuItem, DropdownMenuSeparator, {
        runAfterContextClose: (action) => { pendingAction.current = action; }
      })}</DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}
