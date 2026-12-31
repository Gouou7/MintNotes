import { createContext, useCallback, useState, type ReactNode } from "react";

export const DialogPresenceContext = createContext<{
  open: boolean;
  onOpenChangeComplete: (open: boolean) => void;
} | null>(null);

export function resetDialogPresence(children: ReactNode) {
  return <DialogPresenceContext.Provider value={null}>{children}</DialogPresenceContext.Provider>;
}

export function DialogPresence<T>({ value, onExitComplete, children }: {
  value: T | false | null | undefined;
  onExitComplete?: () => void;
  children: (value: T) => ReactNode;
}) {
  const active = value === false || value == null ? null : value;
  const [lastValue, setLastValue] = useState(active);
  if (active !== null && active !== lastValue) setLastValue(active);

  const onOpenChangeComplete = useCallback((open: boolean) => {
    if (!open) {
      setLastValue(null);
      onExitComplete?.();
    }
  }, [onExitComplete]);
  const displayed = active ?? lastValue;
  if (displayed === null) return null;

  // Keep the dialog mounted until Base UI finishes closing its popup and restoring focus.
  return <DialogPresenceContext.Provider value={{ open: active !== null, onOpenChangeComplete }}>
    {children(displayed)}
  </DialogPresenceContext.Provider>;
}
