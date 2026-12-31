import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { type ComponentProps, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type ReactElement } from "react";
import {
  ChevronRight,
  Copy,
  Download,
  FilePlus2,
  FolderPlus,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Shield,
  ShieldCheck,
  Trash2
} from "lucide-react";
import { RowActionMenu, type RowMenuItems } from "../../components/RowActionMenu";
import { AppIcon } from "../../components/AppIcon";
import { TreeRenameInput } from "../../components/TreeRenameInput";
import { useI18n } from "../../i18n";
import type { OpenDocument } from "../../types";
import {
  lockedNoteInSelection,
  selectionRoots,
  treeDropPosition,
  type TreeDropPosition
} from "../tree";
import { isLockedNote } from "../noteLock";
import { startTreeTouchDrag } from "./treeTouchDrag";
import type { RowTouchDrag } from "../../components/rowTouchHold";

const MULTI_DRAG_TYPE = "application/x-webmd-objects";
const SINGLE_DRAG_TYPE = "application/x-webmd-object";

export interface TreeDropTarget {
  objectId: string;
  position: TreeDropPosition;
}

export function acceptTreeDrag(event: DragEvent, allowed = true): boolean {
  const { dataTransfer } = event;
  if (!dataTransfer.types.includes(MULTI_DRAG_TYPE) && !dataTransfer.types.includes(SINGLE_DRAG_TYPE)) return false;
  event.stopPropagation();
  dataTransfer.dropEffect = allowed ? "move" : "none";
  if (allowed) event.preventDefault();
  return true;
}

export function draggedDocumentIds(dataTransfer: DataTransfer): string[] {
  const multiple = dataTransfer.getData(MULTI_DRAG_TYPE);
  if (multiple) {
    try {
      const parsed = JSON.parse(multiple);
      if (Array.isArray(parsed) && parsed.every((value) => typeof value === "string")) return parsed;
    } catch {
      // Fall back to the single-item payload used by older clients.
    }
  }
  const single = dataTransfer.getData(SINGLE_DRAG_TYPE);
  return single ? [single] : [];
}

export function TreeNoteLock({ document }: { document: OpenDocument }) {
  const { t } = useI18n();
  return isLockedNote(document) ? <span className="tree-note-lock" title={t("app.noteLockedBadge")}>
    <AppIcon icon={Shield} size={16} />
    <span className="sr-only">{t("app.noteLockedBadge")}</span>
  </span> : null;
}

export function TreeLevel(props: {
  childrenByParent: Map<string | null, OpenDocument[]>;
  parentId: string | null;
  activeId: string | null;
  selectedIds: Set<string>;
  expanded: Set<string>;
  manualSort: boolean;
  failedLocalObjectIds?: ReadonlySet<string>;
  draggingIds: ReadonlySet<string>;
  dropTarget: TreeDropTarget | null;
  renamingDocumentId: string | null;
  onDropTarget: (target: TreeDropTarget | null) => void;
  onSelect: (document: OpenDocument, event: ReactMouseEvent<HTMLButtonElement>) => void;
  onContext: (document: OpenDocument) => void;
  menuActions?: TreeMenuActions;
  onDragSelection: (document: OpenDocument) => string[];
  onDragFinish: () => void;
  onMove: (ids: string[], parentId: string | null, beforeId?: string | null) => void;
  onRenameCommit: (objectId: string, value: string) => void;
  onRenameCancel: () => void;
}) {
  const { t } = useI18n();
  const { childrenByParent, parentId, activeId, selectedIds, expanded, manualSort, failedLocalObjectIds, draggingIds,
    dropTarget, renamingDocumentId, onDropTarget, onSelect, onContext, menuActions, onDragSelection, onDragFinish,
    onMove, onRenameCommit, onRenameCancel } = props;
  const children = childrenByParent.get(parentId) ?? [];
  return children.map((entry, entryIndex) => {
    const folder = entry.kind === "folder";
    const open = expanded.has(entry.objectId);
    const dropPosition = dropTarget?.objectId === entry.objectId && (manualSort || dropTarget.position === "inside")
      ? dropTarget.position : null;
    const menuButtonProps = menuActions ? { "aria-haspopup": "menu" as const, "aria-keyshortcuts": "Shift+F10" } : {};
    const isDragged = draggingIds.has(entry.objectId);
    const positionAtPointer = (event: DragEvent<HTMLDivElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      return treeDropPosition(entry.kind, (event.clientY - rect.top) / rect.height, manualSort);
    };
    const updateDropTarget = (event: DragEvent<HTMLDivElement>) => {
      const position = positionAtPointer(event);
      if (acceptTreeDrag(event, position !== null && (position !== "inside" || !isDragged))) {
        onDropTarget(isDragged || !position ? null : { objectId: entry.objectId, position });
      }
    };
    const row = <div
        className={`tree-row ${entry.objectId === activeId ? "active" : ""} ${selectedIds.has(entry.objectId) ? "selected" : ""} ${dropPosition === "inside" ? "drop-target" : ""} ${dropPosition === "before" ? "drop-before" : ""} ${dropPosition === "after" ? "drop-after" : ""}`}
        data-object-id={entry.objectId}
        data-tree-kind={entry.kind}
        data-tree-parent={entry.parentId ?? undefined}
        data-tree-next={children[entryIndex + 1]?.objectId}
        data-dragging={isDragged || undefined}
        data-drop-position={dropPosition ?? undefined}
        role="treeitem"
        aria-selected={selectedIds.has(entry.objectId)}
        aria-expanded={folder ? open : undefined}
        draggable={!entry.deleted && renamingDocumentId !== entry.objectId}
        onDragStart={(event) => {
          const ids = onDragSelection(entry);
          event.dataTransfer.setData(MULTI_DRAG_TYPE, JSON.stringify(ids));
          event.dataTransfer.setData(SINGLE_DRAG_TYPE, ids[0] ?? entry.objectId);
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={onDragFinish}
        onDragEnter={updateDropTarget}
        onDragOver={updateDropTarget}
        onDrop={(event) => {
          const ids = draggedDocumentIds(event.dataTransfer);
          if (!ids.length) return;
          event.preventDefault();
          event.stopPropagation();
          onDragFinish();
          const position = positionAtPointer(event);
          if (!position) return;
          if (position === "inside") {
            if (!isDragged) onMove(ids, entry.objectId);
          } else {
            onMove(ids, entry.parentId, position === "before" ? entry.objectId : (children[entryIndex + 1]?.objectId ?? null));
          }
        }}
      >
        {renamingDocumentId === entry.objectId
          ? <div className="tree-main tree-main-renaming"><span className={!folder ? "tree-spacer" : undefined}>{folder && <AppIcon icon={ChevronRight} size={16} className="tree-chevron" />}</span><TreeRenameInput initialValue={entry.title} label={t("app.rename")} onCommit={(value) => onRenameCommit(entry.objectId, value)} onCancel={onRenameCancel} /><TreeNoteLock document={entry} /></div>
          : folder
            ? <Button variant="ghost" className="tree-main" {...menuButtonProps} onClick={(event) => onSelect(entry, event)}><span><AppIcon icon={ChevronRight} className="tree-chevron" /></span><span className="tree-title">{entry.title}</span></Button>
            : <Button variant="ghost" className="tree-main" {...menuButtonProps} onClick={(event) => onSelect(entry, event)}><span className="tree-spacer" /><span className="tree-title">{entry.title || t("app.untitled")}</span>{failedLocalObjectIds?.has(entry.objectId) ? <i className="tree-save-failed" title={t("app.save.localFailure")} /> : entry.dirty && <i title={t("app.notSynced")} />}<TreeNoteLock document={entry} /></Button>}
      </div>;
    const rowWithMenu = menuActions ? <TreeRowMenu document={entry} actions={menuActions} row={row} onOpen={() => onContext(entry)}
      contextDisabled={renamingDocumentId === entry.objectId}
      startTouchDrag={entry.deleted ? undefined : (source) => startTreeTouchDrag(
        source, entry.title || t("app.untitled"), manualSort, () => onDragSelection(entry), onDropTarget, onDragFinish, onMove
      )} /> : row;
    if (!folder) return <div className="tree-node" key={entry.objectId}>{rowWithMenu}</div>;
    return <Collapsible className="tree-node" key={entry.objectId} open={open}>
      {rowWithMenu}
      {!!childrenByParent.get(entry.objectId)?.length && <CollapsibleContent className="tree-children" role="group" inert={!open}>
        <TreeLevel {...props} parentId={entry.objectId} />
      </CollapsibleContent>}
    </Collapsible>;
  }) as ReactNode;
}

export interface TreeMenuActions {
  selection: (document: OpenDocument) => OpenDocument[];
  documents: OpenDocument[];
  onRename: (id: string) => void;
  onToggleLock: (id: string) => Promise<void>;
  onCreate: (kind: "note" | "folder", parentId: string | null) => Promise<string>;
  onDuplicate: (ids: string[]) => Promise<void>;
  onExport: (ids: string[]) => Promise<void>;
  onPin: (ids: string[], pinned: boolean) => Promise<void>;
  onDelete: (ids: string[]) => Promise<void>;
  onRestore: (ids: string[]) => Promise<void>;
  onPurge: (ids: string[]) => void;
}

export function TreeRowMenu({ document, actions, row, onOpen, contextDisabled, startTouchDrag }: {
  document: OpenDocument;
  actions: TreeMenuActions;
  row: ReactElement<ComponentProps<"div">>;
  onOpen: () => void;
  contextDisabled?: boolean;
  startTouchDrag?: (row: HTMLElement) => RowTouchDrag | undefined;
}) {
  const { t } = useI18n();
  const { selection, documents, onRename, onToggleLock, onCreate, onDuplicate, onExport, onPin, onDelete, onRestore, onPurge } = actions;
  const items: RowMenuItems = (Item, Separator, { runAfterContextClose }) => {
    const selected = selection(document);
    const selectedIds = selected.map((entry) => entry.objectId);
    const roots = selectionRoots(documents, selectedIds);
    const single = selected.length === 1;
    const deleted = selected.every((entry) => entry.deleted);
    const lockedTrashNote = deleted ? undefined : lockedNoteInSelection(documents, roots);
    const allPinned = selected.every((entry) => entry.favorite);
    return <>
        {!single && <p className="context-selection-count">{t("app.selectedCount", { count: selected.length })}</p>}
        {!deleted && <>
          {single && <Item disabled={isLockedNote(document)} title={isLockedNote(document) ? t("app.unlockToEdit") : undefined} onClick={() => runAfterContextClose(() => onRename(document.objectId))}><AppIcon icon={Pencil} size={14} strokeWidth={1.5} />{t("app.rename")}</Item>}
          {single && document.kind === "note" && <Item onClick={() => void onToggleLock(document.objectId)}><AppIcon icon={ShieldCheck} size={14} strokeWidth={1.5} />{isLockedNote(document) ? t("app.unlockNote") : t("app.lockNote")}</Item>}
          <Item onClick={() => void onPin(selectedIds, !allPinned)}><AppIcon icon={allPinned ? PinOff : Pin} size={14} strokeWidth={1.5} />{allPinned ? t("app.unpin") : t("app.pinned")}</Item>
        </>}
        {!deleted && single && document.kind === "folder" && <>
          <Separator />
          <Item onClick={() => void onCreate("note", document.objectId)}><AppIcon icon={FilePlus2} size={14} strokeWidth={1.5} />{t("app.createNoteInFolder")}</Item>
          <Item onClick={() => void onCreate("folder", document.objectId)}><AppIcon icon={FolderPlus} size={14} strokeWidth={1.5} />{t("app.createSubfolder")}</Item>
          <Separator />
        </>}
        {!deleted && <Item onClick={() => void onDuplicate(selectedIds)}><AppIcon icon={Copy} size={14} strokeWidth={1.5} />{t("app.duplicate")}</Item>}
        <Item onClick={() => void onExport(selectedIds)}><AppIcon icon={Download} size={14} strokeWidth={1.5} />{t("app.export")}</Item>
        {deleted && <Item onClick={() => void onRestore(selectedIds)}><AppIcon icon={RotateCcw} size={14} strokeWidth={1.5} />{t("app.restore")}</Item>}
        <Separator />
        {deleted
          ? <Item variant="destructive" onClick={() => void onPurge(selectedIds)}><AppIcon icon={Trash2} size={14} strokeWidth={1.5} />{t("app.permanentDeleteEllipsis")}</Item>
          : <Item variant="destructive" disabled={Boolean(lockedTrashNote)} title={lockedTrashNote ? t("notice.lockedTrashBlocked", { title: lockedTrashNote.title }) : undefined} onClick={() => void onDelete(selectedIds)}><AppIcon icon={Trash2} size={14} strokeWidth={1.5} />{t("app.moveToTrash")}</Item>}
      </>;
  };
  return <RowActionMenu row={row} items={items} onOpen={onOpen} contextDisabled={contextDisabled}
    label={t("app.openMenu", { title: document.title || t("app.untitled") })} startTouchDrag={startTouchDrag} />;
}
