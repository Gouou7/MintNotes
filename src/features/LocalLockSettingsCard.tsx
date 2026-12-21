import { useEffect, useState } from "react";
import { KeyRound, Trash2 } from "lucide-react";
import { AppDialog } from "../components/AppDialog";
import { SettingsButton } from "../components/SettingsButton";
import { SettingsItem } from "../components/SettingsItem";
import { SettingsSection } from "../components/SettingsSection";
import { DialogPresence } from "../components/ui/dialog-presence";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Switch } from "../components/ui/switch";
import {
  canEnableLocalLock,
  hasConfiguredPin,
  isValidDevicePin,
  requiresDeviceUnlock
} from "../crypto/deviceUnlock";
import { useI18n } from "../i18n";
import type { DeviceUnlockCredential } from "../storage/database";
import { submitFormOnEnter } from "./formKeyboard";
import { SecurityReauth } from "./SecurityReauth";
import type { SecurityContextSnapshot } from "./SecuritySettingsCard";
import type { ReauthProof, useAccountCredentials } from "./useAccountCredentials";

type CredentialsApi = ReturnType<typeof useAccountCredentials>;

type LocalLockDialog =
  | null
  | { kind: "disable-lock" }
  | { kind: "pin-manage" }
  | { kind: "pin-save"; change: boolean }
  | { kind: "pin-remove" };

export function LocalLockSettingsCard({
  credential,
  actions,
  online,
  securityContext
}: {
  credential: DeviceUnlockCredential | null;
  actions: CredentialsApi;
  online: boolean;
  securityContext: SecurityContextSnapshot;
}) {
  const { t } = useI18n();
  const [dialog, setDialog] = useState<LocalLockDialog>(null);
  const [newPin, setNewPin] = useState("");
  const lockEnabled = requiresDeviceUnlock(credential);
  const canEnable = canEnableLocalLock(credential);
  const pinConfigured = hasConfiguredPin(credential);
  const [autoLock, setAutoLock] = useState(lockEnabled ? (credential?.autoLockMinutes ?? 0) : 0);

  useEffect(() => {
    setAutoLock(lockEnabled ? (credential?.autoLockMinutes ?? 0) : 0);
  }, [credential?.autoLockMinutes, lockEnabled]);

  function openDialog(next: LocalLockDialog) {
    if (next && !actions.requireServerSession()) return;
    setNewPin("");
    setDialog(next);
  }

  function closeDialog() {
    setNewPin("");
    setDialog(null);
    actions.discardPending();
  }

  async function onToggleSwitch(nextChecked: boolean) {
    if (actions.busy) return;
    if (nextChecked) {
      if (!canEnable) return;
      await actions.toggleLocalLock(true);
    } else {
      openDialog({ kind: "disable-lock" });
    }
  }

  async function onDisableLockVerified(proof: ReauthProof) {
    if (await actions.toggleLocalLock(false, proof.ticket)) {
      setAutoLock(0);
      closeDialog();
    }
  }

  async function onSavePinVerified(proof: ReauthProof) {
    if (await actions.savePin(proof.ticket, newPin)) closeDialog();
  }

  async function onRemovePinVerified(proof: ReauthProof) {
    if (await actions.removePin(proof.ticket)) closeDialog();
  }

  async function onChangeAutoLock(minutes: number) {
    const previous = autoLock;
    setAutoLock(minutes);
    const ok = await actions.updateAutoLock(minutes);
    if (!ok) setAutoLock(previous);
  }

  const switchDescription = !canEnable
    ? t("localLock.noMethodHelp")
    : lockEnabled
      ? t("localLock.enabledDescription")
      : t("localLock.disabledDescription");

  const isDestructive = Boolean(dialog && (dialog.kind === "disable-lock" || dialog.kind === "pin-remove"));

  const dialogTitle = (() => {
    if (!dialog) return "";
    switch (dialog.kind) {
      case "disable-lock": return t("localLock.disableTitle");
      case "pin-manage": return t("localLock.pinTitle");
      case "pin-save": return t(dialog.change ? "settings.changePin" : "settings.setPin");
      case "pin-remove": return t("settings.removePin");
    }
  })();

  return <>
    <SettingsSection title={t("localLock.title")}>
      <SettingsItem title={t("localLock.switchTitle")} description={switchDescription}>
        {(control) => (
          <Switch
            className="settings-switch"
            {...control}
            aria-label={t("localLock.switchTitle")}
            checked={lockEnabled}
            disabled={actions.busy || !canEnable || (lockEnabled && !online)}
            onCheckedChange={(checked) => void onToggleSwitch(checked)}
          />
        )}
      </SettingsItem>

      <SettingsItem title={t("localLock.idleLockTitle")} description={t("localLock.idleLockHelp")}>
        {(control) => (
          <Select
            {...control}
            disabled={actions.busy || !lockEnabled}
            value={lockEnabled ? autoLock : 0}
            items={[
              { value: 0, label: t("localLock.off") },
              ...[1, 2, 5, 10, 15, 30, 60].map((minutes) => ({
                value: minutes,
                label: t(minutes === 1 ? "settings.minute" : "settings.minutes", { count: minutes })
              }))
            ]}
            onValueChange={(minutes) => void onChangeAutoLock(minutes)}
          />
        )}
      </SettingsItem>

      <SettingsItem
        title={t("localLock.pinTitle")}
        description={t(pinConfigured ? "localLock.pinConfiguredHelp" : "localLock.pinHelp")}
      >
        {pinConfigured ? (
          <SettingsButton
            icon={KeyRound}
            type="button"
            disabled={actions.busy || !online}
            onClick={() => openDialog({ kind: "pin-manage" })}
          >
            {t("action.manage")}
          </SettingsButton>
        ) : (
          <SettingsButton
            icon={KeyRound}
            type="button"
            disabled={actions.busy || !online}
            onClick={() => openDialog({ kind: "pin-save", change: false })}
          >
            {t("action.setup")}
          </SettingsButton>
        )}
      </SettingsItem>
    </SettingsSection>

    <DialogPresence value={dialog}>{(pending) => (
      <AppDialog
        className={`${isDestructive ? "danger-confirm" : "settings-dialog-panel"} pin-change-dialog settings-section`}
        title={dialogTitle}
        onClose={closeDialog}
        dismissible={!actions.busy}
      >
        {pending.kind === "pin-manage" ? (
          <div className="settings-dialog-menu">
            <p className="settings-help">{t("localLock.pinManageHelp")}</p>
            <div className="settings-actions">
              <SettingsButton icon={KeyRound} type="button" disabled={!online} onClick={() => openDialog({ kind: "pin-save", change: true })}>
                {t("settings.changePin")}
              </SettingsButton>
              <SettingsButton icon={Trash2} type="button" variant="destructive" disabled={!online} onClick={() => openDialog({ kind: "pin-remove" })}>
                {t("settings.removePin")}
              </SettingsButton>
            </div>
          </div>
        ) : pending.kind === "disable-lock" ? (
          <SecurityReauth
            purpose="local-lock.manage"
            actions={actions}
            totpEnabled={securityContext.totpEnabled}
            canUsePasskey={securityContext.canUsePasskey}
            description={t("localLock.disableConfirmHelp")}
            submitLabel={t("localLock.disableAction")}
            destructive
            disabled={actions.busy || !online}
            onCancel={closeDialog}
            onVerified={onDisableLockVerified}
          />
        ) : pending.kind === "pin-save" ? (
          <SecurityReauth
            purpose="local-lock.manage"
            actions={actions}
            totpEnabled={securityContext.totpEnabled}
            canUsePasskey={securityContext.canUsePasskey}
            description={t("settings.pinVerificationHelp")}
            extraFields={
              <Field><FieldLabel>{t("settings.newPin")}
                <Input
                  type="password"
                  minLength={4}
                  value={newPin}
                  onChange={(event) => setNewPin(event.target.value)}
                  onKeyDown={submitFormOnEnter}
                  enterKeyHint="next"
                  placeholder={t("settings.pinMin")}
                  autoFocus
                  required
                />
              </FieldLabel></Field>
            }
            submitLabel={t(pending.change ? "common.save" : "action.setup")}
            disabled={actions.busy || !online || !isValidDevicePin(newPin)}
            onCancel={closeDialog}
            onVerified={onSavePinVerified}
          />
        ) : (
          <SecurityReauth
            purpose="local-lock.manage"
            actions={actions}
            totpEnabled={securityContext.totpEnabled}
            canUsePasskey={securityContext.canUsePasskey}
            description={t("settings.removePinHelp")}
            submitLabel={t("settings.removePin")}
            destructive
            disabled={actions.busy || !online}
            onCancel={closeDialog}
            onVerified={onRemovePinVerified}
          />
        )}
      </AppDialog>
    )}</DialogPresence>
  </>;
}
