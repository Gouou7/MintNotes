import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useConfirmation } from "../../components/Confirmation";
import { translateError, useI18n } from "../../i18n";
import type { OpenDocument, OutlineItem } from "../../types";
import { attachmentIdsIn, attachmentMarkdown, decryptAttachmentBlob } from "../attachments";
import { focusAndSelectName } from "../focusName";
import { isLockedNote } from "../noteLock";
import type { SettingsEntry } from "../SettingsPanel";
import { useWorkspaceServices } from "../session/workspaceServices";
import { NameReservations } from "../siblingNames";
import { useStorageStatus } from "../storage/useStorageStatus";
import { createHistorySync } from "./createHistorySync";
import { attachmentGraphSignature, useAttachmentUrls } from "./useAttachmentUrls";
import { useDocumentSaveQueue } from "./useDocumentSaveQueue";
import { useImportExport } from "./useImportExport";
import { useNoteEditorIntegration } from "./useNoteEditorIntegration";
import { useObjectPersistence } from "./useObjectPersistence";
import { useSiblingNameRepair } from "./useSiblingNameRepair";
import { readSyncEpoch } from "./syncReconciliation";
import { syncStatusDetailText, useSyncStatus, visibleSyncStatusText } from "./useSyncStatus";
import { useToastNotifications } from "./useToastNotifications";
import { useVaultBodies } from "./useVaultBodies";
import { useVaultDerivedView } from "./useVaultDerivedView";
import { useVaultDocuments } from "./useVaultDocuments";
import { useVaultHistory } from "./useVaultHistory";
import { useVaultHistoryActions } from "./useVaultHistoryActions";
import { useVaultLoad } from "./useVaultLoad";
import { useVaultModel } from "./useVaultModel";
import { useVaultPreferences } from "./useVaultPreferences";
import { useVaultProfile } from "./useVaultProfile";
import { useVaultSync } from "./useVaultSync";
import { useVaultTrash } from "./useVaultTrash";
import { useVaultTree } from "./useVaultTree";
import { useWorkspaceClose } from "./useWorkspaceClose";
import { useWorkspaceEditorMode } from "./useWorkspaceEditorMode";
import { useWorkspaceAutoLock } from "./useWorkspaceInteractions";
import { collectUnsavedNoteIds, useWorkspaceLifecycle } from "./useWorkspaceLifecycle";
import { useWorkspaceSelection } from "./useWorkspaceSelection";
import type { VaultAppProps } from "./VaultApp";

export function useWorkspaceControllers({
  user,
  endpoint,
  credential,
  serverSessionVerified,
  sessionVerifying = false,
  onLock,
  visible = true,
  registerClose
}: VaultAppProps, navigation?: {
  onNoteOpened: (id: string, linked?: boolean) => void;
  beforeWikiLink: () => void;
  onCloseOutline: () => void;
}) {
  const services = useWorkspaceServices();
  const confirmation = useConfirmation();
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const requestConfirmation: typeof confirmation.request = (options, signal) =>
    visibleRef.current ? confirmation.request(options, signal) : Promise.resolve(false);

  useEffect(() => {
    if (!visible) confirmation.cancel();
  }, [visible, confirmation.cancel]);

  const { formatDateTime, languagePreference, setLanguagePreference, t } = useI18n();
  const [displayName, setDisplayName] = useState(user.displayName);
  const model = useVaultModel();
  const {
    documents,
    documentsRef,
    documentIndexRef,
    attachments,
    attachmentsRef,
    attachmentIndexRef,
    upsertDocument,
    upsertAttachment
  } = model;

  const nameReservations = useRef(new NameReservations());
  const nameDocuments = () => [...documentsRef.current, ...nameReservations.current.documents()];

  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const selection = useWorkspaceSelection();
  const { activeId, selectedIds, setSelectedIds, selectionAnchor } = selection;

  const [editorSessionId, setEditorSessionId] = useState(0);
  const [titleDraft, setTitleDraft] = useState("");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [outlineOpen, setOutlineOpen] = useState(false);
  const closeOutline = () => {
    setOutlineOpen(false);
    navigation?.onCloseOutline();
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsEntry>();

  const searchInput = useRef<HTMLInputElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const pendingTitleFocus = useRef<string | null>(null);
  const attachmentInput = useRef<HTMLInputElement>(null);

  const historyCleanupRef = useRef<() => void>(() => {});
  const lifecycle = useWorkspaceLifecycle(serverSessionVerified, () => historyCleanupRef.current());
  const { logoutStarted, generation, serverSessionVerifiedRef } = lifecycle;

  const {
    status: syncStatus,
    setPhase: setSaveState,
    setSyncError,
    setUnavailable,
    markLocalFailure,
    markLocalSuccess
  } = useSyncStatus(serverSessionVerified, sessionVerifying);

  const sessionVerifyingRef = useRef(sessionVerifying);
  sessionVerifyingRef.current = sessionVerifying;
  const wasSessionVerifyingRef = useRef(sessionVerifying);
  useEffect(() => {
    const wasVerifying = wasSessionVerifyingRef.current;
    wasSessionVerifyingRef.current = sessionVerifying;
    if (!workspaceLoaded || serverSessionVerified) return;
    if (sessionVerifying) setSaveState("syncing");
    else if (wasVerifying) setUnavailable();
  }, [serverSessionVerified, sessionVerifying, setSaveState, setUnavailable, workspaceLoaded]);

  const { showMessage } = useToastNotifications(visible);

  const { preferences, setPreferences, setPreferencesLoaded } = useVaultPreferences({
    selection,
    languagePreference,
    logoutStarted,
    userId: user.id,
    setLanguagePreference,
    workspaceLoaded
  });

  const indexedActiveDocument = activeId ? documentIndexRef.current.get(activeId) : null;
  const selectedNote = indexedActiveDocument?.kind === "note" ? indexedActiveDocument : undefined;
  const hasCompleteCatalog = async () => workspaceLoaded && (!serverSessionVerifiedRef.current || Boolean(await readSyncEpoch(user.id)));
  const bodies = useVaultBodies({
    userId: user.id,
    model,
    enabled: workspaceLoaded && visible,
    active: selectedNote,
    online: serverSessionVerified,
    preferences,
    isActive: lifecycle.isActive
  });
  const activeDocument = selectedNote && !selectedNote.bodyPending ? selectedNote : null;
  const activeDocumentLocked = isLockedNote(activeDocument);

  // Forward-dispatch refs eliminate circular hook declaration dependencies.
  const syncBridgeRef = useRef<{
    requestPush: (kind?: "editor" | "structural") => void;
    applyDeferredActiveRemote: (id: string) => void;
    removePurgedLocal: (id: string, commit?: boolean) => Promise<void>;
  }>({
    requestPush: () => {},
    applyDeferredActiveRemote: () => {},
    removePurgedLocal: async () => {}
  });
  const treeBridgeRef = useRef<{
    beginTreeRename: (id: string) => void;
    setRenamingDocumentId: Dispatch<SetStateAction<string | null>>;
  }>({
    beginTreeRename: () => {},
    setRenamingDocumentId: () => {}
  });

  const requestPush = (kind: "editor" | "structural" = "editor") => syncBridgeRef.current.requestPush(kind);

  const objectPersistence = useObjectPersistence({
    userId: user.id,
    generation,
    isActive: lifecycle.isActive,
    canSynchronize: lifecycle.isOnline,
    setSaveState: (phase) => phase === "offline" ? setUnavailable() : setSaveState(phase),
    onPersistenceError: (objectId) => {
      markLocalFailure(objectId);
      showMessage(t("notice.localSaveFailed"), "critical");
    },
    onPersistenceSuccess: markLocalSuccess,
    upsertDocument,
    upsertAttachment,
    getServerRevision: (objectId) => documentIndexRef.current.get(objectId)?.serverRevision ?? attachmentIndexRef.current.get(objectId)?.serverRevision
  });

  const persistObject = objectPersistence.persistObject;

  const documentSaveQueue = useDocumentSaveQueue({
    isActive: lifecycle.isActive,
    getDocument: (objectId) => documentIndexRef.current.get(objectId),
    upsertDocument,
    persistDocument: async (document, isCurrent) =>
      persistObject(document, { commitState: isCurrent, preserveUpdatedAt: true }),
    onPersisted: () => requestPush("editor")
  });

  const flushDocument = async (objectId: string) => {
    await documentSaveQueue.flush(objectId);
    await objectPersistence.drain(objectId);
  };

  const queueDocument = (document: OpenDocument, delay = 500, maxWait = 5_000) => {
    documentSaveQueue.queue(document, delay, maxWait);
  };

  const history = useVaultHistory({
    model,
    selection,
    userId: user.id,
    generation,
    logoutStarted,
    serverSessionVerified,
    t,
    requestPush,
    showMessage,
    closeOutline,
    flushDocument,
    activeDocument,
    preferences
  });
  historyCleanupRef.current = history.clearHistorySessionTimers;

  const editorMode = useWorkspaceEditorMode({
    preferences,
    document: activeDocument,
    previewing: Boolean(history.historyPreview),
    onPreferences: setPreferences
  });

  const { effectiveMode, navigation: documentNavigation } = editorMode;

  const documentsController = useVaultDocuments({
    ensureBody: bodies.ensureBody,
    hasCompleteCatalog,
    model,
    selection,
    scheduleHistoryEdit: history.scheduleHistoryEdit,
    queueDocument,
    t,
    nameDocuments,
    setSearch,
    setExpanded,
    persistObject,
    beginTreeRename: (id) => treeBridgeRef.current.beginTreeRename(id),
    applyDeferredActiveRemote: (id) => syncBridgeRef.current.applyDeferredActiveRemote(id),
    pendingTitleFocus,
    setEditorSessionId,
    onNoteOpened: navigation?.onNoteOpened,
    requestPush,
    nameReservations,
    userId: user.id,
    logoutStarted,
    serverSessionVerified,
    removePurgedLocal: (id, commit) => syncBridgeRef.current.removePurgedLocal(id, commit),
    showMessage,
    preferences,
    titleDraft,
    flushDocument,
    documentNavigation,
    historyPreview: history.historyPreview,
    setRenamingDocumentId: (next) => treeBridgeRef.current.setRenamingDocumentId(next)
  });

  const { pushHistoryPending, pushHistoryMetadataPending } = createHistorySync({
    services,
    history,
    userId: user.id,
    logoutStarted,
    showMessage,
    t,
    generation,
    requestPush
  });

  const getUnsavedNoteIds = () => collectUnsavedNoteIds({
    pendingSaveIds: documentSaveQueue.pendingIds(),
    failedLocalObjectIds: syncStatus.failedLocalObjectIds,
    activeId: selection.activeIdRef.current,
    titleDraft,
    getDocument: (id) => documentIndexRef.current.get(id)
  });

  const sync = useVaultSync({
    setBodySyncBusy: bodies.setSyncBusy,
    endpointId: endpoint.id,
    hasUnsavedChanges: () => syncStatus.failedLocalObjectIds.size > 0 || Boolean(selection.activeIdRef.current && documentIndexRef.current.get(selection.activeIdRef.current)?.title !== titleDraft),
    model,
    selection,
    userId: user.id,
    showMessage,
    t,
    persistDocumentCopy: documentsController.persistDocumentCopy,
    generation,
    logoutStarted,
    documentSaveQueue,
    nameReservations,
    objectPersistence,
    pushHistoryPending,
    pushHistoryMetadataPending,
    serverSessionVerifiedRef,
    setUnavailable,
    setSaveState,
    setSyncError,
    workspaceLoaded,
    serverSessionVerified,
    finishHistorySession: history.finishHistorySession,
    flushDocument
  });
  syncBridgeRef.current = {
    requestPush: sync.requestPush,
    applyDeferredActiveRemote: sync.applyDeferredActiveRemote,
    removePurgedLocal: sync.removePurgedLocal
  };

  const storageStatus = useStorageStatus({
    userId: user.id,
    endpointId: endpoint.id,
    online: serverSessionVerified,
    detailed: settingsOpen && settingsInitialTab !== "trash",
    enabled: workspaceLoaded && !logoutStarted.current,
    notify: showMessage,
    getUnsavedCount: () => getUnsavedNoteIds().size
  });

  const { loading, loadFailure } = useVaultLoad({
    model,
    selection,
    userId: user.id,
    logoutStarted,
    languagePreference,
    setPreferences,
    setPreferencesLoaded,
    serverSessionVerifiedRef,
    sessionVerifyingRef,
    pullChanges: sync.pullChanges,
    showMessage,
    t,
    createDocument: documentsController.createDocument,
    setUnavailable,
    setSaveState,
    setSyncError,
    setWorkspaceLoaded,
    requestPush
  });

  const historyActions = useVaultHistoryActions({
    confirm: requestConfirmation,
    sessionVerified: () => visibleRef.current && !logoutStarted.current && serverSessionVerifiedRef.current,
    model,
    selection,
    history,
    activeDocument,
    flushDocument,
    formatDateTime,
    showMessage,
    t,
    userId: user.id,
    requestPush,
    serverSessionVerified,
    synchronize: sync.synchronize,
    nameDocuments,
    persistObject,
    setTitleDraft,
    setEditorSessionId,
    persistDocumentCopy: documentsController.persistDocumentCopy
  });

  const trash = useVaultTrash({
    ensureBody: bodies.ensureBody,
    hasCompleteCatalog,
    confirm: requestConfirmation,
    model,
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
    synchronize: sync.synchronize,
    userId: user.id,
    syncClientId: sync.syncClientId,
    removePurgedLocal: sync.removePurgedLocal
  });

  const { avatarUrl, updateAvatarUrl } = useVaultProfile({
    serverSessionVerified,
    userId: user.id
  });

  const noteEditor = useNoteEditorIntegration({
    document: activeDocument,
    previewing: Boolean(history.historyPreview),
    readOnly: editorMode.readOnly,
    findDocument: id => documentIndexRef.current.get(id),
    patchDocument: documentsController.patchDocument,
    saveImage: async (id, file) => {
      try {
        const attachment = await documentsController.addAttachment(id, file);
        return attachmentMarkdown(attachment.objectId, attachment.originalName);
      } catch (error) {
        showMessage(translateError(error, t, "notice.attachmentSaveFailed"), "critical");
        return null;
      }
    }
  });

  useEffect(() => setTitleDraft(activeDocument?.title ?? ""), [activeDocument?.objectId, activeDocument?.title]);

  useEffect(() => {
    if (!activeDocument || pendingTitleFocus.current !== activeDocument.objectId) return;
    const frame = window.requestAnimationFrame(() => {
      if (focusAndSelectName(titleInput.current)) pendingTitleFocus.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeDocument?.objectId, editorSessionId]);

  const displayedMarkdown = history.historyPreview?.payload.markdown ?? activeDocument?.markdown ?? "";

  const derived = useVaultDerivedView({
    documents,
    documentKey: history.historyPreview?.item.historyId ?? activeDocument?.objectId ?? "",
    markdown: displayedMarkdown,
    search,
    expanded,
    sortMode: preferences.sortMode
  });

  const activeAttachmentIds = useMemo(() => [...new Set([
    ...(history.historyPreview?.payload.attachmentIds ?? activeDocument?.attachmentIds ?? []),
    ...attachmentIdsIn(displayedMarkdown)
  ])], [activeDocument?.attachmentIds.join("|"), displayedMarkdown, history.historyPreview?.item.historyId]);

  const activeAttachmentSignature = useMemo(
    () => attachmentGraphSignature(activeAttachmentIds, attachmentIndexRef.current),
    [activeAttachmentIds.join("|"), attachments]
  );

  const attachmentUrlController = useAttachmentUrls({
    userId: user.id,
    activeDocumentId: activeDocument?.objectId ?? null,
    attachmentIds: activeAttachmentIds,
    signature: activeAttachmentSignature,
    attachments: attachmentsRef,
    isActive: lifecycle.isActive,
    allowNetwork: serverSessionVerified,
    onError: (error) => showMessage(translateError(error, t, "notice.attachmentLoadFailed"))
  });

  const tree = useVaultTree({
    model,
    selection,
    showMessage,
    t,
    setSearch,
    setExpanded,
    finishHistorySession: history.finishHistorySession,
    flushDocument,
    applyDeferredActiveRemote: sync.applyDeferredActiveRemote,
    setEditorSessionId,
    setHistoryPreview: history.setHistoryPreview,
    onNoteOpened: navigation?.onNoteOpened,
    beforeWikiLink: navigation?.beforeWikiLink,
    visibleTree: derived.visibleTree,
    activeDocument,
    documentNavigation,
    moveDocuments: documentsController.moveDocuments
  });
  treeBridgeRef.current = {
    beginTreeRename: tree.beginTreeRename,
    setRenamingDocumentId: tree.setRenamingDocumentId
  };

  const importExport = useImportExport({
    ensureBody: bodies.ensureBody,
    confirm: requestConfirmation,
    userId: user.id,
    getDocuments: () => documentsRef.current,
    getAttachments: () => attachmentsRef.current,
    reservations: nameReservations.current,
    isActive: lifecycle.isActive,
    beforeExport: async () => {
      if (!await hasCompleteCatalog()) throw new Error("The note catalog is incomplete");
      const id = selection.activeIdRef.current;
      const selected = id && documentIndexRef.current.get(id);
      if (id && selected && !selected.bodyPending) {
        if (selected.title !== titleDraft && !await documentsController.commitDocumentTitle(id, titleDraft)) throw new Error("Export title is not saved");
        await flushDocument(id);
      }
      await documentSaveQueue.flushAll();
      await objectPersistence.drainAll();
    },
    readAttachment: (attachment, isActive, signal) => decryptAttachmentBlob(user.id, attachment, isActive, serverSessionVerifiedRef.current, signal, services),
    publish: (document, importedAttachments) => {
      for (const attachment of importedAttachments) upsertAttachment(attachment);
      upsertDocument(document);
      requestPush("structural");
    },
    onImported: async (id) => { await tree.selectDocument(id); },
    onResult: () => setSettingsOpen(false),
    notify: showMessage,
    t
  });

  useSiblingNameRepair({
    documents,
    enabled: workspaceLoaded && !logoutStarted.current,
    getDocuments: () => documentsRef.current,
    queueDocument,
    onRepair: (count) => showMessage(t("transfer.namesRepaired", { count }), "info")
  });

  const closingWorkspace = useWorkspaceClose({
    cancelConfirmation: confirmation.cancel,
    logoutStarted,
    importExport,
    finishHistorySession: history.finishHistorySession,
    documentSaveQueue,
    objectPersistence,
    showMessage,
    t,
    stopSync: () => { bodies.stop(); sync.stopSync(); },
    registerClose
  });

  useWorkspaceAutoLock({
    minutes: credential?.autoLockMinutes,
    userId: user.id,
    endpointId: endpoint.id,
    onLock: () => onLock("idle")
  });

  const jumpToHeading = (item: OutlineItem) => {
    documentNavigation.jumpToHeading(item);
    closeOutline();
  };

  const openSettings = (tab: SettingsEntry = "general") => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  };

  const closeSettings = () => {
    setSettingsOpen(false);
    setSettingsInitialTab(undefined);
  };

  const hasLocalSaveFailure = syncStatus.failedLocalObjectIds.size > 0;
  const statusLabel = visibleSyncStatusText(syncStatus, t);
  const statusDetail = syncStatusDetailText(syncStatus, t);
  const saveScopes = [...syncStatus.failedLocalObjectIds].map((id) => `save:${id}`);
  const diagnosticScopes = hasLocalSaveFailure ? saveScopes
    : syncStatus.visible === "error" ? ["sync-prepare", "sync-upload", "sync-pull", "sync-integrity"] : [];
  const statusDiagnostic = diagnosticScopes.flatMap((scope) => services.diagnostics?.recentIncident(scope) ?? [])
    .sort((a, b) => b.lastAt - a.lastAt)[0];

  return {
    confirmation,
    displayName,
    setDisplayName,
    model,
    selection,
    editorSessionId,
    titleDraft,
    setTitleDraft,
    search,
    setSearch,
    expanded,
    setExpanded,
    outlineOpen,
    setOutlineOpen,
    closeOutline,
    flushDocument,
    settingsOpen,
    settingsInitialTab,
    openSettings,
    closeSettings,
    searchInput,
    titleInput,
    attachmentInput,
    syncStatus,
    hasLocalSaveFailure,
    statusLabel,
    statusDetail,
    statusDiagnostic,
    loadDiagnostic: services.diagnostics?.recentIncident("workspace-load")?.failure,
    showMessage,
    preferences,
    setPreferences,
    selectedNote,
    activeDocument,
    activeDocumentLocked,
    bodies,
    history,
    historyActions,
    editorMode,
    effectiveMode,
    documentNavigation,
    documentsController,
    sync,
    storageStatus,
    loading,
    loadFailure,
    trash,
    avatarUrl,
    updateAvatarUrl,
    noteEditor,
    derived,
    attachmentUrls: attachmentUrlController.urls,
    attachmentsLoading: attachmentUrlController.loading,
    tree,
    importExport,
    closingWorkspace,
    jumpToHeading
  };
}

export type WorkspaceControllers = ReturnType<typeof useWorkspaceControllers>;
