import { useEffect, type KeyboardEvent } from "react";
import type { OpenDocument } from "../../types";
import { isLockedNote } from "../noteLock";

interface WorkspaceShortcutsOptions {
  enabled: boolean;
  onQuickSwitch: () => void;
  onFocusSearch: () => void;
  onCreateNote: () => void;
  onToggleSource: () => void;
  onToggleReadOnly: () => void;
  onShowShortcuts: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable || Boolean(target.closest('[contenteditable="true"]'));
}

export function useWorkspaceShortcuts({
  enabled,
  onQuickSwitch,
  onFocusSearch,
  onCreateNote,
  onToggleSource,
  onToggleReadOnly,
  onShowShortcuts
}: WorkspaceShortcutsOptions) {
  useEffect(() => {
    if (!enabled) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && !event.altKey && !event.shiftKey && key === "k") {
        event.preventDefault();
        onQuickSwitch();
        return;
      }
      if (mod && event.shiftKey && !event.altKey && key === "f") {
        event.preventDefault();
        onFocusSearch();
        return;
      }
      if (event.altKey && !mod && !event.shiftKey && key === "n") {
        event.preventDefault();
        onCreateNote();
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && event.key === "/") {
        event.preventDefault();
        onToggleSource();
        return;
      }
      if (mod && event.shiftKey && !event.altKey && key === "e") {
        event.preventDefault();
        onToggleReadOnly();
        return;
      }
      if (!mod && !event.altKey && event.key === "?" && !isEditableTarget(event.target)) {
        event.preventDefault();
        onShowShortcuts();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled, onCreateNote, onFocusSearch, onQuickSwitch, onShowShortcuts, onToggleReadOnly, onToggleSource]);
}

export function handleTreeKeyDown(
  event: KeyboardEvent<HTMLElement>,
  options: {
    visibleTree: OpenDocument[];
    selectedIds: ReadonlySet<string>;
    expanded: ReadonlySet<string>;
    renamingDocumentId: string | null;
    treeContainer: HTMLElement | null;
    onSelectSingle: (entry: OpenDocument) => void;
    onOpenNote: (objectId: string) => void;
    onSetExpanded: (folderId: string, open: boolean) => void;
    onRename: (objectId: string) => void;
    onDelete: (ids: string[]) => void;
  }
) {
  if (!event.currentTarget.contains(event.target as Node) || options.renamingDocumentId || isEditableTarget(event.target)) return;
  const { visibleTree, selectedIds, expanded, treeContainer } = options;
  if (!visibleTree.length) return;

  const focusedRow = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-object-id]");
  const focusedId = focusedRow?.dataset.objectId ?? [...selectedIds][0] ?? null;
  const currentIndex = focusedId ? visibleTree.findIndex((entry) => entry.objectId === focusedId) : -1;
  const current = currentIndex >= 0 ? visibleTree[currentIndex] : null;

  const focusEntry = (entry: OpenDocument) => {
    options.onSelectSingle(entry);
    window.requestAnimationFrame(() => {
      treeContainer?.querySelector<HTMLElement>(`[data-object-id="${entry.objectId}"] .tree-main`)?.focus();
    });
  };

  if (event.key === "ArrowDown") {
    event.preventDefault();
    const next = visibleTree[Math.min(visibleTree.length - 1, currentIndex + 1)];
    if (next) focusEntry(next);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    const prev = visibleTree[Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1)];
    if (prev) focusEntry(prev);
  } else if (event.key === "Home") {
    event.preventDefault();
    focusEntry(visibleTree[0]);
  } else if (event.key === "End") {
    event.preventDefault();
    focusEntry(visibleTree[visibleTree.length - 1]);
  } else if (event.key === "ArrowRight" && current) {
    event.preventDefault();
    if (current.kind === "folder") {
      if (!expanded.has(current.objectId)) {
        options.onSetExpanded(current.objectId, true);
      } else {
        const next = visibleTree[currentIndex + 1];
        if (next && next.parentId === current.objectId) focusEntry(next);
      }
    }
  } else if (event.key === "ArrowLeft" && current) {
    event.preventDefault();
    if (current.kind === "folder" && expanded.has(current.objectId)) {
      options.onSetExpanded(current.objectId, false);
    } else if (current.parentId) {
      const parent = visibleTree.find((entry) => entry.objectId === current.parentId);
      if (parent) focusEntry(parent);
    }
  } else if (event.key === "Enter" && current) {
    event.preventDefault();
    if (current.kind === "folder") options.onSetExpanded(current.objectId, !expanded.has(current.objectId));
    else options.onOpenNote(current.objectId);
  } else if (event.key === "F2" && current && !isLockedNote(current)) {
    event.preventDefault();
    options.onRename(current.objectId);
  } else if ((event.key === "Delete" || event.key === "Backspace") && current) {
    const ids = selectedIds.size ? [...selectedIds] : [current.objectId];
    const hasLocked = ids.some((id) => {
      const doc = visibleTree.find((entry) => entry.objectId === id);
      return doc ? isLockedNote(doc) : false;
    });
    if (!hasLocked) {
      event.preventDefault();
      options.onDelete(ids);
    }
  }
}
