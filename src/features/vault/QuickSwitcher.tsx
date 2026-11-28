import { Empty, EmptyDescription } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { FileText, Search } from "lucide-react";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AppDialog } from "../../components/AppDialog";
import { AppIcon } from "../../components/AppIcon";
import { useI18n } from "../../i18n";
import type { OpenDocument } from "../../types";
import { WorkspaceShortcutList } from "../WorkspaceShortcutList";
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
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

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

  const activeIndex = Math.min(selectedIndex, results.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || !results.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = (activeIndex + step + results.length) % results.length;
      setSelectedIndex(next);
      document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      onSelect(results[activeIndex].objectId);
      onClose();
    }
  };

  return (
    <AppDialog className="workspace-shortcut-dialog quick-switcher-dialog" title={t("app.quickSwitch")} onClose={onClose} dismissOnOutsidePress initialFocus={input}>
      <InputGroup className="quick-switcher-search">
        <InputGroupAddon><AppIcon icon={Search} /></InputGroupAddon>
        <InputGroupInput
          ref={input}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={true}
          aria-controls={listId}
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          value={query}
          onChange={(event) => { setQuery(event.target.value); setSelectedIndex(0); }}
          onKeyDown={handleKeyDown}
          placeholder={t("app.quickSwitchPlaceholder")}
          aria-label={t("app.quickSwitch")}
        />
      </InputGroup>
      <div id={listId} className="quick-switcher-list" role="listbox" aria-label={t("app.quickSwitch")}>
        {results.map((note, index) => {
          const folderPath = buildPath(note, byId);
          const snippet = buildSnippet(note.markdown, tokens);
          return (
            <button
              key={note.objectId}
              id={optionId(index)}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === activeIndex}
              className="quick-switcher-item"
              onMouseMove={() => setSelectedIndex(index)}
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
      </div>
      {!results.length && <Empty role="status"><EmptyDescription>{t("app.noMatches")}</EmptyDescription></Empty>}
    </AppDialog>
  );
}

export function ShortcutsHelpDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return (
    <AppDialog className="workspace-shortcut-dialog shortcuts-dialog" title={t("app.shortcutsTitle")} onClose={onClose} dismissOnOutsidePress>
      <WorkspaceShortcutList />
    </AppDialog>
  );
}
