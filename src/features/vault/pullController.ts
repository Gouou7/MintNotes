import { apiFailureDiagnostic, apiResponseDiagnostic } from "../../api";
import { ensureBodyBlocks, persistBodyBlocks } from "../../storage/noteBodies";
import { diagnosticFailureThreshold, isDiagnosticCancellation } from "../diagnostics/events";
import type { EncryptedNoteBodyBlock, EncryptedObject, VaultDocument } from "@mint-notes/application-client";
import { catalogSourceDigest } from "@mint-notes/application-client/crypto";
import { operationExpired, operationId } from "@mint-notes/application-client";
import { cursorKey, localDb, localKey, type LocalEncryptedObject, type ObjectUploadAttempt, type OutboxEntry } from "../../storage/database";
import type { OpenAttachment, OpenDocument, SyncChange, VaultObject } from "../../types";
import { isAcknowledgedLocalEcho } from "../syncChanges";
import { normalizeVaultObject } from "../vaultLoad";
import { shouldSynchronizeWorkspaceObject } from "../workspace";
import { hasPendingLocalAuxiliaryData, hasPendingLocalObjectGraph } from "./localPurge";
import { acknowledgeOutboxEntry, sameOutboxEntry } from "./outboxAcknowledgement";

export class SyncCursorResetRequired extends Error {
  constructor() {
    super("SYNC_RECONCILE_REQUIRED");
  }
}

export interface PullControllerDependencies {
  services: import("../session/workspaceServices").WorkspaceServices;
  userId: string;
  isActive: () => boolean;
  activeObjectId: () => string | null;
  hasPendingSave: (objectId: string) => boolean;
  flushDocument: (objectId: string) => Promise<void>;
  preserveConflict: (entry: OutboxEntry) => Promise<OpenDocument | null>;
  discardConflict?: (document: OpenDocument) => Promise<void>;
  coordinate?: <T>(objectId: string, operation: () => Promise<T>) => Promise<T>;
  acknowledge?: (entry: ObjectUploadAttempt, revision: number) => Promise<void>;
  onPage?: (result: PullControllerResult) => void;
  onServerTrashTime?: (objectId: string, deleted: boolean, time: string | null) => void;
  recoverAuxiliary?: (objectId: string, onlyExpired?: boolean) => Promise<boolean>;
  forceConflictIds?: ReadonlySet<string>;
  fetchPage?: (cursor: number) => Promise<{ changes: SyncChange[]; cursor: number; hasMore: boolean; reset?: boolean }>;
  initialCursor?: number;
  commitCursor?: boolean;
  reconcileSnapshot?: boolean;
  recoverLocalTimeline?: boolean;
  epoch?: string;
  catalog?: boolean;
  validateSequence?: boolean;
}

export interface PullControllerResult {
  failedObjectIds: Set<string>;
  documentUpserts: Map<string, OpenDocument>;
  attachmentUpserts: Map<string, OpenAttachment>;
  removedDocumentIds: Set<string>;
  removedAttachmentIds: Set<string>;
  conflicts: Map<string, string>;
  activeConflictId: string | null;
  deferredActive: { objectId: string; document: OpenDocument | null; deleted: boolean } | null;
  purgeDeferred: boolean;
  complete: boolean;
  cursor: number;
}

function emptyResult(): PullControllerResult {
  return {
    failedObjectIds: new Set(), documentUpserts: new Map(), attachmentUpserts: new Map(),
    removedDocumentIds: new Set(), removedAttachmentIds: new Set(), conflicts: new Map(),
    activeConflictId: null, deferredActive: null, purgeDeferred: false, complete: true, cursor: 0
  };
}

function sameLocalVersion(left: LocalEncryptedObject | undefined, right: LocalEncryptedObject | undefined) {
  return left === right || Boolean(left && right && isAcknowledgedLocalEcho(left, {
    ...right, sequence: 0, serverUpdatedAt: right.updatedAt
  }));
}

interface Candidate {
  bodyBlocks?: EncryptedNoteBodyBlock[];
  change: SyncChange;
  stored?: LocalEncryptedObject;
  pending?: OutboxEntry;
  decrypted?: VaultObject;
  conflict?: OpenDocument;
  committed?: boolean;
  recoverySource?: OutboxEntry;
  ownerProposal?: OutboxEntry;
  catalogDocument?: Omit<VaultDocument, "markdown">;
}

/** Crypto and attachment copies run outside write lanes; only the guarded page commit holds them. */
export async function pullVaultChanges(dependencies: PullControllerDependencies): Promise<PullControllerResult> {
  const api = dependencies.services.transport.api;
  const cryptoClient = dependencies.services.cryptoClient;
  const total = emptyResult();
  const { userId, isActive } = dependencies;
  const coordinate = dependencies.coordinate ?? (async <T,>(_id: string, operation: () => Promise<T>) => operation());
  if (!isActive()) return total;
  let cursor = dependencies.initialCursor ?? Number((await localDb.meta.get(cursorKey(userId)))?.value ?? 0);
  let hasMore = true;
  while (hasMore && isActive()) {
    const page = await (dependencies.fetchPage?.(cursor) ?? api<{ changes: SyncChange[]; cursor: number; hasMore: boolean; reset?: boolean; epoch?: string }>(
      `/api/sync?since=${cursor}&limit=500&compact=1${dependencies.epoch ? `&epoch=${encodeURIComponent(dependencies.epoch)}` : ""}${dependencies.catalog ? "&view=catalog" : ""}`
    ));
    if (!isActive()) return { ...total, complete: false };
    const diagnostic = dependencies.services.diagnostics;
    const request = apiResponseDiagnostic(page);
    if (page.changes.length || page.reset) diagnostic?.observe("sync-pull", {
      phase: "sync-pull", outcome: page.reset ? "pending" : "ok", count: page.changes.length,
      reason: page.reset ? "RECONCILE" : undefined, request
    });
    if (page.reset || (!dependencies.fetchPage && dependencies.epoch && (!("epoch" in page) || page.epoch !== dependencies.epoch))) throw new SyncCursorResetRequired();
    if (!Number.isSafeInteger(page.cursor) || page.cursor < cursor || (page.hasMore && !dependencies.reconcileSnapshot && page.cursor <= cursor)) throw new SyncCursorResetRequired();
    if ((dependencies.validateSequence || (!dependencies.fetchPage && dependencies.epoch)) && page.changes.some((change, index) =>
      !Number.isSafeInteger(change.sequence) || change.sequence <= (index ? page.changes[index - 1].sequence : cursor) || change.sequence > page.cursor)) throw new SyncCursorResetRequired();
    const result = emptyResult();
    let pageFailure: ReturnType<typeof apiFailureDiagnostic> | undefined;
    const candidates: Candidate[] = [];
    const blocked = new Set<string>();
    for (let change of page.changes) {
      if (!isActive()) return total;
      if (change.historyVersion !== undefined) {
        await localDb.meta.put({ key: `history-invalid:${userId}:${change.objectId}`, value: String(change.historyVersion) });
        continue;
      }
      if (change.purged && await dependencies.recoverAuxiliary?.(change.objectId) === false) {
        blocked.add(change.objectId);
        result.purgeDeferred = true;
        continue;
      }
      const key = localKey(userId, change.objectId);
      if (change.purged && dependencies.hasPendingSave(change.objectId)) await dependencies.flushDocument(change.objectId);
      if (dependencies.hasPendingSave(change.objectId)) {
        blocked.add(change.objectId);
        continue;
      }
      let [stored, pending] = await localDb.transaction("r", localDb.objects, localDb.outbox, () => (
        Promise.all([localDb.objects.get(key), localDb.outbox.get(key)])
      ));
      if (change.serverTrashedAt !== undefined) {
        if (stored?.deleted === change.deleted) await localDb.objects.update(key, { serverTrashedAt: change.serverTrashedAt });
        dependencies.onServerTrashTime?.(change.objectId, change.deleted, change.serverTrashedAt);
      }
      const echo = pending && [pending.upload, pending].find((entry) => entry && isAcknowledgedLocalEcho(entry, change));
      if (echo) {
        await coordinate(change.objectId, async () => {
          if (!isActive()) return;
          if (dependencies.acknowledge) await dependencies.acknowledge(echo, change.revision);
          else await acknowledgeOutboxEntry(userId, echo, change.revision, () => Date.now() * 1000, cryptoClient, isActive);
        });
        continue;
      }
      if (!change.purged && isAcknowledgedLocalEcho(stored, change) && !pending) continue;
      let decrypted: VaultObject | undefined;
      let catalogDocument: Omit<VaultDocument, "markdown"> | undefined;
      let bodyBlocks: EncryptedNoteBodyBlock[] = [];
      if (!change.purged && shouldSynchronizeWorkspaceObject(change.objectId)) {
        try {
          if (change.bodyDeferred && dependencies.epoch && dependencies.catalog) {
            try { catalogDocument = await cryptoClient.decodeNoteCatalog(userId, change); }
            catch (error) {
              if (!change.catalog) throw error;
              const remote = await api<EncryptedObject>(`/api/objects/${change.objectId}?epoch=${encodeURIComponent(dependencies.epoch)}&revision=${change.revision}`);
              if (remote.objectId !== change.objectId || remote.revision !== change.revision || remote.objectType !== "note" || remote.deleted !== change.deleted) throw error;
              change = { ...change, ...remote, bodyDeferred: false, catalog: undefined };
            }
          }
          if (!catalogDocument) {
            bodyBlocks = await ensureBodyBlocks(userId, change, isActive, api, dependencies.epoch ? { epoch: dependencies.epoch } : undefined);
            decrypted = normalizeVaultObject(await cryptoClient.decryptObject(
              userId, change.objectId, change.objectType, change.revision, change.ciphertext, change.nonce, { ...change, bodyBlocks }
            ));
            if (decrypted.kind !== change.objectType || decrypted.deleted !== change.deleted) throw new Error("Invalid object envelope");
          }
        } catch (error) {
          if (isActive() && !isDiagnosticCancellation(error)) {
            const failed = apiFailureDiagnostic(error, "INTEGRITY_FAILED");
            if (!pageFailure || diagnosticFailureThreshold(failed) < diagnosticFailureThreshold(pageFailure)) pageFailure = failed;
          }
          result.failedObjectIds.add(change.objectId);
          blocked.add(change.objectId);
          continue;
        }
        // Reads made before the network/crypto waits are never used to decide a conflict.
        [stored, pending] = await localDb.transaction("r", localDb.objects, localDb.outbox, () => (
          Promise.all([localDb.objects.get(key), localDb.outbox.get(key)])
        ));
      }
      if (dependencies.hasPendingSave(change.objectId)) {
        blocked.add(change.objectId);
        continue;
      }
      if (catalogDocument && change.catalog) {
        const digest = change.catalog.sourceDigest;
        const echo = pending && [pending.upload, pending].find((entry) => entry?.revision === change.revision && entry.catalog?.sourceDigest === digest);
        if (echo) {
          await coordinate(change.objectId, async () => {
            if (isActive()) await dependencies.acknowledge?.(echo, change.revision);
          });
          continue;
        }
        if (!pending && stored?.revision === change.revision && digest === await catalogSourceDigest(stored)) continue;
      }
      const candidate: Candidate = { change, stored, pending, decrypted, bodyBlocks, catalogDocument };
      if (!shouldSynchronizeWorkspaceObject(change.objectId)) {
        candidates.push(candidate);
        continue;
      }
      if (change.purged) {
        // A cascade can span pages. Journal the owning draft while the attachment still exists.
        if (stored?.ownerNoteId) {
          const owner = stored.ownerNoteId;
          if (dependencies.hasPendingSave(owner)) await dependencies.flushDocument(owner);
          const ownerDraft = await localDb.outbox.get(localKey(userId, owner));
          if (dependencies.hasPendingSave(owner)
            || (ownerDraft && !await dependencies.preserveConflict(ownerDraft))
            || (await hasPendingLocalAuxiliaryData(userId, owner) && !await dependencies.recoverAuxiliary?.(owner))) {
            blocked.add(change.objectId);
            result.purgeDeferred = true;
            continue;
          }
          candidate.ownerProposal = ownerDraft;
        }
        const graphPending = await hasPendingLocalObjectGraph(userId, new Set([change.objectId]), false);
        if (await hasPendingLocalAuxiliaryData(userId, change.objectId)
          || (graphPending && !stored?.ownerNoteId && (!pending || pending.objectType === "attachment"))) {
          blocked.add(change.objectId);
          result.purgeDeferred = true;
          continue;
        }
        if (stored && !pending && dependencies.recoverLocalTimeline) {
          candidate.recoverySource = { ...stored, operation: "upsert", baseRevision: Math.max(0, stored.revision - 1), idempotencyKey: operationId(), generation: Date.now() * 1000, recoveryEpoch: dependencies.epoch };
        }
      } else {
        if (pending && change.revision <= pending.baseRevision && !(dependencies.reconcileSnapshot && change.revision < pending.baseRevision) && !dependencies.forceConflictIds?.has(change.objectId)
          && !operationExpired(pending.idempotencyKey) && !(pending.upload && operationExpired(pending.upload.idempotencyKey))) continue;
        if (!pending && stored && (stored.revision > change.revision || dependencies.recoverLocalTimeline)) {
          if (!dependencies.reconcileSnapshot) continue;
          candidate.recoverySource = { ...stored, operation: "upsert", baseRevision: Math.max(0, stored.revision - 1), idempotencyKey: operationId(), generation: Date.now() * 1000, recoveryEpoch: dependencies.epoch };
        }
      }
      if (pending?.operation === "upsert" || candidate.recoverySource) {
        const conflict = await dependencies.preserveConflict(candidate.recoverySource ?? pending!).catch((error: unknown) => {
          if (isActive()) diagnostic?.fail("sync-pull", { phase: "sync-pull", reason: "CONFLICT_RECOVERY_FAILED", request }, 1, error);
          throw error;
        });
        if (!conflict) {
          blocked.add(change.objectId);
          if (change.purged) result.purgeDeferred = true;
          continue;
        }
        candidate.conflict = conflict;
      }
      candidates.push(candidate);
    }

    const keys = [...new Set(candidates.flatMap((entry) => [entry.change.objectId, ...(entry.change.purged && entry.stored?.ownerNoteId ? [entry.stored.ownerNoteId] : [])]))].sort();
    const commit = async (): Promise<void> => {
      await localDb.transaction("rw", [
        localDb.objects, localDb.outbox, localDb.attachmentChunks, localDb.attachmentOutbox,
        localDb.historySnapshots, localDb.historyIndex, localDb.historyOutbox, localDb.historyMetadataOutbox, localDb.meta, localDb.bodyBlocks, localDb.noteCatalog
      ], async () => {
        for (const candidate of candidates) {
          const { change } = candidate;
          const key = localKey(userId, change.objectId);
          const [stored, pending] = await Promise.all([localDb.objects.get(key), localDb.outbox.get(key)]);
          if (!isActive() || dependencies.hasPendingSave(change.objectId)
            || !sameLocalVersion(stored, candidate.stored) || !sameOutboxEntry(pending, candidate.pending)) {
            blocked.add(change.objectId);
            continue;
          }
          if (change.purged || !shouldSynchronizeWorkspaceObject(change.objectId)) {
            const owner = stored?.ownerNoteId;
            if (owner && (dependencies.hasPendingSave(owner)
              || !sameOutboxEntry(await localDb.outbox.get(localKey(userId, owner)), candidate.ownerProposal)
              || await hasPendingLocalAuxiliaryData(userId, owner))) {
              blocked.add(change.objectId);
              result.purgeDeferred = true;
              continue;
            }
            if (shouldSynchronizeWorkspaceObject(change.objectId) && await hasPendingLocalAuxiliaryData(userId, change.objectId)) {
              blocked.add(change.objectId);
              result.purgeDeferred = true;
              continue;
            }
            await localDb.meta.bulkDelete([`history-invalid:${userId}:${change.objectId}`, `history-verified:${userId}:${change.objectId}`]);
            await localDb.noteCatalog.delete(key);
            await localDb.objects.delete(key);
            await localDb.outbox.delete(key);
            await localDb.attachmentChunks.where("[userId+attachmentId]").equals([userId, change.objectId]).delete();
            await localDb.attachmentOutbox.where("[userId+attachmentId]").equals([userId, change.objectId]).delete();
            await localDb.historySnapshots.where("[userId+noteId]").equals([userId, change.objectId]).delete();
            await localDb.historyIndex.where("[userId+noteId]").equals([userId, change.objectId]).delete();
            await localDb.historyOutbox.where("[userId+noteId]").equals([userId, change.objectId]).delete();
            await localDb.historyMetadataOutbox.where("[userId+noteId]").equals([userId, change.objectId]).delete();
          } else if (candidate.catalogDocument && dependencies.epoch) {
            const { bodyDeferred: _deferred, ...envelope } = change;
            await localDb.noteCatalog.put({ ...envelope, key, userId, epoch: dependencies.epoch, updatedAt: change.serverUpdatedAt });
            if (pending) await localDb.outbox.delete(key);
          } else {
            await persistBodyBlocks(userId, change.objectId, { ...change, bodyBlocks: candidate.bodyBlocks });
            for (const block of candidate.bodyBlocks ?? []) await localDb.bodyBlocks.update(localKey(userId, `${change.objectId}:${block.blockId}`), { uploaded: true });
            await localDb.objects.put({
              key, userId, objectId: change.objectId, objectType: change.objectType,
              ciphertext: change.ciphertext, nonce: change.nonce, encryptionVersion: change.encryptionVersion,
              revision: change.revision, deleted: change.deleted, updatedAt: change.serverUpdatedAt, serverTrashedAt: change.serverTrashedAt,
              ...(change.bodyBlockIds ? { bodyBlockIds: change.bodyBlockIds } : {}),
              ...(candidate.decrypted?.kind === "attachment" ? { ownerNoteId: candidate.decrypted.ownerNoteId } : {})
            });
            await localDb.noteCatalog.delete(key);
            if (pending) await localDb.outbox.delete(key);
          }
          candidate.committed = true;
        }
        if (isActive() && !blocked.size && dependencies.commitCursor !== false) {
          await localDb.meta.put({ key: cursorKey(userId), value: String(page.cursor) });
        }
      });
      if (!isActive()) return;
      for (const candidate of candidates.filter((entry) => entry.committed)) {
        const { change, conflict, decrypted, catalogDocument } = candidate;
        if (conflict) {
          result.documentUpserts.set(conflict.objectId, conflict);
          result.conflicts.set(change.objectId, conflict.objectId);
          if (dependencies.activeObjectId() === change.objectId) result.activeConflictId = conflict.objectId;
        }
        if (change.purged || !shouldSynchronizeWorkspaceObject(change.objectId)) {
          result.removedDocumentIds.add(change.objectId);
          result.removedAttachmentIds.add(change.objectId);
          if (dependencies.activeObjectId() === change.objectId && !conflict) {
            result.deferredActive = { objectId: change.objectId, document: null, deleted: true };
          }
        } else if (catalogDocument) {
          const open = {
            ...catalogDocument, markdown: "", bodyPending: true as const, objectId: change.objectId,
            serverRevision: change.revision, serverTrashedAt: change.serverTrashedAt, dirty: false
          };
          if (dependencies.activeObjectId() === change.objectId && candidate.stored && !conflict) {
            result.deferredActive = { objectId: change.objectId, document: open, deleted: open.deleted };
          } else result.documentUpserts.set(change.objectId, open);
        } else if (decrypted) {
          const open = { ...decrypted, objectId: change.objectId, serverRevision: change.revision, serverTrashedAt: change.serverTrashedAt, dirty: false };
          if (open.kind === "attachment") result.attachmentUpserts.set(change.objectId, open);
          else if (dependencies.activeObjectId() === change.objectId && !conflict) {
            result.deferredActive = { objectId: change.objectId, document: open, deleted: open.deleted };
          } else result.documentUpserts.set(change.objectId, open);
        }
      }
      // Publish before another page can fail, and before a queued local write can finish.
      dependencies.onPage?.(result);
    };
    const lock = (index: number): Promise<void> => index === keys.length
      ? commit() : coordinate(keys[index], () => lock(index + 1));
    await lock(0);
    if (isActive() && pageFailure && (navigator.onLine || diagnosticFailureThreshold(pageFailure) === 1)) {
      diagnostic?.fail("sync-integrity", {
        phase: "sync-integrity", count: result.failedObjectIds.size, ...pageFailure, request: pageFailure.request ?? request
      }, diagnosticFailureThreshold(pageFailure));
    }
    if (isActive() && (result.deferredActive || candidates.some((entry) => entry.committed && entry.catalogDocument))) {
      diagnostic?.observe("sync-pull", {
        phase: "sync-pull", outcome: "pending", reason: result.deferredActive ? "REMOTE_DEFERRED" : "BODY_PENDING", request
      });
    }
    for (const candidate of candidates) {
      if (candidate.conflict && !candidate.committed) await dependencies.discardConflict?.(candidate.conflict);
    }
    for (const [id, value] of result.documentUpserts) { total.documentUpserts.set(id, value); total.failedObjectIds.delete(id); }
    for (const [id, value] of result.attachmentUpserts) { total.attachmentUpserts.set(id, value); total.failedObjectIds.delete(id); }
    for (const id of result.failedObjectIds) total.failedObjectIds.add(id);
    for (const id of result.removedDocumentIds) { total.removedDocumentIds.add(id); total.documentUpserts.delete(id); }
    for (const id of result.removedAttachmentIds) { total.removedAttachmentIds.add(id); total.attachmentUpserts.delete(id); }
    for (const [id, value] of result.conflicts) total.conflicts.set(id, value);
    total.activeConflictId = result.activeConflictId ?? total.activeConflictId;
    total.deferredActive = result.deferredActive ?? total.deferredActive;
    total.purgeDeferred ||= result.purgeDeferred;
    if (blocked.size) { total.complete = false; break; }
    cursor = page.cursor;
    total.cursor = cursor;
    hasMore = page.hasMore;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }
  if (isActive() && total.complete && !total.failedObjectIds.size) {
    dependencies.services.diagnostics?.recover("sync-integrity", { phase: "sync-integrity" });
  }
  return total;
}
