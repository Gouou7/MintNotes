import { Input } from "@/components/ui/input";
import { FileText, Search } from "lucide-react";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { AppDialog } from "../../components/AppDialog";
import { AppIcon } from "../../components/AppIcon";
import { useI18n } from "../../i18n";
import type { OpenDocument } from "../../types";
import { matchesSearchTokens, searchTokens } from "./useVaultDerivedView";

function buildPath(entry: OpenDocument, byId: Map<string, OpenDocument>): string {
  const parts: string[] = [];
  let parentId = entry.parentId;
  const seen = new Set<string>();
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    parts.unshift(parent.title);
    parentId = parent.parentId;
  }
  return parts.join(" / ");
}

function buildSnippet(markdown: string, tokens: readonly string[]): string {
  if (!markdown || !tokens.length) return "";
  const lower = markdown.toLowerCase();
  let earliest = -1;
  for (const token of tokens) {
    const idx = lower.indexOf(token);
    if (idx >= 0 && (earliest < 0 || idx < earliest)) earliest = idx;
  }
  if (earliest < 0) return "";
  const start = Math.max(0, earliest - 36);
  const end = Math.min(markdown.length, earliest + 120);
  const raw = markdown.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${raw}${end < markdown.length ? "…" : ""}`;
}

export function QuickSwitcher({
  documents,
  onSelect,
  onClose
}: {
  documents: OpenDocument[];
  onSelect: (objectId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const byId = useMemo(() => new Map(documents.map((doc) => [doc.objectId, doc])), [documents]);
  const tokens = useMemo(() => searchTokens(query), [query]);

  const results = useMemo(() => {
    const notes = documents.filter((doc) => !doc.deleted && doc.kind === "note");
    const matched = tokens.length ? notes.filter((doc) => matchesSearchTokens(doc, tokens)) : notes;
    return matched
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 30);
  }, [documents, tokens]);

  useEffect(() => { setSelectedIndex(0); }, [query]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIndex((current) => results.length ? (current + 1) % results.length : 0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIndex((current) => results.length ? (current - 1 + results.length) % results.length : 0);
    } else if (event.key === "Enter" && results[selectedIndex]) {
      event.preventDefault();
      onSelect(results[selectedIndex].objectId);
      onClose();
    }
  };

  return (
    <AppDialog className="quick-switcher-dialog settings-section" title={t("app.quickSwitch")} onClose={onClose}>
      <div className="quick-switcher-input-wrap">
        <AppIcon icon={Search} size={16} />
        <Input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t("app.quickSwitchPlaceholder")}
          aria-label={t("app.quickSwitch")}
        />
      </div>
      <div className="quick-switcher-list" role="listbox" aria-label={t("app.quickSwitch")}>
        {results.map((note, index) => {
          const folderPath = buildPath(note, byId);
          const snippet = buildSnippet(note.markdown, tokens);
          return (
            <button
              key={note.objectId}
              type="button"
              role="option"
              aria-selected={index === selectedIndex}
              className={`quick-switcher-item ${index === selectedIndex ? "active" : ""}`}
              onMouseEnter={() => setSelectedIndex(index)}
              onClick={() => { onSelect(note.objectId); onClose(); }}
            >
              <AppIcon icon={FileText} size={16} />
              <span className="quick-switcher-item-body">
                <strong>{note.title || t("app.untitled")}</strong>
                {folderPath && <small className="quick-switcher-path">{folderPath}</small>}
                {snippet && <small className="quick-switcher-snippet">{snippet}</small>}
              </span>
            </button>
          );
        })}
        {!results.length && <p className="empty-tree">{t("app.noMatches")}</p>}
      </div>
    </AppDialog>
  );
}

export function ShortcutsHelpDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  const mod = isMac ? "⌘" : "Ctrl";
  const rows = [
    { label: t("app.shortcutSwitch"), keys: `${mod} + K` },
    { label: t("app.shortcutSearch"), keys: `${mod} + Shift + F` },
    { label: t("app.shortcutNewNote"), keys: "Alt + N" },
    { label: t("app.shortcutToggleSource"), keys: `${mod} + /` },
    { label: t("app.shortcutToggleReadOnly"), keys: `${mod} + Shift + E` },
    { label: t("app.shortcutHelp"), keys: "?" }
  ];
  return (
    <AppDialog className="shortcuts-dialog settings-section" title={t("app.shortcutsTitle")} onClose={onClose}>
      <dl className="shortcuts-list">
        {rows.map((row) => (
          <div key={row.keys} className="shortcuts-row">
            <dt>{row.label}</dt>
            <dd><kbd>{row.keys}</kbd></dd>
          </div>
        ))}
      </dl>
    </AppDialog>
  );
}
