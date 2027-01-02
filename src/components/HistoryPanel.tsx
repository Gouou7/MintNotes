import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Bookmark, BookmarkX, ClockPlus, Pencil, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { RowActionMenu } from "./RowActionMenu";
import { useI18n } from "../i18n";
import { canDeleteHistory } from "../features/history";
import type { HistoryCaptureKind, HistoryListItem } from "../types";
import { AppIcon } from "./AppIcon";
import { TreeRenameInput } from "./TreeRenameInput";

interface Props {
  items: HistoryListItem[];
  selectedId: string | null;
  loading: boolean;
  hasMore: boolean;
  disabled: boolean;
  renamingId: string | null;
  onSelect: (item: HistoryListItem) => void;
  onSave: () => void;
  onBeginRename: (item: HistoryListItem) => void;
  onRename: (item: HistoryListItem, name: string) => void;
  onRenameCancel: () => void;
  onToggleProtection: (item: HistoryListItem) => void;
  onDelete: (item: HistoryListItem) => void;
  onClear: () => void;
  onLoadMore: () => void;
}

function kindLabel(kind: HistoryCaptureKind, t: ReturnType<typeof useI18n>["t"]): string {
  return ({
    baseline: t("history.kindBaseline"),
    interval: t("history.kindInterval"),
    idle: t("history.kindIdle"),
    manual: t("history.kindManual"),
    "restore-safety": t("history.kindRestoreSafety"),
    "application-edit": t("history.kindApplicationEdit")
  })[kind];
}

export function HistoryPanel({
  items,
  selectedId,
  loading,
  hasMore,
  disabled,
  renamingId,
  onSelect,
  onSave,
  onBeginRename,
  onRename,
  onRenameCancel,
  onToggleProtection,
  onDelete,
  onClear,
  onLoadMore
}: Props) {
  const { formatDateTime, locale, t } = useI18n();
  const timeFormatter = useMemo(() => new Intl.DateTimeFormat(locale, {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }), [locale]);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!renamingId) return;
    panel.current?.querySelector<HTMLElement>(`[data-history-id="${renamingId}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [renamingId]);
  const groups = useMemo(() => {
    const result: Array<{ day: string; items: HistoryListItem[] }> = [];
    for (const item of items) {
      const date = new Date(item.capturedAt);
      const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
      const group = result.at(-1);
      if (group?.day === day) group.items.push(item);
      else result.push({ day, items: [item] });
    }
    return result;
  }, [items]);

  return <div className="history-panel" ref={panel}>
    <div className="history-panel-actions">
      <Button disabled={disabled} onClick={onSave}><AppIcon icon={ClockPlus} data-icon="inline-start" /><span className="truncate">{t("history.saveNow")}</span></Button>
      <Button variant="destructive" disabled={disabled || !items.length} onClick={onClear}><AppIcon icon={Trash2} data-icon="inline-start" /><span className="truncate">{t("history.clearNote")}</span></Button>
    </div>
    <ScrollArea className="history-scroll" header={null} viewport={{ className: "history-list", "aria-label": t("history.list") }} contentClassName="history-scroll-content">
      {groups.map((group) => <section className="history-day" key={group.day}>
        <h3>{group.day}</h3>
        {group.items.map((item) => {
          const name = item.name || formatDateTime(item.capturedAt);
          const renaming = renamingId === item.historyId;
          const details = <span>
            {renaming
              ? <TreeRenameInput className="history-rename-input" initialValue={name} label={t("history.rename")} onCommit={(name) => onRename(item, name)} onCancel={onRenameCancel} />
              : <strong>{name}</strong>}
            <small>{timeFormatter.format(new Date(item.capturedAt))} · {kindLabel(item.captureKind, t)}{item.pending ? ` · ${t("history.pending")}` : ` · ${t(item.offlineAvailable ? "history.offlineAvailable" : "history.downloadRequired")}`}</small>
          </span>;
          return <RowActionMenu key={item.historyId} contextDisabled={renaming} className="context-menu history-context-menu"
            label={t("history.openMenu")}
            items={(Item, Separator, { runAfterContextClose }) => <>
              <Item onClick={() => runAfterContextClose(() => onBeginRename(item))}><AppIcon icon={Pencil} size={14} strokeWidth={1.5} />{t("history.rename")}</Item>
              <Item onClick={() => onToggleProtection(item)}><AppIcon icon={item.protected ? BookmarkX : Bookmark} size={14} strokeWidth={1.5} />{t(item.protected ? "history.unprotect" : "history.protect")}</Item>
              <Separator />
              <Item variant="destructive" disabled={!canDeleteHistory(item)} title={item.protected ? t("history.protectedDeleteHint") : undefined} onClick={() => onDelete(item)}><AppIcon icon={Trash2} size={14} strokeWidth={1.5} />{t("history.deleteOne")}</Item>
            </>}
            row={<div className={`history-row ${selectedId === item.historyId ? "active" : ""}`} data-history-id={item.historyId}>
              {renaming
                ? <div className="history-select history-renaming">{details}</div>
                : <Button variant="ghost" className="history-select" aria-haspopup="menu" aria-keyshortcuts="Shift+F10" onClick={() => onSelect(item)}>{details}</Button>}
              {item.protected && <span className="history-protection" title={t("history.protectedBadge")}>
                <AppIcon icon={Bookmark} size={16} />
                <span className="sr-only">{t("history.protectedBadge")}</span>
              </span>}
            </div>} />;
        })}
      </section>)}
      {!items.length && !loading && <p className="outline-empty">{t("history.empty")}</p>}
      {loading && <p className="history-loading">{t("history.loading")}</p>}
      {hasMore && !loading && <Button variant="secondary" className="w-full" onClick={onLoadMore}>{t("history.loadMore")}</Button>}
    </ScrollArea>
  </div>;
}
