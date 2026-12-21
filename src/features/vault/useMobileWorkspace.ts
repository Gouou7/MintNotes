import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "../../i18n";
import { documentScrollElement, readScrollProgress, restoreScrollProgress } from "./useDocumentNavigation";
import { useMobileNavigation, type ReadingPosition } from "./useMobileNavigation";
import { useMobileWorkspaceSwipe, workspaceModal } from "./useMobileWorkspaceSwipe";
import type { useWorkspaceControllers } from "./useWorkspaceControllers";

export interface MobileWorkspaceEvents {
  onNoteOpened: (id: string, linked?: boolean) => void;
  beforeWikiLink: () => void;
  onCloseOutline: () => void;
}

export function useMobileWorkspace(
  shell: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  controllers: ReturnType<typeof useWorkspaceControllers>,
  events: RefObject<MobileWorkspaceEvents | null>
) {
  const {
    confirmation, documentNavigation, documentsController, model, tree, history,
    activeDocument, selectedNote, effectiveMode, titleInput, flushDocument, showMessage
  } = controllers;
  const { t } = useI18n();
  const positionBeforeLink = useRef<ReadingPosition>(undefined);
  const restorePosition = useRef<{ id: string; position: ReadingPosition } | null>(null);
  const settingsDismissible = useRef(true);
  const setSettingsDismissible = useCallback((value: boolean) => { settingsDismissible.current = value; }, []);
  const canNavigate = () => settingsDismissible.current && !confirmation.current && !workspaceModal();

  const commitTitle = (id: string) => {
    const input = titleInput.current;
    return input && document.activeElement === input && !input.readOnly && activeDocument?.objectId === id
      ? documentsController.commitDocumentTitle(id, input.value) : Promise.resolve(true);
  };
  const mobile = useMobileNavigation({
    enabled,
    canNavigate,
    onBlockedBack() {
      const modal = workspaceModal();
      if (modal) {
        const target = document.activeElement instanceof HTMLElement && modal.contains(document.activeElement)
          ? document.activeElement : modal;
        target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      } else {
        confirmation.cancel();
      }
    },
    noteExists(id) {
      const entry = model.documentIndexRef.current.get(id);
      return !!entry && entry.kind === "note" && !entry.deleted;
    },
    async leaveNote(id) {
      try {
        if (!await commitTitle(id)) return false;
        await history.finishHistorySession(true);
        await flushDocument(id);
        return true;
      } catch {
        showMessage(t("app.save.localFailure"), "warning");
        return false;
      }
    },
    async showNote(id, position, isCurrent) {
      const currentId = activeDocument?.objectId;
      try {
        if (currentId && !await commitTitle(currentId)) return false;
      } catch {
        showMessage(t("app.save.localFailure"), "warning");
        return false;
      }
      if (!await tree.selectDocument(id, "return", isCurrent) || !isCurrent()) return false;
      restorePosition.current = position ? { id, position } : null;
      return true;
    }
  });
  const page = mobile.page.kind;
  const underlyingNote = mobile.parent?.kind === "note" ? mobile.parent : undefined;
  const previousNote = page === "note" && underlyingNote
    ? model.documentIndexRef.current.get(underlyingNote.id) : undefined;

  events.current = {
    onNoteOpened(id, linked) {
      restorePosition.current = null;
      mobile.openNote(id, positionBeforeLink.current, linked);
      positionBeforeLink.current = undefined;
    },
    beforeWikiLink() {
      const area = documentNavigation.editorArea.current;
      if (!enabled || !area) return;
      const scroller = documentScrollElement(area);
      positionBeforeLink.current = {
        top: scroller.scrollTop, width: scroller.clientWidth,
        progress: readScrollProgress(scroller), mode: effectiveMode
      };
    },
    onCloseOutline() { if (enabled && page === "outline") mobile.back(); }
  };

  useLayoutEffect(() => {
    const pending = restorePosition.current;
    const area = documentNavigation.editorArea.current;
    if (!enabled || !pending || !area || activeDocument?.objectId !== pending.id || selectedNote?.bodyPending
      || page !== "note") return;
    const scroller = documentScrollElement(area);
    const frame = requestAnimationFrame(() => {
      if (restorePosition.current !== pending) return;
      restorePosition.current = null;
      const { position } = pending;
      if (position.width === scroller.clientWidth && position.mode === effectiveMode) scroller.scrollTop = position.top;
      else restoreScrollProgress(scroller, position.progress);
    });
    return () => cancelAnimationFrame(frame);
  }, [enabled, activeDocument?.objectId, selectedNote?.bodyPending, documentNavigation.editorArea, effectiveMode, page, mobile.visitKey]);

  const previousRoute = useRef({ page, key: mobile.visitKey });
  useLayoutEffect(() => {
    const previous = previousRoute.current;
    previousRoute.current = { page, key: mobile.visitKey };
    const host = shell.current;
    if (!enabled || page !== "note" || previous.page !== "note" || previous.key === mobile.visitKey
      || (mobile.direction === "back" && host?.dataset.swipeCommit === "back")
      || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const pane = host?.querySelector<HTMLElement>('[data-mobile-page="note"]');
    const from = mobile.direction === "forward" ? "100%" : "-18%";
    const animation = pane?.animate(
      [{ transform: "translate3d(" + from + ", 0, 0)" }, { transform: "translate3d(0, 0, 0)" }],
      { duration: 220, easing: "cubic-bezier(.2, 0, 0, 1)" }
    );
    if (animation) animation.id = "mobile-note-transition";
    return () => animation?.cancel();
  }, [enabled, mobile.visitKey, mobile.direction, page, shell]);

  useMobileWorkspaceSwipe(shell, enabled, mobile.visitKey, {
    canStart: (key) => mobile.isCurrentVisit(key) && canNavigate() && !tree.treeDraggingIds.size,
    targets() {
      const host = shell.current;
      if (!host || page === "home") return [];
      const outline = host.querySelector<HTMLElement>('.workspace-drawer[data-side="right"]');
      if (page === "outline") return outline ? [{ action: "close-outline", element: outline }] : [];
      const front = host.querySelector<HTMLElement>('.mobile-page[data-position="front"]');
      return [
        ...(front ? [{ action: "back" as const, element: front }] : []),
        ...(page === "note" && outline ? [{ action: "open-outline" as const, element: outline }] : [])
      ];
    },
    commit(action) {
      if (action === "open-outline") mobile.open({ kind: "outline" });
      else mobile.back();
    }
  });

  return { ...mobile, previousNote, previousPosition: underlyingNote?.position, setSettingsDismissible };
}

export function useMobilePagePresence(open: boolean) {
  const [retained, setRetained] = useState(open);
  useLayoutEffect(() => {
    if (open) {
      setRetained(true);
      return;
    }
    const timer = window.setTimeout(() => setRetained(false), 250);
    return () => window.clearTimeout(timer);
  }, [open]);
  return open || retained;
}
