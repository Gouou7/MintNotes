import { createContext, useContext, useRef, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { DialogContainer } from "../components/AppDialog";
import { AppIcon } from "../components/AppIcon";
import { Button } from "../components/ui/button";
import { DialogCloseButton, DialogTitle } from "../components/ui/dialog";
import { useI18n } from "../i18n";

const PageBack = createContext<(() => void) | null>(null);

export function SettingsPage({ kind, position, style, onBack, dismissible, children }: {
  kind: "settings" | "trash";
  position: "front" | "previous" | "offscreen";
  style: CSSProperties;
  onBack: () => void;
  dismissible: boolean;
  children: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  return <section ref={container} className={`mobile-page settings-modal${kind === "trash" ? " trash-manager-modal" : ""}`}
    data-mobile-page={kind} data-position={position} inert={position !== "front"} aria-hidden={position !== "front" || undefined}
    aria-label={t(kind === "trash" ? "settings.trash" : "settings.title")} style={style}>
    <DialogContainer.Provider value={container}>
      <PageBack.Provider value={dismissible ? onBack : blocked}>{children}</PageBack.Provider>
    </DialogContainer.Provider>
  </section>;
}

function blocked() {}

export function SettingsHeading({ className, children, render }: { className?: string; children: ReactNode; render?: ReactElement }) {
  const page = useContext(PageBack);
  return page ? <h1 className={className}>{children}</h1> : <DialogTitle className={className} render={render}>{children}</DialogTitle>;
}

export function SettingsBackButton({ label, disabled }: { label: string; disabled?: boolean }) {
  const back = useContext(PageBack);
  const { t } = useI18n();
  if (!back) return <DialogCloseButton label={label} disabled={disabled} />;
  return <Button type="button" size="icon" variant="ghost" onClick={back} aria-label={t("app.back")}
    title={t("app.back")} disabled={disabled || back === blocked}><AppIcon icon={ArrowLeft} /></Button>;
}
