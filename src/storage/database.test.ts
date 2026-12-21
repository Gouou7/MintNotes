import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cursorKey,
  deleteLocalUserData,
  diagnosticRecordPrefix,
  diagnosticGenerationKey,
  ignoredDecryptFailuresKey,
  historySettingsKey,
  localDb,
  preferencesKey
} from "./database";

afterEach(() => vi.restoreAllMocks());

describe("deleteLocalUserData", () => {
  it("scopes every deletion to the selected account", async () => {
    const userId = "user-a";
    const deleteObjects = vi.fn().mockResolvedValue(undefined);
    const deleteOutbox = vi.fn().mockResolvedValue(undefined);
    const deleteChunks = vi.fn().mockResolvedValue(undefined);
    const deleteChunkOutbox = vi.fn().mockResolvedValue(undefined);
    const deleteRevocations = vi.fn().mockResolvedValue(undefined);
    const deleteHistory = vi.fn().mockResolvedValue(undefined);
    const deleteHistoryIndex = vi.fn().mockResolvedValue(undefined);
    const deleteHistoryOutbox = vi.fn().mockResolvedValue(undefined);
    const deleteHistoryMetadataOutbox = vi.fn().mockResolvedValue(undefined);
    const tableScenarios = [
      [localDb.objects, deleteObjects],
      [localDb.outbox, deleteOutbox],
      [localDb.attachmentChunks, deleteChunks],
      [localDb.attachmentOutbox, deleteChunkOutbox],
      [localDb.historySnapshots, deleteHistory],
      [localDb.historyIndex, deleteHistoryIndex],
      [localDb.historyOutbox, deleteHistoryOutbox],
      [localDb.historyMetadataOutbox, deleteHistoryMetadataOutbox],
      [localDb.bodyBlocks, vi.fn().mockResolvedValue(undefined)],
      [localDb.noteCatalog, vi.fn().mockResolvedValue(undefined)],
      [localDb.syncStaging, vi.fn().mockResolvedValue(undefined)],
      [localDb.recoveries, vi.fn().mockResolvedValue(undefined)]
    ] as const;
    const equalsSpies: ReturnType<typeof vi.fn>[] = [];

    for (const [table, deletion] of tableScenarios) {
      const equals = vi.fn().mockReturnValue({ delete: deletion });
      equalsSpies.push(equals);
      vi.spyOn(table, "where").mockReturnValue({ equals } as never);
    }
    const startsWith = vi.fn().mockReturnValue({ delete: vi.fn().mockResolvedValue(undefined) });
    vi.spyOn(localDb.meta, "where").mockReturnValue({ startsWith } as never);
    const deleteMetaKey = vi.spyOn(localDb.meta, "delete").mockResolvedValue(undefined);
    const deleteMeta = vi.spyOn(localDb.meta, "bulkDelete").mockResolvedValue(undefined);
    const deleteGrant = vi.spyOn(localDb.deviceGrants, "delete").mockResolvedValue(undefined);
    const deletePendingGrant = vi.spyOn(localDb.pendingDeviceGrants, "delete").mockResolvedValue(undefined);
    const deleteCredential = vi.spyOn(localDb.deviceCredentials, "delete").mockResolvedValue(undefined);
    vi.spyOn(localDb, "transaction").mockImplementation((...arguments_: unknown[]) => {
      const scope = arguments_.at(-1) as () => Promise<void>;
      return scope() as never;
    });

    await deleteLocalUserData(userId);

    for (const [table, deletion] of tableScenarios) {
      const index = tableScenarios.findIndex(([candidate]) => candidate === table);
      expect(table.where).toHaveBeenCalledWith("userId");
      expect(equalsSpies[index]).toHaveBeenCalledWith(userId);
      expect(deletion).toHaveBeenCalledOnce();
    }
    expect(deleteMeta).toHaveBeenCalledWith([
      cursorKey(userId),
      preferencesKey(userId),
      ignoredDecryptFailuresKey(userId),
      historySettingsKey(userId), `sync-state:${userId}`, `sync-lease:${userId}`, `attachment-gc:${userId}`, `note-catalog:${userId}`
    ]);
    expect(startsWith).toHaveBeenCalledWith(diagnosticRecordPrefix(userId));
    expect(deleteMetaKey).toHaveBeenCalledWith(diagnosticGenerationKey(userId));
    expect(deleteCredential).toHaveBeenCalledWith(userId);
    expect(deleteGrant).toHaveBeenCalledWith(userId);
    expect(deletePendingGrant).toHaveBeenCalledWith(userId);
  });
});
