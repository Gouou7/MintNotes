import { useContext, useEffect, useState, type CSSProperties } from "react";
import { DialogPresenceContext } from "../components/ui/dialog-presence";
import { normalizeFontSize } from "./appearance";
import { SettingsDialog } from "./SettingsDialog";
import { SettingsPage } from "./SettingsPage";
import type { SettingsPanelProps } from "./SettingsPanel";
import { SettingsPanelLoading } from "./SettingsPanelLoading";

type Panel = typeof import("./SettingsPanel").SettingsPanel;
let loadedPanel: Panel | undefined;
let panelRequest: Promise<Panel> | undefined;

export function loadSettingsPanel(): Promise<Panel> {
  return panelRequest ??= import("./SettingsPanel").then(({ SettingsPanel }) => {
    loadedPanel = SettingsPanel;
    return SettingsPanel;
  }, (error: unknown) => {
    panelRequest = undefined;
    throw error;
  });
}

export function useSettingsPanelPreload(ready: boolean) {
  useEffect(() => {
    if (!ready || panelRequest) return;
    const preload = () => { void loadSettingsPanel().catch(() => undefined); };
    if (typeof window.requestIdleCallback === "function") {
      const idle = window.requestIdleCallback(preload);
      return () => window.cancelIdleCallback(idle);
    }
    const timer = window.setTimeout(preload, 500);
    return () => window.clearTimeout(timer);
  }, [ready]);
}

export function SettingsPanelDialog({ onClose, pagePosition, onPageDismissibleChange, ...props }: SettingsPanelProps & {
  onClose: () => void;
  pagePosition?: "front" | "previous" | "offscreen";
  onPageDismissibleChange?: (dismissible: boolean) => void;
}) {
  const open = useContext(DialogPresenceContext)?.open ?? true;
  const [Panel, setPanel] = useState(() => loadedPanel);
  const [loadFailed, setLoadFailed] = useState(false);
  const [dismissible, setDismissible] = useState(true);

  useEffect(() => {
    if (!open || Panel) return;
    let active = true;
    void loadSettingsPanel().then((component) => {
      if (active) setPanel(() => component);
    }, () => {
      if (active) setLoadFailed(true);
    });
    return () => { active = false; };
  }, [open, Panel]);

  const trash = props.initialTab === "trash";
  const style = { "--settings-font-size": `${normalizeFontSize(props.preferences.fontSize)}px` } as CSSProperties;
  useEffect(() => {
    onPageDismissibleChange?.(dismissible);
    return () => onPageDismissibleChange?.(true);
  }, [dismissible, onPageDismissibleChange]);

  const content = Panel ? <Panel {...props} onDismissibleChange={setDismissible} /> : <SettingsPanelLoading trash={trash} failed={loadFailed} />;
  if (pagePosition) return <SettingsPage kind={trash ? "trash" : "settings"} position={pagePosition}
    style={style} onBack={onClose} dismissible={dismissible}>{content}</SettingsPage>;
  return <SettingsDialog onClose={onClose} dismissible={dismissible} style={style} className={trash ? "trash-manager-modal" : undefined}>
    {content}
  </SettingsDialog>;
}
