import { useCallback, useState } from "react";
import { ApiError } from "../../api";
import { translateError, type Translate } from "../../i18n";
import { localDb } from "../../storage/database";

export type SaveState = "ready" | "saving" | "local" | "syncing" | "synced" | "offline" | "error";
export type VisibleSyncStatus = "synced" | "syncing" | "error" | "offline";
export type SyncFailure =
  | { kind: "unverified" }
  | { kind: "retrying" }
  | { kind: "server"; reason: string };

export function synchronizationFailure(error: unknown, t: Translate): SyncFailure {
  if (error instanceof ApiError) {
    const reason = translateError(error, t, "app.save.error");
    if (reason !== t("app.save.error")) return { kind: "server", reason };
  }
  return { kind: "retrying" };
}

export interface SyncStatusState {
  phase: SaveState;
  visible: VisibleSyncStatus;
  failure: SyncFailure | null;
  failedLocalObjectIds: ReadonlySet<string>;
}

export type SyncStatusAction =
  | { type: "phase"; phase: Exclude<SaveState, "error"> }
  | { type: "sync-error"; failure: SyncFailure }
  | { type: "local-failure"; objectId: string }
  | { type: "local-success"; objectId: string };

export function createSyncStatus(online: boolean, browserOnline = false, verifying = false): SyncStatusState {
  if (!online && verifying) {
    return {
      phase: "syncing",
      visible: "syncing",
      failure: null,
      failedLocalObjectIds: new Set()
    };
  }
  return {
    phase: online ? "ready" : browserOnline ? "error" : "offline",
    visible: online ? "synced" : browserOnline ? "error" : "offline",
    failure: !online && browserOnline ? { kind: "unverified" } : null,
    failedLocalObjectIds: new Set()
  };
}

export function reduceSyncStatus(current: SyncStatusState, action: SyncStatusAction): SyncStatusState {
  if (action.type === "local-failure") {
    const failedLocalObjectIds = new Set(current.failedLocalObjectIds);
    failedLocalObjectIds.add(action.objectId);
    return { ...current, failedLocalObjectIds };
  }
  if (action.type === "local-success") {
    if (!current.failedLocalObjectIds.has(action.objectId)) return current;
    const failedLocalObjectIds = new Set(current.failedLocalObjectIds);
    failedLocalObjectIds.delete(action.objectId);
    return { ...current, failedLocalObjectIds };
  }
  if (action.type === "sync-error") {
    return {
      ...current,
      phase: "error",
      visible: "error",
      failure: action.failure
    };
  }

  const visible = action.phase === "saving"
    ? current.visible
    : action.phase === "ready" || action.phase === "synced"
      ? "synced"
      : action.phase === "local" || action.phase === "syncing"
        ? "syncing"
        : "offline";
  return {
    ...current,
    phase: action.phase,
    visible,
    failure: action.phase === "saving" ? current.failure : null
  };
}

export function visibleSyncStatusText(status: SyncStatusState, t: Translate): string {
  if (status.failedLocalObjectIds.size) return t("app.save.localFailure");
  if (status.phase === "saving") return t("app.save.saving");
  if (status.phase === "local") return t("app.save.pending");
  if (status.failure?.kind === "unverified") return t("app.save.unverified");
  return ({
    synced: t("app.save.synced"),
    syncing: t("app.save.syncing"),
    error: t("app.save.error"),
    offline: t("app.save.offline")
  } satisfies Record<VisibleSyncStatus, string>)[status.visible];
}

export function syncStatusDetailText(status: SyncStatusState, t: Translate): string {
  if (status.failedLocalObjectIds.size) return t("app.save.localFailureDetail");
  if (status.phase === "saving") return t("app.save.saving");
  if (status.phase === "local") return t("app.save.local");
  if (status.phase === "syncing") return t("app.save.syncingDetail");
  if (status.phase === "error") {
    if (status.failure?.kind === "unverified") return t("app.save.unverifiedDetail");
    return status.failure?.kind === "server"
      ? status.failure.reason
      : t("app.save.retryingDetail");
  }
  if (status.phase === "offline") return t("app.save.offlineDetail");
  return t("app.save.synced");
}

export async function countPendingSyncEntries(userId: string): Promise<number> {
  const [objects, attachments, history, historyMetadata, recoveries] = await Promise.all([
    localDb.outbox.where("userId").equals(userId).count(),
    localDb.attachmentOutbox.where("userId").equals(userId).count(),
    localDb.historyOutbox.where("userId").equals(userId).count(),
    localDb.historyMetadataOutbox.where("userId").equals(userId).count(),
    localDb.recoveries.where("userId").equals(userId).filter((record) => !record.archived).count()
  ]);
  return objects + attachments + history + historyMetadata + recoveries;
}

export function settledSyncPhase(online: boolean, pendingCount: number): "offline" | "local" | "synced" {
  if (!online) return "offline";
  return pendingCount > 0 ? "local" : "synced";
}

export function useSyncStatus(initialServerSessionVerified: boolean, initialSessionVerifying = false) {
  const [status, setStatus] = useState<SyncStatusState>(() => createSyncStatus(initialServerSessionVerified, navigator.onLine, initialSessionVerifying));
  const setPhase = useCallback((phase: Exclude<SaveState, "error">) => {
    setStatus((current) => reduceSyncStatus(current, { type: "phase", phase }));
  }, []);
  const setSyncError = useCallback((failure: SyncFailure) => {
    setStatus((current) => reduceSyncStatus(current, { type: "sync-error", failure }));
  }, []);
  const setUnavailable = useCallback(() => {
    setStatus((current) => reduceSyncStatus(current, navigator.onLine
      ? { type: "sync-error", failure: { kind: "unverified" } }
      : { type: "phase", phase: "offline" }));
  }, []);
  const markLocalFailure = useCallback((objectId: string) => {
    setStatus((current) => reduceSyncStatus(current, { type: "local-failure", objectId }));
  }, []);
  const markLocalSuccess = useCallback((objectId: string) => {
    setStatus((current) => reduceSyncStatus(current, { type: "local-success", objectId }));
  }, []);

  return {
    status,
    setPhase,
    setSyncError,
    setUnavailable,
    markLocalFailure,
    markLocalSuccess
  };
}
