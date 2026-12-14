import { useWorkspaceServices } from "../session/workspaceServices";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useRef, useState } from "react";
import type { RequestConfirmation } from "../../components/Confirmation";
import { translateError, UserFacingError, type Translate } from "../../i18n";
import type { OpenDocument } from "../../types";
import { NameReservations } from "../siblingNames";
import { descendantsOf, lockedNoteInSelection, selectionRoots } from "../tree";
import { readSyncEpoch } from "./syncReconciliation";
import { hasPendingLocalObjectGraph } from "./localPurge";
import type { useDocumentSaveQueue } from "./useDocumentSaveQueue";
import type { useObjectPersistence } from "./useObjectPersistence";
import type { useToastNotifications } from "./useToastNotifications";
import type { useVaultModel } from "./useVaultModel";
import type { useWorkspaceSelection } from "./useWorkspaceSelection";

interface Options {
  confirm: RequestConfirmation;
  model: ReturnType<typeof useVaultModel>;
  ensureBody?: (note: OpenDocument) => Promise<OpenDocument>;
  hasCompleteCatalog?: () => Promise<boolean>;
  selection: ReturnType<typeof useWorkspaceSelection>;
  showMessage: ReturnType<typeof useToastNotifications>["showMessage"];
  t: Translate;
  nameReservations: RefObject<NameReservations>;
  persistObject: ReturnType<typeof useObjectPersistence>["persistObject"];
  setEditorSessionId: Dispatch<SetStateAction<number>>;
  requestPush: (kind?: "editor" | "structural") => void;
  serverSessionVerified: boolean;
  documentSaveQueue: ReturnType<typeof useDocumentSaveQueue>;
  objectPersistence: ReturnType<typeof useObjectPersistence>;
  synchronize: () => Promise<void>;
  userId: string;
  syncClientId: RefObject<string>;
  removePurgedLocal: (objectId: string, commitState?: boolean) => Promise<void>;
}

/** 回收站、附件墓碑与永久清除。 */
export function useVaultTrash(options: Options) {
  const { transport: { api } } = useWorkspaceServices();
  const {
    model,
    confirm,
    selection,
    showMessage,
    t,
    nameReservations,
    persistObject,
    setEditorSessionId,
    requestPush,
    serverSessionVerified,
    documentSaveQueue,
    objectPersistence,
    synchronize,
    userId,
    syncClientId,
    removePurgedLocal
  } = options;
  const { documentsRef, attachmentsRef } = model;
  const { activeIdRef, activateDocument, setSelectedIds, selectionAnchor } = selection;

  const [purging, setPurging] = useState(false);
  const purgingRef = useRef(false);
  const sessionVerified = useRef(serverSessionVerified);
  sessionVerified.current = serverSessionVerified;

  const setDeletedMany = async (objectIds: string[], deleted: boolean) => {
    const roots = selectionRoots(documentsRef.current, objectIds);
    if (deleted) {
      const locked = lockedNoteInSelection(documentsRef.current, roots);
      if (locked) {
        showMessage(t("notice.lockedTrashBlocked", { title: locked.title }));
        return;
      }
    }
    const ids = new Set(roots.flatMap((objectId) => [...descendantsOf(documentsRef.current, objectId)]));
    if (!ids.size) return;
    try {
      for (const document of documentsRef.current) if (ids.has(document.objectId) && document.bodyPending) {
        if (!options.ensureBody) throw new UserFacingError("storage.bodyFailed");
        await options.ensureBody(document);
      }
    } catch { showMessage(t("storage.bodyFailed"), "warning"); return; }
    const restoredItem = !deleted && roots.length === 1
      ? documentsRef.current.find((entry) => entry.objectId === roots[0] && entry.deleted)
      : undefined;
    if (!deleted) {
      const restoring = documentsRef.current.filter((entry) => ids.has(entry.objectId));
      const conflict = nameReservations.current.claim(documentsRef.current, restoring.map((entry) => ({ ...entry, deleted: false })));
      if (conflict) return showMessage(t("notice.restoreNameConflict", { title: conflict.title }));
    }
    try {
      const noteIds = new Set([...ids].filter((id) => documentsRef.current.find((entry) => entry.objectId === id)?.kind === "note"));
      const ownedAttachments = attachmentsRef.current.filter((entry) => noteIds.has(entry.ownerNoteId));
      const trashedAt = deleted ? new Date().toISOString() : null;
      for (const id of ids) {
        const document = documentsRef.current.find((entry) => entry.objectId === id);
        if (document && document.deleted !== deleted) {
          // Use the local deletion time until the server supplies its timestamp.
          await persistObject({ ...document, deleted, serverTrashedAt: trashedAt, dirty: true }, { preserveUpdatedAt: true });
        }
      }
      for (const attachment of ownedAttachments) await persistObject({ ...attachment, deleted, dirty: true });
      if (deleted && ids.has(activeIdRef.current ?? "")) {
        activateDocument(null);
        setEditorSessionId((current) => current + 1);
      }
      setSelectedIds((current) => new Set([...current].filter((id) => !ids.has(id))));
      if (selectionAnchor.current && ids.has(selectionAnchor.current)) selectionAnchor.current = null;
      requestPush("structural");
      if (restoredItem) showMessage(t("notice.itemRestored", { title: restoredItem.title }), "info");
    } finally {
      if (!deleted) for (const id of ids) nameReservations.current.release(id);
    }
  };

  const purgeTargets = (objectIds: string[] | null) => {
    const documentIds = objectIds === null
      ? new Set(documentsRef.current.filter((entry) => entry.deleted).map((entry) => entry.objectId))
      : new Set(selectionRoots(documentsRef.current, objectIds).flatMap((objectId) => [...descendantsOf(documentsRef.current, objectId)]));
    const documents = documentsRef.current.filter((entry) => documentIds.has(entry.objectId) && entry.deleted);
    const noteIds = new Set(documents.filter((entry) => entry.kind === "note").map((entry) => entry.objectId));
    const targets = [
      ...documents,
      ...attachmentsRef.current.filter((entry) => noteIds.has(entry.ownerNoteId) || (objectIds === null && entry.deleted))
    ];
    return { noteIds, targets };
  };
  const targetVersion = (objectIds: string[] | null) => JSON.stringify(purgeTargets(objectIds).targets
    .map((entry) => [entry.objectId, entry.serverRevision]).sort());

  const requestPurgeDocuments = async (objectIds: string[]) => {
    const roots = selectionRoots(documentsRef.current, objectIds);
    const targets = roots.map((id) => documentsRef.current.find((entry) => entry.objectId === id && entry.deleted)).filter(Boolean) as OpenDocument[];
    if (!targets.length) return;
    const singleNote = targets.length === 1 && targets[0].kind === "note";
    const label = targets.length === 1
      ? t("notice.purgeSingleLabel", { title: targets[0].title || t("app.untitled") })
      : t("notice.purgeMultipleLabel", { count: targets.length });
    const epoch = await readSyncEpoch(userId);
    if (!epoch) return showMessage(t("notice.purgeWaitSync"));
    const version = targetVersion(roots);
    const action = t("settings.permanentDelete");
    if (await confirm({
      title: t(singleNote ? "notice.purgeNoteTitle" : "notice.purgeItemsTitle"),
      message: t(singleNote ? "notice.purgeNoteConfirm" : "notice.purgeConfirm"),
      details: t("notice.purgeTarget", { label }),
      action,
      destructive: true
    })) await purgeTrash(roots, version, epoch);
  };

  const requestClearTrash = async () => {
    if (options.hasCompleteCatalog && !await options.hasCompleteCatalog()) return showMessage(t("storage.loadingCatalog"));
    if (!documentsRef.current.some((entry) => entry.deleted) && !attachmentsRef.current.some((entry) => entry.deleted)) return;
    const epoch = await readSyncEpoch(userId);
    if (!epoch) return showMessage(t("notice.purgeWaitSync"));
    const version = targetVersion(null);
    const action = t("settings.clearTrash");
    if (await confirm({ title: action, message: t("notice.clearTrashConfirm"), action, destructive: true })) await purgeTrash(null, version, epoch);
  };

  const purgeTrash = async (objectIds: string[] | null, confirmedVersion?: string, confirmedEpoch?: string) => {
    if (purgingRef.current) return;
    if (!sessionVerified.current) return showMessage(t("notice.purgeOnlineOnly"));
    if (confirmedVersion !== undefined && targetVersion(objectIds) !== confirmedVersion) return showMessage(t("notice.purgeTargetsChanged"));
    purgingRef.current = true;
    setPurging(true);
    try {
      const epoch = await readSyncEpoch(userId);
      if (!epoch || (confirmedEpoch && confirmedEpoch !== epoch) || (confirmedVersion !== undefined && targetVersion(objectIds) !== confirmedVersion)) throw new UserFacingError("notice.purgeTargetsChanged");
      const { noteIds, targets } = purgeTargets(objectIds);
      if (!targets.length) return;
      const targetIds = new Set(targets.map((entry) => entry.objectId));
      const perform = async () => {
        const currentTargets = targets.map((target) => documentsRef.current.find((r) => r.objectId === target.objectId) ?? attachmentsRef.current.find((r) => r.objectId === target.objectId));
        if (currentTargets.some((r, index) => !r || (!r.deleted && !(r.kind === "attachment" && noteIds.has(r.ownerNoteId))) || r.dirty || r.serverRevision !== targets[index].serverRevision)) throw new UserFacingError("notice.purgeWaitSync");
        if (
          targets.some((entry) => entry.dirty || entry.serverRevision < 1 || documentSaveQueue.hasPending(entry.objectId))
          || await hasPendingLocalObjectGraph(userId, targetIds)
        ) {
          throw new UserFacingError("notice.purgeWaitSync");
        }
        const requests = targets.filter((entry) => entry.kind !== "attachment" || !noteIds.has(entry.ownerNoteId));
        for (let offset = 0; offset < requests.length; offset += 1000) {
          await api("/api/objects/purge", {
            method: "POST",
            headers: { "X-WebMD-Sync-Client": syncClientId.current, "X-WebMD-Sync-Epoch": epoch },
            body: JSON.stringify({ objects: requests.slice(offset, offset + 1000).map((entry) => ({ objectId: entry.objectId, baseRevision: entry.serverRevision })) })
          });
        }
        for (const entry of targets) await removePurgedLocal(entry.objectId);
      };
      const ids = [...targetIds].sort();
      const locked = (index: number): Promise<void> => index === ids.length ? perform()
        : objectPersistence.coordinate(ids[index], () => locked(index + 1));
      await locked(0);
      showMessage(t("notice.purgeComplete"), "info");
      requestPush("structural");
    } catch (error) {
      showMessage(translateError(error, t, "notice.purgeFailed"), "critical");
    } finally {
      purgingRef.current = false;
      setPurging(false);
    }
  };

  return { purging, setDeletedMany, requestPurgeDocuments, requestClearTrash, purgeTrash };
}
