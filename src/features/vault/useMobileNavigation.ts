import { useLayoutEffect, useRef, useState } from "react";

export type ReadingPosition = { top: number; progress: number; width: number; mode: string };
type Page =
  | { kind: "home" | "outline" | "trash" }
  | { kind: "settings"; diagnosticFocusId?: string }
  | { kind: "note"; id: string; position?: ReadingPosition };

interface Visit {
  page: Page;
  parent: Visit | null;
  depth: number;
  key: number;
}

const home: Visit = { page: { kind: "home" }, parent: null, depth: 0, key: 0 };
const historyKey = "mintNotesNavigation";

function noteIn(visit: Visit | null): Extract<Page, { kind: "note" }> | undefined {
  for (let item = visit; item; item = item.parent) {
    if (item.page.kind === "note") return item.page;
  }
}

interface Options {
  enabled: boolean;
  canNavigate: () => boolean;
  onBlockedBack: () => void;
  noteExists: (id: string) => boolean;
  leaveNote: (id: string) => Promise<boolean>;
  showNote: (id: string, position: ReadingPosition | undefined, isCurrent: () => boolean) => Promise<boolean>;
}

export function useMobileNavigation(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const session = useRef("");
  const visits = useRef(new Map<number, Visit>());
  const serial = useRef(0);
  const current = useRef(home);
  const movement = useRef(0);
  const pending = useRef(false);
  const [display, setDisplay] = useState({ visit: home, direction: "forward" });

  const mark = (visit: Visit) => ({ [historyKey]: { session: session.current, key: visit.key } });
  const publish = (visit: Visit, direction: string) => {
    current.current = visit;
    setDisplay({ visit, direction });
  };

  useLayoutEffect(() => {
    if (!options.enabled) return;
    session.current = window.crypto.randomUUID?.() ?? String(performance.now());
    window.history.replaceState({ ...window.history.state, ...mark(home) }, "");
    const entry = (state: History["state"]) => {
      const record = state?.[historyKey];
      return record?.session === session.current
        ? record.key === 0 ? home : visits.current.get(record.key)
        : undefined;
    };
    const pop = async (event: PopStateEvent) => {
      const target = entry(event.state);
      const from = current.current;
      const revision = ++movement.current;
      if (!target || from === target) {
        pending.current = false;
        return;
      }
      const restore = () => {
        if (revision !== movement.current) return;
        window.history.go(from.depth - target.depth);
      };
      pending.current = true;
      const config = latest.current;
      if (!config.canNavigate()) {
        restore();
        config.onBlockedBack();
        return;
      }
      const direction = target.depth < from.depth ? "back" : "forward";
      const before = noteIn(from);
      const after = noteIn(target);
      if (after && !config.noteExists(after.id)) {
        if (direction === "back" && target.parent) window.history.back();
        else restore();
        return;
      }
      let allowed = true;
      if (before !== after) {
        try {
          if (after) allowed = await config.showNote(after.id, after.position, () => revision === movement.current);
          else if (before) allowed = await config.leaveNote(before.id);
        } catch {
          allowed = false;
        }
      }
      if (revision !== movement.current) return;
      if (!allowed) {
        restore();
        return;
      }
      pending.current = false;
      publish(target, direction);
    };
    window.addEventListener("popstate", pop);
    return () => {
      window.removeEventListener("popstate", pop);
      movement.current++;
      pending.current = false;
      const position = entry(window.history.state);
      if (position?.depth) window.history.go(-position.depth);
      current.current = home;
      visits.current.clear();
      setDisplay({ visit: home, direction: "forward" });
    };
  }, [options.enabled]);

  const isCurrentVisit = (key: number) => {
    const record = window.history.state?.[historyKey];
    return latest.current.enabled && !pending.current && current.current.key === key
      && record?.session === session.current && record.key === key;
  };

  const open = (page: Page, replace = false) => {
    if (!isCurrentVisit(current.current.key)) return;
    const from = current.current;
    const parent = (replace ? from.parent : from) ?? home;
    const visit = { page, parent, depth: parent.depth + 1, key: ++serial.current };
    const historyState = { ...window.history.state, ...mark(visit) };
    if (replace) {
      visits.current.delete(from.key);
      window.history.replaceState(historyState, "");
    } else {
      for (const [key, item] of visits.current) {
        if (item.depth > from.depth) visits.current.delete(key);
      }
      window.history.pushState(historyState, "");
    }
    visits.current.set(visit.key, visit);
    publish(visit, "forward");
  };

  const back = () => {
    if (!current.current.parent || !isCurrentVisit(current.current.key) || !latest.current.canNavigate()) return;
    pending.current = true;
    window.history.back();
  };

  return {
    page: display.visit.page,
    parent: display.visit.parent?.page,
    direction: display.direction,
    visitKey: display.visit.key,
    hasSettings: display.visit.page.kind === "settings" || display.visit.parent?.page.kind === "settings",
    isCurrentVisit,
    open,
    back,
    goHome() {
      if (!current.current.depth || !isCurrentVisit(current.current.key) || !latest.current.canNavigate()) return false;
      pending.current = true;
      window.history.go(-current.current.depth);
      return true;
    },
    openNote(id: string, sourcePosition?: ReadingPosition, linked = false) {
      const from = current.current.page;
      if (from.kind === "note" && from.id === id) return;
      if (linked && from.kind === "note") from.position = sourcePosition;
      open({ kind: "note", id }, from.kind === "settings" || (from.kind === "note" && !linked));
    }
  };
}
