import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { Sheet, SheetContent, SheetTitle } from "../../components/ui/sheet";

export function WorkspaceDrawer({ compact, open, side, title, container, onClose, children }: {
  compact: boolean;
  open: boolean;
  side: "left" | "right";
  title: string;
  container: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    // Keep the closed sheet inside the workspace so it can appear during a swipe.
    setPortalContainer(container.current);
  }, [compact, container]);
  if (!compact) return children;
  return <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <SheetContent side={side} portalContainer={portalContainer} keepMounted showCloseButton={false} className="workspace-drawer"
      render={(props, state) => <div {...props} inert={!state.open} />}>
      <SheetTitle className="sr-only">{title}</SheetTitle>
      {children}
    </SheetContent>
  </Sheet>;
}
