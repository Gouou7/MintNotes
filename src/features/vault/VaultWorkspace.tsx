import { Button } from "@/components/ui/button";
import { DialogPresence } from "@/components/ui/dialog-presence";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Sidebar, SidebarContent } from "@/components/ui/sidebar";
import { Calendar, CheckCircle2, ClipboardList, Clock, CloudUpload, Copy, History as HistoryIcon, Pin, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { AppIcon } from "../../components/AppIcon";
import { DialogContainer } from "../../components/AppDialog";
import { Confirmation } from "../../components/Confirmation";
import { HistoryPanel } from "../../components/HistoryPanel";
import { PaneResizer } from "../../components/PaneResizer";
import { consumePendingRecoveryRotate } from "../recoveryKey";
import { requiresDeviceUnlock } from "../../crypto/deviceUnlock";
import { MarkdownEditor } from "../../editor/product/MarkdownEditor";
import { ReadingEditor } from "../../editor/product/ReadingEditor";
import { useI18n } from "../../i18n";
import { DEFAULT_FONT_SIZE } from "../appearance";
import { canDeleteHistory } from "../history";
import { DiagnosticCopyButton } from "../diagnostics/DiagnosticCopyButton";
import { ImportResultPanel } from "../ImportResultPanel";
import { formatNoteTime } from "../noteTime";
import { SettingsPanelDialog, useSettingsPanelPreload } from "../SettingsPanelDialog";
import { useMediaQuery } from "../useMediaQuery";
import { focusEditorFromTitle } from "./editorFocus";
import { MobileNotePreview } from "./MobileNotePreview";
import { useMobilePagePresence, useMobileWorkspace, type MobileWorkspaceEvents } from "./useMobileWorkspace";
import { NotePaneLayout } from "./NotePaneLayout";
import { EmptyEditor, NoteToolbar } from "./NoteToolbar";
import { ShortcutsHelpDialog } from "../WorkspaceShortcutList";
import { QuickSwitcher } from "./QuickSwitcher";
import { useWorkspaceControllers } from "./useWorkspaceControllers";
import { handleTreeKeyDown, useWorkspaceShortcuts } from "./useWorkspaceShortcuts";
import type { VaultAppProps } from "./VaultApp";
import { TreeLevel, TreeNoteLock, TreeRowMenu, type TreeMenuActions } from "./VaultTree";
import { WorkspacePanelHeader, WorkspaceSidebar } from "./WorkspaceChrome";
import { WorkspaceControllersProvider } from "./WorkspaceControllersContext";
import { WorkspaceDrawer } from "./WorkspaceDrawer";
import { WorkspaceOutline } from "./WorkspaceOutline";

const TREE_WIDTH_MIN = 220;
const TREE_WIDTH_MAX = 420;
const OUTLINE_WIDTH_MIN = 200;
const OUTLINE_WIDTH_MAX = 420;

export function VaultWorkspace(props: VaultAppProps) {
  const {
    user,
    endpoint,
    credential,
    serverSessionVerified,
    onLoadingChange,
    onCredentialChange,
    onDisplayNameChange,
    onUsernameChange,
    onLock,
    onLogout,
    renderAccountSwitcher,
    visible = true
  } = props;
  const shell = useRef<HTMLDivElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const compactTree = useMediaQuery("(max-width: 720px)");
  const compactRight = useMediaQuery("(max-width: 1100px)");
  const { t } = useI18n();
  const [shortcutDialog, setShortcutDialog] = useState<"switcher" | "help" | null>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const [diagnosticFocusId, setDiagnosticFocusId] = useState<string>();
  const [pendingRecoveryRotate, setPendingRecoveryRotate] = useState(false);

  const mobileEvents = useRef<MobileWorkspaceEvents>(null);
  const controllers = useWorkspaceControllers(props, {
    onNoteOpened: (id, linked) => mobileEvents.current?.onNoteOpened(id, linked),
    beforeWikiLink: () => mobileEvents.current?.beforeWikiLink(),
    onCloseOutline: () => mobileEvents.current?.onCloseOutline()
  });
  const {
    confirmation,
    displayName,
    setDisplayName,
    model: { documents, documentIndexRef },
    selection: { activeId, selectedIds, setSelectedIds, selectionAnchor },
    editorSessionId,
    titleDraft,
    setTitleDraft,
    search,
    setSearch,
    setExpanded,
    outlineOpen: desktopOutlineOpen,
    setOutlineOpen,
    closeOutline,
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
    loadDiagnostic,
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
    attachmentUrls,
    attachmentsLoading,
    tree,
    importExport,
    closingWorkspace,
    jumpToHeading
  } = controllers;

  const waitingForNote = Boolean(selectedNote?.bodyPending && bodies.online && !bodies.activeFailed);
  useSettingsPanelPreload(visible && !closingWorkspace && !loading && !loadFailure && !waitingForNote);

  const showLoading = loading && !documents.length;
  const mobile = useMobileWorkspace(shell, compactTree && visible && !closingWorkspace && !showLoading && !loadFailure, controllers, mobileEvents);
  const mobilePage = mobile.page.kind;
  const outlineOpen = compactTree ? mobilePage === "outline" : desktopOutlineOpen;
  const mobileSettings = compactTree && mobile.hasSettings;
  const mobileTrash = compactTree && mobilePage === "trash";
  const keepMobileSettings = useMobilePagePresence(mobileSettings);
  const keepMobileTrash = useMobilePagePresence(mobileTrash);
  const focusHomeSearch = useRef(false);
  useLayoutEffect(() => {
    if (!compactTree || mobilePage !== "home" || !focusHomeSearch.current) return;
    focusHomeSearch.current = false;
    searchInput.current?.focus();
  }, [compactTree, mobilePage, searchInput]);
  const openWorkspaceSettings = (tab: "general" | "trash") => {
    if (!compactTree) openSettings(tab);
    else if (tab === "trash") mobile.open({ kind: "trash" });
    else mobile.open({ kind: "settings" });
  };
  const openDiagnostic = (id: string) => {
    setStatusOpen(false);
    if (compactTree) mobile.open({ kind: "settings", diagnosticFocusId: id });
    else {
      setDiagnosticFocusId(id);
      openSettings("diagnostics");
    }
  };
  const openOutline = () => {
    if (compactTree) mobile.open({ kind: "outline" });
    else if (compactRight) setOutlineOpen(true);
    else setPreferences({ ...preferences, outlineCollapsed: false });
  };

  useWorkspaceShortcuts({
    enabled: visible && !closingWorkspace && !settingsOpen && !mobileSettings && !mobileTrash && !confirmation.current,
    onQuickSwitch: () => setShortcutDialog((current) => current === "switcher" ? null : "switcher"),
    onFocusSearch: () => {
      if (compactTree && mobilePage !== "home") {
        focusHomeSearch.current = mobile.goHome();
        return;
      }
      if (!compactTree && preferences.treeCollapsed) setPreferences({ ...preferences, treeCollapsed: false });
      window.requestAnimationFrame(() => searchInput.current?.focus());
    },
    onCreateNote: () => { void documentsController.createNewDocument("note", null); },
    onToggleSource: () => { if (activeDocument && !history.historyPreview) editorMode.toggleSource(); },
    onToggleReadOnly: () => { if (activeDocument && !history.historyPreview && !activeDocumentLocked) editorMode.toggleReadOnly(); },
    onShowShortcuts: () => setShortcutDialog((current) => current === "help" ? null : "help")
  });

  useLayoutEffect(() => onLoadingChange(showLoading), [onLoadingChange, showLoading]);

  useEffect(() => {
    if (!visible || closingWorkspace || loading || !serverSessionVerified) return;
    if (consumePendingRecoveryRotate(user.username)) {
      setPendingRecoveryRotate(true);
      if (compactTree) mobile.open({ kind: "settings" });
      else openSettings("account");
    }
  }, [closingWorkspace, compactTree, loading, mobile, openSettings, serverSessionVerified, user.username, visible]);

  if (showLoading) return null;
  if (loadFailure) {
    return <main className="loading-shell"><p role="alert">{loadFailure}</p>
      {loadDiagnostic && <DiagnosticCopyButton event={loadDiagnostic} />}
    </main>;
  }

  const menuActions: TreeMenuActions = {
    selection: (entry) => selectedIds.has(entry.objectId) ? documents.filter((document) => selectedIds.has(document.objectId)) : [entry],
    documents,
    onRename: documentsController.renameDocument,
    onToggleLock: documentsController.toggleNoteLock,
    onCreate: documentsController.createNewDocument,
    onDuplicate: documentsController.duplicateDocuments,
    onExport: importExport.exportDocuments,
    onPin: documentsController.pinDocuments,
    onDelete: (ids) => trash.setDeletedMany(ids, true),
    onRestore: (ids) => trash.setDeletedMany(ids, false),
    onPurge: trash.requestPurgeDocuments
  };

  const layoutStyle = {
    "--tree-width": `${preferences.treeWidth}px`,
    "--outline-width": `${preferences.outlineWidth}px`,
    "--font-adjust": `${preferences.fontSize - DEFAULT_FONT_SIZE}px`
  } as CSSProperties;

  const inRightDrawer = compactRight && outlineOpen;
  const confirmDialog = visible && <Confirmation current={confirmation.current} />;
  const settingsEntry = settingsOpen ? settingsInitialTab ?? "general" : null;
  const renderSettings = (
    initialTab: NonNullable<typeof settingsEntry>,
    pagePosition?: "front" | "previous" | "offscreen",
    focusDiagnostic?: string
  ) => <SettingsPanelDialog
        initialTab={pendingRecoveryRotate && initialTab === "general" ? "account" : initialTab}
        initialRecoveryRotate={pendingRecoveryRotate}
        onRecoveryRotateHandled={() => setPendingRecoveryRotate(false)}
        diagnosticFocusId={focusDiagnostic}
        confirmationDialog={(pagePosition ? pagePosition === "front" : settingsOpen) ? confirmDialog : null}
        pagePosition={pagePosition}
        onPageDismissibleChange={pagePosition && initialTab !== "trash" ? mobile.setSettingsDismissible : undefined}
        onOpenTrashPage={pagePosition ? () => mobile.open({ kind: "trash" }) : undefined}
        storageStatus={storageStatus}
        user={{ ...user, displayName }}
        noteBodies={{
          total: documents.filter((entry) => entry.kind === "note").length,
          ready: documents.filter((entry) => entry.kind === "note" && !entry.bodyPending).length,
          catalogLoading: loading
        }}
        endpoint={endpoint}
        credential={credential}
        serverSessionVerified={serverSessionVerified}
        onCredentialChange={onCredentialChange}
        preferences={preferences}
        onPreferences={setPreferences}
        onClose={pagePosition ? mobile.back : closeSettings}
        onLogout={onLogout}
        onImport={importExport.handleImport}
        onExport={() => importExport.exportRoot(null)}
        onDisplayName={(name) => { setDisplayName(name); onDisplayNameChange(name); }}
        onUsername={onUsernameChange}
        avatarUrl={avatarUrl}
        onAvatarChange={updateAvatarUrl}
        trashItems={derived.trashItems}
        purging={trash.purging}
        onRestoreTrash={(id) => trash.setDeletedMany([id], false)}
        onPurgeTrash={(id) => trash.requestPurgeDocuments([id])}
        onClearTrash={trash.requestClearTrash}
        historySettings={history.historySettings}
        onHistorySettings={history.applyHistorySettings}
        onRefreshHistorySettings={history.refreshHistorySettings}
        onClearHistory={historyActions.clearAllHistory}
        onNotify={showMessage}
      />;

  const activeHistoryPreview = history.historyPreview;
  const pendingSyncTotal = storageStatus.local.objects + storageStatus.local.attachments + storageStatus.local.history;

  return (
    <WorkspaceControllersProvider value={controllers}>
      <div
        ref={shell}
        inert={closingWorkspace}
        data-mobile-route={compactTree ? mobilePage : undefined}
        className={`app-shell ${outlineOpen ? "outline-open" : ""} ${settingsOpen ? "settings-open" : ""} ${preferences.treeCollapsed ? "tree-collapsed" : ""} ${preferences.outlineCollapsed ? "outline-collapsed" : ""}`}
        style={layoutStyle}
      >
        <input
          ref={importInput}
          type="file"
          accept=".md,.markdown,.txt,.zip,text/markdown,text/plain,application/zip"
          multiple
          hidden
          onChange={(event) => {
            const files = event.target.files ? Array.from(event.target.files) : [];
            event.target.value = "";
            if (files.length) void importExport.handleImport(files);
          }}
        />

        <WorkspaceSidebar
          mobilePosition={compactTree ? mobilePage === "home" ? "front" : "previous" : undefined}
          searchInput={searchInput}
          search={search}
          searchMatchCount={search.trim() ? derived.searchMatchCount : undefined}
          onSearchChange={setSearch}
          onCreate={(kind) => { void documentsController.createNewDocument(kind, null); }}
          sortMode={preferences.sortMode}
          onSortChange={(sortMode) => setPreferences({ ...preferences, sortMode })}
          canLocate={Boolean(activeDocument)}
          onLocate={tree.revealActiveDocument}
          onCollapseAll={() => setExpanded(new Set())}
          onCollapse={() => setPreferences({ ...preferences, treeCollapsed: true })}
          displayName={displayName}
          username={user.username}
          avatarUrl={avatarUrl}
          onLock={requiresDeviceUnlock(credential) ? () => onLock("manual") : undefined}
          accountSwitcher={requiresDeviceUnlock(credential) ? undefined : renderAccountSwitcher?.(avatarUrl)}
          onSettings={() => openWorkspaceSettings("general")}
          onOpenTrash={() => openWorkspaceSettings("trash")}
          pinned={derived.pinned.length > 0 && <div className="pinned-section" role="tree" aria-label={t("app.pinned")}>
            <div className="tree-section-label"><AppIcon icon={Pin} size={8} />{t("app.pinned")}</div>
            {derived.pinned.map((entry) => <TreeRowMenu key={`pinned-${entry.objectId}`} document={entry} actions={menuActions} onOpen={() => tree.openTreeContext(entry)} row={<div className={`tree-row pinned-row ${entry.objectId === activeId ? "active" : ""} ${selectedIds.has(entry.objectId) ? "selected" : ""}`} role="treeitem" aria-selected={selectedIds.has(entry.objectId)}>
              <Button variant="ghost" className="tree-main" aria-haspopup="menu" aria-keyshortcuts="Shift+F10" onClick={(event) => tree.selectPinnedEntry(entry, event)} title={entry.kind === "folder" ? t("app.folderToggleHint") : undefined}><span className="tree-spacer" /><span className="tree-title">{entry.title || t("app.untitled")}</span>{syncStatus.failedLocalObjectIds.has(entry.objectId) ? <i className="tree-save-failed" title={t("app.save.localFailure")} /> : entry.dirty && <i title={t("app.notSynced")} />}<TreeNoteLock document={entry} /></Button>
            </div>} />)}
          </div>}
        >
          <SidebarContent
            ref={tree.documentTree}
            className="document-tree block"
            role="tree"
            aria-multiselectable="true"
            {...tree.treeDropHandlers}
            onKeyDown={(event) => handleTreeKeyDown(event, {
              visibleTree: derived.visibleTree,
              selectedIds,
              expanded: derived.effectiveExpanded,
              renamingDocumentId: tree.renamingDocumentId,
              treeContainer: tree.documentTree.current,
              onSelectSingle: (entry) => {
                setSelectedIds(new Set([entry.objectId]));
                selectionAnchor.current = entry.objectId;
              },
              onOpenNote: (id) => { void tree.selectDocument(id); },
              onSetExpanded: (folderId, open) => {
                setExpanded((current) => {
                  const next = new Set(current);
                  if (open) next.add(folderId); else next.delete(folderId);
                  return next;
                });
              },
              onRename: documentsController.renameDocument,
              onDelete: (ids) => { void trash.setDeletedMany(ids, true); }
            })}
            onClick={(event) => { if (event.target === event.currentTarget) { setSelectedIds(new Set()); selectionAnchor.current = null; } }}
          >
            <TreeLevel
              menuActions={menuActions}
              childrenByParent={derived.treeChildren}
              parentId={null}
              activeId={activeId}
              selectedIds={selectedIds}
              expanded={derived.effectiveExpanded}
              manualSort={preferences.sortMode === "manual"}
              failedLocalObjectIds={syncStatus.failedLocalObjectIds}
              draggingIds={tree.treeDraggingIds}
              dropTarget={tree.treeDropTarget}
              renamingDocumentId={tree.renamingDocumentId}
              onDropTarget={tree.updateTreeDropTarget}
              onSelect={tree.selectTreeEntry}
              onContext={tree.openTreeContext}
              onDragSelection={tree.beginTreeDrag}
              onDragFinish={tree.finishTreeDrag}
              onMove={documentsController.moveDocuments}
              onRenameCommit={documentsController.commitTreeRename}
              onRenameCancel={() => tree.setRenamingDocumentId(null)}
            />
            {!derived.searched.length && <p className="empty-tree">{t("app.noMatches")}</p>}
          </SidebarContent>
          {search.trim() && (bodies.searching || documents.some((entry) => !entry.deleted && entry.bodyPending)) && <div className="px-2 pb-2 text-sm text-muted-foreground">
            <p>{t("storage.searchCoverage")}</p>
            <Button variant="ghost" size="sm" disabled={!bodies.online && !bodies.searching}
              onClick={() => void bodies.searchAll().catch(() => showMessage(t("storage.searchBodiesFailed"), "warning"))}>
              {t(bodies.searching ? "storage.cancelBodySearch" : "storage.searchAllBodies")}
            </Button>
          </div>}
        </WorkspaceSidebar>

        <PaneResizer label={t("app.resizeLeft")} side="left" value={preferences.treeWidth} min={TREE_WIDTH_MIN} max={TREE_WIDTH_MAX} onResize={(treeWidth) => setPreferences((current) => ({ ...current, treeWidth }))} />

        {compactTree && mobile.previousNote && !mobile.previousNote.deleted && <MobileNotePreview
          note={mobile.previousNote} position={mobile.previousPosition} wrapCodeBlocks={preferences.wrapCodeBlocks} />}
        <NotePaneLayout
          mobilePosition={compactTree ? mobilePage === "note" || mobilePage === "outline" ? "front" : "offscreen" : undefined}
          editorArea={documentNavigation.editorArea}
          toolbar={<>
            <NoteToolbar
              titleInput={titleInput}
              active={Boolean(selectedNote)}
              title={history.historyPreview?.payload.title ?? (selectedNote?.bodyPending ? selectedNote.title : titleDraft)}
              titleReadOnly={Boolean(selectedNote?.bodyPending || history.historyPreview) || editorMode.readOnly}
              locked={activeDocumentLocked}
              historyPreview={Boolean(history.historyPreview)}
              sourceMode={editorMode.sourceMode}
              readOnly={Boolean(selectedNote?.bodyPending) || editorMode.readOnly}
              mobileBack={compactTree}
              onOpenLeft={() => compactTree ? mobile.back() : setPreferences({ ...preferences, treeCollapsed: false })}
              onTitleChange={(event) => setTitleDraft(event.target.value)}
              onTitleBlur={(event) => {
                if (history.historyPreview || editorMode.readOnly) return;
                if (!activeDocument) return;
                const noteId = activeDocument.objectId;
                void documentsController.commitDocumentTitle(noteId, event.currentTarget.value).then((updated) => {
                  if (!updated) setTitleDraft(documentIndexRef.current.get(noteId)?.title ?? "");
                });
              }}
              onTitleKeyDown={(event) => { focusEditorFromTitle(event, documentNavigation.editorSurface.current); }}
              onToggleSource={editorMode.toggleSource}
              onToggleReadOnly={editorMode.toggleReadOnly}
              onToggleLock={() => void documentsController.toggleActiveNoteLock()}
              onAddImage={() => attachmentInput.current?.click()}
              onOpenRight={openOutline}
            />
            <input ref={attachmentInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" hidden onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file && activeDocument && !editorMode.readOnly && !history.historyPreview) {
                void documentNavigation.editorSurface.current?.insertImageFile(file);
              }
            }} />
          </>}
          historyBanner={activeHistoryPreview && <div className="history-preview-banner">
            <span><AppIcon icon={HistoryIcon} size={16} /><strong>{t("history.preview")}</strong><small>{formatNoteTime(activeHistoryPreview.item.capturedAt)}</small></span>
            <div>
              <Button variant="secondary" onClick={() => history.setHistoryPreview(null)}>{t("history.exitPreview")}</Button>
              <Button variant="secondary" onClick={() => void historyActions.restoreHistoryAsCopy()}><AppIcon icon={Copy} data-icon="inline-start" />{t("history.restoreCopy")}</Button>
              <Button disabled={activeDocumentLocked} onClick={() => void historyActions.restoreHistoryAsCurrent()} title={activeDocumentLocked ? t("app.unlockToEdit") : undefined}><AppIcon icon={RotateCcw} data-icon="inline-start" />{t("history.restoreCurrent")}</Button>
              <Button variant="destructive" size="icon" disabled={!canDeleteHistory(activeHistoryPreview.item)} onClick={() => void historyActions.deleteHistorySnapshot(activeHistoryPreview.item)} title={activeHistoryPreview.item.protected ? t("history.protectedDeleteHint") : t("history.deleteOne")} aria-label={t("history.deleteOne")}><AppIcon icon={Trash2} /></Button>
            </div>
          </div>}
          status={<footer className="status-bar">
            <Popover open={statusOpen} onOpenChange={setStatusOpen}>
              <PopoverTrigger render={
                <button
                  type="button"
                  className="status-meta status-meta-trigger"
                  aria-label={t("app.statusDetails")}
                  title={activeDocument ? `${t("app.createdAt", { date: formatNoteTime(activeDocument.createdAt) })} · ${t("app.updatedAt", { date: formatNoteTime(activeDocument.updatedAt) })} · ${statusDetail}` : statusDetail}
                >
                  {statusLabel && <span className={`status-${hasLocalSaveFailure ? "error" : syncStatus.visible}`} role={hasLocalSaveFailure ? "alert" : undefined}>{statusLabel}</span>}
                </button>
              } />
              <PopoverContent align="start" side="top" className="status-popover">
                <PopoverTitle render={<h3 />}>{t("app.statusDetails")}</PopoverTitle>
                <p className="status-popover-detail">{statusDetail}</p>
                <dl className="status-popover-list">
                  {storageStatus.lastSync && <>
                    <dt><AppIcon icon={CheckCircle2} size={14} />{t("app.lastSyncLabel")}</dt>
                    <dd>{formatNoteTime(storageStatus.lastSync)}</dd>
                  </>}
                  {pendingSyncTotal > 0 && <>
                    <dt><AppIcon icon={CloudUpload} size={14} />{t("app.save.pending")}</dt>
                    <dd>{pendingSyncTotal}</dd>
                  </>}
                  {activeDocument && <>
                    <dt><AppIcon icon={Calendar} size={14} />{t("app.createdLabel")}</dt>
                    <dd>{formatNoteTime(activeDocument.createdAt)}</dd>
                    <dt><AppIcon icon={Clock} size={14} />{t("app.updatedLabel")}</dt>
                    <dd>{formatNoteTime(activeDocument.updatedAt)}</dd>
                  </>}
                </dl>
                {serverSessionVerified && (
                  <Button type="button" variant="secondary" size="sm" className="w-full" onClick={() => void sync.synchronize()}>
                    <AppIcon icon={RefreshCw} data-icon="inline-start" />{t("app.syncNow")}
                  </Button>
                )}
                {statusDiagnostic && (
                  <Button type="button" variant="secondary" size="sm" className="w-full" onClick={() => openDiagnostic(statusDiagnostic.id)}>
                    <AppIcon icon={ClipboardList} data-icon="inline-start" />{t("diagnostics.openRecord")}
                  </Button>
                )}
              </PopoverContent>
            </Popover>
            <span className="status-count" title={t("app.countHelp")}>{t("app.count", { words: derived.statistics.words, characters: derived.statistics.characters })}</span>
          </footer>}
        >
          {activeDocument ? history.historyPreview
            ? <ReadingEditor markdown={history.historyPreview.payload.markdown} wrapCodeBlocks={preferences.wrapCodeBlocks} attachmentUrls={attachmentUrls} onWikiLink={tree.openWikiLink} />
            : <MarkdownEditor ref={documentNavigation.editorSurface} key={editorSessionId} documentKey={activeDocument.objectId} markdown={activeDocument.markdown} mode={effectiveMode} readOnly={editorMode.readOnly} wrapCodeBlocks={preferences.wrapCodeBlocks} emptyHint={t("app.emptyNoteHint")} attachmentUrls={attachmentUrls} attachmentsPending={attachmentsLoading} onChange={noteEditor.onChange} onWikiLink={tree.openWikiLink} onImageInsert={noteEditor.onImageInsert} onInsertionCancelled={() => showMessage(t("editor.insertRetry"), "critical")} onModeChange={editorMode.onModeChange} />
            : selectedNote?.bodyPending ? <div className="empty-editor" role="status">
              <p>{t(!bodies.online ? bodies.offlineBody ? "storage.bodyCachedVersion" : "storage.bodyOffline" : bodies.activeFailed ? "storage.bodyFailed" : "storage.bodyLoading")}</p>
              {!!bodies.offlineBody && !bodies.online && <ReadingEditor markdown={bodies.offlineBody.markdown} wrapCodeBlocks={preferences.wrapCodeBlocks} attachmentUrls={attachmentUrls} onWikiLink={tree.openWikiLink} />}
              {bodies.online && bodies.activeFailed && <Button variant="secondary" onClick={bodies.retryActive}>{t("storage.bodyRetry")}</Button>}
            </div> : <EmptyEditor
              onCreateNote={() => void documentsController.createNewDocument("note", null)}
              onImport={() => importInput.current?.click()}
              recentNotes={derived.recentNotes}
              onSelectNote={(id) => void tree.selectDocument(id)}
            />}
        </NotePaneLayout>

        <PaneResizer label={t("app.resizeRight")} side="right" value={preferences.outlineWidth} min={OUTLINE_WIDTH_MIN} max={OUTLINE_WIDTH_MAX} onResize={(outlineWidth) => setPreferences((current) => ({ ...current, outlineWidth }))} />

        <WorkspaceDrawer compact={compactRight} open={visible && !closingWorkspace && outlineOpen} side="right" title={t("app.rightPanel")} container={shell} onClose={closeOutline}>
          <Sidebar className="outline-pane" aria-label={t("app.rightPanel")}>
            <WorkspacePanelHeader
              tab={preferences.rightPanelTab}
              onTabChange={(rightPanelTab) => setPreferences({ ...preferences, rightPanelTab })}
              onCollapse={() => setPreferences({ ...preferences, outlineCollapsed: true })}
              onClose={closeOutline}
              outline={<WorkspaceOutline key={history.historyPreview?.item.historyId ?? activeDocument?.objectId ?? ""}
                items={derived.outline} editorArea={documentNavigation.editorArea} mode={history.historyPreview ? "reading" : effectiveMode}
                collapsed={preferences.outlineCollapsed} open={outlineOpen} onSelect={jumpToHeading} />}
              history={<HistoryPanel
                items={history.historyItems}
                selectedId={history.historyPreview?.item.historyId ?? null}
                loading={history.historyLoading}
                hasMore={history.historyHasMore}
                disabled={!activeDocument}
                onSelect={(item) => void history.selectHistorySnapshot(item)}
                onSave={() => void historyActions.saveCurrentHistory()}
                renamingId={history.renamingHistoryId}
                onBeginRename={(item) => history.setRenamingHistoryId(item.historyId)}
                onRename={(item, name) => { void historyActions.renameHistorySnapshot(item, name); }}
                onRenameCancel={() => history.setRenamingHistoryId(null)}
                onToggleProtection={(item) => { void historyActions.toggleHistoryProtection(item); }}
                onDelete={(item) => void historyActions.deleteHistorySnapshot(item)}
                onClear={() => void historyActions.clearCurrentHistory()}
                onLoadMore={() => activeDocument && void history.loadHistory(activeDocument.objectId, history.historyCursor, true)}
              />}
            />
          </Sidebar>
          {inRightDrawer && !settingsOpen && confirmDialog}
        </WorkspaceDrawer>

        {visible && !closingWorkspace && <>
          <DialogContainer.Provider value={shell}>
            <DialogPresence value={shortcutDialog === "switcher"}>{() => <QuickSwitcher documents={documents}
              onSelect={(id) => void tree.selectDocument(id)} onClose={() => setShortcutDialog(null)} />}</DialogPresence>
            <DialogPresence value={shortcutDialog === "help"}>{() =>
              <ShortcutsHelpDialog onClose={() => setShortcutDialog(null)} />
            }</DialogPresence>
          </DialogContainer.Provider>
          <DialogPresence value={importExport.result}>{(result) =>
            <ImportResultPanel result={result} onClose={importExport.dismiss} />
          }</DialogPresence>
        </>}
        {visible && !closingWorkspace && (compactTree ? <>
          {keepMobileSettings && renderSettings(
            mobile.page.kind === "settings" && mobile.page.diagnosticFocusId ? "diagnostics" : "general",
            mobileSettings ? mobileTrash ? "previous" : "front" : "offscreen",
            mobile.page.kind === "settings" ? mobile.page.diagnosticFocusId : undefined
          )}
          {keepMobileTrash && renderSettings("trash", mobileTrash ? "front" : "offscreen")}
        </> : <DialogPresence value={settingsEntry}>{(initialTab) => renderSettings(initialTab, undefined, initialTab === "diagnostics" ? diagnosticFocusId : undefined)}</DialogPresence>)}
        {!inRightDrawer && !settingsOpen && !mobileSettings && !mobileTrash && confirmDialog}
      </div>
    </WorkspaceControllersProvider>
  );
}
