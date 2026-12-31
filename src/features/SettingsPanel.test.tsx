import { DialogContainer } from "../components/AppDialog";
import { chooseSelect, openSelect } from "../components/select.testSupport";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { testCryptoClient } from "./session/workspaceServices.testSupport";
import { getDeviceUnlock, removeDevicePin, setAutoLockMinutes, setDevicePin } from "../crypto/deviceUnlock";
import { I18nProvider } from "../i18n";
import type { HistorySettings, OpenDocument, UiPreferences, User } from "../types";
import { APP_VERSION } from "../version";
import { loadSettingsPanel, SettingsPanelDialog as SettingsPanel } from "./SettingsPanelDialog";


const cryptoClient = testCryptoClient();

vi.mock("../api", () => ({ api: vi.fn() }));
vi.mock("../crypto/client", () => ({
  createVaultEnvelopeBinding: vi.fn(() => ({ version: 2, context: "abcdefghijklmnopqrstuv" })),
  cryptoClient: {
    prepareLogin: vi.fn(),
    discardPendingLogin: vi.fn(),
    createRecoveryKey: vi.fn(),
    rewrapPasswordEnvelope: vi.fn(),
    encryptProfileAvatar: vi.fn(),
    decryptProfileAvatar: vi.fn(),
    rewrapPassword: vi.fn()
  }
}));
vi.mock("../crypto/deviceUnlock", async (importOriginal) => ({
  ...await importOriginal<typeof import("../crypto/deviceUnlock")>(),
  getDeviceUnlock: vi.fn(),
  removeDevicePin: vi.fn(),
  setAutoLockMinutes: vi.fn(),
  setDevicePin: vi.fn(),
  setLocalLockEnabled: vi.fn()
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];
const preferences: UiPreferences = {
  workspaceVersion: 1,
  activeNoteId: null,
  openNoteIds: [],
  editorMode: "live",
  editorReadOnly: false,
  theme: "system",
  fontSize: 14,
  wrapCodeBlocks: true,
  language: "zh-CN",
  sortMode: "alphabetical",
  treeCollapsed: false,
  outlineCollapsed: false,
  treeWidth: 272,
  outlineWidth: 236,
  rightPanelTab: "outline"
};
const storageStatus = { localReady: true, usage: null, local: { bytes: 0, objects: 2, attachments: 1, history: 3 }, lastSync: null, unsaved: 1,
 estimate: null, persistence: "unsupported" as const, failed: false, refreshing: false, stale: false, refresh: vi.fn(), requestPersistence: vi.fn() };
const historySettings: HistorySettings = { enabled: true, intervalMinutes: 10, retentionDays: 90, count: 3, usedBytes: 4096, quotaBytes: 256 * 1024 * 1024, clearedBefore: null };
const admin: User = { id: "admin-id", username: "admin", displayName: "Administrator", role: "admin" };
const deletedAt = "2026-07-20T12:00:00.000Z";
const trashItems: OpenDocument[] = [
  { objectId: "folder", kind: "folder", title: "Deleted folder", markdown: "", parentId: null, tags: [], favorite: false, locked: false, deleted: true, createdAt: deletedAt, updatedAt: deletedAt, manualOrder: 0, attachmentIds: [], schemaVersion: 2, serverRevision: 1, dirty: false },
  { objectId: "note", kind: "note", title: "Nested note", markdown: "", parentId: "folder", tags: [], favorite: false, locked: false, deleted: true, createdAt: deletedAt, updatedAt: deletedAt, manualOrder: 0, attachmentIds: [], schemaVersion: 2, serverRevision: 1, dirty: false }
];

function mockApi() {
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/api/account/application-connections") return { connections: [] } as never;
    if (path === "/api/account/trash-retention" && !init?.method) return { days: 30 } as never;
    if (path === "/api/account/trash-retention") return { days: JSON.parse(String(init?.body)).days } as never;
    if (path === "/api/account/endpoints") return {
      canRevokeOthers: true,
      revokeEligibleAt: deletedAt,
      inactiveRetentionDays: 30,
      endpoints: [{
        id: "remote-endpoint",
        deviceName: "Firefox · macOS",
        ipAddress: "127.0.0.1",
        firstSeenAt: deletedAt,
        lastLoginAt: deletedAt,
        lastSeenAt: deletedAt,
        loginCount: 1,
        remembered: false,
        revokedAt: null,
        current: false,
        active: true
      }]
    } as never;
    if (path === "/api/account/totp") return { available: true, enabled: false, remainingCodes: 0, canRebind: false } as never;
    if (path === "/api/account/passkeys") return { rpId: "localhost", passkeys: [] } as never;
    if (path === "/api/account/recovery-key" && !init?.method) return { enabled: false, createdAt: null } as never;
    if (path === "/api/account/reauth/password") return {
      ticket: "t".repeat(43),
      method: "password",
      envelopeBinding: { version: 2, context: "abcdefghijklmnopqrstuv" }
    } as never;
    if (path === "/api/account/reauth/consume") return { ok: true } as never;
    if (path === "/api/admin/users") return { users: [], setups: [] } as never;
    return {} as never;
  });
}

async function renderSettings(user: User = admin, onNotify = vi.fn(), onPreferences = vi.fn(), onLogout = vi.fn(), onUsername = vi.fn(), credential: Parameters<typeof SettingsPanel>[0]["credential"] = null, onDisplayName = vi.fn(), avatarUrl: string | null = null, onClose = vi.fn()) {
  localStorage.setItem("webmd-notes-language", "zh-CN");
  mockApi();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await loadSettingsPanel();
  await act(async () => root.render(<I18nProvider><DialogContainer.Provider value={{ current: container }}><SettingsPanel storageStatus={storageStatus} user={user} endpoint={{ id: "endpoint", remembered: false }} credential={credential} serverSessionVerified onCredentialChange={vi.fn()} preferences={preferences} onPreferences={onPreferences} onClose={onClose} onLogout={onLogout} onImport={vi.fn()} onExport={vi.fn()} onDisplayName={onDisplayName} onUsername={onUsername} avatarUrl={avatarUrl} onAvatarChange={vi.fn()} trashItems={trashItems} purging={false} onRestoreTrash={vi.fn()} onPurgeTrash={vi.fn()} onClearTrash={vi.fn()} historySettings={historySettings} onHistorySettings={vi.fn()} onRefreshHistorySettings={vi.fn().mockResolvedValue(historySettings)} onClearHistory={vi.fn()} onNotify={onNotify} /></DialogContainer.Provider></I18nProvider>));
  await act(async () => { await Promise.resolve(); });
  return container;
}

function button(container: HTMLElement, label: string) {
  const result = [...container.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === label);
  if (!result) throw new Error(`Missing button ${label}`);
  return result;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren(); vi.clearAllMocks();
  localStorage.clear();
});

describe("SettingsPanel", () => {
  it("keeps appearance controls separate from the account profile", async () => {
    const container = await renderSettings();
    expect(container.querySelector(".profile-summary")).toBeNull();
    expect(container.querySelector(".settings-group .settings-group-title")?.textContent).toBe("外观");
    expect(container.textContent).toContain("字体大小");
    expect(container.textContent).toContain("编辑器代码块自动换行");
    expect(container.querySelector(".shortcuts-list")).toBeNull();
    await act(async () => button(container, "查看快捷键").click());
    const shortcutList = container.querySelector(".workspace-shortcut-dialog .shortcuts-list")!;
    expect(Array.from(shortcutList.querySelectorAll("dt"), label => label.textContent)).toEqual([
      "快速切换笔记", "聚焦侧栏搜索", "新建笔记", "切换源码显示", "切换只读", "显示快捷键帮助"
    ]);
    await act(async () => container.querySelector<HTMLButtonElement>('.workspace-shortcut-dialog button[aria-label="关闭"]')!.click());
    expect(container.textContent).toContain("语言");
    expect(container.textContent).not.toContain("文件排序");
    expect(container.textContent).not.toContain("恢复两侧栏");
    await act(async () => button(container, "账户与安全").click());
    expect(container.querySelector(".security-settings")?.firstElementChild?.classList.contains("profile-summary")).toBe(true);
    expect(container.querySelector(".profile-summary")?.textContent).toContain("Administrator@admin");
    expect(container.textContent).not.toContain("上传头像");
    await act(async () => button(container, "编辑资料").click());
    expect(container.querySelectorAll(".profile-edit-dialog form input")).toHaveLength(2);
    expect(container.querySelectorAll(".profile-edit-dialog > .compact-form")).toHaveLength(2);
    expect(container.querySelector(".profile-avatar-editor")?.textContent).toContain("头像上传头像");
    expect(container.querySelector(".profile-field-form label")?.textContent).toContain("名称");
    expect(button(container, "修改显示名称").classList).toContain("profile-action-button");
    expect((button(container, "修改显示名称") as HTMLButtonElement).disabled).toBe(true);
    expect(button(container, "修改用户名").classList).toContain("profile-action-button");
    expect((button(container, "修改用户名") as HTMLButtonElement).disabled).toBe(true);
    expect(button(container.querySelector(".profile-edit-dialog") as HTMLElement, "关闭").classList).toContain("profile-action-button");
  });

  it("enables code block wrapping by default and saves explicit changes", async () => {
    const onPreferences = vi.fn();
    const container = await renderSettings(admin, vi.fn(), onPreferences);
    const toggle = container.querySelector("[role='switch'][aria-label='代码块自动换行']") as HTMLInputElement;
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    await act(async () => toggle.click());

    expect(onPreferences).toHaveBeenCalledWith(expect.objectContaining({ wrapCodeBlocks: false }));
  });

  it("offers font size stepper controls within the supported range", async () => {
    const onPreferences = vi.fn();
    const container = await renderSettings(admin, vi.fn(), onPreferences);
    const control = container.querySelector<HTMLElement>(".font-size-control")!;
    expect(control.querySelector(".font-size-value")?.textContent).toBe("14px");
    expect((control.querySelector<HTMLButtonElement>(".font-size-reset"))?.disabled).toBe(true);
    await act(async () => control.querySelector<HTMLButtonElement>("button[aria-label='减小字号']")!.click());
    expect(onPreferences).toHaveBeenLastCalledWith(expect.objectContaining({ fontSize: 13 }));
    await act(async () => control.querySelector<HTMLButtonElement>("button[aria-label='增大字号']")!.click());
    expect(onPreferences).toHaveBeenLastCalledWith(expect.objectContaining({ fontSize: 15 }));
  });

  it("keeps explicit avatar actions inside the profile editor", async () => {
    const container = await renderSettings(admin, vi.fn(), vi.fn(), vi.fn(), vi.fn(), null, vi.fn(), "blob:avatar");
    await act(async () => button(container, "账户与安全").click());
    expect(container.textContent).not.toContain("更换头像");
    expect(container.textContent).not.toContain("移除头像");
    await act(async () => button(container, "编辑资料").click());
    expect(button(container, "更换头像").classList).toContain("profile-action-button");
    expect(button(container, "移除头像").classList).toContain("profile-action-button");
  });

  it("saves an explicit language and updates the interface immediately", async () => {
    const onPreferences = vi.fn();
    const container = await renderSettings(admin, vi.fn(), onPreferences);
    const language = container.querySelector<HTMLElement>("[role=combobox][aria-label='界面语言']")!;
    await chooseSelect(language, "繁體中文");
    expect(onPreferences).toHaveBeenCalledWith(expect.objectContaining({ language: "zh-TW" }));
    expect(container.textContent).toContain("應用連線");
    expect(localStorage.getItem("webmd-notes-language")).toBe("zh-TW");
  });

  it("edits the display name only after opening the profile dialog", async () => {
    const onDisplayName = vi.fn();
    const onNotify = vi.fn();
    const container = await renderSettings(admin, onNotify, vi.fn(), vi.fn(), vi.fn(), null, onDisplayName);
    await act(async () => button(container, "账户与安全").click());
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === "/api/account/profile") return { user: { ...admin, displayName: JSON.parse(String(init?.body)).displayName } } as never;
      return {} as never;
    });
    await act(async () => button(container, "编辑资料").click());
    const form = container.querySelector(".profile-edit-dialog form")!;
    const input = form.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "New name");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(api).toHaveBeenCalledWith("/api/account/profile", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ displayName: "New name" }) }));
    expect(onDisplayName).toHaveBeenCalledWith("New name");
    expect(onNotify).toHaveBeenCalledWith("显示名称已更新", "info");
  });

  it("changes the username via unified reauth without requiring a recovery key", async () => {
    const onUsername = vi.fn();
    const onNotify = vi.fn();
    const container = await renderSettings(admin, onNotify, vi.fn(), vi.fn(), onUsername);
    await act(async () => button(container, "账户与安全").click());
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === "/api/account/totp") return { available: true, enabled: false, remainingCodes: 0, canRebind: false } as never;
      if (path === "/api/account/passkeys") return { rpId: "localhost", passkeys: [] } as never;
      if (path === "/api/account/recovery-key" && !init?.method) return { enabled: false, createdAt: null } as never;
      if (String(path).startsWith("/api/auth/parameters/")) return {
        kdfSalt: "salt",
        kdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 64, version: 1 },
        envelopeBinding: { version: 1, context: "admin" }
      } as never;
      if (path === "/api/account/reauth/password") return {
        ticket: "u".repeat(43),
        method: "password",
        envelopeBinding: { version: 1, context: "admin" }
      } as never;
      if (path === "/api/account/username") return { user: { ...admin, username: "renamed-admin" } } as never;
      return {} as never;
    });
    vi.mocked(cryptoClient.prepareLogin).mockResolvedValue({ authSecret: "auth-secret" });
    vi.mocked(cryptoClient.discardPendingLogin).mockResolvedValue({ discarded: true });
    vi.mocked(cryptoClient.rewrapPasswordEnvelope).mockResolvedValue({
      wrappedVaultKey: "wrapped",
      wrappedVaultNonce: "wrapped-nonce"
    });
    const setValue = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    expect(container.querySelector(".username-change-dialog")).toBeNull();
    await act(async () => button(container, "编辑资料").click());
    const profileForm = container.querySelectorAll(".profile-edit-dialog form")[1]!;
    const profileInput = profileForm.querySelector("input")!;
    await act(async () => setValue(profileInput, "renamed-admin"));
    await act(async () => profileForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    const dialog = container.querySelector(".username-change-dialog")!;
    const dialogInputs = [...dialog.querySelectorAll("input")] as HTMLInputElement[];
    expect(dialogInputs).toHaveLength(1);
    await act(async () => setValue(dialogInputs[0]!, "current-password"));
    await act(async () => dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(cryptoClient.rewrapPasswordEnvelope).toHaveBeenCalledWith({ version: 2, context: "abcdefghijklmnopqrstuv" });
    expect(api).toHaveBeenCalledWith("/api/account/username", expect.objectContaining({ method: "PATCH" }));
    expect(onUsername).toHaveBeenCalledWith("renamed-admin");
    expect(onNotify).toHaveBeenCalledWith("用户名已更新。其他设备需使用新用户名重新登录。", "info");
  });

  it("keeps deleted folders collapsed, reveals matching paths, and auto-saves retention", async () => {
    const container = await renderSettings();
    await act(async () => button(container, "历史与回收站").click());
    expect(container.textContent).toContain("回收站内容将在保留期满后永久删除。");
    expect(container.querySelector(".trash-list")).toBeNull();
    const select = container.querySelector<HTMLElement>(".settings-group:last-child .settings-item [role=combobox]")!;
    await chooseSelect(select, "90 天");
    expect(vi.mocked(api)).toHaveBeenCalledWith("/api/account/trash-retention", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ days: 90 }) }));
    await act(async () => button(container, "打开回收站").click());
    expect(container.querySelector(".trash-manager-modal")?.textContent).toContain("顶层 1 项，共 2 项");
    expect(container.textContent).toContain("包含 1 项");
    expect(container.querySelector(".trash-children")).toBeNull();
    await act(async () => (container.querySelector("button[aria-label='展开 Deleted folder']") as HTMLButtonElement).click());
    expect(container.querySelector(".trash-children")?.textContent).toContain("Nested note");
    expect(button(container, "全部收起")).toBeTruthy();
    await act(async () => button(container, "全部收起").click());
    expect(container.querySelector(".trash-children")).toBeNull();

    const search = container.querySelector("input[aria-label='搜索回收站']") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Nested");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector(".trash-children")?.textContent).toContain("Nested note");
    expect(container.textContent).toContain("1 个匹配项");
    expect(container.querySelector("[role=combobox][aria-label='回收站排序']")?.textContent).toBe("最近删除优先");
    expect(container.querySelectorAll("button[aria-label^='恢复']")).toHaveLength(1);
    expect(container.querySelector('button[aria-label="永久删除 Deleted folder"]')?.textContent).toBe("永久删除");
  });

  it("keeps About last and hides administration for ordinary users", async () => {
    const container = await renderSettings({ ...admin, role: "user" });
    expect([...container.querySelectorAll(".settings-tabs button")].map(entry => entry.textContent?.trim()))
      .toEqual(["通用", "账户与安全", "应用连接", "同步与存储", "历史与回收站", "导入与导出", "诊断日志", "关于"]);
    expect(container.querySelector(".admin-tab")).toBeNull();
  });

  it("organizes sign-in security with peer credentials, nested TOTP, and unified local lock controls", async () => {
    const onNotify = vi.fn();
    const container = await renderSettings(admin, onNotify);
    const tabs = [...container.querySelectorAll(".settings-tabs button")];
    expect(tabs.map((entry) => entry.textContent?.trim())).toEqual(["通用", "账户与安全", "应用连接", "同步与存储", "历史与回收站", "导入与导出", "管理员设置", "诊断日志", "关于"]);
    expect(tabs.every((entry) => Boolean(entry.querySelector("svg")))).toBe(true);
    await act(async () => button(container, "账户与安全").click());
    expect(container.textContent).toContain("当前设备登录满 24 小时后，可让其他设备退出登录。");
    expect(container.textContent).toContain("已退出登录或已过期的设备记录将在 30 天后自动移除");
    const headings = [...container.querySelectorAll(".settings-group .settings-group-title")].map((entry) => entry.textContent?.trim());
    expect(headings).toEqual(["登录与安全", "本机锁定", "登录设备"]);
    const securityCard = container.querySelectorAll(".settings-group")[0]!;
    expect(securityCard.querySelector(".settings-subitem .settings-item-title")?.textContent).toBe("两步验证");
    const localLockSection = [...container.querySelectorAll(".settings-group")].find(section => section.querySelector("h3")?.textContent === "本机锁定")!;
    expect([...localLockSection.querySelectorAll(".settings-item-title")].map(item => item.textContent)).toEqual(["启动时锁定", "闲置锁定", "PIN 解锁"]);
    const lockSwitch = localLockSection.querySelector<HTMLElement>("[role='switch'][aria-label='启动时锁定']")!;
    expect(lockSwitch.getAttribute("aria-checked")).toBe("false");
    expect(lockSwitch.hasAttribute("data-disabled") || (lockSwitch as HTMLButtonElement).disabled).toBe(true);
    const idleSelect = localLockSection.querySelector<HTMLElement>("[role='combobox']")!;
    expect(idleSelect.textContent?.trim()).toBe("关闭");
    expect(localLockSection.textContent).not.toContain("关闭（默认）");
    expect(button(localLockSection as HTMLElement, "设置")).toBeTruthy();
    expect(container.querySelector("input[placeholder='至少 4 个字符']")).toBeNull();
    await act(async () => button(localLockSection as HTMLElement, "设置").click());
    const dialog = container.querySelector(".pin-change-dialog")!;
    const pinInput = dialog.querySelector("input[placeholder='至少 4 个字符']") as HTMLInputElement;
    expect(pinInput.minLength).toBe(4);
    await act(async () => (dialog.querySelector("button[aria-label='关闭']") as HTMLButtonElement).click());
    expect(container.querySelector(".pin-change-dialog")).toBeNull();
  });

  it("opens application connections on their own tab", async () => {
    const container = await renderSettings();
    await act(async () => button(container, "账户与安全").click());
    expect(container.querySelector(".application-connections")).toBeNull();
    await act(async () => button(container, "应用连接").click());
    const sections = container.querySelectorAll(".application-connections .settings-group-title");
    expect([...sections].map((title) => title.textContent)).toEqual(["应用授权", "已授权应用"]);
    expect(container.querySelector(".profile-summary")).toBeNull();
  });

  it("opens action-specific dialogs to set, manage, and remove the device PIN", async () => {
    const setValue = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const mockPinApi = () => vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === "/api/account/totp") return { available: true, enabled: false, remainingCodes: 0, canRebind: false } as never;
      if (path === "/api/account/passkeys") return { rpId: "localhost", passkeys: [] } as never;
      if (path === "/api/account/recovery-key" && !init?.method) return { enabled: false, createdAt: null } as never;
      if (String(path).startsWith("/api/auth/parameters/")) return {
        kdfSalt: "salt",
        kdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 64, version: 1 },
        envelopeBinding: { version: 2, context: "abcdefghijklmnopqrstuv" }
      } as never;
      if (path === "/api/account/reauth/password") return {
        ticket: "p".repeat(43),
        method: "password",
        envelopeBinding: { version: 2, context: "abcdefghijklmnopqrstuv" }
      } as never;
      if (path === "/api/account/reauth/consume") return { ok: true } as never;
      if (path === "/api/account/endpoints") return { canRevokeOthers: true, revokeEligibleAt: deletedAt, inactiveRetentionDays: 30, endpoints: [] } as never;
      return {} as never;
    });
    vi.mocked(cryptoClient.prepareLogin).mockResolvedValue({ authSecret: "auth-secret" });
    vi.mocked(cryptoClient.discardPendingLogin).mockResolvedValue({ discarded: true });
    vi.mocked(getDeviceUnlock).mockResolvedValue(undefined);

    const unconfigured = await renderSettings();
    mockPinApi();
    await act(async () => button(unconfigured, "账户与安全").click());
    const unconfiguredLock = [...unconfigured.querySelectorAll(".settings-group")].find(section => section.querySelector("h3")?.textContent === "本机锁定") as HTMLElement;
    await act(async () => button(unconfiguredLock, "设置").click());
    let dialog = unconfigured.querySelector(".pin-change-dialog")!;
    let inputs = [...dialog.querySelectorAll("input")] as HTMLInputElement[];
    expect(inputs).toHaveLength(2);
    await act(async () => { setValue(inputs[0]!, "new-pin"); setValue(inputs[1]!, "master-password"); });
    await act(async () => dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(setDevicePin).toHaveBeenCalledWith("admin-id", "endpoint", "new-pin", cryptoClient, undefined);
    expect(unconfigured.querySelector(".pin-change-dialog")).toBeNull();

    const configured = await renderSettings(admin, vi.fn(), vi.fn(), vi.fn(), vi.fn(), { version: 3, protection: "pin", autoLockMinutes: 5 } as never);
    mockPinApi();
    await act(async () => button(configured, "账户与安全").click());
    expect(configured.querySelector("input[placeholder='至少 4 个字符']")).toBeNull();
    const configuredLock = [...configured.querySelectorAll(".settings-group")].find(section => section.querySelector("h3")?.textContent === "本机锁定") as HTMLElement;
    await act(async () => button(configuredLock, "管理").click());
    dialog = configured.querySelector(".pin-change-dialog")!;
    await act(async () => button(dialog as HTMLElement, "移除 PIN").click());
    dialog = configured.querySelector(".pin-change-dialog")!;
    inputs = [...dialog.querySelectorAll("input")] as HTMLInputElement[];
    expect(inputs).toHaveLength(1);
    await act(async () => setValue(inputs[0]!, "master-password"));
    await act(async () => dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(removeDevicePin).toHaveBeenCalledWith("admin-id", "endpoint", cryptoClient, undefined);
  });

  it("opens separate dialogs for master-password changes and opt-in recovery-key creation", async () => {
    const setValue = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const onClose = vi.fn();
    const container = await renderSettings(admin, vi.fn(), vi.fn(), vi.fn(), vi.fn(), null, vi.fn(), null, onClose);
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === "/api/account/totp") return { available: true, enabled: false, remainingCodes: 0, canRebind: false } as never;
      if (path === "/api/account/passkeys") return { rpId: "localhost", passkeys: [] } as never;
      if (path === "/api/account/recovery-key" && !init?.method) return { enabled: false, createdAt: null } as never;
      if (path === "/api/account/recovery-key" && init?.method === "POST") return { enabled: true, createdAt: deletedAt } as never;
      if (String(path).startsWith("/api/auth/parameters/")) return {
        kdfSalt: "salt",
        kdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 64, version: 1 },
        envelopeBinding: { version: 2, context: "abcdefghijklmnopqrstuv" }
      } as never;
      if (path === "/api/account/reauth/password") return {
        ticket: "r".repeat(43),
        method: "password",
        envelopeBinding: { version: 2, context: "abcdefghijklmnopqrstuv" }
      } as never;
      if (path === "/api/account/endpoints") return { canRevokeOthers: true, revokeEligibleAt: deletedAt, inactiveRetentionDays: 30, endpoints: [] } as never;
      return {} as never;
    });
    vi.mocked(cryptoClient.prepareLogin).mockResolvedValue({ authSecret: "current-auth" });
    vi.mocked(cryptoClient.discardPendingLogin).mockResolvedValue({ discarded: true });
    vi.mocked(cryptoClient.rewrapPassword).mockResolvedValue({
      authSecret: "new-auth",
      kdfSalt: "new-salt",
      kdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 64, version: 1 },
      wrappedVaultKey: "new-wrapped",
      wrappedVaultNonce: "new-nonce"
    });
    vi.mocked(cryptoClient.createRecoveryKey).mockResolvedValue({
      recoveryAuthSecret: "new-recovery-auth",
      wrappedVaultKey: "new-recovery-wrapped",
      wrappedVaultNonce: "new-recovery-nonce",
      recoveryCode: "new-recovery-code"
    });

    await act(async () => button(container, "账户与安全").click());
    expect(container.querySelector(".account-credential-dialog")).toBeNull();
    expect(container.querySelector("input[type='password']")).toBeNull();

    const peerGroups = [...container.querySelectorAll(".security-peer-group")] as HTMLElement[];
    expect(peerGroups).toHaveLength(3);
    await act(async () => button(peerGroups[0]!, "修改").click());
    let dialog = container.querySelector(".account-credential-dialog")!;
    let inputs = [...dialog.querySelectorAll("input")] as HTMLInputElement[];
    expect(inputs).toHaveLength(3);
    await act(async () => {
      setValue(inputs[0]!, "current-password");
      setValue(inputs[1]!, "replacement-password");
      setValue(inputs[2]!, "replacement-password");
    });
    await act(async () => { dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(api).toHaveBeenCalledWith("/api/auth/password", expect.objectContaining({ method: "POST" }));
    expect(container.querySelector(".account-credential-dialog")).toBeNull();

    await act(async () => button(peerGroups[2]!, "添加").click());
    dialog = container.querySelector(".account-credential-dialog")!;
    inputs = [...dialog.querySelectorAll("input")] as HTMLInputElement[];
    expect(inputs).toHaveLength(1);
    await act(async () => setValue(inputs[0]!, "current-password"));
    await act(async () => { dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    // Recovery key must NOT be committed to the server until user confirms saving it!
    expect(vi.mocked(api).mock.calls.some(([path, init]) => path === "/api/account/recovery-key" && init?.method === "POST")).toBe(false);
    expect(dialog.querySelector("textarea")?.textContent).toBe("new-recovery-code");
    expect((button(container, "确认保存并启用") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => (dialog.querySelector(".recovery-confirm input") as HTMLInputElement).click());
    await act(async () => button(container, "确认保存并启用").click());
    expect(api).toHaveBeenCalledWith("/api/account/recovery-key", expect.objectContaining({ method: "POST" }));
    expect(container.querySelector(".account-credential-dialog")).toBeNull();
  });

  it("renames an existing passkey from the sign-in security card", async () => {
    const onNotify = vi.fn();
    let passkeyName = "Apple";
    const container = await renderSettings(admin, onNotify);
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === "/api/account/totp") return { available: true, enabled: false, remainingCodes: 0, canRebind: false } as never;
      if (path === "/api/account/passkeys") return {
        rpId: "localhost",
        passkeys: [{ id: "pk-1", rpId: "localhost", name: passkeyName, createdAt: deletedAt, lastUsedAt: null }]
      } as never;
      if (path === "/api/account/passkeys/pk-1" && init?.method === "PATCH") {
        passkeyName = JSON.parse(String(init.body)).name;
        return { id: "pk-1", name: passkeyName } as never;
      }
      if (path === "/api/account/recovery-key") return { enabled: false, createdAt: null } as never;
      if (path === "/api/account/endpoints") return { canRevokeOthers: true, revokeEligibleAt: deletedAt, inactiveRetentionDays: 30, endpoints: [] } as never;
      return {} as never;
    });
    await act(async () => button(container, "账户与安全").click());
    await act(async () => { await Promise.resolve(); });

    const passkeyRow = container.querySelector(".security-peer-group .settings-list-row") as HTMLElement;
    expect(passkeyRow.textContent).toContain("Apple");
    await act(async () => button(passkeyRow, "重命名").click());
    const dialog = container.querySelector(".account-credential-dialog")!;
    const input = dialog.querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("Apple");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "MacBook Touch ID");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(api).toHaveBeenCalledWith("/api/account/passkeys/pk-1", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ name: "MacBook Touch ID" })
    }));
    expect(container.querySelector(".account-credential-dialog")).toBeNull();
    expect(container.querySelector(".security-peer-group .settings-list-row")?.textContent).toContain("MacBook Touch ID");
    expect(onNotify).toHaveBeenCalledWith("通行密钥已重命名。", "info");
  });

  it("uses an accessible sliding switch for automatic note history", async () => {
    const container = await renderSettings();
    await act(async () => button(container, "历史与回收站").click());
    const toggle = container.querySelector("[role='switch'][aria-label='自动保存历史']") as HTMLInputElement;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.querySelector("[data-slot=switch-thumb]")).not.toBeNull();
  });

  it("lets the user remove only the separate history budget", async () => {
    const container = await renderSettings();
    await act(async () => button(container, "历史与回收站").click());
    const mode = container.querySelector<HTMLElement>(".history-budget [role=combobox]")!;
    await chooseSelect(mode, "不限");
    expect(container.querySelector(".history-budget button:not([role=combobox])")).toBeNull();
    expect(api).toHaveBeenCalledWith("/api/account/note-history-settings", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ quotaBytes: null }) }));
    expect(container.textContent).toContain("历史仍计入总配额");
  });

  it("separates administrator settings and removes the encrypted snapshot", async () => {
    const container = await renderSettings();
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === "/api/admin/users") return {
        users: [
          { id: "admin-id", username: "admin", displayName: "Administrator", role: "admin", disabled: false, objectCount: 58, encryptedBytes: 2.7 * 1024 * 1024 },
          { id: "user-id", username: "eros", displayName: "Eros", role: "user", disabled: false, objectCount: 79, encryptedBytes: 1.4 * 1024 * 1024 }
        ],
        setups: []
      } as never;
      return {} as never;
    });
    expect(container.querySelector(".admin-tab")?.textContent).toContain("管理员设置");
    await act(async () => button(container, "管理员设置").click());
    await act(async () => { await Promise.resolve(); });
    const management = container.querySelector(".admin-user-management");
    expect(management?.querySelector(".settings-group-title")?.textContent).toBe("用户管理");
    expect(button(management as HTMLElement, "新增用户")).toBeTruthy();
    expect([...management!.querySelectorAll(".admin-subsection h4")].map((heading) => heading.textContent)).toEqual(["现有用户"]);
    expect(container.textContent).not.toContain("创建待激活用户");
    expect(button(container, "禁用").querySelector(".lucide-user-round-x")).toBeTruthy();
    expect(button(container, "删除").querySelector(".lucide-trash-2")).toBeTruthy();
    await act(async () => button(container, "导入与导出").click());
    expect(container.querySelector(".storage-migration .settings-group-title")?.textContent).toBe("导入");
    await act(async () => button(container, "同步与存储").click());
    const headings = [...container.querySelectorAll(".note-storage-settings h3")].map((node) => node.textContent);
    expect(headings).toEqual(["同步状态", "离线可用性", "账户存储空间", "本机存储"]);
    expect(container.textContent).not.toContain("可移植数据");
    expect(container.textContent).not.toContain("密文快照");
    const userContainer = await renderSettings({ ...admin, role: "user" });
    expect(userContainer.textContent).not.toContain("管理员设置");
  });

  it("defaults to on-demand note sync when no mode has been saved", async () => {
    const onPreferences = vi.fn();
    const container = await renderSettings(admin, vi.fn(), onPreferences);
    await act(async () => button(container, "同步与存储").click());
    expect([...container.querySelectorAll(".note-storage-settings h3")].map((heading) => heading.textContent)).toContain("离线可用性");
    const mode = [...container.querySelectorAll<HTMLElement>('[role="combobox"]')].find((control) => control.textContent === "按需下载");
    expect(mode).toBeDefined();
    await chooseSelect(mode!, "下载全部笔记");
    expect(onPreferences).toHaveBeenCalledWith({ ...preferences, noteDownloadMode: "all" });
  });

  it("shows project attribution and the build version in About", async () => {
    const container = await renderSettings();
    await act(async () => button(container, "关于").click());
    expect(container.querySelector(".about-overview [aria-label=版本]")?.textContent).toBe(APP_VERSION);
    expect(container.querySelector(".settings-brand-icon")?.getAttribute("src")).toBe("/icon.svg");
    expect(container.querySelector(".about-feedback")).toBeNull();
    expect(container.textContent).not.toContain("如果你发现 Bug 或者有功能建议");
    expect(container.textContent).toContain("致谢");
    expect([...container.querySelectorAll(".about-credits li")].map((item) => item.textContent)).toEqual([
      "typora-web编辑器上游项目",
      "KaTeX数学公式渲染",
      "Mermaid图表渲染",
      "shadcn/ui界面组件库",
      "Lucide React界面图标",
      "项目主页",
      "第三方许可声明"
    ]);
    expect(container.querySelector(".about-credits")?.textContent).not.toContain("许可证");
    expect(container.querySelector(".about-list")).toBeNull();
    expect(container.querySelector("a[href='https://github.com/Yuyz0112/typora-web']")).toBeTruthy();
    expect(container.querySelector(".about-credits a[href='https://ui.shadcn.com/']")?.getAttribute("aria-label")).toBe("shadcn/ui");
    expect(container.querySelector("a[href='https://katex.org/']")).toBeTruthy();
    expect(container.querySelector("a[href='https://mermaid.js.org/']")).toBeTruthy();
    expect(container.querySelector("a[href='https://lucide.dev']")).toBeTruthy();
  });

  it("places narrow-screen logout in the settings header and opens confirmation", async () => {
    const matchMedia = window.matchMedia.bind(window);
    const viewport = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const result = matchMedia(query);
      if (query === "(max-width: 720px)") Object.defineProperty(result, "matches", { value: true });
      return result;
    });
    try {
      const onLogout = vi.fn();
      const container = await renderSettings(admin, vi.fn(), vi.fn(), onLogout);
      const logout = button(container, "退出此设备");
      expect(logout.parentElement).toBe(container.querySelector(".settings-sidebar > header"));
      expect(logout.parentElement?.querySelector('button[aria-label="关闭设置"]')).toBeTruthy();
      expect(logout.getAttribute("data-settings-variant")).toBe("destructive");
      expect(container.querySelector(".settings-navigation .settings-sign-out")).toBeNull();
      expect(container.querySelector(".settings-logout-section")).toBeNull();
      await act(async () => logout.click());
      expect(onLogout).not.toHaveBeenCalled();
      expect(container.querySelector(".logout-confirm")).toBeTruthy();
    } finally {
      viewport.mockRestore();
    }
  });

  it("keeps logout in the settings footer across tabs and requires confirmation", async () => {
    const onLogout = vi.fn();
    const container = await renderSettings(admin, vi.fn(), vi.fn(), onLogout);
    const logoutSection = container.querySelector(".settings-logout-section");
    expect(logoutSection?.parentElement).toBe(container.querySelector(".settings-layout"));
    expect(container.querySelector(".settings-content .settings-logout-section")).toBeNull();
    for (const label of ["账户与安全", "应用连接", "同步与存储", "历史与回收站", "导入与导出", "关于", "通用"]) {
      await act(async () => button(container, label).click());
      expect(container.querySelector(".settings-logout-section")).toBe(logoutSection);
    }
    await act(async () => (logoutSection!.querySelector("button") as HTMLButtonElement).click());
    expect(onLogout).not.toHaveBeenCalled();
    expect(container.querySelector(".logout-confirm")?.textContent).toContain("要退出此设备的登录吗？");
    expect(container.querySelector(".logout-confirm")?.textContent).toContain("未同步的数据将无法恢复");
    expect([...container.querySelectorAll(".logout-confirm .storage-pending-item")].map((item) => item.textContent)).toEqual(["对象 2", "附件 1", "笔记历史 3"]);
    expect(container.querySelector(".logout-confirm")?.textContent).toContain("尚未保存到本地1 篇");
    expect(container.querySelector(".logout-confirm")?.textContent).toContain("已同步的数据保留在服务器上");
    await act(async () => button(container.querySelector<HTMLElement>(".logout-confirm")!, "退出登录").click());
    expect(onLogout).toHaveBeenCalledOnce();
  });

  it("closes settings only when the backdrop itself is clicked", async () => {
    const onClose = vi.fn();
    const container = await renderSettings(admin, vi.fn(), vi.fn(), vi.fn(), vi.fn(), null, vi.fn(), null, onClose);
    const backdrop = container.querySelector(".settings-backdrop") as HTMLDivElement;
    const modal = container.querySelector(".settings-modal") as HTMLElement;
    await act(async () => modal.click());
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
      backdrop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
      backdrop.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerType: "mouse" }));
      backdrop.click();
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("routes device sign-out feedback through the shared toast callback", async () => {
    const onNotify = vi.fn();
    const container = await renderSettings(admin, onNotify);
    await act(async () => button(container, "账户与安全").click());
    await act(async () => { await Promise.resolve(); });
    const signOutButton = button(container.querySelector<HTMLElement>(".session-list")!, "退出登录");
    expect(signOutButton.classList).toContain("session-revoke");
    await act(async () => signOutButton.click());
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await act(async () => button(dialog, "退出登录").click());
    await act(async () => { await Promise.resolve(); });
    expect(onNotify).toHaveBeenCalledWith("“Firefox · macOS”已退出登录", "info");
    expect(container.querySelector(".notice")).toBeNull();
  });

  it("offers immediate removal for signed-out and expired device records", async () => {
    const onNotify = vi.fn();
    const container = await renderSettings(admin, onNotify);
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === "/api/account/endpoints") return {
        canRevokeOthers: false,
        revokeEligibleAt: "2026-08-10T12:00:00.000Z",
        inactiveRetentionDays: 30,
        endpoints: [{
          id: "inactive-endpoint",
          deviceName: "Firefox · Windows",
          ipAddress: "127.0.0.1",
          firstSeenAt: deletedAt,
          lastLoginAt: deletedAt,
          lastSeenAt: deletedAt,
          loginCount: 1,
          remembered: false,
          revokedAt: deletedAt,
          current: false,
          active: false
        }]
      } as never;
      return {} as never;
    });
    await act(async () => button(container, "账户与安全").click());
    await act(async () => { await Promise.resolve(); });
    expect(container.textContent).not.toContain("可在 2026");
    const removeButton = button(container, "移除");
    expect(removeButton.classList).toContain("session-remove");
    expect(removeButton.classList).not.toContain("session-revoke");
    await act(async () => removeButton.click());
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await act(async () => button(dialog, "移除").click());
    await act(async () => { await Promise.resolve(); });
    expect(api).toHaveBeenCalledWith("/api/account/endpoints/inactive-endpoint", { method: "DELETE" });
    expect(onNotify).toHaveBeenCalledWith("“Firefox · Windows”的登录记录已移除", "info");
  });
});

vi.mock("./session/workspaceServices", async () => {
  const { testWorkspaceServices } = await import("./session/workspaceServices.testSupport");
  return { useWorkspaceServices: testWorkspaceServices };
});
