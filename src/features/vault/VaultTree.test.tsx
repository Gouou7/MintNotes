import { useState } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import type { OpenDocument } from "../../types";
import { TreeRowMenu, TreeLevel, type TreeDropTarget, type TreeMenuActions } from "./VaultTree";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const note: OpenDocument = {
  objectId: "note-a",
  kind: "note",
  title: "Note A",
  markdown: "",
  parentId: null,
  tags: [],
  favorite: false,
  locked: false,
  deleted: false,
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  manualOrder: 1024,
  attachmentIds: [],
  schemaVersion: 2,
  serverRevision: 0,
  dirty: false
};

afterEach(() => {
  document.body.replaceChildren();
});

function treeMenuActions(onRename: TreeMenuActions["onRename"] = vi.fn()): TreeMenuActions {
  return {
    selection: () => [note], documents: [note],
    onRename,
    onToggleLock: vi.fn(async () => undefined),
    onCreate: vi.fn(async () => "new-object"),
    onDuplicate: vi.fn(async () => undefined),
    onExport: vi.fn(async () => undefined),
    onPin: vi.fn(async () => undefined),
    onDelete: vi.fn(async () => undefined),
    onRestore: vi.fn(async () => undefined),
    onPurge: vi.fn(),
  };
}

function TreeFixture({ draggingIds = new Set(["note-b"]), onRenameCommit, onMove = vi.fn(), touch = false, manualSort = false }: {
  draggingIds?: ReadonlySet<string>;
  onRenameCommit?: (id: string, value: string) => void;
  onMove?: (ids: string[], parentId: string | null, beforeId?: string | null) => void;
  touch?: boolean;
  manualSort?: boolean;
}) {
  const [dropTarget, setDropTarget] = useState<TreeDropTarget | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const folder = { ...note, objectId: "folder", title: "Folder", kind: "folder" } as const;
  return <I18nProvider><div className="document-tree">
    <TreeLevel
      childrenByParent={new Map([[null, touch ? [note, folder] : [note]]])}
      parentId={null}
      activeId={null}
      selectedIds={new Set()}
      expanded={new Set()}
      manualSort={manualSort}
      draggingIds={draggingIds}
      dropTarget={dropTarget}
      renamingDocumentId={renamingId}
      menuActions={(touch || onRenameCommit) ? treeMenuActions(setRenamingId) : undefined}
      onDropTarget={setDropTarget}
      onSelect={vi.fn()}
      onContext={vi.fn()}
      onDragSelection={() => [note.objectId]}
      onDragFinish={vi.fn()}
      onMove={onMove}
      onRenameCommit={(id, value) => {
        onRenameCommit?.(id, value);
        setRenamingId(null);
      }}
      onRenameCancel={() => setRenamingId(null)}
    />
  </div></I18nProvider>;
}

function dragOver(row: HTMLElement, clientY: number, draggedId = "note-b") {
  const event = new Event("dragover", { bubbles: true, cancelable: true });
  const dataTransfer = {
    types: ["application/x-webmd-object"],
    dropEffect: "none",
    getData: (type: string) => type === "application/x-webmd-object" ? draggedId : ""
  };
  Object.defineProperties(event, {
    clientY: { value: clientY },
    dataTransfer: { value: dataTransfer }
  });
  row.dispatchEvent(event);
  return { dropEffect: dataTransfer.dropEffect, accepted: event.defaultPrevented };
}

describe("VaultTree drag feedback", () => {
  it("switches from the hold menu to a folder drop without releasing the pointer", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onMove = vi.fn();
    vi.useFakeTimers();
    try {
      await act(async () => root.render(<TreeFixture touch onMove={onMove} />));
      const source = container.querySelector(".tree-row button")!;
      const folder = container.querySelector<HTMLElement>('[data-object-id="folder"]')!;
      vi.spyOn(folder, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 80, 180, 40));
      vi.spyOn(document, "elementFromPoint").mockReturnValue(folder);
      const send = (type: string, clientY: number) => source.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerType: "touch", pointerId: 7, isPrimary: true, clientX: 20, clientY
      }));

      await act(async () => {
        send("pointerdown", 50);
        await vi.advanceTimersByTimeAsync(450);
      });
      expect(document.querySelector(".context-menu[role=menu]")).not.toBeNull();
      await act(async () => send("pointermove", 65));
      expect(document.querySelector(".tree-touch-preview")).toBeNull();
      expect(document.querySelector(".context-menu[data-open]")).not.toBeNull();
      await act(async () => send("pointermove", 82));
      expect(document.querySelector(".tree-touch-preview")?.textContent).toBe(note.title);
      expect(folder.dataset.dropPosition).toBe("inside");
      await act(async () => send("pointerup", 82));
      expect(onMove).toHaveBeenCalledExactlyOnceWith([note.objectId], "folder", null);
      expect(document.querySelector(".tree-touch-preview")).toBeNull();
    } finally {
      await act(async () => root.unmount());
      window.dispatchEvent(new PointerEvent("pointerdown"));
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("marks the before and after insertion edges only in manual sort", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<TreeFixture manualSort />));

    const row = container.querySelector<HTMLElement>(".tree-row");
    expect(row).not.toBeNull();
    expect(row?.dataset.dragging).toBeUndefined();
    Object.defineProperty(row, "getBoundingClientRect", {
      value: () => ({ top: 100, bottom: 140, left: 0, right: 240, width: 240, height: 40, x: 0, y: 100, toJSON: () => ({}) })
    });

    act(() => expect(dragOver(row!.querySelector("button")!, 104)).toEqual({ dropEffect: "move", accepted: true }));
    expect(row?.classList.contains("drop-before")).toBe(true);
    expect(row?.dataset.dropPosition).toBe("before");

    act(() => expect(dragOver(row!, 136)).toEqual({ dropEffect: "move", accepted: true }));
    expect(row?.classList.contains("drop-after")).toBe(true);
    expect(row?.dataset.dropPosition).toBe("after");

    await act(async () => root.render(<TreeFixture manualSort draggingIds={new Set([note.objectId])} />));
    expect(row?.dataset.dragging).toBe("true");
    act(() => dragOver(row!, 104, note.objectId));
    expect(row?.classList.contains("drop-before")).toBe(false);
    expect(row?.classList.contains("drop-after")).toBe(false);
    expect(row?.dataset.dropPosition).toBeUndefined();

    await act(async () => root.render(<TreeFixture />));
    expect(row?.dataset.dragging).toBeUndefined();
    act(() => expect(dragOver(row!, 104)).toEqual({ dropEffect: "none", accepted: false }));
    expect(row?.dataset.dropPosition).toBeUndefined();

    await act(async () => root.unmount());
  });
});

describe("VaultTree context menu", () => {
  it("opens a stationary long press and rejects presses interrupted by movement or scrolling", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onOpen = vi.fn();
    vi.useFakeTimers();

    try {
      await act(async () => root.render(<I18nProvider><TreeRowMenu
        document={note}
        row={<div className="tree-row" />}
        onOpen={onOpen}
        actions={treeMenuActions()}
      /></I18nProvider>));
      const row = container.querySelector(".tree-row")!;
      const touch = (type: string, clientY = 40) => {
        const event = new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerType: "touch", pointerId: 1, isPrimary: true, clientX: 20, clientY
        });
        row.dispatchEvent(event);
      };
      await act(async () => {
        touch("pointerdown");
        touch("pointermove", 51);
        await vi.advanceTimersByTimeAsync(550);
        touch("pointerup");
        touch("pointerdown");
        container.dispatchEvent(new Event("scroll"));
        await vi.advanceTimersByTimeAsync(550);
        touch("pointerup");
      });
      expect(onOpen).not.toHaveBeenCalled();

      await act(async () => {
        touch("pointerdown");
        await vi.advanceTimersByTimeAsync(550);
        touch("pointerup");
      });
      expect(onOpen).toHaveBeenCalledOnce();
      expect(document.querySelector('.context-menu[role="menu"]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
    }
  });

  it("hands focus to the rename input after choosing Rename from the context menu", async () => {
    const container = document.createElement("div");
    const previousFocus = document.createElement("button");
    document.body.append(previousFocus, container);
    const root = createRoot(container);
    const onRenameCommit = vi.fn();

    try {
      await act(async () => root.render(<TreeFixture onRenameCommit={onRenameCommit} />));
      previousFocus.focus();
      const row = container.querySelector<HTMLElement>(".tree-row")!;
      await act(async () => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })));
      const items = [...document.querySelectorAll<HTMLElement>(".context-menu [role=menuitem]")];
      expect(items.map((item) => item.textContent)).not.toContain("Open");
      const rename = items.find((item) => item.textContent === "Rename")!;
      await act(async () => {
        rename.focus();
        rename.click();
      });
      await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

      expect(onRenameCommit).not.toHaveBeenCalled();
      const input = container.querySelector("input")!;
      expect(input).not.toBeNull();
      expect(document.activeElement).toBe(input);

      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Renamed note");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      expect(onRenameCommit).toHaveBeenCalledExactlyOnceWith(note.objectId, "Renamed note");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("shows an icon beside every available action", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<I18nProvider><TreeRowMenu
      document={note}
      row={<div className="tree-row" />}
      onOpen={vi.fn()}
      actions={treeMenuActions()}
    /></I18nProvider>));

    await act(async () => container.querySelector(".tree-row")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    ));
    const actions = [...document.querySelectorAll<HTMLElement>(".context-menu [role=menuitem]")];
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((action) => action.querySelector("svg")?.getAttribute("width") === "14")).toBe(true);
    expect(actions.map((action) => action.textContent)).toContain("Rename");
    expect(actions.every((action) => action.textContent?.trim() !== "Move to")).toBe(true);
    const separators = [...document.querySelectorAll<HTMLElement>(".context-menu [role=separator]")];
    expect(separators).toHaveLength(1);
    const moveToTrash = actions.find((action) => action.textContent === "Move to Trash")!;
    expect(moveToTrash.classList.contains("menu-move-to-trash")).toBe(false);
    expect(moveToTrash.dataset.variant).toBe("destructive");
    expect(moveToTrash.previousElementSibling).toBe(separators[0]);

    await act(async () => root.unmount());
  });

  it("separates folder creation and deleted destructive sections with thin separators", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const folder: OpenDocument = { ...note, objectId: "folder-a", kind: "folder", title: "Folder A" };
    const deletedNote: OpenDocument = { ...note, objectId: "note-deleted", deleted: true };

    await act(async () => root.render(<I18nProvider><TreeRowMenu
      document={folder}
      row={<div className="tree-row" />}
      onOpen={vi.fn()}
      actions={{ ...treeMenuActions(), selection: () => [folder], documents: [folder] }}
    /></I18nProvider>));
    await act(async () => container.querySelector(".tree-row")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    ));
    const folderChildren = [...document.querySelectorAll(".context-menu [role=menuitem], .context-menu [role=separator]")];
    expect(folderChildren.map((el) => el.getAttribute("role") === "separator" ? "---" : el.textContent)).toEqual([
      "Rename", "Pinned", "---", "New note in folder", "New subfolder", "---", "Make a copy", "Export", "---", "Move to Trash"
    ]);

    await act(async () => root.render(<I18nProvider><TreeRowMenu
      document={deletedNote}
      row={<div className="tree-row" />}
      onOpen={vi.fn()}
      actions={{ ...treeMenuActions(), selection: () => [deletedNote], documents: [deletedNote] }}
    /></I18nProvider>));
    const deletedChildren = [...document.querySelectorAll(".context-menu [role=menuitem], .context-menu [role=separator]")];
    expect(deletedChildren.map((el) => el.getAttribute("role") === "separator" ? "---" : el.textContent)).toEqual([
      "Export", "Restore", "---", "Permanently delete…"
    ]);

    await act(async () => root.unmount());
  });
});
