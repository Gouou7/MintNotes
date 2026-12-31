import { operationId as newOperationId, operationTime, operationExpired } from "../lifecycle.js";
import {
  ApplicationError,
  assertApplicationActive,
  assertSupportedServerVersion,
  CLIENT_APPLICATION_VERSION,
  compareApplicationVersions,
  isVersionMismatchError,
  parseApplicationVersion,
  type ApplicationConnectionBootstrap
} from "../protocol.js";
import { applicationAuthSecret, b64, fromB64, ownedBuffer, VaultCipher, encryptAttachmentBytes, decryptAttachmentBytes, historyAad, historyMetadataAad } from "../crypto.js";
import { assertWritableNote, attachmentReferences, noteAccess } from "../policy.js";
import { AttachmentCloneService } from "../attachmentClone.js";
import { ATTACHMENT_URL_PATTERN } from "../attachmentFormat.js";
import { detectImageMime } from "../attachmentFormat.js";
import { makeDocument } from "../documentFactory.js";
import { nameKey, nextManualOrder, uniqueSiblingTitle } from "../siblingNames.js";
import type { EncryptedAttachmentChunk, EncryptedObject, OpenAttachment, OpenDocument, SyncChange, VaultAttachment, VaultDocument, NoteHistoryPayload } from "../types.js";
import { ApplicationStore, type ConflictDraft, type FolderOperation, type FolderWritePlan, type HistoryWrite, type MutationResult, type ObjectWrite, type Operation, type PendingWrite } from "./store.js";
import { ApplicationTransport, normalizeApplicationUrl } from "./transport.js";
import { assertFolderNames, folderAncestors, folderById, folderTree, type FolderTreeAction } from "./folders.js";

export interface ApplicationClientOptions {
  baseUrl: string;
  applicationKey: string;
  stateDir: string;
  offlineReads?: boolean;
}
type Arguments = Record<string, unknown>;
type ReadState = { offline: boolean; lastSyncedAt: string | null };
const folderWrites = new Map<string, FolderWritePlan["action"]>([
  ["mint_notes_create_folder", "create"], ["mint_notes_update_folder", "update"],
  ["mint_notes_trash_folder", "trash"], ["mint_notes_restore_folder", "restore"]
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function argumentId(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) throw new ApplicationError("INVALID_ARGUMENT", "A valid UUID is required");
  return value.toLowerCase();
}
function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) throw new ApplicationError("INVALID_ARGUMENT", "expectedRevision is required");
  return Number(value);
}
function text(value: unknown, field: string, max = 1_000_000): string {
  if (typeof value !== "string" || value.length > max) throw new ApplicationError("INVALID_ARGUMENT", `Invalid ${field}`);
  return value;
}
function operationCode(error: unknown): string { return error instanceof ApplicationError ? error.code : "CLIENT_FAILED"; }
function assertFields(args: Arguments, allowed: readonly string[]): void {
  if (Object.keys(args).some((key) => !allowed.includes(key))) {
    throw new ApplicationError("INVALID_ARGUMENT", "Unsupported folder argument");
  }
}
function folderSnapshot(documents: readonly (OpenDocument | OpenAttachment)[]): FolderWritePlan["scope"] {
  return documents.map((entry): [string, number] => [entry.objectId, entry.serverRevision]).sort(([left], [right]) => left.localeCompare(right));
}
function folderReceipt(operation: FolderOperation) {
  const { operationId, folderId, action, progress, writes } = operation;
  return { operationId, folderId, action, status: progress.status, completed: progress.completed,
    total: writes.length, remaining: writes.length - progress.completed,
    ...(progress.completed < writes.length ? { nextObjectId: writes[progress.completed]!.objectId } : {}),
    ...(progress.inFlight ? { uncertainObjectId: writes[progress.completed]!.objectId } : {}),
    ...(progress.status === "committed" ? { revision: writes.find((entry) => entry.objectId === folderId)?.revision } : {}),
    ...(progress.errorCode ? { errorCode: progress.errorCode } : {}) };
}

/** All plaintext and keys live in the caller's worker, never in SQLite. */
export class ApplicationClient {
  private serverVerified = false;
  private store: ApplicationStore;
  private transport: ApplicationTransport;
  private cipher: VaultCipher | null = null;
  private bootstrap: ApplicationConnectionBootstrap | null = null;
  private lifetime = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private activeSignal: AbortSignal | undefined;
  private constructor(private options: ApplicationClientOptions, connectionId: string, authSecret: string) {
    this.store = new ApplicationStore(options.stateDir, options.baseUrl, connectionId);
    this.transport = new ApplicationTransport(options.baseUrl, `${connectionId}.${authSecret}`, this.lifetime.signal);
  }

  static async open(options: ApplicationClientOptions): Promise<ApplicationClient> {
    const baseUrl = normalizeApplicationUrl(options.baseUrl);
    const auth = await applicationAuthSecret(options.applicationKey);
    return new ApplicationClient({ ...options, baseUrl }, auth.connectionId, auth.authSecret);
  }

  execute(tool: string, args: Arguments = {}, signal?: AbortSignal): Promise<unknown> {
    const task = this.queue.then(async () => {
      if (this.closed || signal?.aborted) throw new ApplicationError("CANCELLED", "Client stopped or request cancelled");
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new ApplicationError("INVALID_ARGUMENT", "Arguments must be an object");
      this.activeSignal = signal;
      try { return await this.dispatch(tool, args); }
      finally { this.activeSignal = undefined; }
    });
    this.queue = task.catch(() => {});
    return task;
  }

  private async applyBootstrap(value: ApplicationConnectionBootstrap): Promise<void> {
    const expected = await applicationAuthSecret(this.options.applicationKey);
    if (value?.protocolVersion !== 3 || value.objectSchemaVersion !== 2 || value.encryptionVersion !== 1
      || value.connection?.connectionId !== expected.connectionId || !["read", "read-write"].includes(value.connection.access)
      || typeof value.userId !== "string" || !Number.isFinite(Date.parse(value.serverTime))) {
      throw new ApplicationError("PROTOCOL_UNSUPPORTED", "Unsupported application protocol");
    }
    assertSupportedServerVersion(value.applicationVersion);
    if (value.minClientApplicationVersion !== undefined) {
      const minClient = parseApplicationVersion(value.minClientApplicationVersion);
      const clientVersion = parseApplicationVersion(CLIENT_APPLICATION_VERSION)!;
      if (!minClient) throw new ApplicationError("PROTOCOL_UNSUPPORTED", "Invalid minimum client application version");
      if (compareApplicationVersions(clientVersion, minClient) < 0) {
        throw new ApplicationError("CLIENT_UPGRADE_REQUIRED", "Application client upgrade required for this Mint Notes server", 426);
      }
    }
    assertApplicationActive(value.connection, Date.parse(value.serverTime));
    const previous = this.store.bootstrap();
    if (previous && previous.userId !== value.userId) throw new ApplicationError("ACCOUNT_MISMATCH", "Cached account does not match this connection");
    let cipher: VaultCipher;
    try { cipher = await VaultCipher.unlock(this.options.applicationKey, value); }
    catch { throw new ApplicationError("VAULT_DECRYPT_FAILED", "Unable to unlock the application vault"); }
    this.cipher?.dispose();
    this.cipher = cipher;
    cipher.setBodyReader(async (note, id) => {
      const block = this.store.bodyBlock(note, id);
      if (!block) throw new ApplicationError("BODY_BLOCK_MISSING", "Note body block is not cached");
      return block;
    });
    cipher.bodyChunkingEnabled = value.bodyChunkingEnabled !== false;
    this.bootstrap = value;
    this.store.transaction(() => {
      this.store.set("bootstrap", value);
      this.store.set("serverTime", Math.max(this.store.get<number>("serverTime") ?? 0, Date.parse(value.serverTime)));
      this.store.set("rejected", null);
    });
  }

  private async refreshBootstrap(): Promise<void> {
    const value = await this.transport.json<ApplicationConnectionBootstrap>("/connection", {}, this.activeSignal);
    await this.applyBootstrap(value);
    this.serverVerified = true;
  }

  private async prepare(synchronize = true, allowOffline = true, flushNotes = true): Promise<ReadState> {
    this.serverVerified = false;
    const rejected = this.store.get<string>("rejected");
    if (rejected) throw new ApplicationError(rejected, "Application connection requires new credentials", 401);
    try {
      await this.refreshBootstrap();
      if (synchronize) {
        await this.reconcile();
        this.store.pruneOperations();
        if (flushNotes && this.bootstrap!.connection.access === "read-write") {
          for (const operation of this.store.pending()) await this.flush(operation);
        }
        await this.pull();
        await this.refreshBootstrap();
        this.store.set("lastSyncedAt", this.bootstrap!.serverTime);
      }
      return { offline: false, lastSyncedAt: this.store.get("lastSyncedAt") };
    } catch (error) {
      this.serverVerified = false;
      if (error instanceof ApplicationError && error.status === 401) {
        this.store.set("rejected", error.code);
        this.cipher?.dispose(); this.cipher = null;
      } else if (isVersionMismatchError(error)) {
        this.cipher?.dispose(); this.cipher = null;
        throw error;
      }
      if (!(error instanceof ApplicationError) || error.code !== "NETWORK_UNAVAILABLE") throw error;
      if (!allowOffline || this.options.offlineReads === false) throw new ApplicationError("OFFLINE_WRITE_DISABLED", "An online connection is required");
      const cached = this.store.bootstrap();
      if (!cached || this.store.get("rejected")) throw new ApplicationError("OFFLINE_CACHE_MISSING", "No verified offline cache is available");
      assertSupportedServerVersion(cached.applicationVersion);
      assertApplicationActive(cached.connection, Math.max(Date.now(), this.store.get<number>("serverTime") ?? 0));
      if (!this.cipher) {
        this.cipher = await VaultCipher.unlock(this.options.applicationKey, cached);
        this.cipher.setBodyReader(async (note, id) => {
          const block = this.store.bodyBlock(note, id);
          if (!block) throw new ApplicationError("BODY_BLOCK_MISSING", "Note body block is not cached");
          return block;
        });
      }
      this.bootstrap = cached;
      return { offline: true, lastSyncedAt: this.store.get("lastSyncedAt") };
    }
  }

  private async reconcile(): Promise<void> {
    const epoch = this.store.get<string>("epoch") ?? "";
    const cursor = this.store.get<number>("cursor") ?? 0;
    this.transport.syncLease = this.store.get<string>("syncLease") ?? "";
    const status = await this.transport.json<{ epoch: string; head: number; floor: number; reconcile: boolean; lease: string }>(`/sync/status?since=${cursor}&epoch=${encodeURIComponent(epoch)}`, {}, this.activeSignal);
    if (status.reconcile) {
      this.store.stageReconciliation([], true);
      let after: string | null = null;
      do {
        const page: { epoch: string; objects: EncryptedObject[]; next: string | null } = await this.transport.json(`/sync/snapshot?epoch=${encodeURIComponent(status.epoch)}${after ? `&after=${after}` : ""}`, {}, this.activeSignal);
        if (page.epoch !== status.epoch) throw new ApplicationError("SYNC_RECONCILE_REQUIRED", "Epoch changed during reconciliation", 409);
        for (const object of page.objects) await this.decryptObject(object);
        this.store.stageReconciliation(page.objects);
        if (page.next && page.next === after) throw new ApplicationError("INVALID_RESPONSE", "Invalid snapshot pagination");
        after = page.next;
      } while (after);
      let since = status.head;
      for (;;) {
        const page = await this.transport.json<{ changes: SyncChange[]; cursor: number; hasMore: boolean; reset?: boolean; epoch: string }>(`/sync?since=${since}&epoch=${encodeURIComponent(status.epoch)}`, {}, this.activeSignal);
        if (page.reset || page.epoch !== status.epoch || page.cursor < since || (page.hasMore && page.cursor <= since)) throw new ApplicationError("SYNC_RECONCILE_REQUIRED", "Reconciliation interrupted", 409);
        for (const object of page.changes) {
          if (object.historyVersion !== undefined) continue;
          if (!object.purged) await this.decryptObject(object);
        }
        this.store.stageReconciliation(page.changes.filter((object) => object.historyVersion === undefined));
        since = page.cursor;
        if (!page.hasMore) break;
      }
      if (this.activeSignal?.aborted || this.lifetime.signal.aborted) throw new ApplicationError("CANCELLED", "Reconciliation cancelled");
      this.store.completeReconciliation(since, status.epoch, Boolean(epoch && epoch !== status.epoch));
    }
    this.transport.syncLease = status.lease;
    this.store.set("syncLease", status.lease);
  }

  private async pull(): Promise<void> {
    let cursor = this.store.get<number>("cursor") ?? 0;
    const epoch = this.store.get<string>("epoch");
    if (!epoch) throw new ApplicationError("SYNC_RECONCILE_REQUIRED", "A full reconciliation is required", 409);
    for (;;) {
      const page: { changes: SyncChange[]; cursor: number; hasMore: boolean; reset?: boolean; epoch: string } = await this.transport.json(`/sync?since=${cursor}&limit=200&compact=1&epoch=${encodeURIComponent(epoch)}`, {}, this.activeSignal);
      if (!page || !Array.isArray(page.changes) || !Number.isSafeInteger(page.cursor) || typeof page.hasMore !== "boolean") {
        throw new ApplicationError("INVALID_RESPONSE", "Invalid synchronization page");
      }
      if (page.reset === true || page.epoch !== epoch) throw new ApplicationError("SYNC_RECONCILE_REQUIRED", "A full reconciliation is required", 409);
      let sequence = cursor;
      for (const change of page.changes) {
        argumentId(change.objectId);
        if (!Number.isSafeInteger(change.sequence) || change.sequence <= sequence || change.sequence > page.cursor) throw new ApplicationError("INVALID_RESPONSE", "Invalid synchronization sequence");
        sequence = change.sequence;
        if (!change.purged && change.historyVersion === undefined) await this.decryptObject(change);
      }
      if (page.cursor < cursor || (page.hasMore && page.cursor <= cursor)) throw new ApplicationError("INVALID_RESPONSE", "Synchronization made no progress");
      this.store.applyPage(page.changes.filter((r) => r.historyVersion === undefined), page.cursor);
      cursor = page.cursor;
      if (!page.hasMore) return;
    }
  }

  private async decryptObject(object: EncryptedObject) {
    const fetched: import("../types.js").EncryptedNoteBodyBlock[] = [];
    if (object.encryptionVersion === 2) {
      const ids = object.bodyBlockIds;
      if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || new Set(ids).size !== ids.length) throw new ApplicationError("INVALID_OBJECT", "Invalid body references");
      const embedded = new Set(object.bodyBlocks?.map((block) => block.blockId));
      const missing = ids.filter((id) => !embedded.has(id) && !this.store.bodyBlock(object.objectId, id));
      for (let offset = 0; offset < missing.length; offset += 16) {
        if (!this.serverVerified) throw new ApplicationError("BODY_BLOCK_MISSING", "Note body is unavailable offline");
        const blockIds = missing.slice(offset, offset + 16);
        const response = await this.transport.json<{ blocks: import("../types.js").EncryptedNoteBodyBlock[] }>(`/notes/${object.objectId}/body-blocks/read`,
          { method: "POST", body: JSON.stringify({ blockIds }) }, this.activeSignal);
        if (!Array.isArray(response.blocks) || response.blocks.length !== blockIds.length
          || response.blocks.some((block, index) => block.blockId !== blockIds[index])) throw new ApplicationError("INVALID_OBJECT", "Invalid body block response");
        fetched.push(...response.blocks);
      }
    }
    const value = await this.cipher!.decryptObject({ ...object, bodyBlocks: [...(object.bodyBlocks ?? []), ...fetched] });
    if (this.activeSignal?.aborted || this.lifetime.signal.aborted) throw new ApplicationError("CANCELLED", "Body read cancelled");
    if (fetched.length) this.store.transaction(() => { for (const block of fetched) {
      this.store.putBodyBlock(object.objectId, block); this.store.markBodyBlockUploaded(object.objectId, block.blockId);
    } });
    return value;
  }

  private async *iterateDocuments(): AsyncGenerator<OpenDocument> {
    for (const object of this.store.visibleObjects()) {
      if (object.objectType === "attachment") continue;
      const document = await this.decryptObject(object) as VaultDocument;
      const pending = this.store.pendingForObject(object.objectId);
      yield { ...document, objectId: object.objectId, serverRevision: pending && !pending.body?.noteCommitted ? (pending.body?.conflict ? 0 : pending.body!.note.baseRevision) : object.revision, dirty: Boolean(pending) };
    }
  }

  private async documents(): Promise<OpenDocument[]> {
    const result: OpenDocument[] = [];
    for await (const document of this.iterateDocuments()) result.push(document);
    return result;
  }

  private async note(id: string): Promise<OpenDocument> {
    const object = this.store.visibleObjects().find((entry) => entry.objectId === id);
    if (!object) throw new ApplicationError("NOTE_NOT_FOUND", "Note is not in the available cache", 404);
    const note = await this.decryptObject(object);
    if (note.kind !== "note" || !noteAccess(note, this.bootstrap!.connection.access).canRead) throw new ApplicationError("NOTE_NOT_FOUND", "Note is not available", 404);
    const pending = this.store.pendingForObject(id);
    return { ...note, objectId: id, serverRevision: pending && !pending.body?.noteCommitted ? (pending.body?.conflict ? 0 : pending.body!.note.baseRevision) : object.revision, dirty: Boolean(pending) };
  }

  private view(note: OpenDocument, state: ReadState) {
    const { serverRevision, dirty, ...document } = note;
    return { ...document, revision: serverRevision, pending: dirty, ...noteAccess(note, this.bootstrap!.connection.access), ...state };
  }

  private async dispatch(tool: string, args: Arguments): Promise<unknown> {
    if (tool === "mint_notes_status") {
      const state = await this.prepare(false);
      return { ...state, connection: this.bootstrap!.connection, historyPaused: this.store.get<boolean>("historyPaused") ?? false,
        pendingOperations: this.store.pending().map((operation) => operation.result),
        folderOperations: this.store.pendingFolderOperations().map(folderReceipt), recoverableVersions: this.store.recoveries() };
    }
    if (tool === "mint_notes_list_folders") return this.listFolders(args);
    if (tool === "mint_notes_preview_folder_trash") return this.previewFolderTrash(args);
    const folderAction = folderWrites.get(tool);
    if (folderAction) return this.mutateFolder(folderAction, args);
    if (tool === "mint_notes_recover") {
      await this.prepare(true, false);
      if (this.bootstrap!.connection.access !== "read-write") throw new ApplicationError("APPLICATION_READ_ONLY", "Application is read-only", 403);
      const id = String(args.recoveryId ?? args.operationId);
      const archived = this.store.recovery(id);
      let operation = this.store.operation(archived?.operationId ?? id);
      if (archived && !operation) {
        const operationId = newOperationId();
        operation = { operationId, requestHash: id,
          body: { note: { ...archived.object, baseRevision: archived.object.revision - 1, idempotencyKey: operationId },
            sourceAttachments: archived.attachments, archived: true, forceConflict: true },
          result: { operationId, objectId: archived.object.objectId, status: "pending" } };
        this.store.stageRecovery(id, operation);
      }
      if (archived && operation && !operation.body) return operation.result;
      if (!operation?.body) throw new ApplicationError("OPERATION_NOT_PENDING", "No pending proposal exists", 404);
      if (operation.body.recoveryConfirmed && operation.body.conflict && !operationExpired(operation.body.conflict.note.idempotencyKey)) return this.flush(operation);
      // This explicit tool recovers a separate note, never replays an expired append.
      operation.body.conflict = await this.conflictDraft(operation.body, true);
      operation.body.recoveryConfirmed = true;
      this.store.saveOperation(operation);
      return this.flush(operation);
    }
    if (["mint_notes_create", "mint_notes_update", "mint_notes_append", "mint_notes_trash"].includes(tool)) return this.mutate(tool, args);
    if (!["mint_notes_get", "mint_notes_read_attachment", "mint_notes_list", "mint_notes_search"].includes(tool)) throw new ApplicationError("UNKNOWN_TOOL", "Unknown notes tool");
    const state = await this.prepare();
    if (tool === "mint_notes_get") {
      if (args.recoveryId === undefined) return this.view(await this.note(argumentId(args.noteId)), state);
      const archived = this.store.recovery(argumentId(args.recoveryId));
      if (!archived) throw new ApplicationError("NOTE_NOT_FOUND", "Recovery version is unavailable", 404);
      const note = await this.decryptObject(archived.object);
      if (note.kind !== "note" || note.deleted) throw new ApplicationError("NOTE_NOT_FOUND", "Recovery version is unavailable", 404);
      return { ...note, ...state, objectId: archived.object.objectId, revision: archived.object.revision, canRead: true, canWrite: false, pending: false };
    }
    if (tool === "mint_notes_read_attachment") {
      const note = await this.note(argumentId(args.noteId));
      const id = argumentId(args.attachmentId);
      if (![...note.attachmentIds, ...attachmentReferences(note.markdown)].includes(id)) throw new ApplicationError("ATTACHMENT_NOT_FOUND", "Attachment does not belong to this note", 404);
      const object = this.store.visibleObjects().find((entry) => entry.objectId === id);
      if (!object) throw new ApplicationError("ATTACHMENT_NOT_CACHED", "Attachment metadata is not cached");
      const metadata = await this.decryptObject(object);
      if (metadata.kind !== "attachment" || metadata.ownerNoteId !== note.objectId || metadata.deleted) throw new ApplicationError("ATTACHMENT_NOT_FOUND", "Invalid attachment owner", 404);
      const data = await this.attachmentBytes(id, metadata, state.offline);
      this.store.evictAttachments();
      return { attachmentId: id, noteId: note.objectId, name: metadata.originalName, mime: metadata.mime, data, ...state };
    }
    if (!["mint_notes_list", "mint_notes_search"].includes(tool)) throw new ApplicationError("UNKNOWN_TOOL", "Unknown notes tool");
    const query = tool === "mint_notes_search" ? text(args.query, "query", 1000).normalize("NFC").toLowerCase() : "";
    const limit = args.limit === undefined ? 50 : Number(args.limit);
    const offset = args.offset === undefined ? 0 : Number(args.offset);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) throw new ApplicationError("INVALID_ARGUMENT", "Invalid pagination");
    const parentId = args.parentId === undefined ? undefined : args.parentId === null ? null : argumentId(args.parentId);
    const entries: Array<{ objectId: string; title: string; [key: string]: unknown }> = [];
    for await (const document of this.iterateDocuments()) {
      if (!noteAccess(document, this.bootstrap!.connection.access).canRead
        || (parentId !== undefined && document.parentId !== parentId)
        || (args.tag !== undefined && !document.tags.includes(text(args.tag, "tag", 200)))
        || (args.favorite !== undefined && document.favorite !== args.favorite)
        || (query && (document.kind !== "note" || ![document.title, document.markdown, ...document.tags].some((value) => value.normalize("NFC").toLowerCase().includes(query))))) continue;
      const { markdown, ...view } = this.view(document, state);
      if (tool === "mint_notes_list") entries.push(view);
      else {
        const index = markdown.normalize("NFC").toLowerCase().indexOf(query);
        entries.push({ ...view, excerpt: markdown.slice(Math.max(0, index - 80), Math.max(0, index - 80) + 240) });
      }
    }
    entries.sort((a, b) => nameKey(a.title).localeCompare(nameKey(b.title)) || a.objectId.localeCompare(b.objectId));
    return { ...state, total: entries.length, nextOffset: offset + limit < entries.length ? offset + limit : null, items: entries.slice(offset, offset + limit) };
  }

  private async mutate(tool: string, args: Arguments): Promise<MutationResult> {
    const allowed = tool === "mint_notes_create" ? ["operationId", "title", "markdown", "parentId", "tags", "favorite"]
      : tool === "mint_notes_update" ? ["operationId", "noteId", "expectedRevision", "title", "markdown", "parentId", "tags", "favorite"]
      : tool === "mint_notes_append" ? ["operationId", "noteId", "expectedRevision", "markdown"] : ["operationId", "noteId", "expectedRevision"];
    if (Object.keys(args).some((key) => !allowed.includes(key))) throw new ApplicationError("INVALID_ARGUMENT", "Unsupported note mutation field");
    await this.prepare(true, false);
    if (this.bootstrap!.connection.access !== "read-write") throw new ApplicationError("APPLICATION_READ_ONLY", "Application is read-only", 403);
    const operationId = args.operationId === undefined ? newOperationId() : String(args.operationId);
    if (operationTime(operationId) === null) throw new ApplicationError("INVALID_ARGUMENT", "Use v2.<created_ms>.<UUID> as operationId");
    if (operationExpired(operationId)) throw new ApplicationError("OPERATION_EXPIRED", "Operation expired; inspect the retained local proposal before creating a recovery copy", 409);
    const { operationId: _ignored, ...authored } = args;
    const requestHash = await this.cipher!.fingerprint({ tool, args: authored });
    if (this.store.folderOperation(operationId)) throw new ApplicationError("IDEMPOTENCY_CONFLICT", "Operation ID was used by a folder operation", 409);
    const prior = this.store.operation(operationId);
    if (prior) {
      if (prior.requestHash !== requestHash) throw new ApplicationError("IDEMPOTENCY_CONFLICT", "Operation ID was used with a different request", 409);
      return prior.body ? this.flush(prior) : prior.result;
    }
    const documents = await this.documents();
    let document: OpenDocument;
    let original: OpenDocument | null = null;
    if (tool === "mint_notes_create") {
      document = makeDocument(documents, "note", text(args.title, "title", 2048).trim(), args.parentId ? argumentId(args.parentId) : null,
        args.markdown === undefined ? "" : text(args.markdown, "markdown"));
    } else {
      original = await this.note(argumentId(args.noteId));
      assertWritableNote(original, this.bootstrap!.connection.access);
      const previous = this.store.pendingForObject(original.objectId);
      if (previous && !previous.body?.noteCommitted) throw new ApplicationError("NOTE_PENDING", "Resolve the existing pending write first", 409);
      if (original.serverRevision !== revision(args.expectedRevision)) throw new ApplicationError("REVISION_CONFLICT", "Read the current note before editing", 409);
      document = { ...original, tags: [...original.tags], attachmentIds: [...original.attachmentIds] };
      if (tool === "mint_notes_trash") document.deleted = true;
      if (tool === "mint_notes_append") document.markdown += text(args.markdown, "markdown");
      if (tool === "mint_notes_update") {
        if (args.markdown !== undefined) document.markdown = text(args.markdown, "markdown");
        if (args.title !== undefined) document.title = text(args.title, "title", 2048).trim();
        if (args.parentId !== undefined) document.parentId = args.parentId === null ? null : argumentId(args.parentId);
      }
    }
    if (!document.title) throw new ApplicationError("INVALID_ARGUMENT", "Note title is required");
    if (args.tags !== undefined) {
      if (!Array.isArray(args.tags) || args.tags.length > 100) throw new ApplicationError("INVALID_ARGUMENT", "Invalid tags");
      document.tags = [...new Set(args.tags.map((tag) => text(tag, "tag", 200)))];
    }
    if (args.favorite !== undefined) {
      if (typeof args.favorite !== "boolean") throw new ApplicationError("INVALID_ARGUMENT", "Invalid favorite flag");
      document.favorite = args.favorite;
    }
    if (document.parentId && !documents.some((entry) => entry.objectId === document.parentId && entry.kind === "folder" && !entry.deleted)) {
      throw new ApplicationError("FOLDER_NOT_FOUND", "Destination folder is unavailable", 404);
    }
    this.assertNoFolderOverlap([document.objectId, ...(document.parentId ? [document.parentId] : [])], [document.objectId]);
    document.title = uniqueSiblingTitle(documents.filter((entry) => entry.objectId !== document.objectId), document.title, document.parentId);
    if (original && (document.title !== original.title || document.markdown !== original.markdown)) {
      document.updatedAt = new Date().toISOString();
    }
    const sourceIds = original ? [...new Set([...original.attachmentIds, ...attachmentReferences(original.markdown)])] : [];
    const newReferences = attachmentReferences(document.markdown);
    if (newReferences.some((id) => !sourceIds.includes(id)) || (original && attachmentReferences(original.markdown).some((id) => !newReferences.includes(id)))) {
      throw new ApplicationError("ATTACHMENT_REFERENCE_CHANGE", "Keep existing attachment references; attachments cannot be added or removed by this plugin");
    }
    document.attachmentIds = newReferences;
    const sourceAttachments: EncryptedObject[] = [];
    for (const id of sourceIds) {
      const object = this.store.object(id);
      if (!object) throw new ApplicationError("ATTACHMENT_NOT_CACHED", "An attachment is unavailable");
      const metadata = await this.decryptObject(object);
      if (metadata.kind !== "attachment" || metadata.ownerNoteId !== document.objectId || metadata.deleted) throw new ApplicationError("ATTACHMENT_NOT_FOUND", "Invalid attachment owner");
      await this.attachmentBytes(id, metadata, false);
      sourceAttachments.push(object);
    }
    const baseRevision = original?.serverRevision ?? 0;
    const note = await this.objectWrite(document, baseRevision);
    const body: PendingWrite = { note, sourceAttachments };
    const conversionSource = this.store.object(note.objectId);
    if (note.encryptionVersion === 2 && conversionSource?.encryptionVersion === 1) body.conversionSource = conversionSource;
    if (original && this.bootstrap!.historyEnabled) {
      const history = await this.historyWrite(original);
      const pendingBytes = this.store.pending().reduce((sum, operation) => sum + (operation.body?.history?.ciphertext.length ?? 0) + (operation.body?.history?.metadataCiphertext.length ?? 0) + (operation.body?.history?.nonce.length ?? 0) + (operation.body?.history?.metadataNonce.length ?? 0), 0);
      if (pendingBytes + history.ciphertext.length + history.metadataCiphertext.length + history.nonce.length + history.metadataNonce.length <= Math.min(this.bootstrap!.historyQuotaBytes === null ? Infinity : this.bootstrap!.historyQuotaBytes ?? 256 * 1024 * 1024, this.bootstrap!.quotaBytes ?? Infinity)) body.history = history;
      else this.store.set("historyPaused", true);
    }
    if (this.activeSignal?.aborted) throw new ApplicationError("CANCELLED", "Request cancelled");
    const operation: Operation = { operationId, requestHash, body, result: { operationId, objectId: document.objectId, status: "pending" } };
    this.store.stage(operation);
    const result = await this.flush(operation);
    this.store.evictAttachments();
    return result;
  }

  private async listFolders(args: Arguments) {
    assertFields(args, ["parentId", "state", "offset", "limit"]);
    const parentId = args.parentId === undefined || args.parentId === null ? args.parentId : argumentId(args.parentId);
    const requestedState = args.state ?? "active";
    const offset = args.offset ?? 0, limit = args.limit ?? 50;
    if (!["active", "trashed"].includes(String(requestedState)) || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0
      || typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new ApplicationError("INVALID_ARGUMENT", "Invalid folder state or pagination");
    }
    const state = await this.prepare(true, true, false);
    const pendingFolders = new Set(this.store.pendingFolderOperations().filter((entry) => entry.progress.status === "pending").map((entry) => entry.folderId));
    const folders = [];
    for (const object of this.store.visibleObjects()) {
      if (object.objectType !== "folder" || object.deleted !== (requestedState === "trashed")) continue;
      const folder = await this.decryptObject(object) as VaultDocument;
      if (parentId !== undefined && folder.parentId !== parentId) continue;
      folders.push({ folderId: object.objectId, title: folder.title, parentId: folder.parentId,
        revision: object.revision, pending: pendingFolders.has(object.objectId) });
    }
    folders.sort((a, b) => nameKey(a.title).localeCompare(nameKey(b.title)) || a.folderId.localeCompare(b.folderId));
    return { ...state, items: folders.slice(offset, offset + limit), total: folders.length,
      nextOffset: offset + limit < folders.length ? offset + limit : null };
  }

  private async planFolderTrash(folderId: string, action: FolderTreeAction) {
    return folderTree(await this.documents(), [...this.store.objects()], folderId, action, (object) => this.decryptObject(object));
  }

  private async folderPreviewToken(folderId: string, action: FolderTreeAction, scope: FolderWritePlan["scope"]) {
    return this.cipher!.fingerprint({ tool: "folder-trash-preview", folderId, action, epoch: this.store.get("epoch"), scope });
  }

  private assertFolderTrashState(folder: OpenDocument, action: FolderTreeAction): void {
    if (folder.deleted !== (action === "restore")) {
      throw new ApplicationError("FOLDER_STATE_CHANGED", "The folder is no longer in the expected trash state", 409);
    }
  }

  private async previewFolderTrash(args: Arguments) {
    assertFields(args, ["folderId", "action"]);
    const folderId = argumentId(args.folderId), action = args.action;
    if (action !== "trash" && action !== "restore") throw new ApplicationError("INVALID_ARGUMENT", "Invalid folder trash action");
    await this.prepare(true, false, false);
    const tree = await this.planFolderTrash(folderId, action);
    this.assertFolderTrashState(tree.root, action);
    return { folderId, action, revision: tree.root.serverRevision,
      previewToken: await this.folderPreviewToken(folderId, action, folderSnapshot(tree.scope)),
      items: tree.changes.map((entry) => ({ objectId: entry.objectId, kind: entry.kind,
        title: entry.kind === "attachment" ? entry.originalName : entry.title, revision: entry.serverRevision })) };
  }

  private async mutateFolder(action: FolderWritePlan["action"], args: Arguments) {
    const treeAction = action === "trash" || action === "restore" ? action : undefined;
    const allowed = treeAction ? ["folderId", "previewToken", "operationId"]
      : action === "create" ? ["title", "parentId", "operationId"] : ["folderId", "expectedRevision", "title", "parentId", "operationId"];
    assertFields(args, allowed);
    const operationId = args.operationId === undefined && !treeAction ? newOperationId() : text(args.operationId, "operationId", 80);
    if (operationTime(operationId) === null) throw new ApplicationError("INVALID_ARGUMENT", "Use v2.<created_ms>.<UUID> as operationId");
    await this.prepare(true, false, false);
    if (this.bootstrap!.connection.access !== "read-write") throw new ApplicationError("APPLICATION_READ_ONLY", "Application is read-only", 403);
    const { operationId: _ignored, ...authored } = args;
    const requestHash = await this.cipher!.fingerprint({ tool: "folder", action, args: authored });
    const prior = this.store.folderOperation(operationId);
    if (prior) {
      if (prior.requestHash !== requestHash) throw new ApplicationError("IDEMPOTENCY_CONFLICT", "Operation ID was used with a different request", 409);
      return this.continueFolderOperation(prior);
    }
    if (operationExpired(operationId)) throw new ApplicationError("OPERATION_EXPIRED", "Folder operation expired", 409);
    if (this.store.operation(operationId)) throw new ApplicationError("IDEMPOTENCY_CONFLICT", "Operation ID was used by a note operation", 409);

    const plan = treeAction ? await this.newFolderTreePlan(treeAction, args) : await this.newFolderEditPlan(action === "create", args);
    this.assertNoFolderOverlap(plan.scope.map(([id]) => id), plan.writes.map((write) => write.objectId));
    const operation: FolderOperation = { ...plan, operationId, requestHash, action, epoch: this.store.get<string>("epoch")!,
      progress: { completed: 0, inFlight: false, status: "pending" } };
    if (this.activeSignal?.aborted || this.lifetime.signal.aborted) throw new ApplicationError("CANCELLED", "Request cancelled");
    this.store.stageFolderOperation(operation);
    return this.continueFolderOperation(operation);
  }

  private assertNoFolderOverlap(scope: string[], writes: string[]): void {
    const scopedIds = new Set(scope), writtenIds = new Set(writes);
    if (this.store.pendingFolderOperations().some((entry) => entry.progress.status === "pending"
      && (entry.scope.some(([id]) => writtenIds.has(id)) || entry.writes.some((write) => scopedIds.has(write.objectId))))) {
      throw new ApplicationError("FOLDER_PENDING", "An overlapping folder operation is pending", 409);
    }
  }

  private async newFolderTreePlan(action: FolderTreeAction, args: Arguments) {
    const folderId = argumentId(args.folderId);
    const token = text(args.previewToken, "previewToken", 128);
    const tree = await this.planFolderTrash(folderId, action);
    this.assertFolderTrashState(tree.root, action);
    const scope = folderSnapshot(tree.scope);
    if (token !== await this.folderPreviewToken(folderId, action, scope)) {
      throw new ApplicationError("FOLDER_PREVIEW_CHANGED", "Preview the current subtree before proceeding", 409);
    }
    const writes: ObjectWrite[] = [];
    for (const entry of tree.changes) writes.push(await this.objectWrite(entry, entry.serverRevision));
    return { folderId, scope, writes };
  }

  private async newFolderEditPlan(create: boolean, args: Arguments) {
    const documents = await this.documents();
    const original = create ? null : folderById(documents, argumentId(args.folderId));
    if (original?.deleted) throw new ApplicationError("FOLDER_NOT_FOUND", "Folder is unavailable", 404);
    if (original && original.serverRevision !== revision(args.expectedRevision)) {
      throw new ApplicationError("REVISION_CONFLICT", "Read the current folder before editing", 409);
    }
    if (!create && args.title === undefined && args.parentId === undefined) {
      throw new ApplicationError("INVALID_ARGUMENT", "Supply a new title or parent");
    }
    const parentId = args.parentId === undefined ? original?.parentId ?? null : args.parentId === null ? null : argumentId(args.parentId);
    const title = args.title === undefined && original ? original.title : text(args.title, "title", 2048).trim();
    if (!title) throw new ApplicationError("INVALID_ARGUMENT", "Folder title is required");
    const folder = original ? { ...original, title, parentId,
      manualOrder: original.parentId === parentId ? original.manualOrder : nextManualOrder(documents, parentId),
      updatedAt: original.title === title ? original.updatedAt : new Date().toISOString() }
      : makeDocument(documents, "folder", uniqueSiblingTitle(documents, title, parentId), parentId);
    const scope = this.folderEditScope(documents, folder, original);
    return { folderId: folder.objectId, scope: folderSnapshot(scope), writes: [await this.objectWrite(folder, folder.serverRevision)] };
  }

  private folderEditScope(documents: OpenDocument[], folder: OpenDocument, original: OpenDocument | null) {
    const ancestors = folderAncestors(new Map(documents.map((entry) => [entry.objectId, entry])), folder.parentId, folder.objectId);
    const scope = original ? [...ancestors, original] : ancestors;
    if (scope.some((entry) => entry.dirty)) throw new ApplicationError("FOLDER_PENDING", "An affected document has a pending write", 409);
    assertFolderNames(documents, [folder]);
    return scope;
  }

  private async validateFolderScope(operation: FolderOperation): Promise<void> {
    const expected = new Map(operation.scope);
    for (const object of operation.writes.slice(0, operation.progress.completed)) expected.set(object.objectId, object.revision);
    let scope: Array<OpenDocument | OpenAttachment>;
    if (operation.action === "trash" || operation.action === "restore") {
      scope = (await this.planFolderTrash(operation.folderId, operation.action)).scope;
    } else {
      const documents = await this.documents();
      const written = operation.writes[0]!;
      const proposed = await this.decryptObject(written) as VaultDocument;
      const original = documents.find((entry) => entry.objectId === written.objectId) ?? null;
      const folder: OpenDocument = { ...proposed, objectId: written.objectId, serverRevision: written.revision, dirty: false };
      scope = this.folderEditScope(documents, folder, original);
    }
    if (expected.size !== scope.length || scope.some((entry) => expected.get(entry.objectId) !== entry.serverRevision)) {
      throw new ApplicationError("FOLDER_PREVIEW_CHANGED", "The confirmed folder scope has changed", 409);
    }
  }

  private async continueFolderOperation(operation: FolderOperation) {
    if (operation.progress.status !== "pending") return folderReceipt(operation);
    try {
      if (operation.epoch !== this.store.get("epoch")) throw new ApplicationError("SYNC_EPOCH_CHANGED", "The server epoch changed", 409);
      if (operation.progress.inFlight) {
        const write = operation.writes[operation.progress.completed]!;
        const actual = this.store.object(write.objectId);
        // A lost response can leave the exact committed ciphertext in the newly pulled mirror.
        if (actual?.revision === write.revision && actual.ciphertext === write.ciphertext && actual.nonce === write.nonce) {
          operation.progress = { completed: operation.progress.completed + 1, inFlight: false, status: "pending" };
          this.store.saveFolderProgress(operation);
        }
      }
      const remaining = operation.writes.slice(operation.progress.completed);
      if (remaining.length && (operationExpired(operation.operationId) || remaining.some((write) => operationExpired(write.idempotencyKey)))) {
        throw new ApplicationError("OPERATION_EXPIRED", "The confirmed folder operation expired", 409);
      }
      await this.validateFolderScope(operation);
      for (const write of remaining) {
        if (this.lifetime.signal.aborted || this.activeSignal?.aborted) throw new ApplicationError("CANCELLED", "Request cancelled");
        operation.progress = { ...operation.progress, inFlight: true };
        this.store.saveFolderProgress(operation);
        try { await this.sendObject(write); }
        catch (error) {
          if (error instanceof ApplicationError && error.status && error.status >= 400 && error.status < 500) {
            operation.progress.inFlight = false;
            this.store.saveFolderProgress(operation);
          }
          throw error;
        }
        operation.progress = { completed: operation.progress.completed + 1, inFlight: false, status: "pending" };
        this.store.saveFolderProgress(operation, write);
      }
      await this.pull();
      await this.validateFolderScope(operation);
      operation.progress.status = "committed";
    } catch (error) {
      const code = operationCode(error);
      if (error instanceof ApplicationError && error.status === 401) {
        this.store.set("rejected", error.code);
        this.cipher?.dispose(); this.cipher = null;
        throw error;
      }
      if (isVersionMismatchError(error)) {
        this.cipher?.dispose(); this.cipher = null;
        throw error;
      }
      const retryable = ["NETWORK_UNAVAILABLE", "CANCELLED", "SYNC_RECONCILE_REQUIRED", "INVALID_RESPONSE"].includes(code);
      operation.progress = { ...operation.progress, status: retryable ? "pending" : "blocked",
        errorCode: code === "HTTP_409" ? "REVISION_CONFLICT" : code };
    }
    this.store.saveFolderProgress(operation);
    return folderReceipt(operation);
  }

  private async objectWrite(document: OpenDocument | OpenAttachment, baseRevision: number): Promise<ObjectWrite> {
    const { objectId, serverRevision: _revision, dirty: _dirty, serverTrashedAt: _trashedAt, ...payload } = document;
    const sealed = await this.cipher!.encryptObject(objectId, document.kind, baseRevision + 1, payload, this.store.object(objectId) ?? undefined);
    if (sealed.ciphertext.length > 2_000_000) throw new ApplicationError("NOTE_TOO_LARGE", "Encrypted note exceeds the API limit");
    return { objectId, objectType: document.kind, baseRevision, revision: baseRevision + 1, deleted: document.deleted,
      ...(document.kind === "attachment" ? { ownerNoteId: document.ownerNoteId } : {}), idempotencyKey: newOperationId(), ...sealed };
  }

  private async historyWrite(note: OpenDocument, captureKind: "manual" | "application-edit" = "application-edit", captureTime?: string): Promise<HistoryWrite> {
    const historyId = crypto.randomUUID();
    const capturedAt = captureTime ?? new Date().toISOString();
    const payload = { schemaVersion: 1, capturedAt, title: note.title, markdown: note.markdown, tags: note.tags,
      attachmentIds: note.attachmentIds, sourceUpdatedAt: note.updatedAt };
    const sealed = await this.cipher!.encryptJson(payload, historyAad(this.bootstrap!.userId, note.objectId, historyId, capturedAt, captureKind));
    const metadata = await this.cipher!.encryptJson({ schemaVersion: 1, name: "Before application edit", attachmentIds: note.attachmentIds },
      historyMetadataAad(this.bootstrap!.userId, note.objectId, historyId, capturedAt));
    return { historyId, capturedAt, captureKind, ...sealed, encryptionVersion: 1,
      metadataCiphertext: metadata.ciphertext, metadataNonce: metadata.nonce, metadataEncryptionVersion: 1,
      protected: false, attachmentIds: [], idempotencyKey: newOperationId() };
  }

  private async sendObject(object: ObjectWrite): Promise<number> {
    if (object.encryptionVersion === 2) {
      const pending = (object.bodyBlockIds ?? []).filter((id) => !this.store.bodyBlockUploaded(object.objectId, id));
      for (let offset = 0; offset < pending.length; offset += 16) {
        const blocks = pending.slice(offset, offset + 16).map((id) => {
          const block = this.store.bodyBlock(object.objectId, id);
          if (!block) throw new ApplicationError("BODY_BLOCK_MISSING", "Pending body block is missing");
          return block;
        });
        const accepted = await this.transport.json<{ accepted: string[] }>(`/notes/${object.objectId}/body-blocks/batch`, { method: "POST", body: JSON.stringify({ blocks }) }, this.activeSignal);
        if (!Array.isArray(accepted.accepted) || JSON.stringify(accepted.accepted) !== JSON.stringify(blocks.map((block) => block.blockId)))
          throw new ApplicationError("INVALID_RESPONSE", "Invalid body block acknowledgement");
        for (const block of blocks) this.store.markBodyBlockUploaded(object.objectId, block.blockId);
      }
    }
    const { objectId, revision: _revision, purged: _purged, bodyBlocks: _blocks, ...body } = object;
    const response = await this.transport.json<{ revision: number }>(`/objects/${objectId}`, { method: "PUT", body: JSON.stringify(body) }, this.activeSignal);
    if (response.revision !== object.revision) throw new ApplicationError("INVALID_RESPONSE", "Unexpected accepted revision");
    return response.revision;
  }

  private async flush(operation: Operation): Promise<MutationResult> {
    if (!operation.body) return operation.result;
    if ((!operation.body.recoveryConfirmed && operationExpired(operation.operationId)) || operationExpired((operation.body.recoveryConfirmed ? operation.body.conflict!.note : operation.body.note).idempotencyKey)) {
      const result = { ...operation.result, status: "pending" as const, errorCode: "OPERATION_EXPIRED" };
      this.store.saveOperation({ ...operation, result });
      return result;
    }
    try {
      const body = operation.body;
      let historyDeferred = false;
      if (body.forceConflict && !body.conflict) {
        body.conflict = await this.conflictDraft(body, body.archived); this.store.saveOperation(operation);
      }
      if (body.history && !body.conflict) {
        const { historyId, ...history } = body.history;
        try {
          await this.transport.json(`/notes/${body.note.objectId}/history/${historyId}`, { method: "POST", body: JSON.stringify(history) }, this.activeSignal);
        } catch (error) {
          if (!(error instanceof ApplicationError)) throw error;
          if (error.status === 413) historyDeferred = true;
          else if (error.status === 404) {
            body.conflict = await this.conflictDraft(body); this.store.saveOperation(operation);
          } else if (error.code === "HISTORY_CLEARED") {
            delete body.history; this.store.saveOperation(operation);
          } else throw error;
        }
      }
      if (!body.conflict) {
        try {
          const revision = body.noteCommitted ? body.note.revision : await this.sendObject(body.note);
          if (historyDeferred) {
            body.noteCommitted = true;
            operation.result = { ...operation.result, status: "pending", revision, errorCode: "HISTORY_QUOTA_EXCEEDED" };
            this.store.transaction(() => { this.store.putObject(body.note); this.store.saveOperation(operation); });
            this.store.set("historyPaused", true);
            return operation.result;
          }
          this.store.set("historyPaused", false);
          const result: MutationResult = { operationId: operation.operationId, objectId: body.note.objectId, revision, status: "committed" };
          this.store.complete(operation, result, [body.note]);
          return result;
        } catch (error) {
          if (!(error instanceof ApplicationError) || error.status !== 409 || ["OPERATION_EXPIRED", "SYNC_RECONCILE_REQUIRED", "BODY_BLOCK_MISSING", "BODY_CHUNKING_DISABLED"].includes(error.code)) throw error;
          body.conflict = await this.conflictDraft(body);
          operation.result.conflictNoteId = body.conflict.note.objectId;
          this.store.saveOperation(operation);
        }
      }
      for (const chunk of body.conflict.chunks) {
        await this.transport.request(`/attachments/${chunk.attachmentId}/chunks/${chunk.chunkIndex}`, { method: "PUT",
          body: ownedBuffer(fromB64(chunk.ciphertext)), headers: { "Content-Type": "application/octet-stream", "X-WebMD-Nonce": chunk.nonce,
            "X-WebMD-Total-Chunks": String(chunk.totalChunks), "X-WebMD-Encryption-Version": "1", "X-WebMD-Owner-Note": body.conflict.note.objectId, "X-WebMD-Idempotency-Key": chunk.idempotencyKey } }, this.activeSignal);
      }
      for (const attachment of body.conflict.attachments) await this.sendObject(attachment);
      const revision = await this.sendObject(body.conflict.note);
      if (body.conflict.history) {
        const { historyId, ...history } = body.conflict.history;
        await this.transport.json(`/notes/${body.conflict.note.objectId}/history/${historyId}`, { method: "POST", body: JSON.stringify(history) }, this.activeSignal);
      }
      const result: MutationResult = { operationId: operation.operationId, objectId: body.note.objectId, status: "conflict",
        conflictNoteId: body.conflict.note.objectId, revision, ...(body.conflict.missingAttachmentIds?.length ? { missingAttachmentIds: body.conflict.missingAttachmentIds } : {}) };
      // Read the current original before completing the local operation. A network
      // failure keeps the same persisted conflict graph and idempotency keys.
      let original: EncryptedObject | null;
      try { original = await this.transport.json<EncryptedObject>(`/objects/${body.note.objectId}`, {}, this.activeSignal); }
      catch (error) { if (!(error instanceof ApplicationError) || error.status !== 404) throw error; original = null; }
      if (original) await this.decryptObject(original);
      this.store.complete(operation, result, [body.conflict.note, ...body.conflict.attachments, ...(original ? [original] : [])], original ? undefined : body.note.objectId);
      return result;
    } catch (error) {
      if (error instanceof ApplicationError && error.status === 401) {
        this.store.set("rejected", error.code); this.cipher?.dispose(); this.cipher = null; throw error;
      }
      if (isVersionMismatchError(error)) {
        this.cipher?.dispose(); this.cipher = null; throw error;
      }
      operation.result = { ...operation.result, status: "pending", errorCode: operationCode(error) };
      this.store.saveOperation(operation);
      return operation.result;
    }
  }

  private async conflictDraft(body: PendingWrite, allowMissing = false): Promise<ConflictDraft> {
    const proposed = await this.decryptObject(body.note) as VaultDocument;
    const documents = await this.documents();
    const parentId = documents.some((entry) => entry.objectId === proposed.parentId && entry.kind === "folder" && !entry.deleted) ? proposed.parentId : null;
    const document = makeDocument(documents, "note", uniqueSiblingTitle(documents, `${proposed.title} (conflict)`, parentId), parentId, proposed.markdown);
    if (!body.conflictNoteId) {
      body.conflictNoteId = crypto.randomUUID();
      const operation = this.store.pending().find((entry) => entry.body?.note.idempotencyKey === body.note.idempotencyKey);
      if (operation) { operation.body = body; this.store.saveOperation(operation); }
    }
    document.objectId = body.conflictNoteId;
    Object.assign(document, { tags: proposed.tags, favorite: proposed.favorite, locked: proposed.locked, deleted: false });
    const sourceMap = new Map<string, OpenAttachment>();
    for (const object of body.sourceAttachments) {
      const source = await this.decryptObject(object);
      if (source.kind !== "attachment") throw new ApplicationError("INVALID_OBJECT", "Invalid conflict attachment");
      sourceMap.set(object.objectId, { ...source, objectId: object.objectId, serverRevision: object.revision, dirty: false });
    }
    const mappings = new Map<string, string>();
    const attachments: ObjectWrite[] = [];
    const chunks: ConflictDraft["chunks"] = [];
    const cloner = new AttachmentCloneService({
      resolveAttachment: (id) => sourceMap.get(id),
      readAttachment: async (source) => new Blob([await this.attachmentBytes(source.objectId, source, true)], { type: source.mime }),
      createAttachment: async (ownerNoteId, source, plaintext) => {
        const objectId = crypto.randomUUID();
        mappings.set(source.objectId.toLowerCase(), objectId);
        const encrypted = await encryptAttachmentBytes({ userId: this.bootstrap!.userId, attachmentId: objectId, ownerNoteId,
          originalName: source.originalName, mime: source.mime, data: await plaintext.arrayBuffer(), chunkSize: 1024 * 1024 });
        chunks.push(...encrypted.chunks.map((chunk) => ({ ...chunk, ciphertext: b64(new Uint8Array(chunk.ciphertext)), idempotencyKey: newOperationId() })));
        return { ...encrypted.metadata, objectId, serverRevision: 0, dirty: true };
      },
      persistAttachment: async (attachment) => { attachments.push(await this.objectWrite(attachment, 0)); return attachment; },
      removeAttachment: async () => {}
    });
    const graph = await cloner.clone({ sourceMarkdown: proposed.markdown, sourceAttachmentIds: proposed.attachmentIds, targetNoteId: document.objectId, allowMissing });
    document.markdown = graph.markdown;
    document.attachmentIds = graph.attachmentIds;
    let history: HistoryWrite | undefined;
    if (body.history) {
      const source = body.history;
      const payload = await this.cipher!.decryptJson<NoteHistoryPayload>(source.ciphertext, source.nonce,
        historyAad(this.bootstrap!.userId, body.note.objectId, source.historyId, source.capturedAt, source.captureKind));
      if (payload.schemaVersion !== 1 || payload.capturedAt !== source.capturedAt || typeof payload.markdown !== "string") throw new ApplicationError("INVALID_OBJECT", "Invalid retained history");
      const markdown = payload.markdown.replace(ATTACHMENT_URL_PATTERN, (reference, id: string) => mappings.has(id.toLowerCase()) ? `webmd-attachment:${mappings.get(id.toLowerCase())}` : reference);
      const recovered = { ...document, title: payload.title, markdown, tags: payload.tags, attachmentIds: attachmentReferences(markdown) };
      history = await this.historyWrite(recovered, source.captureKind, source.capturedAt);
    }
    return { note: await this.objectWrite(document, 0), history, attachments, chunks, missingAttachmentIds: graph.missingAttachmentIds };
  }

  private async attachmentBytes(id: string, metadata: VaultAttachment, offline: boolean, retried = false): Promise<ArrayBuffer> {
    const chunks: EncryptedAttachmentChunk[] = [];
    for (let index = 0; index < metadata.chunkCount; index++) {
      let chunk = this.store.chunk(id, index);
      if (!chunk) {
        if (offline) throw new ApplicationError("ATTACHMENT_NOT_CACHED", "Attachment is not available offline");
        const response = await this.transport.request(`/attachments/${id}/chunks/${index}`, {}, this.activeSignal);
        chunk = { attachmentId: id, chunkIndex: index, ciphertext: await response.arrayBuffer(), nonce: response.headers.get("X-WebMD-Nonce") ?? "",
          totalChunks: Number(response.headers.get("X-WebMD-Total-Chunks")), encryptionVersion: Number(response.headers.get("X-WebMD-Encryption-Version")) };
        if (chunk.ciphertext.byteLength > 1024 * 1024 + 16 || chunk.totalChunks !== metadata.chunkCount || chunk.encryptionVersion !== 1) throw new ApplicationError("INVALID_ATTACHMENT", "Invalid encrypted attachment chunk");
        this.store.putChunk(chunk);
      }
      chunks.push(chunk);
    }
    let bytes: ArrayBuffer;
    try { bytes = await decryptAttachmentBytes({ userId: this.bootstrap!.userId, attachmentId: id, metadata, chunks }); }
    catch {
      if (!offline && !retried) { this.store.removeChunks(id); return this.attachmentBytes(id, metadata, false, true); }
      throw new ApplicationError("INVALID_ATTACHMENT", "Attachment authentication failed");
    }
    if (detectImageMime(new Uint8Array(bytes)) !== metadata.mime) throw new ApplicationError("INVALID_ATTACHMENT", "Attachment image signature mismatch");
    return bytes;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.lifetime.abort();
    await this.queue;
    this.cipher?.dispose(); this.cipher = null;
    this.transport.dispose();
    this.options.applicationKey = "";
    this.store.close();
  }
}
