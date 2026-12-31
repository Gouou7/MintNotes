import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import type { HistoryListItem } from "../types";
import { HistoryPanel } from "./HistoryPanel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
});

const protectedItem: HistoryListItem = {
  historyId: "history-a",
  noteId: "note-a",
  capturedAt: "2026-08-08T12:00:00.000Z",
  captureKind: "manual",
  name: "发布前版本",
  protected: true,
  byteSize: 128,
  pending: false
};

async function renderHistory(overrides: Partial<Parameters<typeof HistoryPanel>[0]> = {}) {
  const container = document.createElement("div");
  container.className = "app-shell";
  const sidebar = document.createElement("aside");
  sidebar.className = "outline-pane";
  container.append(sidebar);
  document.body.append(container);
  const root = createRoot(sidebar);
  roots.push(root);
  const props: Parameters<typeof HistoryPanel>[0] = {
    items: [protectedItem],
    selectedId: null,
    loading: false,
    hasMore: false,
    disabled: false,
    renamingId: null,
    onSelect: vi.fn(),
    onSave: vi.fn(),
    onBeginRename: vi.fn(),
    onRename: vi.fn(),
    onRenameCancel: vi.fn(),
    onToggleProtection: vi.fn(),
    onDelete: vi.fn(),
    onClear: vi.fn(),
    onLoadMore: vi.fn(),
    ...overrides
  };
  await act(async () => root.render(<I18nProvider><HistoryPanel {...props} /></I18nProvider>));
  return { container, props, root };
}

async function openHistoryMenu(container: HTMLElement) {
  await act(async () => container.querySelector(".history-select")!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true })
  ));
}

describe("HistoryPanel", () => {
  it.each([
    ["en", "Save history version", "Clear history"],
    ["zh-CN", "保存历史版本", "清空历史"],
    ["zh-TW", "儲存歷史版本", "清空歷史"]
  ])("labels and connects both snapshot actions in %s", async (locale, createLabel, clearLabel) => {
    localStorage.setItem("webmd-notes-language", locale);
    const { container, props } = await renderHistory();
    const buttons = container.querySelectorAll<HTMLButtonElement>(".history-panel-actions button");
    expect([...buttons].map(button => button.textContent)).toEqual([createLabel, clearLabel]);
    expect(buttons[0].querySelector(".lucide-clock-plus")).not.toBeNull();
    expect(buttons[1].querySelector(".lucide-trash-2")).not.toBeNull();

    await act(async () => { buttons[0].click(); buttons[1].click(); });

    expect(props.onSave).toHaveBeenCalledOnce();
    expect(props.onClear).toHaveBeenCalledOnce();
  });

  it("groups by local calendar date and shows only the time in row metadata", async () => {
    const items = [
      { ...protectedItem, historyId: "new-day", capturedAt: new Date(2026, 7, 9, 0, 5).toISOString() },
      { ...protectedItem, historyId: "previous-day", capturedAt: new Date(2026, 7, 8, 23, 55).toISOString() },
      { ...protectedItem, historyId: "earlier", capturedAt: new Date(2026, 7, 8, 14, 12).toISOString(), pending: true }
    ];
    const { container } = await renderHistory({ items });

    expect([...container.querySelectorAll(".history-day > h3")].map(heading => heading.textContent)).toEqual(["2026-08-09", "2026-08-08"]);
    expect([...container.querySelectorAll(".history-day")].map(day => day.querySelectorAll(".history-row").length)).toEqual([1, 2]);
    expect([...container.querySelectorAll(".history-select small")].map(details => details.textContent)).toEqual([
      "00:05 · Saved manually · Download required", "23:55 · Saved manually · Download required", "14:12 · Saved manually · Waiting to sync"
    ]);
  });

  it("disables snapshot actions when no note is available and clearing when history is empty", async () => {
    const { container, props, root } = await renderHistory({ disabled: true });
    expect([...container.querySelectorAll<HTMLButtonElement>(".history-panel-actions button")].every(button => button.disabled)).toBe(true);

    await act(async () => root.render(<I18nProvider><HistoryPanel {...props} disabled={false} items={[]} /></I18nProvider>));

    const buttons = container.querySelectorAll<HTMLButtonElement>(".history-panel-actions button");
    expect(buttons[0].disabled).toBe(false);
    expect(buttons[1].disabled).toBe(true);
  });

  it("shows the protection badge and disables deletion in the row menu", async () => {
    const { container, props } = await renderHistory();
    const badge = container.querySelector(".history-protection");
    expect(badge?.getAttribute("title")).toBe("Kept version");
    expect(badge?.querySelector(".lucide-bookmark")?.getAttribute("width")).toBe("16");
    expect(badge?.querySelector(".lucide-lock-keyhole")).toBeNull();
    expect(badge?.parentElement?.classList.contains("history-row")).toBe(true);
    expect(badge?.nextElementSibling).toBeNull();
    expect(container.querySelector(".history-select svg")).toBeNull();
    await openHistoryMenu(container);
    const menuButtons = [...document.querySelectorAll(".history-context-menu [role=menuitem]")] as HTMLButtonElement[];
    expect(menuButtons.map((button) => button.textContent?.trim())).toEqual(["Rename", "Stop keeping", "Delete this version"]);
    expect(menuButtons.every((button) => button.querySelector("svg")?.getAttribute("width") === "14")).toBe(true);
    expect([...document.querySelectorAll(".history-context-menu [role=menuitem], .history-context-menu [role=separator]")]
      .map((el) => el.getAttribute("role") === "separator" ? "---" : el.textContent?.trim()))
      .toEqual(["Rename", "Stop keeping", "---", "Delete this version"]);
    expect(menuButtons[2].getAttribute("aria-disabled")).toBe("true");
    expect(menuButtons[2].title).toBe("Stop keeping this version before deleting it");
    await act(async () => menuButtons[1].click());
    expect(props.onToggleProtection).toHaveBeenCalledWith(protectedItem);
  });

  it.each(["manual", "restore-safety"] as const)("shows %s history without a leading icon or an unprotected shield", async (captureKind) => {
    const item = { ...protectedItem, captureKind, protected: false };
    const { container, props } = await renderHistory({ items: [item] });
    const select = container.querySelector<HTMLButtonElement>(".history-select")!;

    expect(select.querySelector("svg")).toBeNull();
    expect(container.querySelector(".history-protection")).toBeNull();
    expect(container.querySelectorAll(".history-row button")).toHaveLength(1);
    await act(async () => select.click());
    expect(props.onSelect).toHaveBeenCalledExactlyOnceWith(item);
  });

  it("opens the same action menu by right-clicking a history row", async () => {
    const { container } = await renderHistory();
    const row = container.querySelector(".history-row") as HTMLElement;
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 90 });

    await act(async () => row.dispatchEvent(event));

    const menu = document.querySelector(".history-context-menu") as HTMLElement;
    expect(event.defaultPrevented).toBe(true);
    expect(menu).not.toBeNull();
    expect(menu.getAttribute("role")).toBe("menu");
    expect(container.querySelector(".outline-pane .history-context-menu")).toBeNull();
    expect([...menu.querySelectorAll("[role=menuitem]")].map((button) => button.textContent?.trim())).toEqual(["Rename", "Stop keeping", "Delete this version"]);
  });

  it("keeps the touch menu open on release and lets the next tap use it", async () => {
    const { container, props } = await renderHistory();
    const select = container.querySelector(".history-select")!;
    const touch = { bubbles: true, pointerType: "touch", pointerId: 1, isPrimary: true };
    vi.useFakeTimers();
    try {
      await act(async () => {
        select.dispatchEvent(new PointerEvent("pointerdown", touch));
        await vi.advanceTimersByTimeAsync(450);
      });
      await act(async () => {
        select.dispatchEvent(new PointerEvent("pointerup", touch));
        select.dispatchEvent(new PointerEvent("click", { ...touch, cancelable: true, detail: 1 }));
      });
      expect(props.onSelect).not.toHaveBeenCalled();
      const keep = document.querySelectorAll<HTMLElement>(".history-context-menu [role=menuitem]")[1];
      expect(keep).toBeDefined();
      await act(async () => {
        keep.dispatchEvent(new PointerEvent("pointerdown", { ...touch, pointerId: 2 }));
        keep.click();
      });
      expect(props.onToggleProtection).toHaveBeenCalledExactlyOnceWith(protectedItem);
    } finally {
      window.dispatchEvent(new PointerEvent("pointerdown"));
      vi.useRealTimers();
    }
  });

  it.each([
    [0, "onBeginRename"],
    [1, "onToggleProtection"],
    [2, "onDelete"]
  ] as const)("keeps menu action %i clickable outside the sidebar", async (index, callback) => {
    const item = { ...protectedItem, protected: false };
    const { container, props } = await renderHistory({ items: [item] });
    await openHistoryMenu(container);
    const button = document.querySelectorAll<HTMLElement>(".history-context-menu [role=menuitem]")[index];

    await act(async () => button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(document.querySelector(".history-context-menu")).not.toBeNull();
    await act(async () => button.click());

    expect(props[callback]).toHaveBeenCalledExactlyOnceWith(item);
    expect(document.querySelector(".history-context-menu")).toBeNull();
  });

  it.each(["pointerdown", "Escape"])("dismisses the menu on %s", async (event) => {
    const { container } = await renderHistory();
    await openHistoryMenu(container);

    await act(async () => document.body.dispatchEvent(event === "Escape"
      ? new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      : new PointerEvent("pointerdown", { bubbles: true })));

    expect(document.querySelector(".history-context-menu")).toBeNull();
  });

  it("removes the menu when its history panel unmounts", async () => {
    const { container } = await renderHistory();
    await openHistoryMenu(container);
    expect(document.querySelector(".history-context-menu")).not.toBeNull();

    await act(async () => roots.pop()!.unmount());

    expect(document.querySelector(".history-context-menu")).toBeNull();
  });

  it.each(["", "里程碑"])("keeps the displayed name and metadata in place while renaming %s", async (name) => {
    const item = { ...protectedItem, name, pending: true };
    const { container, props, root } = await renderHistory({ items: [item] });
    const displayedName = container.querySelector(".history-select strong")!.textContent;
    const metadata = container.querySelector(".history-select small")!.textContent;

    await act(async () => root.render(<I18nProvider><HistoryPanel {...props} renamingId={item.historyId} /></I18nProvider>));

    const input = container.querySelector<HTMLInputElement>(".history-rename-input")!;
    expect(input.value).toBe(displayedName);
    expect(container.querySelector(".history-select small")!.textContent).toBe(metadata);
    expect(input.parentElement).toBe(container.querySelector(".history-select small")!.parentElement);
    expect(container.querySelector(".history-protection")).not.toBeNull();
    expect(container.querySelector(".history-row button")).toBeNull();
  });

  it("focuses and selects the complete generated name while renaming", async () => {
    const onRename = vi.fn();
    const { container } = await renderHistory({ renamingId: protectedItem.historyId, onRename });
    const input = container.querySelector(".history-rename-input") as HTMLInputElement;
    expect(container.querySelector(".history-select svg")).toBeNull();
    expect(container.querySelector(".history-protection")).not.toBeNull();
    expect(container.querySelector(".history-row button")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "里程碑");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onRename).toHaveBeenCalledWith(protectedItem, "里程碑");
  });

  it("cancels inline rename on Escape without committing", async () => {
    const onRename = vi.fn();
    const onRenameCancel = vi.fn();
    const { container } = await renderHistory({
      renamingId: protectedItem.historyId,
      onRename,
      onRenameCancel
    });
    const input = container.querySelector(".history-rename-input") as HTMLInputElement;
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onRenameCancel).toHaveBeenCalledOnce();
    expect(onRename).not.toHaveBeenCalled();
  });
});
