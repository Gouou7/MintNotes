import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, Download, KeyRound, Pencil, Plus, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { ApiError } from "../api";
import { AppDialog } from "../components/AppDialog";
import { AppIcon } from "../components/AppIcon";
import { SettingsButton } from "../components/SettingsButton";
import { SettingsItem } from "../components/SettingsItem";
import { SettingsSection } from "../components/SettingsSection";
import { Alert } from "../components/ui/alert";
import { Checkbox } from "../components/ui/checkbox";
import { DialogPresence } from "../components/ui/dialog-presence";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Item, ItemContent, ItemMedia } from "../components/ui/item";
import { Textarea } from "../components/ui/textarea";
import type { AccountRecoveryCrypto } from "../crypto/client";
import { supportsPasskeys, type AccountPasskey, type PasskeyDirectory } from "../crypto/passkey";
import { translateError, useI18n } from "../i18n";
import { submitFormOnEnter } from "./formKeyboard";
import { downloadRecoveryKey } from "./recoveryKey";
import { SecurityReauth } from "./SecurityReauth";
import { TotpBackupCodes, TotpSetupForm, type TotpSetup, type TotpStatus } from "./TotpSetup";
import {
  clearReauthProof,
  type PasswordTotpMode,
  type PreparedPasswordChange,
  type ReauthProof,
  type RecoveryKeyStatus,
  type useAccountCredentials
} from "./useAccountCredentials";

type CredentialsApi = ReturnType<typeof useAccountCredentials>;

type DialogState =
  | null
  | { kind: "password" }
  | { kind: "totp-manage" }
  | { kind: "totp-setup"; rebind: boolean }
  | { kind: "totp-disable" }
  | { kind: "totp-backup-codes" }
  | { kind: "passkey-add" }
  | { kind: "passkey-rename"; key: AccountPasskey }
  | { kind: "passkey-revoke"; key: AccountPasskey }
  | { kind: "recovery-manage" }
  | { kind: "recovery-set"; rotate: boolean }
  | { kind: "recovery-revoke" };

export interface SecurityContextSnapshot {
  totpEnabled: boolean;
  totpCanRebind: boolean;
  canUsePasskey: boolean;
}

export function SecuritySettingsCard({
  username,
  actions,
  online,
  initialRecoveryRotate = false,
  onRecoveryRotateHandled,
  onSecurityContextChange,
  onDismissibleChange
}: {
  username: string;
  actions: CredentialsApi;
  online: boolean;
  initialRecoveryRotate?: boolean;
  onRecoveryRotateHandled?: () => void;
  onSecurityContextChange?: (context: SecurityContextSnapshot) => void;
  onDismissibleChange?: (dismissible: boolean) => void;
}) {
  const { t, formatDateTime } = useI18n();
  const [totp, setTotp] = useState<TotpStatus>();
  const [directory, setDirectory] = useState<PasskeyDirectory>();
  const [recovery, setRecovery] = useState<RecoveryKeyStatus>();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Password change dialog state
  const [passwordMethod, setPasswordMethod] = useState<"password" | "passkey">("password");
  const [currentPassword, setCurrentPassword] = useState("");
  const [currentTotpCode, setCurrentTotpCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordTotpMode, setPasswordTotpMode] = useState<PasswordTotpMode>("keep");
  const [preparedPassword, setPreparedPassword] = useState<PreparedPasswordChange | null>(null);

  // TOTP setup & backup codes state
  const [totpSetup, setTotpSetup] = useState<TotpSetup | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);

  // Passkey add/rename state
  const [passkeyName, setPasskeyName] = useState("");
  const [stagedPasskey, setStagedPasskey] = useState<{
    flow: string;
    options: PublicKeyCredentialCreationOptionsJSON;
    name: string;
  } | null>(null);

  // Recovery key staged state (only committed after user confirms saved)
  const [stagedRecovery, setStagedRecovery] = useState<{
    ticket: string;
    draft: AccountRecoveryCrypto;
    rotate: boolean;
  } | null>(null);
  const [recoveryConfirmed, setRecoveryConfirmed] = useState(false);
  const [recoveryCopyState, setRecoveryCopyState] = useState<"idle" | "copied" | "failed">("idle");

  const capable = supportsPasskeys();
  const passkeys = directory?.passkeys ?? [];
  const sitePasskeys = passkeys.filter((entry) => entry.rpId === directory?.rpId);
  const canUsePasskey = capable && sitePasskeys.length > 0;
  const totpEnabled = Boolean(totp?.enabled);
  const totpCanRebind = Boolean(totp?.canRebind);

  useEffect(() => {
    onSecurityContextChange?.({ totpEnabled, totpCanRebind, canUsePasskey });
  }, [canUsePasskey, onSecurityContextChange, totpCanRebind, totpEnabled]);

  useEffect(() => {
    onDismissibleChange?.(!backupCodes);
  }, [backupCodes, onDismissibleChange]);

  const refreshAll = async () => {
    if (!online) return;
    const [nextTotp, nextPasskeys, nextRecovery] = await Promise.all([
      actions.totpStatus().catch(() => undefined),
      actions.listPasskeys().catch(() => undefined),
      actions.recoveryKeyStatus().catch(() => undefined)
    ]);
    if (nextTotp) setTotp(nextTotp);
    if (nextPasskeys) setDirectory(nextPasskeys);
    if (nextRecovery) setRecovery(nextRecovery);
  };

  useEffect(() => {
    if (!online) return;
    let active = true;
    void Promise.all([
      actions.totpStatus().catch(() => undefined),
      actions.listPasskeys().catch(() => undefined),
      actions.recoveryKeyStatus().catch(() => undefined)
    ]).then(([nextTotp, nextPasskeys, nextRecovery]) => {
      if (!active) return;
      if (nextTotp) setTotp(nextTotp);
      if (nextPasskeys) setDirectory(nextPasskeys);
      if (nextRecovery) setRecovery(nextRecovery);
    });
    return () => { active = false; };
  }, [actions.listPasskeys, actions.recoveryKeyStatus, actions.totpStatus, online]);

  useEffect(() => {
    if (!initialRecoveryRotate || !online || !recovery) return;
    openDialog({ kind: "recovery-set", rotate: recovery.enabled });
    onRecoveryRotateHandled?.();
  }, [initialRecoveryRotate, onRecoveryRotateHandled, online, recovery]);

  function resetDialogFields() {
    setError("");
    setPasswordMethod("password");
    setCurrentPassword("");
    setCurrentTotpCode("");
    setNewPassword("");
    setConfirmPassword("");
    setPasswordTotpMode("keep");
    setPreparedPassword(null);
    setTotpSetup(null);
    setBackupCodes(null);
    setPasskeyName("");
    setStagedPasskey(null);
    setStagedRecovery(null);
    setRecoveryConfirmed(false);
    setRecoveryCopyState("idle");
  }

  function openDialog(next: DialogState) {
    if (next && !actions.requireServerSession()) return;
    resetDialogFields();
    if (next?.kind === "passkey-rename") setPasskeyName(next.key.name);
    setDialog(next);
  }

  function closeDialog() {
    resetDialogFields();
    setDialog(null);
    actions.discardPending();
  }

  async function submitPasswordChange(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (newPassword.length < 10) {
      setError(t("auth.newPasswordMin"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t("auth.newPasswordMismatch"));
      return;
    }
    setBusy(true);
    setError("");
    let proof: ReauthProof | undefined;
    try {
      if (passwordMethod === "password") {
        proof = await actions.reauthWithPassword(
          "password.change",
          currentPassword,
          totpEnabled ? currentTotpCode : undefined
        );
        const prepared = await actions.preparePasswordChange(proof, newPassword, confirmPassword, "keep");
        await actions.commitPasswordChange(prepared);
        closeDialog();
        void refreshAll();
      } else {
        proof = await actions.reauthWithPasskey("password.change");
        const prepared = await actions.preparePasswordChange(proof, newPassword, confirmPassword, passwordTotpMode);
        setNewPassword("");
        setConfirmPassword("");
        if (prepared.totpSetup) {
          setPreparedPassword(prepared);
        } else {
          const result = await actions.commitPasswordChange(prepared);
          void refreshAll();
          if (result.backupCodes?.length) setBackupCodes(result.backupCodes);
          else closeDialog();
        }
      }
    } catch (reason) {
      clearReauthProof(proof);
      if (!(reason instanceof DOMException && ["AbortError", "NotAllowedError"].includes(reason.name))) {
        setError(translateError(reason, t, "notice.passwordChangeFailed"));
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmPasswordChangeTotp(code: string) {
    if (!preparedPassword || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await actions.commitPasswordChange(preparedPassword, code);
      setPreparedPassword(null);
      void refreshAll();
      if (result.backupCodes?.length) setBackupCodes(result.backupCodes);
      else closeDialog();
    } catch (reason) {
      if (reason instanceof ApiError && (reason.data.code === "REAUTH_EXPIRED" || reason.data.code === "TOTP_EXPIRED")) {
        setPreparedPassword(null);
      }
      setError(translateError(reason, t, "auth.operationFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function handleTotpReauth(proof: ReauthProof, action: "setup" | "disable" | "backup-codes") {
    setBusy(true);
    setError("");
    try {
      if (action === "setup") {
        const setup = await actions.setupTotp(proof.ticket);
        setTotpSetup(setup);
      } else if (action === "disable") {
        await actions.disableTotp(proof.ticket);
        closeDialog();
        void refreshAll();
      } else {
        const result = await actions.regenerateBackupCodes(proof.ticket);
        setBackupCodes(result.backupCodes);
        void refreshAll();
      }
    } catch (reason) {
      setError(translateError(reason, t, "auth.operationFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function confirmTotpSetup(code: string) {
    if (!totpSetup || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await actions.confirmTotp(totpSetup.ticket, code);
      setTotpSetup(null);
      setBackupCodes(result.backupCodes);
      void refreshAll();
    } catch (reason) {
      setError(translateError(reason, t, "auth.operationFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function handlePrepareAddPasskey(proof: ReauthProof) {
    const trimmed = passkeyName.trim();
    if (!trimmed) return;
    const prepared = await actions.prepareAddPasskey(trimmed, proof.ticket);
    setError("");
    setStagedPasskey(prepared);
  }

  async function handleCompleteAddPasskey() {
    if (!stagedPasskey || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await actions.completeAddPasskey(stagedPasskey.flow, stagedPasskey.options);
      if (updated) setDirectory(updated);
      else void refreshAll();
      closeDialog();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) {
        setStagedPasskey(null);
      }
      setError(translateError(reason, t, "auth.passkeyFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function submitRenamePasskey(event: FormEvent, key: AccountPasskey) {
    event.preventDefault();
    const trimmed = passkeyName.trim();
    if (!trimmed || busy) return;
    if (trimmed === key.name) {
      closeDialog();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await actions.renamePasskey(key.id, trimmed);
      setDirectory((previous) => previous && {
        ...previous,
        passkeys: previous.passkeys.map((entry) => entry.id === key.id ? { ...entry, name: trimmed } : entry)
      });
      closeDialog();
    } catch (reason) {
      setError(translateError(reason, t, "auth.operationFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokePasskey(key: AccountPasskey, proof: ReauthProof) {
    const updated = await actions.revokePasskey(key.id, proof.ticket);
    if (updated) setDirectory(updated);
    else void refreshAll();
    closeDialog();
  }

  async function handleStartRecoverySet(proof: ReauthProof, rotate: boolean) {
    const draft = await actions.generateRecoveryKey();
    setStagedRecovery({ ticket: proof.ticket, draft, rotate });
    setRecoveryConfirmed(false);
    setRecoveryCopyState("idle");
  }

  async function commitStagedRecovery() {
    if (!stagedRecovery || !recoveryConfirmed || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await actions.commitRecoveryKey(
        stagedRecovery.ticket,
        stagedRecovery.draft,
        stagedRecovery.rotate
      );
      setRecovery(updated);
      closeDialog();
    } catch (reason) {
      setError(translateError(reason, t, "notice.recoveryResetFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeRecovery(proof: ReauthProof) {
    const updated = await actions.revokeRecoveryKey(proof.ticket);
    setRecovery(updated);
    closeDialog();
  }

  async function copyStagedRecovery() {
    if (!stagedRecovery) return;
    try {
      await navigator.clipboard.writeText(stagedRecovery.draft.recoveryCode);
      setRecoveryCopyState("copied");
    } catch {
      setRecoveryCopyState("failed");
    }
  }

  const showNewPasswordMin = newPassword.length > 0 && newPassword.length < 10;
  const showNewPasswordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;

  const isDestructiveDialog = Boolean(
    dialog && (dialog.kind === "totp-disable" || dialog.kind === "passkey-revoke" || dialog.kind === "recovery-revoke")
  );

  const dialogTitle = (() => {
    if (backupCodes) return t("totp.backupCodes");
    if (!dialog) return "";
    switch (dialog.kind) {
      case "password": return t("settings.changePassword");
      case "totp-manage": return t("totp.title");
      case "totp-setup": return t(dialog.rebind ? "totp.replace" : "totp.setup");
      case "totp-disable": return t("totp.disable");
      case "totp-backup-codes": return t("totp.regenerate");
      case "passkey-add": return t("settings.addPasskey");
      case "passkey-rename": return t("settings.renamePasskeyTitle");
      case "passkey-revoke": return t("settings.revokePasskey");
      case "recovery-manage": return t("settings.recoveryKey");
      case "recovery-set": return t(dialog.rotate ? "recoveryKey.rotate" : "recoveryKey.add");
      case "recovery-revoke": return t("recoveryKey.revoke");
    }
  })();

  const recoveryDescription = recovery?.enabled && recovery.createdAt
    ? t("recoveryKey.enabledStatus", { date: formatDateTime(recovery.createdAt) })
    : t("recoveryKey.disabledStatus");

  return <>
    <SettingsSection title={t("totp.signInSecurity")}>
      {/* Peer 1: Master Password + nested TOTP sub-item */}
      <div className="security-peer-group">
        <SettingsItem title={t("auth.masterPassword")} description={t("settings.changePasswordHelp")}>
          <SettingsButton
            icon={KeyRound}
            type="button"
            disabled={busy || !online}
            onClick={() => openDialog({ kind: "password" })}
          >
            {t("action.change")}
          </SettingsButton>
        </SettingsItem>
        {totp && (totp.available || totp.enabled) && (
          <div className="settings-subitem">
            <SettingsItem
              title={t("totp.title")}
              description={totp.enabled
                ? t("totp.enabledWithCodes", { count: totp.remainingCodes })
                : t("totp.description")}
            >
              <SettingsButton
                icon={ShieldCheck}
                type="button"
                disabled={busy || !online}
                onClick={() => openDialog(totp.enabled ? { kind: "totp-manage" } : { kind: "totp-setup", rebind: false })}
              >
                {t(totp.enabled ? "action.manage" : "action.enable")}
              </SettingsButton>
            </SettingsItem>
          </div>
        )}
      </div>

      {/* Peer 2: Passkeys */}
      {(directory?.rpId || passkeys.length > 0) && (
        <div className="security-peer-group">
          <SettingsItem title={t("settings.passkeys")} description={t("settings.passkeyHelp")}>
            <SettingsButton
              icon={Plus}
              type="button"
              disabled={!online || !capable || !directory?.rpId || busy}
              onClick={() => openDialog({ kind: "passkey-add" })}
            >
              {t("action.add")}
            </SettingsButton>
          </SettingsItem>
          {passkeys.length > 0 && (
            <div className="session-list settings-list">
              {passkeys.map((key) => (
                <Item className="session-row settings-list-row" key={key.id} render={<article />}>
                  <ItemMedia className="settings-list-icon"><AppIcon icon={KeyRound} size={18} /></ItemMedia>
                  <ItemContent className="session-details settings-list-details">
                    <strong>{key.name}</strong>
                    <span>{t("settings.passkeyAdded", { date: formatDateTime(key.createdAt) })}</span>
                    {key.lastUsedAt && <small>{t("settings.lastOnline", { date: formatDateTime(key.lastUsedAt) })}</small>}
                  </ItemContent>
                  <div className="settings-list-actions">
                    <SettingsButton
                      icon={Pencil}
                      type="button"
                      disabled={!online || busy}
                      onClick={() => openDialog({ kind: "passkey-rename", key })}
                    >
                      {t("action.rename")}
                    </SettingsButton>
                    <SettingsButton
                      icon={Trash2}
                      type="button"
                      variant="destructive"
                      disabled={!online || busy}
                      onClick={() => openDialog({ kind: "passkey-revoke", key })}
                    >
                      {t("action.revoke")}
                    </SettingsButton>
                  </div>
                </Item>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Peer 3: Recovery Key */}
      <div className="security-peer-group">
        <SettingsItem title={t("settings.recoveryKey")} description={recoveryDescription}>
          {recovery?.enabled ? (
            <SettingsButton
              icon={KeyRound}
              type="button"
              disabled={busy || !online}
              onClick={() => openDialog({ kind: "recovery-manage" })}
            >
              {t("action.manage")}
            </SettingsButton>
          ) : (
            <SettingsButton
              icon={Plus}
              type="button"
              disabled={busy || !online}
              onClick={() => openDialog({ kind: "recovery-set", rotate: false })}
            >
              {t("action.add")}
            </SettingsButton>
          )}
        </SettingsItem>
      </div>
    </SettingsSection>

    <DialogPresence value={dialog}>{(pending) => (
      <AppDialog
        className={`${isDestructiveDialog ? "danger-confirm" : "settings-dialog-panel"} account-credential-dialog settings-section`}
        title={dialogTitle}
        onClose={closeDialog}
        dismissible={!busy && !backupCodes}
      >
        {backupCodes ? (
          <TotpBackupCodes codes={backupCodes} busy={busy} onDone={closeDialog} />
        ) : pending.kind === "password" ? (
          preparedPassword?.totpSetup ? (
            <TotpSetupForm
              setup={{ ...preparedPassword.totpSetup, ticket: preparedPassword.ticket }}
              busy={busy}
              error={error}
              submitLabel={t("passkeyRecovery.saveAndEnable")}
              onConfirm={(code) => void confirmPasswordChangeTotp(code)}
            />
          ) : (
            <div className="reauth-step">
              <p className="settings-help">{t("settings.changePasswordHelp")}</p>
              {canUsePasskey && (
                <div className="reauth-method-switch" role="tablist" aria-label={t("reauth.chooseMethod")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={passwordMethod === "password"}
                    className="reauth-method-tab"
                    data-active={passwordMethod === "password" ? "" : undefined}
                    disabled={busy}
                    onClick={() => { setPasswordMethod("password"); setError(""); }}
                  >
                    {t("reauth.methodPassword")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={passwordMethod === "passkey"}
                    className="reauth-method-tab"
                    data-active={passwordMethod === "passkey" ? "" : undefined}
                    disabled={busy}
                    onClick={() => { setPasswordMethod("passkey"); setPasswordTotpMode("keep"); setError(""); }}
                  >
                    {t("reauth.methodPasskey")}
                  </button>
                </div>
              )}
              <form className="compact-form" onSubmit={(event) => void submitPasswordChange(event)}>

              {passwordMethod === "password" && (
                <>
                  <Field><FieldLabel>{t("auth.currentPassword")}
                    <Input
                      type="password"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(event) => setCurrentPassword(event.target.value)}
                      onKeyDown={submitFormOnEnter}
                      enterKeyHint="next"
                      autoFocus
                      required
                    />
                  </FieldLabel></Field>
                  {totpEnabled && (
                    <Field><FieldLabel>{t("totp.codeOrBackup")}
                      <Input
                        autoComplete="one-time-code"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={currentTotpCode}
                        maxLength={45}
                        onChange={(event) => setCurrentTotpCode(event.target.value)}
                        onKeyDown={submitFormOnEnter}
                        enterKeyHint="next"
                        required
                      />
                    </FieldLabel></Field>
                  )}
                </>
              )}

              <Field>
                <FieldLabel>{t("auth.newMasterPassword")}
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    onKeyDown={submitFormOnEnter}
                    enterKeyHint="next"
                    autoFocus={passwordMethod === "passkey"}
                    required
                  />
                </FieldLabel>
                {showNewPasswordMin && <p className="settings-help" role="status">{t("auth.newPasswordMin")}</p>}
              </Field>
              <Field>
                <FieldLabel>{t("auth.confirmNewPassword")}
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    onKeyDown={submitFormOnEnter}
                    enterKeyHint="done"
                    required
                  />
                </FieldLabel>
                {showNewPasswordMismatch && <p className="settings-help" role="status">{t("auth.newPasswordMismatch")}</p>}
              </Field>

              {passwordMethod === "passkey" && (totp?.available || totpEnabled) && (
                <fieldset className="passkey-recovery-options" disabled={busy}>
                  <legend>{t("totp.title")}</legend>
                  <label>
                    <input
                      type="radio"
                      name="password-change-totp"
                      value="keep"
                      checked={passwordTotpMode === "keep"}
                      onChange={() => setPasswordTotpMode("keep")}
                    />
                    {t(totpEnabled ? "passkeyRecovery.keepTotp" : "passkeyRecovery.passwordOnly")}
                  </label>
                  {totp?.available && (
                    <label>
                      <input
                        type="radio"
                        name="password-change-totp"
                        value="replace"
                        checked={passwordTotpMode === "replace"}
                        onChange={() => setPasswordTotpMode("replace")}
                      />
                      {t(totpEnabled ? "passkeyRecovery.replaceTotp" : "passkeyRecovery.enableTotp")}
                    </label>
                  )}
                  {totpEnabled && (
                    <label>
                      <input
                        type="radio"
                        name="password-change-totp"
                        value="disable"
                        checked={passwordTotpMode === "disable"}
                        onChange={() => setPasswordTotpMode("disable")}
                      />
                      {t("totp.disable")}
                    </label>
                  )}
                </fieldset>
              )}

              {error && <Alert variant="destructive">{error}</Alert>}
              <div className="settings-actions">
                <SettingsButton icon={X} type="button" disabled={busy} onClick={closeDialog}>{t("common.cancel")}</SettingsButton>
                <SettingsButton icon={KeyRound} type="submit" variant="default" disabled={busy}>
                  {t(passwordMethod === "passkey" ? "passkeyRecovery.verify" : "common.save")}
                </SettingsButton>
              </div>
              </form>
            </div>
          )
        ) : pending.kind === "totp-manage" ? (
          <div className="settings-dialog-menu">
            <p className="settings-help">{t("totp.remainingCodes", { count: totp?.remainingCodes ?? 0 })}</p>
            <div className="settings-actions">
              <SettingsButton icon={RefreshCw} type="button" disabled={!online || !totp?.available} onClick={() => openDialog({ kind: "totp-setup", rebind: true })}>{t("totp.replace")}</SettingsButton>
              <SettingsButton icon={KeyRound} type="button" disabled={!online} onClick={() => openDialog({ kind: "totp-backup-codes" })}>{t("totp.regenerate")}</SettingsButton>
              <SettingsButton icon={Trash2} type="button" variant="destructive" disabled={!online} onClick={() => openDialog({ kind: "totp-disable" })}>{t("action.disable")}</SettingsButton>
            </div>
          </div>
        ) : pending.kind === "totp-setup" ? (
          totpSetup ? (
            <TotpSetupForm setup={totpSetup} busy={busy} error={error} onConfirm={(code) => void confirmTotpSetup(code)} />
          ) : (
            <SecurityReauth
              purpose={pending.rebind ? "totp.rebind" : "totp.setup"}
              actions={actions}
              totpEnabled={totpEnabled}
              canRebind={totpCanRebind}
              canUsePasskey={canUsePasskey}
              description={t("totp.deviceNotice")}
              submitLabel={t("totp.next")}
              disabled={busy || !online}
              onCancel={closeDialog}
              onVerified={(proof) => handleTotpReauth(proof, "setup")}
            />
          )
        ) : pending.kind === "totp-disable" ? (
          <SecurityReauth
            purpose="totp.disable"
            actions={actions}
            totpEnabled={totpEnabled}
            canUsePasskey={canUsePasskey}
            description={t("totp.disableHelp")}
            submitLabel={t("totp.disable")}
            destructive
            disabled={busy || !online}
            onCancel={closeDialog}
            onVerified={(proof) => handleTotpReauth(proof, "disable")}
          />
        ) : pending.kind === "totp-backup-codes" ? (
          <SecurityReauth
            purpose="totp.backup-codes"
            actions={actions}
            totpEnabled={totpEnabled}
            canUsePasskey={canUsePasskey}
            description={t("totp.regenerateHelp")}
            submitLabel={t("totp.regenerate")}
            disabled={busy || !online}
            onCancel={closeDialog}
            onVerified={(proof) => handleTotpReauth(proof, "backup-codes")}
          />
        ) : pending.kind === "passkey-add" ? (
          stagedPasskey ? (
            <div className="settings-dialog-menu">
              <p className="settings-help">{t("settings.passkeyReadyHelp", { name: stagedPasskey.name })}</p>
              {error && <Alert variant="destructive">{error}</Alert>}
              <div className="settings-actions">
                <SettingsButton icon={X} type="button" disabled={busy} onClick={closeDialog}>{t("common.cancel")}</SettingsButton>
                <SettingsButton icon={KeyRound} type="button" variant="default" disabled={busy || !online} onClick={() => void handleCompleteAddPasskey()}>
                  {t("settings.createPasskey")}
                </SettingsButton>
              </div>
            </div>
          ) : (
            <SecurityReauth
              purpose="passkey.add"
              actions={actions}
              totpEnabled={totpEnabled}
              canUsePasskey={canUsePasskey}
              extraFields={
                <Field><FieldLabel>{t("settings.passkeyName")}
                  <Input
                    value={passkeyName}
                    onChange={(event) => setPasskeyName(event.target.value)}
                    required
                    maxLength={80}
                    autoFocus
                  />
                </FieldLabel></Field>
              }
              submitLabel={t("reauth.continue")}
              disabled={busy || !online || !passkeyName.trim()}
              onCancel={closeDialog}
              onVerified={handlePrepareAddPasskey}
            />
          )
        ) : pending.kind === "passkey-rename" ? (
          <form className="compact-form" onSubmit={(event) => void submitRenamePasskey(event, pending.key)}>
            <Field><FieldLabel>{t("settings.passkeyName")}
              <Input
                value={passkeyName}
                onChange={(event) => setPasskeyName(event.target.value)}
                onKeyDown={submitFormOnEnter}
                enterKeyHint="done"
                maxLength={80}
                autoFocus
                required
              />
            </FieldLabel></Field>
            {error && <Alert variant="destructive">{error}</Alert>}
            <div className="settings-actions">
              <SettingsButton icon={X} type="button" disabled={busy} onClick={closeDialog}>{t("common.cancel")}</SettingsButton>
              <SettingsButton icon={Check} type="submit" variant="default" disabled={busy || !passkeyName.trim()}>{t("common.save")}</SettingsButton>
            </div>
          </form>
        ) : pending.kind === "passkey-revoke" ? (
          <SecurityReauth
            purpose="passkey.revoke"
            actions={actions}
            totpEnabled={totpEnabled}
            canUsePasskey={canUsePasskey}
            description={t("settings.revokePasskeyHelp", { name: pending.key.name })}
            submitLabel={t("action.revoke")}
            destructive
            disabled={busy || !online}
            onCancel={closeDialog}
            onVerified={(proof) => handleRevokePasskey(pending.key, proof)}
          />
        ) : pending.kind === "recovery-manage" ? (
          <div className="settings-dialog-menu">
            <p className="settings-help">{recoveryDescription}</p>
            <p className="settings-help">{t("recoveryKey.securityWarning")}</p>
            <div className="settings-actions">
              <SettingsButton icon={RefreshCw} type="button" disabled={!online} onClick={() => openDialog({ kind: "recovery-set", rotate: true })}>
                {t("action.rotate")}
              </SettingsButton>
              <SettingsButton icon={Trash2} type="button" variant="destructive" disabled={!online} onClick={() => openDialog({ kind: "recovery-revoke" })}>
                {t("action.revoke")}
              </SettingsButton>
            </div>
          </div>
        ) : pending.kind === "recovery-set" ? (
          stagedRecovery ? (
            <div className="recovery-result">
              <p className="auth-guidance warning">{t("recoveryKey.securityWarning")}</p>
              {stagedRecovery.rotate && <p className="settings-help">{t("recoveryKey.rotateDeferredNote")}</p>}
              <strong>{t("settings.recoveryShownOnce")}</strong>
              <Textarea className="selectable-secret" readOnly rows={3} value={stagedRecovery.draft.recoveryCode} />
              <div className="settings-actions">
                <SettingsButton icon={recoveryCopyState === "copied" ? Check : Copy} type="button" onClick={() => void copyStagedRecovery()}>
                  {t(recoveryCopyState === "copied" ? "auth.recovery.copied" : "common.copy")}
                </SettingsButton>
                <SettingsButton icon={Download} type="button" onClick={() => downloadRecoveryKey(username, stagedRecovery.draft.recoveryCode)}>
                  {t("common.download")}
                </SettingsButton>
              </div>
              {recoveryCopyState === "failed" && <p className="error" role="alert">{t("auth.recovery.copyFailed")}</p>}
              <label className="recovery-confirm">
                <Checkbox checked={recoveryConfirmed} onCheckedChange={(checked) => setRecoveryConfirmed(checked)} />
                <span>{t("auth.recovery.confirm")}</span>
              </label>
              {error && <Alert variant="destructive">{error}</Alert>}
              <div className="settings-actions">
                <SettingsButton icon={X} type="button" disabled={busy} onClick={closeDialog}>{t("common.cancel")}</SettingsButton>
                <SettingsButton
                  icon={Check}
                  type="button"
                  variant="default"
                  disabled={!recoveryConfirmed || busy}
                  onClick={() => void commitStagedRecovery()}
                >
                  {t(stagedRecovery.rotate ? "recoveryKey.confirmRotate" : "recoveryKey.confirmAdd")}
                </SettingsButton>
              </div>
            </div>
          ) : (
            <SecurityReauth
              purpose="recovery-key.set"
              actions={actions}
              totpEnabled={totpEnabled}
              canUsePasskey={canUsePasskey}
              description={t(pending.rotate ? "recoveryKey.rotateVerifyHelp" : "recoveryKey.addVerifyHelp")}
              submitLabel={t("reauth.continue")}
              disabled={busy || !online}
              onCancel={closeDialog}
              onVerified={(proof) => handleStartRecoverySet(proof, pending.rotate)}
            />
          )
        ) : (
          <SecurityReauth
            purpose="recovery-key.revoke"
            actions={actions}
            totpEnabled={totpEnabled}
            canUsePasskey={canUsePasskey}
            description={t("recoveryKey.revokeHelp")}
            submitLabel={t("recoveryKey.revoke")}
            destructive
            disabled={busy || !online}
            onCancel={closeDialog}
            onVerified={handleRevokeRecovery}
          />
        )}
      </AppDialog>
    )}</DialogPresence>
  </>;
}
