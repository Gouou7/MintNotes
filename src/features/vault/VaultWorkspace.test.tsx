import "fake-indexeddb/auto";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api";
import App from "../../App";
import { I18nProvider } from "../../i18n";
import { chooseSelect } from "../../components/select.testSupport";
import { ToastStack } from "../../components/Toast";
import { cursorKey, localDb, localKey, preferencesKey } from "../../storage/database";
import type { OpenDocument } from "../../types";
import { DEFAULT_PREFERENCES } from "./useVaultPreferences";
import { VaultWorkspace } from "./VaultWorkspace";

const mocks = vi.hoisted(() => ({ api: vi.fn(), encrypt: vi.fn(), decrypt: vi.fn(),
  encryptHistory: vi.fn(), decryptHistory: vi.fn(), encryptMetadata: vi.fn(), decryptMetadata: vi.fn(),
  session: vi.fn(), workspaceModule: Promise.withResolvers<void>()
}));
vi.mock("../../api", async (original) => ({ ...await original<typeof import("../../api")>(), api: mocks.api }));
vi.mock("../session/useSessionController", () => ({ useSessionController: mocks.session }));
vi.mock("./VaultApp", async (original) => {
  await mocks.workspaceModule.promise;
  return original();
});
vi.mock("../../crypto/client", () => ({ cryptoClient: {
  encryptObject: mocks.encrypt, decryptObject: mocks.decrypt,
  encryptHistory: mocks.encryptHistory, decryptHistory: mocks.decryptHistory,
  encryptHistoryMetadata: mocks.encryptMetadata, decryptHistoryMetadata: mocks.decryptMetadata
} }));
vi.mock("../../editor/product/MarkdownEditor", () => ({
  MarkdownEditor: (props: {
    markdown: string; documentKey: string; readOnly: boolean;
    onChange: (markdown: string, documentKey: string) => void;
  }) => <textarea aria-label="test-editor" value={props.markdown} readOnly={props.readOnly}
    onInput={event => props.onChange(event.currentTarget.value, props.documentKey)} />
}));
vi.mock("../../editor/product/ReadingEditor", () => ({
  ReadingEditor: ({ markdown }: { markdown: string }) => <article aria-label="test-preview">{markdown}</article>
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const userId = "workspace-composition-test";
const firstId = "11111111-1111-4111-8111-111111111111";
const secondId = "22222222-2222-4222-8222-222222222222";
let root: Root;
let host: HTMLDivElement;

function note(objectId: string, title: string): OpenDocument {
  return { objectId, title, markdown: `${title} body`, kind: "note", parentId: null,
    tags: [], favorite: false, locked: false, deleted: false, attachmentIds: [], manualOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    schemaVersion: 2, serverRevision: 1, dirty: false };
}

async function seed(value: OpenDocument) {
  const { objectId, serverRevision, dirty: _dirty, ...payload } = value;
  await localDb.objects.put({ key: localKey(userId, objectId), userId, objectId, objectType: "note",
    ciphertext: JSON.stringify(payload), nonce: "synthetic-nonce", encryptionVersion: 1,
    revision: serverRevision, deleted: false, updatedAt: value.updatedAt });
}

async function mount(serverSessionVerified = false) {
  await act(async () => root.render(<StrictMode><I18nProvider><ToastStack /><VaultWorkspace
    user={{ id: userId, username: "reader", displayName: "Reader", role: "user" }}
    endpoint={{ id: "endpoint", remembered: true }} credential={null} serverSessionVerified={serverSessionVerified}
    onLoadingChange={vi.fn()}
    onCredentialChange={vi.fn()} onDisplayNameChange={vi.fn()} onUsernameChange={vi.fn()} onLock={vi.fn()} onLogout={vi.fn()} registerClose={vi.fn()}
  /></I18nProvider></StrictMode>));
  await settle(() => host.querySelector<HTMLTextAreaElement>('[aria-label="test-editor"]')?.value === "First body");
}

async function settle(ready: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    let complete = false;
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
      complete = await ready();
    });
    if (complete) return;
  }
  throw new Error("Workspace did not settle");
}

const warnings = () => [...document.querySelectorAll('[data-sonner-toast][data-type="warning"]:not(:has([data-toast-cleared])) [data-title]')]
  .map(element => element.textContent);
const syncStatusRequests = () => mocks.api.mock.calls.filter(([path]) => path.startsWith("/api/sync/status?")).length;

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.api.mockReset();
  await localDb.delete();
  await localDb.open();
  localStorage.clear();
  mocks.encrypt.mockImplementation(async (_user, _id, _kind, _revision, payload) => ({
    ciphertext: JSON.stringify(payload), nonce: "synthetic-nonce", encryptionVersion: 1
  }));
  mocks.decrypt.mockImplementation(async (_user, _id, _kind, _revision, ciphertext) => JSON.parse(ciphertext));
  mocks.encryptHistory.mockImplementation(async (_user, _note, _id, _at, _kind, payload) => ({
    ciphertext: JSON.stringify(payload), nonce: "synthetic-history-nonce", encryptionVersion: 1
  }));
  mocks.decryptHistory.mockImplementation(async (_user, _note, _id, _at, _kind, ciphertext) => JSON.parse(ciphertext));
  mocks.encryptMetadata.mockImplementation(async (_user, _note, _id, _at, payload) => ({
    ciphertext: JSON.stringify(payload), nonce: "synthetic-metadata-nonce", encryptionVersion: 1
  }));
  mocks.decryptMetadata.mockImplementation(async (_user, _note, _id, _at, ciphertext) => JSON.parse(ciphertext));
  await seed(note(firstId, "First"));
  await seed(note(secondId, "Second"));
  await localDb.meta.put({ key: preferencesKey(userId), value: JSON.stringify({ ...DEFAULT_PREFERENCES,
    language: "en", activeNoteId: firstId, openNoteIds: [firstId] }) });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  await localDb.delete();
  vi.restoreAllMocks();
});

describe("vault feature composition", () => {
  it("keeps the same brand splash through account restoration and local note loading, then fades out", async () => {
    const noteDecryption = Promise.withResolvers<void>();
    mocks.decrypt.mockImplementation(async (_user, _id, _kind, _revision, ciphertext) => {
      await noteDecryption.promise;
      return JSON.parse(ciphertext);
    });
    mocks.session.mockReturnValue({ restoring: true, workspace: null });
    const renderApp = () => root.render(<StrictMode><I18nProvider><App /></I18nProvider></StrictMode>);

    await act(async () => renderApp());
    const page = host.querySelector(".loading-shell.loading-splash");
    const brand = page?.querySelector(".brand");
    const icon = brand?.querySelector("img.brand-small");
    expect(page).not.toBeNull();
    expect(page?.classList.contains("is-leaving")).toBe(false);
    expect(page?.querySelector(".spinner")).toBeNull();
    expect(icon?.getAttribute("src")).toBe("/icon-ui.svg");
    expect(brand?.querySelector("span")?.textContent).toBe("Mint Notes");
    expect(page?.getAttribute("aria-label")).toBe("Checking sign-in status…");

    mocks.session.mockReturnValue({ restoring: false, online: false, registerClose: vi.fn(), workspace: {
      id: "startup-workspace", account: {
        user: { id: userId, username: "reader", displayName: "Reader", role: "user" },
        endpoint: { id: "endpoint", remembered: true }, credential: null
      }
    } });
    await act(async () => renderApp());
    expect(host.querySelector(".loading-shell.loading-splash")).toBe(page);
    expect(page?.querySelector(".brand")).toBe(brand);
    expect(page?.getAttribute("aria-label")).toBe("Loading local notes…");
    expect(mocks.decrypt).not.toHaveBeenCalled();

    await act(async () => mocks.workspaceModule.resolve());
    await settle(() => mocks.decrypt.mock.calls.length > 0);
    expect(host.querySelector(".loading-shell.loading-splash")).toBe(page);
    expect(page?.querySelector(".brand")).toBe(brand);

    await act(async () => noteDecryption.resolve());
    await settle(() => host.querySelector<HTMLTextAreaElement>('[aria-label="test-editor"]')?.value === "First body");
    expect(host.querySelector(".loading-shell.loading-splash")?.classList.contains("is-leaving")).toBe(true);
    expect(host.querySelector(".loading-shell.loading-splash")?.getAttribute("aria-hidden")).toBe("true");
    await settle(() => host.querySelector(".loading-shell") === null);
    expect(host.querySelector(".loading-shell")).toBeNull();
  });

  it.each([
    { key: "?", ctrlKey: false, title: "Keyboard shortcuts" },
    { key: "k", ctrlKey: true, title: "Quick switch" }
  ])("dismisses $title when the backdrop is clicked", async ({ key, ctrlKey, title }) => {
    await mount();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey })); });
    const dialog = document.querySelector<HTMLElement>(".workspace-shortcut-dialog")!;
    expect(dialog.querySelector("h3")?.textContent).toBe(title);
    expect(dialog.querySelector("button[aria-label='Close']")).not.toBeNull();
    await act(async () => dialog.click());
    expect(dialog.isConnected).toBe(true);

    const backdrop = dialog.parentElement!.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!;
    await act(async () => {
      backdrop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
      backdrop.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerType: "mouse" }));
      backdrop.click();
    });
    expect(dialog.isConnected).toBe(false);
  });

  it("shows an unverified status without a sync failure notification when the browser is online", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    await mount();

    expect(mocks.api).not.toHaveBeenCalled();
    expect(host.querySelector(".status-meta")?.getAttribute("title")).toContain("sign-in status is verified");
    expect(warnings()).toEqual([]);
  });

  it("resumes sync without a warning when the server asks to reconcile the initial cursor", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    await localDb.meta.bulkPut([
      { key: cursorKey(userId), value: "1" },
      { key: `attachment-gc:${userId}`, value: String(Date.now()) }
    ]);
    const objects = await localDb.objects.where("userId").equals(userId).toArray();
    const caughtUp = { epoch: "current", changes: [], cursor: 5, hasMore: false };
    let allowReconciliation!: () => void;
    const reconciliationReady = new Promise<void>(resolve => { allowReconciliation = resolve; });
    mocks.api.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/sync?since=1&")) return { ...caughtUp, reset: true };
      if (path.startsWith("/api/sync/status?")) {
        await reconciliationReady;
        return { epoch: "current", head: 5, floor: 3, reconcile: true, lease: "lease" };
      }
      if (path.startsWith("/api/sync/snapshot?")) return { epoch: "current", objects, next: null };
      if (path.startsWith("/api/sync?since=5&")) return caughtUp;
      if (path === "/api/attachments/ownership") return { complete: 1, version: 1, notes: [] };
      if (path === "/api/account/storage") return { totalBytes: 0, quotaBytes: null };
      throw new Error(`Unexpected request: ${path}`);
    });

    await mount(true);
    expect(host.querySelector(".status-synced")).toBeNull();
    expect(warnings()).toEqual([]);
    await act(async () => allowReconciliation());
    await settle(() => Boolean(host.querySelector(".status-synced")));
    expect((await localDb.meta.get(cursorKey(userId)))?.value).toBe("5");
    expect(warnings()).toEqual([]);
  });

  it("keeps connectivity failures in the status bar while background sync retries", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    mocks.api.mockRejectedValue(new TypeError("Fetch failed"));

    await mount(true);
    await settle(() => syncStatusRequests() > 0 && Boolean(host.querySelector(".status-error")));
    expect(host.querySelector(".status-error")?.textContent).toBe("Unable to sync");
    expect(host.querySelector(".status-meta")?.getAttribute("title")).toContain("Sync retries automatically.");
    expect(warnings()).toEqual([]);

    const attempts = syncStatusRequests();
    await act(async () => {
      await vi.waitFor(() => expect(syncStatusRequests()).toBeGreaterThan(attempts), { timeout: 3_000 });
    });
    expect(warnings()).toEqual([]);

    online.mockReturnValue(false);
    await act(async () => window.dispatchEvent(new Event("offline")));
    await settle(() => Boolean(host.querySelector(".status-offline")));
    expect(host.querySelector(".status-meta")?.getAttribute("title")).toContain("Sync retries when you reconnect.");
    expect(warnings()).toEqual([]);
  });

  it("says when an update is needed without reopening a dismissed warning on retry", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    mocks.api.mockRejectedValue(new ApiError("Client upgrade required", 426, { code: "BROWSER_UPGRADE_REQUIRED" }));
    await mount(true);
    await settle(() => warnings().length > 0);
    const message = "Update Mint Notes to resume syncing. Local data has been kept.";
    expect(warnings()).toEqual([message]);
    expect(host.querySelector(".status-meta")?.getAttribute("title")).toContain(message);

    await act(async () => document.querySelector<HTMLButtonElement>('[data-sonner-toast][data-type="warning"] [data-cancel]')!.click());
    const attempts = syncStatusRequests();
    await act(async () => window.dispatchEvent(new Event("webmd:retry-recoveries")));
    await settle(() => syncStatusRequests() > attempts);
    expect(warnings()).toEqual([]);
    expect(host.querySelector(".status-meta")?.getAttribute("title")).toContain(message);
  });

  it("preserves modification times for every reordered note and updates time for a body edit", async () => {
    const first = { ...note(firstId, "First"), manualOrder: 1024 };
    const second = { ...note(secondId, "Second"), manualOrder: 2048, updatedAt: "2026-02-01T00:00:00.000Z" };
    await seed(first);
    await seed(second);
    await mount();
    const sort = host.querySelector<HTMLElement>('[role="combobox"][aria-label="Sort order"]')!;
    await chooseSelect(sort, "Manual");
    const target = host.querySelector<HTMLElement>(`[data-object-id="${firstId}"]`)!;
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 240, 30));
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperties(drop, {
      clientY: { value: 101 },
      dataTransfer: { value: { getData: (type: string) => type === "application/x-webmd-objects" ? JSON.stringify([secondId]) : "" } }
    });
    await act(async () => target.dispatchEvent(drop));
    await settle(async () => await localDb.outbox.where("userId").equals(userId).count() === 2);
    const saved = async (id: string) => JSON.parse((await localDb.outbox.get(localKey(userId, id)))!.ciphertext);
    expect(await saved(firstId)).toMatchObject({ markdown: first.markdown, updatedAt: first.updatedAt, manualOrder: 2048 });
    expect(await saved(secondId)).toMatchObject({ markdown: second.markdown, updatedAt: second.updatedAt, manualOrder: 1024 });
    const firstInTree = () => host.querySelector<HTMLElement>(".document-tree [data-object-id]")?.dataset.objectId;
    expect(firstInTree()).toBe(secondId);
    await chooseSelect(sort, "Last modified");
    expect(firstInTree()).toBe(secondId);

    await act(async () => {
      const editor = host.querySelector<HTMLTextAreaElement>('[aria-label="test-editor"]')!;
      editor.value = "Edited body";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(async () => (await saved(firstId)).markdown === "Edited body");
    expect((await saved(firstId)).updatedAt > first.updatedAt).toBe(true);
    expect((await saved(firstId)).manualOrder).toBe(2048);
    expect(firstInTree()).toBe(firstId);
  });

  it("loads under StrictMode and durably saves the previous draft before navigating offline", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await mount();
    expect(host.querySelector(".status-offline")?.textContent).toBe("Offline");
    expect(warnings()).toEqual([]);
    const editor = host.querySelector<HTMLTextAreaElement>('[aria-label="test-editor"]')!;
    await act(async () => {
      editor.value = "unsaved latest draft";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const second = [...host.querySelectorAll<HTMLButtonElement>(".tree-main")]
      .find(button => button.textContent === "Second")!;
    await act(async () => second.click());
    await settle(() => host.querySelector<HTMLTextAreaElement>('[aria-label="test-editor"]')?.value === "Second body");
    const saved = await localDb.objects.get(localKey(userId, firstId));
    expect(JSON.parse(saved!.ciphertext).markdown).toBe("unsaved latest draft");
    expect((await localDb.outbox.get(localKey(userId, firstId)))?.ciphertext).toBe(saved!.ciphertext);
    const history = await localDb.historySnapshots.where("[userId+noteId]").equals([userId, firstId]).toArray();
    expect(history.some(snapshot => JSON.parse(snapshot.ciphertext).markdown === "unsaved latest draft")).toBe(true);
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it("opens a pinned note without scrolling to its tree row until explicitly located", async () => {
    await seed({ ...note(secondId, "Second"), favorite: true });
    await mount();
    const pinned = host.querySelector<HTMLButtonElement>(".pinned-section .tree-main")!;
    const treeRow = host.querySelector<HTMLElement>(`.document-tree [data-object-id="${secondId}"]`)!;
    const scrollIntoView = vi.spyOn(treeRow, "scrollIntoView");

    await act(async () => {
      pinned.click();
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await settle(() => host.querySelector<HTMLTextAreaElement>('[aria-label="test-editor"]')?.value === "Second body");
    expect(treeRow.classList.contains("active")).toBe(true);
    expect(scrollIntoView).not.toHaveBeenCalled();

    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Locate current note"]')!.click());
    await settle(() => scrollIntoView.mock.calls.length > 0);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("creates and selects a note through the extracted document and tree controllers", async () => {
    await mount();
    const create = host.querySelector<HTMLButtonElement>('button[aria-label="New note"]')!;
    expect(create).not.toBeNull();
    await act(async () => create.click());
    await settle(async () => await localDb.objects.where("userId").equals(userId).count() === 3
      && host.querySelector<HTMLTextAreaElement>('[aria-label="test-editor"]')?.value === "");
    expect(await localDb.outbox.where("userId").equals(userId).count()).toBe(1);
    expect(host.querySelector(".tree-row.active")?.textContent).toContain("Untitled");
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it("creates a safety checkpoint before restoring a historical snapshot over a pending draft", async () => {
    await mount();
    const editor = host.querySelector<HTMLTextAreaElement>('[aria-label="test-editor"]')!;
    await act(async () => {
      editor.value = "draft before restore";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(async () => await localDb.historySnapshots.where("[userId+noteId]")
      .equals([userId, firstId]).count() > 0);
    const baseline = (await localDb.historySnapshots.where("[userId+noteId]").equals([userId, firstId]).toArray())[0];
    if (!document.querySelector(".right-panel-tabs") || document.querySelector(".workspace-drawer[hidden] .right-panel-tabs")) {
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Open right sidebar"]')!.click());
    }
    const historyTab = () => [...document.querySelectorAll<HTMLButtonElement>('.right-panel-tabs [role="tab"]')]
      .find(button => button.textContent === "History");
    await settle(() => Boolean(historyTab()));
    await act(async () => historyTab()!.click());
    const historyItem = `[data-history-id="${baseline.historyId}"] .history-select`;
    await settle(() => Boolean(document.querySelector(historyItem)));
    await act(async () => document.querySelector<HTMLButtonElement>(historyItem)!.click());
    await act(async () => document.querySelector<HTMLButtonElement>(".workspace-drawer:not([hidden]) .mobile-outline-close")?.click());
    await settle(() => host.querySelector('[aria-label="test-preview"]')?.textContent === "First body");
    const restoreCurrent = [...host.querySelectorAll<HTMLButtonElement>(".history-preview-banner button")]
      .find(button => button.textContent === "Restore current note")!;
    await act(async () => restoreCurrent.click());
    await settle(() => host.querySelector<HTMLTextAreaElement>('[aria-label="test-editor"]')?.value === "First body");
    const snapshots = await localDb.historySnapshots.where("[userId+noteId]").equals([userId, firstId]).toArray();
    const safety = snapshots.find(snapshot => snapshot.captureKind === "restore-safety");
    expect(JSON.parse(safety!.ciphertext).markdown).toBe("draft before restore");
    expect(JSON.parse((await localDb.objects.get(localKey(userId, firstId)))!.ciphertext).markdown).toBe("First body");
    expect(mocks.api).not.toHaveBeenCalled();
  });
});

vi.mock("../session/workspaceServices", async (original) => {
  const { testWorkspaceServices } = await import("../session/workspaceServices.testSupport");
  const services = testWorkspaceServices();
  services.transport.setSyncLease = vi.fn();
  services.transport.stream = vi.fn(async () => new Response());
  return { ...await original<typeof import("../session/workspaceServices")>(), useWorkspaceServices: () => services };
});
