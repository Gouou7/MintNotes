import { Item, ItemContent, ItemMedia } from "@/components/ui/item";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select } from "@/components/ui/select";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsBackButton, SettingsHeading } from "../SettingsPage";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SettingsDialog } from "../SettingsDialog";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ChevronsUp, FileText, Folder, RotateCcw, Search, Trash2 } from "lucide-react";
import { AppIcon } from "../../components/AppIcon";
import { SettingsButton } from "../../components/SettingsButton";
import { translateError, useI18n } from "../../i18n";
import type { ToastTone } from "../../components/Toast";
import type { OpenDocument } from "../../types";
import { createTrashView, type TrashKindFilter, type TrashSortMode } from "../trashView";
const TRASH_PAGE_SIZE = 30;

function TrashBranch({ item, childrenByParent, descendantCounts, expandedIds, automaticallyExpandedIds, root, restoring, purging, onToggle, onRestore, onPurge }: {
  item: OpenDocument;
  childrenByParent: Map<string, OpenDocument[]>;
  descendantCounts: Map<string, number>;
  expandedIds: Set<string>;
  automaticallyExpandedIds: Set<string>;
  root: boolean;
  restoring: string;
  purging: boolean;
  onToggle: (objectId: string) => void;
  onRestore: (item: OpenDocument) => void;
  onPurge: (objectId: string) => void;
}): ReactNode {
  const { formatDateTime, t } = useI18n();
  const children = childrenByParent.get(item.objectId) ?? [];
  const descendantCount = descendantCounts.get(item.objectId) ?? 0;
  const forceExpanded = automaticallyExpandedIds.has(item.objectId);
  const expanded = children.length > 0 && (forceExpanded || expandedIds.has(item.objectId));
  const title = item.title || t("settings.untitled");
  return <div className="trash-node" role="treeitem" aria-expanded={children.length ? expanded : undefined}>
    <Item className="trash-row settings-list-row">
      <ItemMedia className="trash-item-icon settings-list-icon">
        {children.length ? (forceExpanded
          ? <span className="trash-disclosure forced" aria-hidden="true"><AppIcon icon={ChevronDown} size={15} /></span>
          : <Button variant="ghost" size="icon-xs" className="trash-disclosure" aria-expanded={expanded} onClick={() => onToggle(item.objectId)} title={t(expanded ? "settings.collapseFolder" : "settings.expandFolder", { title })} aria-label={t(expanded ? "settings.collapseFolder" : "settings.expandFolder", { title })}><AppIcon icon={expanded ? ChevronDown : ChevronRight} size={15} /></Button>)
          : null}
        <AppIcon icon={item.kind === "folder" ? Folder : FileText} size={20} />
      </ItemMedia>
      <ItemContent className="trash-details settings-list-details"><strong>{title}</strong><small>{item.kind === "folder" ? t("settings.folder") : t("settings.note")}{item.kind === "folder" && descendantCount > 0 ? ` · ${t("settings.containsItems", { count: descendantCount })}` : ""} · {t("settings.deletedAt", { date: formatDateTime(item.serverTrashedAt ?? item.updatedAt) })}</small></ItemContent>
      {root && <span className="trash-actions settings-list-actions">
        <SettingsButton icon={RotateCcw} disabled={restoring === item.objectId || purging} onClick={() => onRestore(item)} aria-label={t("settings.restoreItem", { title })}>{t("settings.restore")}</SettingsButton>
        <SettingsButton icon={Trash2} variant="destructive" disabled={purging} onClick={() => onPurge(item.objectId)} aria-label={t("settings.permanentDeleteItem", { title })}>{t("settings.permanentDelete")}</SettingsButton>
      </span>}
    </Item>
    {expanded && <div className="trash-children" role="group">{children.map((child) => <TrashBranch key={child.objectId} item={child} childrenByParent={childrenByParent} descendantCounts={descendantCounts} expandedIds={expandedIds} automaticallyExpandedIds={automaticallyExpandedIds} root={false} restoring={restoring} purging={purging} onToggle={onToggle} onRestore={onRestore} onPurge={onPurge} />)}</div>}
  </div>;
}

interface TrashManagerProps {
  trashItems: OpenDocument[]; purging: boolean; onRestoreTrash: (id: string) => Promise<void>;
  onPurgeTrash: (id: string) => void; onClearTrash: () => void; onNotify: (text: string, tone: ToastTone) => void;
  confirmationDialog?: ReactNode;
}

export function TrashManagerDialog({ onClose, style, ...props }: TrashManagerProps & { onClose: () => void; style?: CSSProperties }) {
  return <SettingsDialog className="trash-manager-modal" onClose={onClose} style={style}><TrashManagerContent {...props} /></SettingsDialog>;
}

export function TrashManagerContent({ trashItems, purging, onRestoreTrash, onPurgeTrash, onClearTrash, onNotify, confirmationDialog }: TrashManagerProps) {
  const { t } = useI18n();
  const [restoringTrashId, setRestoringTrashId] = useState("");
  const [trashQuery, setTrashQuery] = useState("");
  const [trashKindFilter, setTrashKindFilter] = useState<TrashKindFilter>("all");
  const [trashSortMode, setTrashSortMode] = useState<TrashSortMode>("deleted-desc");
  const [expandedTrashIds, setExpandedTrashIds] = useState<Set<string>>(() => new Set());
  const [visibleTrashRootCount, setVisibleTrashRootCount] = useState(TRASH_PAGE_SIZE);
  const restoreTrashItem = async (item: OpenDocument) => {
    setRestoringTrashId(item.objectId);
    try {
      await onRestoreTrash(item.objectId);
    } catch (value) {
      onNotify(translateError(value, t, "notice.itemRestoreFailed", { title: item.title }), "warning");
    }
    finally { setRestoringTrashId(""); }
  };

  const trashView = useMemo(
    () => createTrashView(trashItems, trashQuery, trashKindFilter, trashSortMode),
    [trashItems, trashQuery, trashKindFilter, trashSortMode]
  );
  const visibleTrashRoots = trashView.roots.slice(0, visibleTrashRootCount);
  useEffect(() => setVisibleTrashRootCount(TRASH_PAGE_SIZE), [trashQuery, trashKindFilter, trashSortMode]);
  useEffect(() => setExpandedTrashIds((current) => {
    const validIds = new Set(trashItems.map((item) => item.objectId));
    if ([...current].every((objectId) => validIds.has(objectId))) return current;
    return new Set([...current].filter((objectId) => validIds.has(objectId)));
  }), [trashItems]);
  const toggleTrashFolder = (objectId: string) => setExpandedTrashIds((current) => {
    const next = new Set(current);
    if (next.has(objectId)) next.delete(objectId);
    else next.add(objectId);
    return next;
  });
  return <>
    <ScrollArea className="settings-main"
      header={<header className="settings-header">
        <div className="settings-page-heading">
          <SettingsHeading render={<h2 />} className="settings-page-title">{t("settings.trash")}</SettingsHeading>
          <p className="settings-page-description">{t("settings.trashManagerDescription")}</p>
        </div>
        <SettingsBackButton label={t("common.close")} />
      </header>}
      viewport={{ className: "settings-content" }} contentClassName="settings-scroll-content">
      <SettingsSection title={t("settings.deletedItems")} className="trash-settings"
        actions={trashItems.length > 0 && <SettingsButton icon={Trash2} variant="destructive" disabled={purging} onClick={onClearTrash}>{purging ? t("settings.clearingTrash") : t("settings.clearTrash")}</SettingsButton>}>
        {trashItems.length > 0 && <>
          <div className="trash-toolbar">
            <InputGroup className="trash-search"><InputGroupAddon><AppIcon icon={Search} /></InputGroupAddon><InputGroupInput type="search" value={trashQuery} onChange={(event) => setTrashQuery(event.target.value)} placeholder={t("settings.searchTrash")} aria-label={t("settings.searchTrash")} /></InputGroup>
            <Select value={trashKindFilter} onValueChange={setTrashKindFilter} aria-label={t("settings.trashTypeFilter")} items={[
              { value: "all", label: t("settings.allTypes") },
              { value: "folder", label: t("settings.foldersOnly") },
              { value: "note", label: t("settings.notesOnly") }
            ]} />
            <Select value={trashSortMode} onValueChange={setTrashSortMode} aria-label={t("settings.trashSort")} items={[
              { value: "deleted-desc", label: t("settings.deletedNewest") },
              { value: "deleted-asc", label: t("settings.deletedOldest") },
              { value: "name", label: t("settings.sortByName") }
            ]} />
          </div>
          <p className="settings-help">{trashView.filtering ? t("settings.trashFilterSummary", { count: trashView.matchCount }) : t("settings.trashSummary", { roots: trashView.roots.length, total: trashItems.length })}</p>
          {expandedTrashIds.size > 0 && !trashView.filtering && <div className="settings-actions"><SettingsButton icon={ChevronsUp} onClick={() => setExpandedTrashIds(new Set())}>{t("settings.collapseAll")}</SettingsButton></div>}
        </>}
        {visibleTrashRoots.length ? <>
          <div className="trash-list settings-list" role="tree">{visibleTrashRoots.map((item) => <TrashBranch key={item.objectId} item={item} childrenByParent={trashView.childrenByParent} descendantCounts={trashView.descendantCounts} expandedIds={expandedTrashIds} automaticallyExpandedIds={trashView.automaticallyExpandedIds} root restoring={restoringTrashId} purging={purging} onToggle={toggleTrashFolder} onRestore={(entry) => void restoreTrashItem(entry)} onPurge={onPurgeTrash} />)}</div>
          {visibleTrashRootCount < trashView.roots.length && <SettingsButton icon={ChevronDown} className="trash-load-more" onClick={() => setVisibleTrashRootCount((count) => count + TRASH_PAGE_SIZE)}>{t("settings.showMore", { count: Math.min(TRASH_PAGE_SIZE, trashView.roots.length - visibleTrashRootCount) })}</SettingsButton>}
        </> : <p className="trash-empty">{trashItems.length ? t("settings.noTrashMatches") : t("settings.trashEmpty")}</p>}
      </SettingsSection>
    </ScrollArea>
    {confirmationDialog}
  </>;
}
