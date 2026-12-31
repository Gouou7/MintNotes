import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useVaultDerivedView } from "./useVaultDerivedView";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
  globalThis.document.body.replaceChildren();
});

describe("useVaultDerivedView", () => {
  it("settles expensive note statistics after typing but switches documents immediately", async () => {
    vi.useFakeTimers();
    const host = globalThis.document.createElement("div");
    globalThis.document.body.append(host);
    const root = createRoot(host);
    function Harness({ documentKey, markdown }: { documentKey: string; markdown: string }) {
      const derived = useVaultDerivedView({
        documents: [],
        documentKey,
        markdown,
        search: "",
        expanded: new Set(),
        sortMode: "manual"
      });
      return <span>{derived.statistics.words}:{derived.statistics.characters}</span>;
    }

    await act(async () => root.render(<Harness documentKey="first" markdown="one" />));
    expect(host.textContent).toBe("1:3");
    await act(async () => root.render(<Harness documentKey="first" markdown="one two three" />));
    expect(host.textContent).toBe("1:3");
    await act(async () => { await vi.advanceTimersByTimeAsync(180); });
    expect(host.textContent).toBe("3:11");
    await act(async () => root.render(<Harness documentKey="second" markdown="new note" />));
    expect(host.textContent).toBe("2:7");
    await act(async () => root.unmount());
  });

  it("auto-expands ancestor folders of matching notes during search without mutating user expansion", async () => {
    const host = globalThis.document.createElement("div");
    globalThis.document.body.append(host);
    const root = createRoot(host);
    const base = {
      tags: [], favorite: false, locked: false, deleted: false, attachmentIds: [], manualOrder: 0,
      createdAt: "2026-01-01", updatedAt: "2026-01-01", schemaVersion: 2 as const, serverRevision: 1, dirty: false
    };
    const docs = [
      { ...base, objectId: "folder-1", kind: "folder" as const, title: "Projects", markdown: "", parentId: null },
      { ...base, objectId: "note-1", kind: "note" as const, title: "Roadmap", markdown: "secret keyword", parentId: "folder-1" }
    ];
    const userExpanded = new Set<string>();
    function Harness({ search }: { search: string }) {
      const derived = useVaultDerivedView({
        documents: docs,
        documentKey: "note-1",
        markdown: "secret keyword",
        search,
        expanded: userExpanded,
        sortMode: "manual"
      });
      return <span>{derived.visibleTree.map((item) => item.objectId).join(",")}|{derived.effectiveExpanded.has("folder-1") ? "open" : "closed"}</span>;
    }

    await act(async () => root.render(<Harness search="" />));
    expect(host.textContent).toBe("folder-1|closed");
    await act(async () => root.render(<Harness search="keyword" />));
    expect(host.textContent).toBe("folder-1,note-1|open");
    expect(userExpanded.size).toBe(0);
    await act(async () => root.render(<Harness search="" />));
    expect(host.textContent).toBe("folder-1|closed");
    await act(async () => root.unmount());
  });

  it("matches multi-keyword queries across title and body", async () => {
    const host = globalThis.document.createElement("div");
    globalThis.document.body.append(host);
    const root = createRoot(host);
    const base = {
      tags: [], favorite: false, locked: false, deleted: false, attachmentIds: [], manualOrder: 0,
      createdAt: "2026-01-01", updatedAt: "2026-01-01", schemaVersion: 2 as const, serverRevision: 1, dirty: false
    };
    const docs = [
      { ...base, objectId: "note-1", kind: "note" as const, title: "Alpha Plan", markdown: "release checklist", parentId: null },
      { ...base, objectId: "note-2", kind: "note" as const, title: "Alpha Draft", markdown: "unrelated", parentId: null }
    ];
    function Harness({ search }: { search: string }) {
      const derived = useVaultDerivedView({
        documents: docs,
        documentKey: "note-1",
        markdown: "release checklist",
        search,
        expanded: new Set(),
        sortMode: "manual"
      });
      return <span>{derived.searched.map((item) => item.objectId).join(",")}|{derived.searchMatchCount}</span>;
    }

    await act(async () => root.render(<Harness search="alpha checklist" />));
    expect(host.textContent).toBe("note-1|1");
    await act(async () => root.unmount());
  });
});
