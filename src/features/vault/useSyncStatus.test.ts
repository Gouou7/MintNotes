import { describe, expect, it } from "vitest";
import { ApiError } from "../../api";
import { translateMessage, type Translate } from "../../i18n";
import {
  createSyncStatus,
  reduceSyncStatus,
  settledSyncPhase,
  syncStatusDetailText,
  synchronizationFailure,
  visibleSyncStatusText,
  type SaveState,
  type VisibleSyncStatus
} from "./useSyncStatus";

const zh: Translate = (key, values) => translateMessage("zh-CN", key, values);

function phase(current: ReturnType<typeof createSyncStatus>, next: Exclude<SaveState, "error">) {
  return reduceSyncStatus(current, { type: "phase", phase: next });
}

describe("sync status presentation", () => {
  it("maps the internal save phases to four visible states", () => {
    const expected: Record<Exclude<SaveState, "saving" | "error">, VisibleSyncStatus> = {
      ready: "synced",
      local: "syncing",
      syncing: "syncing",
      synced: "synced",
      offline: "offline"
    };
    for (const [next, visible] of Object.entries(expected)) {
      expect(phase(createSyncStatus(true), next as Exclude<SaveState, "saving" | "error">).visible).toBe(visible);
    }
    expect(reduceSyncStatus(createSyncStatus(true), {
      type: "sync-error",
      failure: { kind: "retrying" }
    }).visible).toBe("error");
  });

  it("keeps the previous visible state while the latest edit is saving locally", () => {
    for (const visible of ["synced", "syncing", "error", "offline"] as const) {
      const current = {
        ...createSyncStatus(true),
        phase: visible === "error" ? "error" as const : visible,
        visible
      };
      expect(phase(current, "saving").visible).toBe(visible);
    }
  });

  it("moves from durable local storage through synchronization to acknowledgement", () => {
    const saving = phase(createSyncStatus(true), "saving");
    const local = phase(saving, "local");
    const syncing = phase(local, "syncing");
    const synced = phase(syncing, "synced");
    expect([saving.visible, local.visible, syncing.visible, synced.visible]).toEqual([
      "synced",
      "syncing",
      "syncing",
      "synced"
    ]);
  });

  it("tracks local persistence failures separately from synchronization errors", () => {
    const failed = reduceSyncStatus(createSyncStatus(true), {
      type: "local-failure",
      objectId: "note-1"
    });
    expect(failed.failedLocalObjectIds.has("note-1")).toBe(true);
    expect(failed.visible).toBe("synced");

    const recovered = reduceSyncStatus(failed, {
      type: "local-success",
      objectId: "note-1"
    });
    expect(recovered.failedLocalObjectIds.size).toBe(0);
  });

  it("distinguishes offline status from a failed attempt awaiting retry", () => {
    const offline = phase(createSyncStatus(true), "offline");
    const retrying = reduceSyncStatus(createSyncStatus(true), {
      type: "sync-error",
      failure: synchronizationFailure(new TypeError("Fetch failed"), zh)
    });
    expect(offline.visible).toBe("offline");
    expect(retrying.visible).toBe("error");
  });

  it("does not call an unverified session offline when the browser reports a connection", () => {
    const unverified = createSyncStatus(false, true);
    expect(unverified.visible).toBe("error");
    expect(visibleSyncStatusText(unverified, zh)).toBe("登录状态尚未验证");
    expect(syncStatusDetailText(unverified, zh)).toContain("登录状态尚未验证");
    expect(createSyncStatus(false, true, true)).toMatchObject({ phase: "syncing", visible: "syncing", failure: null });
    expect(createSyncStatus(false, false).visible).toBe("offline");
    expect(createSyncStatus(true, false).visible).toBe("synced");
  });

  it("settles initial loading from connectivity and all-outbox pending count", () => {
    expect(settledSyncPhase(true, 0)).toBe("synced");
    expect(settledSyncPhase(true, 3)).toBe("local");
    expect(settledSyncPhase(false, 0)).toBe("offline");
    expect(settledSyncPhase(false, 3)).toBe("offline");
  });

  it("distinguishes saving, pending synchronization and synchronization results", () => {
    const online = createSyncStatus(true);
    expect(visibleSyncStatusText(phase(online, "saving"), zh)).toBe("正在保存到本地…");
    expect(visibleSyncStatusText(phase(online, "local"), zh)).toBe("等待同步");
    expect(visibleSyncStatusText(phase(online, "syncing"), zh)).toBe("正在同步…");
    expect(visibleSyncStatusText(phase(online, "synced"), zh)).toBe("已同步");
    const offline = phase(online, "offline");
    expect(visibleSyncStatusText(offline, zh)).toBe("离线");
    expect(syncStatusDetailText(offline, zh)).toBe("已保存的修改留在本机，联网后会自动重试同步");

    const retrying = reduceSyncStatus(online, {
      type: "sync-error",
      failure: synchronizationFailure(new ApiError("Service unavailable", 503), zh)
    });
    expect(visibleSyncStatusText(retrying, zh)).toBe("暂时无法同步");
    expect(syncStatusDetailText(retrying, zh)).toBe("已保存的修改留在本机，稍后会自动重试同步");

    const rejected = reduceSyncStatus(online, {
      type: "sync-error",
      failure: synchronizationFailure(new ApiError("Client upgrade required", 426, { code: "BROWSER_UPGRADE_REQUIRED" }), zh)
    });
    expect(syncStatusDetailText(rejected, zh)).toBe("请更新 Mint Notes 后继续同步。本地数据已保留。");
  });

  it("never describes a local persistence failure as saved locally", () => {
    const failed = reduceSyncStatus(createSyncStatus(true), {
      type: "local-failure",
      objectId: "note-1"
    });
    expect(visibleSyncStatusText(failed, zh)).toBe("本地保存失败");
    expect(syncStatusDetailText(failed, zh)).toBe("最新修改尚未保存到本地。请保留此页面，并复制修改内容作为备份。");
    expect(syncStatusDetailText(failed, zh)).not.toContain("已保存到本地");
  });
});
