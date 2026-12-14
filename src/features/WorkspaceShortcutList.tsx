import { AppDialog } from "../components/AppDialog";
import { Fragment } from "react";
import { useI18n } from "../i18n";

const shortcuts = [
  ["app.shortcutSwitch", ["Mod", "K"]],
  ["app.shortcutSearch", ["Mod", "Shift", "F"]],
  ["app.shortcutNewNote", ["Alt", "N"]],
  ["app.shortcutToggleSource", ["Mod", "/"]],
  ["app.shortcutToggleReadOnly", ["Mod", "Shift", "E"]],
  ["app.shortcutHelp", ["?"]]
] as const;

export function WorkspaceShortcutList() {
  const { t } = useI18n();
  const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  const modifier = isMac ? "⌘" : "Ctrl";
  return <dl className="shortcuts-list">
    {shortcuts.map(([label, keys]) => (
      <div key={label} className="shortcuts-row">
        <dt>{t(label)}</dt>
        <dd>{keys.map((key, index) => <Fragment key={key}>
          {index > 0 && " + "}
          <kbd>{key === "Mod" ? modifier : key}</kbd>
        </Fragment>)}</dd>
      </div>
    ))}
  </dl>;
}

export function ShortcutsHelpDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return <AppDialog className="workspace-shortcut-dialog shortcuts-dialog" title={t("app.shortcutsTitle")} onClose={onClose} dismissOnOutsidePress>
    <WorkspaceShortcutList />
  </AppDialog>;
}
