import { createContext, useContext, type ReactNode, type RefObject } from "react";
import { useI18n } from "../i18n";
import { Dialog, DialogCloseButton, DialogContent, DialogTitle } from "./ui/dialog";

export const DialogContainer = createContext<RefObject<HTMLDivElement | null> | undefined>(undefined);

export function AppDialog({ title, className, onClose, dismissible = true, dismissOnOutsidePress = false, initialFocus, children }: {
  title: string;
  className?: string;
  onClose: () => void;
  dismissible?: boolean;
  dismissOnOutsidePress?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const container = useContext(DialogContainer);
  return <Dialog open disablePointerDismissal={!dismissOnOutsidePress || !dismissible} onOpenChange={(open) => {
    if (!open && dismissible) onClose();
  }}>
    <DialogContent className={className} initialFocus={initialFocus} showCloseButton={false} portalContainer={container}>
      <header>
        <DialogTitle render={<h3 />}>{title}</DialogTitle>
        {dismissible && <DialogCloseButton label={t("common.close")} />}
      </header>
      {children}
    </DialogContent>
  </Dialog>;
}
