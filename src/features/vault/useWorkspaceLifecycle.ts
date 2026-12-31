import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import type { OpenDocument } from "../../types";

export interface WorkspaceLifecycle {
  readonly logoutStarted: MutableRefObject<boolean>;
  readonly generation: MutableRefObject<number>;
  readonly serverSessionVerifiedRef: MutableRefObject<boolean>;
  readonly getSignal: () => AbortSignal;
  isActive: () => boolean;
  isOnline: () => boolean;
}

export function useWorkspaceLifecycle(
  serverSessionVerified: boolean,
  onCleanup?: () => void
): WorkspaceLifecycle {
  const logoutStarted = useRef(false);
  const generation = useRef(0);
  const serverSessionVerifiedRef = useRef(serverSessionVerified);
  const abortControllerRef = useRef<AbortController>(new AbortController());
  const onCleanupRef = useRef(onCleanup);
  onCleanupRef.current = onCleanup;

  useEffect(() => {
    serverSessionVerifiedRef.current = serverSessionVerified;
  }, [serverSessionVerified]);

  useEffect(() => {
    // React StrictMode replays effect setup and cleanup once in development.
    // Reset the barrier and AbortController on every real setup so replay
    // cannot make subsequent vault-load effects look like a logout.
    logoutStarted.current = false;
    abortControllerRef.current = new AbortController();
    return () => {
      logoutStarted.current = true;
      abortControllerRef.current.abort();
      onCleanupRef.current?.();
    };
  }, []);

  return useMemo<WorkspaceLifecycle>(() => ({
    logoutStarted,
    generation,
    serverSessionVerifiedRef,
    getSignal: () => abortControllerRef.current.signal,
    isActive: () => !logoutStarted.current,
    isOnline: () => serverSessionVerifiedRef.current
  }), []);
}

export function collectUnsavedNoteIds(options: {
  pendingSaveIds: Iterable<string>;
  failedLocalObjectIds: Iterable<string>;
  activeId: string | null;
  titleDraft: string;
  getDocument: (id: string) => OpenDocument | undefined;
}): Set<string> {
  const unsaved = new Set<string>(options.pendingSaveIds);
  for (const id of options.failedLocalObjectIds) {
    if (options.getDocument(id)?.kind === "note") unsaved.add(id);
  }
  if (options.activeId) {
    const active = options.getDocument(options.activeId);
    if (active && active.title !== options.titleDraft) unsaved.add(options.activeId);
  }
  return unsaved;
}
