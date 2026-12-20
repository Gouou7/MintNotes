import type { Dispatch, SetStateAction } from "react";
import { useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { buildOutline, findOutlineHeading } from "../../editor/product/outline";
import { parseWikiLinkTarget, resolveWikiLink } from "../../editor/product/wikiLinkResolver";
import { type Translate } from "../../i18n";
import type { HistoryListItem, NoteHistoryPayload, OpenDocument } from "../../types";
import { isLockedNote } from "../noteLock";
import { descendantsOf, folderRevealPath, selectionRoots, treeSelectionRange } from "../tree";
import type { useDocumentNavigation } from "./useDocumentNavigation";
import type { useToastNotifications } from "./useToastNotifications";
import type { useVaultModel } from "./useVaultModel";
import type { useWorkspaceSelection } from "./useWorkspaceSelection";
import { acceptTreeDrag, draggedDocumentIds, type TreeDropTarget } from "./VaultTree";

interface Options {
  model: ReturnType<typeof useVaultModel>;
  selection: ReturnType<typeof useWorkspaceSelection>;
  showMessage: ReturnType<typeof useToastNotifications>["showMessage"];
  t: Translate;
  setSearch: Dispatch<SetStateAction<string>>;
  setExpanded: Dispatch<SetStateAction<Set<string>>>;
  finishHistorySession: (capture?: boolean) => Promise<void>;
  flushDocument: (objectId: string) => Promise<void>;
  applyDeferredActiveRemote: (objectId: string) => void;
  setEditorSessionId: Dispatch<SetStateAction<number>>;
  setHistoryPreview: Dispatch<SetStateAction<{ item: HistoryListItem; payload: NoteHistoryPayload; } | null>>;
  onNoteOpened?: (id: string, linked?: boolean) => void;
  beforeWikiLink?: () => void;
  visibleTree: OpenDocument[];
  activeDocument: OpenDocument | null;
  documentNavigation: ReturnType<typeof useDocumentNavigation>;
  moveDocuments: (ids: string[], parentId: string | null) => Promise<void>;
}

/** 目录树选择、导航、重命名和拖放交互。 */
export function useVaultTree(options: Options) {
  const {
    model,
    selection,
    showMessage,
    t,
    setSearch,
    setExpanded,
    finishHistorySession,
    flushDocument,
    applyDeferredActiveRemote,
    setEditorSessionId,
    setHistoryPreview,
    onNoteOpened,
    beforeWikiLink,
    visibleTree,
    activeDocument,
    documentNavigation,
    moveDocuments
  } = options;
  const { documentIndexRef, documentsRef } = model;
  const { setSelectedIds, selectionAnchor, activeIdRef, activateDocument, selectedIds } = selection;

  const [treeDraggingIds, setTreeDraggingIds] = useState<Set<string>>(new Set());

  const [treeDropTarget, setTreeDropTarget] = useState<TreeDropTarget | null>(null);

  const [renamingDocumentId, setRenamingDocumentId] = useState<string | null>(null);


  const documentTree = useRef<HTMLDivElement>(null);
  const treeScrollRequest = useRef(0);

  const scrollTreeRowIntoView = (id: string, behavior?: ScrollBehavior) => {
    const request = ++treeScrollRequest.current;
    window.requestAnimationFrame(() => window.requestAnimationFrame(async () => {
      const row = documentTree.current?.querySelector<HTMLElement>(`[data-object-id="${id}"]`);
      if (!row || request !== treeScrollRequest.current) return;
      // Newly expanded ancestors may still limit the scrollable height.
      const animations: Animation[] = [];
      for (let branch = row.closest(".tree-children"); branch; branch = branch.parentElement?.closest(".tree-children") ?? null) {
        animations.push(...(branch.getAnimations?.() ?? []));
      }
      if (animations.length) await Promise.allSettled(animations.map((animation) => animation.finished));
      if (request === treeScrollRequest.current && row.isConnected && !row.closest("[inert]")) {
        row.scrollIntoView({ behavior, block: "nearest" });
      }
    }));
  };

  const beginTreeRename = (objectId: string) => {
    const target = documentIndexRef.current.get(objectId);
    if (!target || target.deleted) return;
    if (isLockedNote(target)) {
      showMessage(t("notice.noteLockedEdit", { title: target.title }));
      return;
    }
    const ancestors = new Set<string>();
    let ancestorId = target.parentId;
    while (ancestorId) {
      ancestors.add(ancestorId);
      ancestorId = documentIndexRef.current.get(ancestorId)?.parentId ?? null;
    }
    setSearch("");
    setExpanded((current) => new Set([...current, ...ancestors]));
    setSelectedIds(new Set([objectId]));
    selectionAnchor.current = objectId;
    setRenamingDocumentId(objectId);
    scrollTreeRowIntoView(objectId);
  };

  const selectDocument = async (
    objectId: string,
    origin: "tree" | "link" | "return" = "tree",
    isCurrent = () => true
  ) => {
    const currentActiveId = activeIdRef.current;
    try {
      if (currentActiveId && currentActiveId !== objectId) {
        await finishHistorySession(true);
        await flushDocument(currentActiveId);
        if (!isCurrent() || activeIdRef.current !== currentActiveId) return false;
        applyDeferredActiveRemote(currentActiveId);
        setEditorSessionId((current) => current + 1);
      }
    } catch {
      showMessage(t("app.save.localFailure"), "warning");
      return false;
    }
    const target = documentIndexRef.current.get(objectId);
    if (!isCurrent() || !target || target.deleted || target.kind !== "note") return false;
    setHistoryPreview(null);
    activateDocument(objectId);
    if (origin !== "return") onNoteOpened?.(objectId, origin === "link");
    return true;
  };

  const selectPinnedEntry = (entry: OpenDocument, event: ReactMouseEvent<HTMLButtonElement>) => {
    if (entry.kind !== "folder") {
      selectTreeEntry(entry, event);
      return;
    }

    const additive = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      const range = treeSelectionRange(visibleTree, selectionAnchor.current, entry.objectId);
      setSelectedIds((current) => additive ? new Set([...current, ...range]) : new Set(range));
      if (!selectionAnchor.current) selectionAnchor.current = entry.objectId;
    } else if (additive) {
      setSelectedIds((current) => {
        const next = new Set(current);
        if (next.has(entry.objectId)) next.delete(entry.objectId); else next.add(entry.objectId);
        return next;
      });
      selectionAnchor.current = entry.objectId;
    } else {
      setSelectedIds(new Set([entry.objectId]));
      selectionAnchor.current = entry.objectId;
    }
    setSearch("");
    setExpanded((current) => new Set([
      ...current,
      ...folderRevealPath(documentsRef.current, entry.objectId)
    ]));
    scrollTreeRowIntoView(entry.objectId, "smooth");
  };

  const openWikiLink = (target: string) => {
    const destination = resolveWikiLink(documentsRef.current, target, activeDocument);
    if (!destination) {
      showMessage(t("notice.wikiLinkNotFound", { target }));
      return;
    }
    const { heading } = parseWikiLinkTarget(target);
    const headingItem = heading
      ? findOutlineHeading(buildOutline(destination.markdown), heading)
      : null;
    if (destination.objectId === activeIdRef.current) {
      if (headingItem) documentNavigation.jumpToHeading(headingItem);
      return;
    }
    beforeWikiLink?.();
    void selectDocument(destination.objectId, "link").then((opened) => {
      if (!opened || !headingItem) return;
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        documentNavigation.jumpToHeading(headingItem);
      }));
    });
  };

  const selectTreeEntry = (entry: OpenDocument, event: ReactMouseEvent<HTMLButtonElement>) => {
    const additive = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      const anchorId = selectionAnchor.current;
      const anchorVisible = anchorId ? visibleTree.some((item) => item.objectId === anchorId) : false;
      const range = treeSelectionRange(visibleTree, anchorId, entry.objectId);
      setSelectedIds((current) => additive ? new Set([...current, ...range]) : new Set(range));
      if (!anchorVisible) selectionAnchor.current = entry.objectId;
      return;
    }
    selectionAnchor.current = entry.objectId;
    if (additive) {
      setSelectedIds((current) => {
        const next = new Set(current);
        if (next.has(entry.objectId)) next.delete(entry.objectId); else next.add(entry.objectId);
        return next;
      });
      return;
    }
    setSelectedIds(new Set([entry.objectId]));
    if (entry.kind === "folder") {
      setExpanded((current) => {
        const next = new Set(current);
        if (next.has(entry.objectId)) next.delete(entry.objectId); else next.add(entry.objectId);
        return next;
      });
    } else {
      void selectDocument(entry.objectId);
    }
  };

  const openTreeContext = (entry: OpenDocument) => {
    if (!selectedIds.has(entry.objectId)) {
      setSelectedIds(new Set([entry.objectId]));
      selectionAnchor.current = entry.objectId;
    }
  };

  const beginTreeDrag = (entry: OpenDocument): string[] => {
    const ids = selectedIds.has(entry.objectId)
      ? selectionRoots(documentsRef.current, selectedIds)
      : [entry.objectId];
    if (!selectedIds.has(entry.objectId)) {
      setSelectedIds(new Set(ids));
      selectionAnchor.current = entry.objectId;
    }
    setTreeDraggingIds(new Set(ids.flatMap((id) => [...descendantsOf(documentsRef.current, id)])));
    return ids;
  };

  const updateTreeDropTarget = (target: TreeDropTarget | null) => {
    setTreeDropTarget((current) => (
      current?.objectId === target?.objectId && current?.position === target?.position
        ? current
        : target
    ));
  };

  const finishTreeDrag = () => {
    updateTreeDropTarget(null);
    setTreeDraggingIds(new Set());
  };

  const dragOverTreeBackground = (event: DragEvent<HTMLDivElement>) => {
    if (acceptTreeDrag(event)) updateTreeDropTarget(null);
  };

  const treeDropHandlers = {
    onDragEnter: dragOverTreeBackground,
    onDragOver: dragOverTreeBackground,
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) updateTreeDropTarget(null);
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      const ids = draggedDocumentIds(event.dataTransfer);
      if (!ids.length) return;
      event.preventDefault();
      finishTreeDrag();
      void moveDocuments(ids, null);
    }
  };

  const revealActiveDocument = () => {
    if (!activeDocument) return;
    const ancestors = new Set<string>();
    const seen = new Set<string>();
    let parentId = activeDocument.parentId;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      ancestors.add(parentId);
      parentId = documentIndexRef.current.get(parentId)?.parentId ?? null;
    }
    setSearch("");
    setExpanded((current) => new Set([...current, ...ancestors]));
    setSelectedIds(new Set([activeDocument.objectId]));
    selectionAnchor.current = activeDocument.objectId;
    scrollTreeRowIntoView(activeDocument.objectId, "smooth");
  };

  return {
    treeDraggingIds,
    treeDropTarget,
    treeDropHandlers,
    renamingDocumentId,
    setRenamingDocumentId,
    documentTree,
    beginTreeRename,
    selectDocument,
    selectPinnedEntry,
    openWikiLink,
    selectTreeEntry,
    openTreeContext,
    beginTreeDrag,
    finishTreeDrag,
    updateTreeDropTarget,
    revealActiveDocument
  };
}
