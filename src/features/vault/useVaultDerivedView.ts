import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { buildOutline } from "../../editor/product/outline";
import type { OpenDocument, SortMode } from "../../types";
import { compareDocuments, pinnedDocuments } from "../tree";
import { countText } from "../wordCount";

const DOCUMENT_DERIVATION_DELAY_MS = 180;
const lowercaseIndexCache = new WeakMap<OpenDocument, string>();

export function searchTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export function documentSearchText(entry: OpenDocument): string {
  let cached = lowercaseIndexCache.get(entry);
  if (cached === undefined) {
    cached = `${entry.title}\n${entry.markdown}`.toLowerCase();
    lowercaseIndexCache.set(entry, cached);
  }
  return cached;
}

export function matchesSearchTokens(entry: OpenDocument, tokens: readonly string[]): boolean {
  if (!tokens.length) return true;
  const text = documentSearchText(entry);
  return tokens.every((token) => text.includes(token));
}

function useSettledMarkdown(markdown: string, documentKey: string) {
  const [settled, setSettled] = useState({ documentKey, markdown });
  const previousKey = useRef(documentKey);

  useEffect(() => {
    if (previousKey.current !== documentKey) {
      previousKey.current = documentKey;
      setSettled({ documentKey, markdown });
      return;
    }
    const timer = window.setTimeout(
      () => setSettled({ documentKey, markdown }),
      DOCUMENT_DERIVATION_DELAY_MS
    );
    return () => window.clearTimeout(timer);
  }, [documentKey, markdown]);

  return settled.documentKey === documentKey ? settled.markdown : markdown;
}

interface VaultDerivedViewOptions {
  documents: OpenDocument[];
  documentKey: string;
  markdown: string;
  search: string;
  expanded: Set<string>;
  sortMode: SortMode;
}

export function useVaultDerivedView({
  documents,
  documentKey,
  markdown,
  search,
  expanded,
  sortMode
}: VaultDerivedViewOptions) {
  const settledMarkdown = useSettledMarkdown(markdown, documentKey);
  const deferredDocuments = useDeferredValue(documents);
  const deferredSearch = useDeferredValue(search);
  const outline = useMemo(() => buildOutline(settledMarkdown), [settledMarkdown]);
  const statistics = useMemo(() => countText(settledMarkdown), [settledMarkdown]);

  const visibleDocuments = useMemo(
    () => deferredDocuments.filter((entry) => !entry.deleted),
    [deferredDocuments]
  );
  const trashItems = useMemo(
    () => deferredDocuments.filter((entry) => entry.deleted),
    [deferredDocuments]
  );
  const recentNotes = useMemo(() => (
    visibleDocuments
      .filter((entry) => entry.kind === "note")
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 5)
  ), [visibleDocuments]);

  const { searched, searchExpanded, searchMatchCount } = useMemo(() => {
    const tokens = searchTokens(deferredSearch);
    if (!tokens.length) {
      return { searched: visibleDocuments, searchExpanded: null as Set<string> | null, searchMatchCount: visibleDocuments.length };
    }
    const documentIndex = new Map(deferredDocuments.map((entry) => [entry.objectId, entry]));
    const matched = visibleDocuments.filter((entry) => matchesSearchTokens(entry, tokens));
    const included = new Set(matched.map((entry) => entry.objectId));
    const ancestors = new Set<string>();
    for (const id of [...included]) {
      let parentId = documentIndex.get(id)?.parentId;
      while (parentId) {
        included.add(parentId);
        ancestors.add(parentId);
        parentId = documentIndex.get(parentId)?.parentId ?? null;
      }
    }
    return {
      searched: visibleDocuments.filter((entry) => included.has(entry.objectId)),
      searchExpanded: ancestors,
      searchMatchCount: matched.length
    };
  }, [deferredDocuments, deferredSearch, visibleDocuments]);

  const effectiveExpanded = useMemo(() => {
    if (!searchExpanded || !searchExpanded.size) return expanded;
    return new Set([...expanded, ...searchExpanded]);
  }, [expanded, searchExpanded]);

  const treeChildren = useMemo(() => {
    const indexed = new Map<string | null, OpenDocument[]>();
    for (const entry of searched) {
      const siblings = indexed.get(entry.parentId) ?? [];
      siblings.push(entry);
      indexed.set(entry.parentId, siblings);
    }
    for (const siblings of indexed.values()) siblings.sort(compareDocuments(sortMode));
    return indexed;
  }, [searched, sortMode]);

  const visibleTree = useMemo(() => {
    const ordered: OpenDocument[] = [];
    const visit = (parentId: string | null) => {
      for (const entry of treeChildren.get(parentId) ?? []) {
        ordered.push(entry);
        if (entry.kind === "folder" && effectiveExpanded.has(entry.objectId)) visit(entry.objectId);
      }
    };
    visit(null);
    return ordered;
  }, [effectiveExpanded, treeChildren]);

  const pinned = useMemo(() => pinnedDocuments(searched, sortMode), [searched, sortMode]);

  return {
    outline,
    statistics,
    trashItems,
    recentNotes,
    searched,
    searchMatchCount,
    effectiveExpanded,
    treeChildren,
    visibleTree,
    pinned
  };
}
