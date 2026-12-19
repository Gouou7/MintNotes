import { useWorkspaceServices } from "../session/workspaceServices";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useRef } from "react";
import { translateError, UserFacingError, type Translate } from "../../i18n";
import type { HistoryListItem, NoteHistoryPayload, OpenDocument, OpenAttachment, UiPreferences } from "../../types";
import { AttachmentCloneService } from "../attachmentClone";
import { createLocalAttachment, decryptAttachmentBlob } from "../attachments";
import { documentPatchChanges } from "../documentPatch";
import { derivedNoteLockState, effectiveEditorMode, isLockedNote } from "../noteLock";
import { NameReservations } from "../siblingNames";
import {
  compareDocuments,
  descendantsOf,
  nextManualOrder,
  reorderedSiblingBatch,
  resolveManualDropBeforeId,
  selectionRoots,
  siblingTitleExists,
  uniqueSiblingTitle
} from "../tree";
import { makeDocument } from "./documentFactory";
import type { useDocumentNavigation } from "./useDocumentNavigation";
import type { useObjectPersistence } from "./useObjectPersistence";
import type { useToastNotifications } from "./useToastNotifications";
import type { useVaultModel } from "./useVaultModel";
import type { useWorkspaceSelection } from "./useWorkspaceSelection";

export type CreateDocumentOptions = { focusName?: boolean; activate?: boolean };

interface Options {
  model: ReturnType<typeof useVaultModel>;
  ensureBody: (note: OpenDocument) => Promise<OpenDocument>;
  hasCompleteCatalog: () => Promise<boolean>;
  selection: ReturnType<typeof useWorkspaceSelection>;
  scheduleHistoryEdit: (before: OpenDocument, after: OpenDocument) => void;
  queueDocument: (document: OpenDocument, delay?: number, maxWait?: number) => void;
  t: Translate;
  nameDocuments: () => OpenDocument[];
  setSearch: Dispatch<SetStateAction<string>>;
  setExpanded: Dispatch<SetStateAction<Set<string>>>;
  persistObject: ReturnType<typeof useObjectPersistence>["persistObject"];
  beginTreeRename: (objectId: string) => void;
  applyDeferredActiveRemote: (objectId: string) => void;
  pendingTitleFocus: RefObject<string | null>;
  setEditorSessionId: Dispatch<SetStateAction<number>>;
  onNoteOpened?: (id: string) => void;
  requestPush: (kind?: "editor" | "structural") => void;
  nameReservations: RefObject<NameReservations>;
  userId: string;
  logoutStarted: RefObject<boolean>;
  serverSessionVerified: boolean;
  removePurgedLocal: (objectId: string, commitState?: boolean) => Promise<void>;
  showMessage: ReturnType<typeof useToastNotifications>["showMessage"];
  preferences: UiPreferences;
  titleDraft: string;
  flushDocument: (objectId: string) => Promise<void>;
  documentNavigation: ReturnType<typeof useDocumentNavigation>;
  historyPreview: { item: HistoryListItem; payload: NoteHistoryPayload; } | null;
  setRenamingDocumentId: Dispatch<SetStateAction<string | null>>;
}

/** 笔记创建、编辑、命名、移动、复制及附件归属。 */
export function useVaultDocuments(options: Options) {
  const services = useWorkspaceServices();
  const {
    model,
    selection,
    scheduleHistoryEdit,
    queueDocument,
    t,
    nameDocuments,
    setSearch,
    setExpanded,
    persistObject,
    beginTreeRename,
    applyDeferredActiveRemote,
    pendingTitleFocus,
    setEditorSessionId,
    onNoteOpened,
    requestPush,
    nameReservations,
    userId,
    logoutStarted,
    serverSessionVerified,
    removePurgedLocal,
    showMessage,
    preferences,
    titleDraft,
    flushDocument,
    documentNavigation,
    historyPreview,
    setRenamingDocumentId
  } = options;
  const { documentIndexRef, documentsRef, upsertDocument, attachmentIndexRef, upsertAttachment } = model;
  const { setSelectedIds, selectionAnchor, activeIdRef, activateDocument } = selection;

  const ready = async (note: OpenDocument) => {
    try { return note.bodyPending ? await options.ensureBody(note) : note; }
    catch { showMessage(t("storage.bodyFailed"), "warning"); return null; }
  };

  const pendingTitleSave = useRef<Promise<boolean>>(Promise.resolve(true));

  const patchDocument = (objectId: string, patch: Partial<OpenDocument>, delay = 500) => {
    const current = documentIndexRef.current.get(objectId);
    if (!current || current.bodyPending || isLockedNote(current) || !documentPatchChanges(current, patch)) return;
    const next = { ...current, ...patch, dirty: true };
    if (next.markdown !== current.markdown || next.title !== current.title) next.updatedAt = new Date().toISOString();
    scheduleHistoryEdit(current, next);
    queueDocument(next, delay);
  };

  const createDocument = async (kind: "note" | "folder", title: string, parentId: string | null, markdown = "", options: CreateDocumentOptions = {}) => {
    const defaultTitle = kind === "note" ? t("app.untitled") : t("app.newFolder");
    const documentTitle = uniqueSiblingTitle(nameDocuments(), title.trim() || defaultTitle, parentId);
    const document = makeDocument(documentsRef.current, kind, documentTitle, parentId, markdown);
    const activate = options.activate !== false;
    if (options.focusName) setSearch("");
    upsertDocument(document);
    if (activate) {
      setSelectedIds(new Set([document.objectId]));
      selectionAnchor.current = document.objectId;
    }
    if (kind === "folder") {
      const foldersToExpand = new Set([document.objectId]);
      let ancestorId = parentId;
      while (ancestorId) {
        foldersToExpand.add(ancestorId);
        ancestorId = documentIndexRef.current.get(ancestorId)?.parentId ?? null;
      }
      setExpanded((current) => new Set([...current, ...foldersToExpand]));
    }
    await persistObject(document);
    if (kind === "folder" && options.focusName) {
      beginTreeRename(document.objectId);
    }
    if (kind === "note" && activate) {
      const previousActiveId = activeIdRef.current;
      if (previousActiveId && previousActiveId !== document.objectId) applyDeferredActiveRemote(previousActiveId);
      if (options.focusName) pendingTitleFocus.current = document.objectId;
      activateDocument(document.objectId);
      setEditorSessionId((current) => current + 1);
      onNoteOpened?.(document.objectId);
    }
    requestPush("structural");
    return document.objectId;
  };

  const createNewDocument = (kind: "note" | "folder", parentId: string | null) => createDocument(
    kind,
    kind === "note" ? t("app.untitled") : t("app.newFolder"),
    parentId,
    "",
    { focusName: true }
  );

  const persistDocumentCopy = async (
    document: OpenDocument,
    sourceMarkdown: string,
    sourceAttachmentIds: readonly string[],
    options: { commitState?: boolean; allowMissing?: boolean; sourceAttachments?: OpenAttachment[] } = {}
  ): Promise<OpenDocument> => {
    document = nameReservations.current.reserve(documentsRef.current, document);
    const attachmentCloner = new AttachmentCloneService({
      resolveAttachment: (attachmentId) => options.sourceAttachments?.find((attachment) => attachment.objectId === attachmentId) ?? attachmentIndexRef.current.get(attachmentId),
      readAttachment: (attachment) => decryptAttachmentBlob(
        userId,
        attachment,
        () => !logoutStarted.current,
        serverSessionVerified, undefined, services
      ),
      createAttachment: (ownerNoteId, source, plaintext) => createLocalAttachment(
        userId,
        ownerNoteId,
        new File([plaintext], source.originalName, { type: source.mime }),
        () => !logoutStarted.current, services.cryptoClient
      ),
      persistAttachment: async (attachment) => {
        upsertAttachment(attachment);
        return attachment;
      },
      removeAttachment: (attachmentId) => removePurgedLocal(attachmentId)
    });
    let cloned: Awaited<ReturnType<AttachmentCloneService["clone"]>> | null = null;
    let persistedCopy = false;
    try {
      cloned = await attachmentCloner.clone({
        sourceMarkdown,
        sourceAttachmentIds,
        targetNoteId: document.objectId, allowMissing: options.allowMissing
      });
      const persisted = await persistObject({
        ...document,
        markdown: cloned.markdown,
        attachmentIds: cloned.attachmentIds,
        dirty: true
      }, options);
      if (logoutStarted.current) throw new DOMException("Inactive vault", "AbortError");
      if (cloned.missingAttachmentIds.length) showMessage(t("notice.recoveryMissingAttachments", { count: cloned.missingAttachmentIds.length }), "critical");
      persistedCopy = true;
      return persisted;
    } catch (error) {
      if (cloned) {
        await Promise.allSettled(cloned.attachments.map((attachment) => (
          removePurgedLocal(attachment.objectId)
        )));
      }
      throw error;
    } finally {
      if (!persistedCopy || options.commitState !== false) nameReservations.current.release(document.objectId);
    }
  };

  const moveDocuments = async (objectIds: string[], parentId: string | null, beforeId: string | null = null) => {
    const roots = selectionRoots(documentsRef.current, objectIds);
    if (!roots.length) return;
    let moving = roots.map((id) => documentsRef.current.find((entry) => entry.objectId === id)).filter(Boolean) as OpenDocument[];
    const movingTreeIds = new Set(roots.flatMap((id) => [...descendantsOf(documentsRef.current, id)]));
    if (parentId && movingTreeIds.has(parentId)) return showMessage(t("notice.batchMoveIntoDescendant"));
    const toMove = preferences.sortMode === "manual"
      ? reorderedSiblingBatch(documentsRef.current, roots, parentId, resolveManualDropBeforeId(documentsRef.current, movingTreeIds, parentId, beforeId)).map((change) => change.objectId)
      : roots;
    for (const id of toMove) {
      const entry = documentIndexRef.current.get(id);
      if (entry?.bodyPending && !await ready(entry)) return;
    }
    moving = roots.flatMap((id) => { const entry = documentIndexRef.current.get(id); return entry ? [entry] : []; });
    const conflict = nameReservations.current.claim(documentsRef.current, moving.map((entry) => ({ ...entry, parentId })));
    if (conflict) return showMessage(t("notice.batchMoveNameConflict", { title: conflict.title }));
    try {
      const changed: string[] = [];
      if (preferences.sortMode === "manual") {
        beforeId = resolveManualDropBeforeId(documentsRef.current, movingTreeIds, parentId, beforeId);
        for (const change of reorderedSiblingBatch(documentsRef.current, roots, parentId, beforeId)) {
          const document = documentIndexRef.current.get(change.objectId);
          if (document && (document.parentId !== change.parentId || document.manualOrder !== change.manualOrder)) {
            queueDocument({ ...document, ...change, dirty: true }, 0);
            changed.push(document.objectId);
          }
        }
      } else {
        for (const entry of moving) {
          const manualOrder = nextManualOrder(documentsRef.current, parentId);
          queueDocument({ ...entry, parentId, manualOrder, dirty: true }, 0);
          changed.push(entry.objectId);
        }
      }
      if (changed.length && parentId) setExpanded((current) => new Set(current).add(parentId));
      setSelectedIds(new Set(roots));
      selectionAnchor.current = roots[roots.length - 1] ?? null;
      for (const objectId of changed) await flushDocument(objectId);
      if (changed.length) requestPush("structural");
    } finally { for (const entry of moving) nameReservations.current.release(entry.objectId); }
  };

  const addAttachment = async (noteId: string, file: File) => {
    const editableNote = documentIndexRef.current.get(noteId);
    if (editableNote?.bodyPending) throw new UserFacingError("storage.bodyFailed");
    if (editableNote && isLockedNote(editableNote)) throw new UserFacingError("notice.noteLockedEdit", { title: editableNote.title });
    showMessage(t("notice.encryptingAttachment", { name: file.name }), "info");
    const attachment = await createLocalAttachment(userId, noteId, file, () => !logoutStarted.current, services.cryptoClient);
    upsertAttachment(attachment);
    const note = documentsRef.current.find((entry) => entry.objectId === noteId && entry.kind === "note");
    if (note) patchDocument(note.objectId, { attachmentIds: [...new Set([...note.attachmentIds, attachment.objectId])] }, 0);
    showMessage(t("notice.attachmentSaved", { name: attachment.originalName }), "info");
    requestPush("structural");
    return attachment;
  };

  const duplicateDocument = async (objectId: string, parentOverride?: string | null): Promise<string | null> => {
    const entry = documentsRef.current.find((note) => note.objectId === objectId);
    const source = entry && await ready(entry);
    if (!source) return null;
    if (source.kind === "folder") {
      const folderId = await createDocument("folder", `${source.title} ${t("app.copySuffix")}`, parentOverride === undefined ? source.parentId : parentOverride);
      const children = documentsRef.current.filter((entry) => entry.parentId === source.objectId && !entry.deleted).sort(compareDocuments("manual"));
      for (const child of children) await duplicateDocument(child.objectId, folderId);
      return folderId;
    }
    const parentId = parentOverride === undefined ? source.parentId : parentOverride;
    const title = uniqueSiblingTitle(nameDocuments(), `${source.title} ${t("app.copySuffix")}`, parentId);
    const copy = makeDocument(documentsRef.current, "note", title, parentId, source.markdown);
    copy.locked = derivedNoteLockState(source, "explicit-copy");
    const persisted = await persistDocumentCopy(copy, source.markdown, source.attachmentIds);
    const previousActiveId = activeIdRef.current;
    if (previousActiveId && previousActiveId !== persisted.objectId) applyDeferredActiveRemote(previousActiveId);
    activateDocument(persisted.objectId);
    onNoteOpened?.(persisted.objectId);
    setEditorSessionId((current) => current + 1);
    requestPush("structural");
    return persisted.objectId;
  };

  const duplicateDocuments = async (objectIds: string[]) => {
    const roots = selectionRoots(documentsRef.current, objectIds);
    if (roots.some((id) => documentIndexRef.current.get(id)?.kind === "folder") && !await options.hasCompleteCatalog()) {
      showMessage(t("storage.loadingCatalog"));
      return;
    }
    const included = new Set(roots.flatMap((id) => [...descendantsOf(documentsRef.current, id)]));
    for (const note of documentsRef.current) {
      if (included.has(note.objectId) && !note.deleted && note.bodyPending && !await ready(note)) return;
    }
    const created: string[] = [];
    for (const objectId of roots) {
      const id = await duplicateDocument(objectId);
      if (id) created.push(id);
    }
    if (created.length) {
      setSelectedIds(new Set(created));
      selectionAnchor.current = created[created.length - 1];
      showMessage(t("notice.copiesCreated", { count: created.length }), "info");
    }
  };

  const pinDocuments = async (objectIds: string[], pinned: boolean) => {
    for (const objectId of objectIds) {
      const entry = documentsRef.current.find((note) => note.objectId === objectId && !note.deleted);
      const target = entry && await ready(entry);
      if (target && target.favorite !== pinned) {
        queueDocument({ ...target, favorite: pinned, dirty: true }, 0);
        await flushDocument(objectId);
      }
    }
    requestPush("structural");
  };

  const updateDocumentTitle = async (objectId: string, value: string): Promise<boolean> => {
    const entry = documentsRef.current.find((note) => note.objectId === objectId);
    const target = entry && await ready(entry);
    if (!target) return false;
    if (isLockedNote(target)) {
      showMessage(t("notice.noteLockedEdit", { title: target.title }));
      return false;
    }
    const title = value.trim();
    if (!title) {
      showMessage(t("notice.nameRequired"));
      return false;
    }
    if (title === target.title) return true;
    if (siblingTitleExists(nameDocuments(), title, target.parentId, target.objectId)) {
      showMessage(t("notice.renameConflict", { title }));
      return false;
    }
    const next = { ...target, title, updatedAt: new Date().toISOString(), dirty: true };
    scheduleHistoryEdit(target, next);
    upsertDocument(next);
    await persistObject(next, {
      preserveUpdatedAt: true,
      commitState: () => documentIndexRef.current.get(objectId) === next
    });
    requestPush("structural");
    return true;
  };

  const commitDocumentTitle = (objectId: string, value: string): Promise<boolean> => {
    const next = pendingTitleSave.current
      .catch(() => false)
      .then(() => updateDocumentTitle(objectId, value));
    pendingTitleSave.current = next;
    return next;
  };

  const toggleNoteLock = async (noteId: string) => {
    const entry = documentIndexRef.current.get(noteId);
    const initial = entry && await ready(entry);
    if (!initial || initial.kind !== "note") return;
    try {
      if (noteId === activeIdRef.current && !isLockedNote(initial)) {
        const titleSaved = await commitDocumentTitle(noteId, titleDraft);
        if (!titleSaved) return;
        await flushDocument(noteId);
      }
      const current = documentIndexRef.current.get(noteId);
      if (!current || current.kind !== "note") return;
      const locked = !isLockedNote(current);
      if (noteId === activeIdRef.current) {
        documentNavigation.prepareModeChange(effectiveEditorMode(preferences.editorMode, { kind: "note", locked }));
      }
      await persistObject(
        { ...current, locked, dirty: true },
        { preserveUpdatedAt: true }
      );
      if (noteId === activeIdRef.current) setEditorSessionId((value) => value + 1);
      requestPush("structural");
      showMessage(
        locked
          ? t("notice.noteLocked", { title: current.title })
          : t("notice.noteUnlocked", { title: current.title }),
        "info"
      );
    } catch (error) {
      showMessage(translateError(error, t, "notice.noteLockFailed"), "critical");
    }
  };

  const toggleActiveNoteLock = async () => {
    const noteId = activeIdRef.current;
    if (!noteId || historyPreview) return;
    await toggleNoteLock(noteId);
  };

  const commitTreeRename = (objectId: string, value: string) => {
    setRenamingDocumentId((current) => current === objectId ? null : current);
    void commitDocumentTitle(objectId, value);
  };

  const renameDocument = (objectId: string) => beginTreeRename(objectId);

  return {
    patchDocument,
    createDocument,
    createNewDocument,
    persistDocumentCopy,
    moveDocuments,
    addAttachment,
    duplicateDocuments,
    pinDocuments,
    commitDocumentTitle,
    toggleNoteLock,
    toggleActiveNoteLock,
    commitTreeRename,
    renameDocument
  };
}
