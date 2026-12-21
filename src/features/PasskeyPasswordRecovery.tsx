import { useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { ApiError } from "../api";
import { AppDialog } from "../components/AppDialog";
import { SettingsButton } from "../components/SettingsButton";
import { Button } from "../components/ui/button";
import { DialogPresence } from "../components/ui/dialog-presence";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { translateError, useI18n } from "../i18n";
import { TotpBackupCodes, TotpSetupForm, type TotpStatus } from "./TotpSetup";
import type { PasskeyPasswordReplacement, useAccountCredentials } from "./useAccountCredentials";

type Actions = Pick<ReturnType<typeof useAccountCredentials>,
  "totpStatus" | "preparePasskeyPasswordRecovery" | "completePasskeyPasswordRecovery">;

export function PasskeyPasswordRecovery({ actions, disabled, onCommitted }: {
  actions: Actions; disabled?: boolean; onCommitted: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<TotpStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [mode, setMode] = useState<"replace" | "disable" | null>(null);
  const [replacement, setReplacement] = useState<PasskeyPasswordReplacement>();
  const [backupCodes, setBackupCodes] = useState<string[]>();

  function close() {
    setOpen(false);
    setError("");
    setPassword("");
    setConfirmation("");
    setMode(null);
    setStatus(undefined);
    setReplacement(undefined);
    setBackupCodes(undefined);
  }

  async function start() {
    setOpen(true);
    setBusy(true);
    try { setStatus(await actions.totpStatus()); }
    catch (reason) { setError(translateError(reason, t, "auth.operationFailed")); }
    finally { setBusy(false); }
  }

  async function commit(draft: PasskeyPasswordReplacement, code?: string) {
    const result = await actions.completePasskeyPasswordRecovery(draft, code);
    setReplacement(undefined);
    onCommitted();
    if (result.backupCodes) setBackupCodes(result.backupCodes);
    else close();
  }

  async function perform(action: () => Promise<void>) {
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (reason) {
      if (reason instanceof ApiError && reason.data.code === "TOTP_EXPIRED") setReplacement(undefined);
      if (!(reason instanceof DOMException && ["AbortError", "NotAllowedError"].includes(reason.name))) {
        setError(translateError(reason, t, "auth.operationFailed"));
      }
    }
    finally { setBusy(false); }
  }

  function authorize(event: FormEvent) {
    event.preventDefault();
    if (!mode) return;
    void perform(async () => {
      const draft = await actions.preparePasskeyPasswordRecovery(password, confirmation, mode);
      setPassword("");
      setConfirmation("");
      if (draft.setup) setReplacement(draft);
      else await commit(draft);
    });
  }

  return <>
    <SettingsButton icon={KeyRound} disabled={disabled || busy} onClick={() => void start()}>
      {t("passkeyRecovery.title")}
    </SettingsButton>
    <DialogPresence value={open ? true : null}>{() => <AppDialog className="settings-section totp-dialog"
      title={t(backupCodes ? "totp.backupCodes" : "passkeyRecovery.title")} onClose={close} dismissible={!busy && !backupCodes}>
      {backupCodes ? <TotpBackupCodes codes={backupCodes} onDone={close} />
        : replacement?.setup ? <TotpSetupForm setup={{ ...replacement.setup, ticket: replacement.ticket }} busy={busy} error={error}
          submitLabel={t("passkeyRecovery.saveAndEnable")} onConfirm={(code) => void perform(() => commit(replacement, code))} />
        : <form className="totp-form" onSubmit={authorize}>
          <p>{t("passkeyRecovery.description")}</p>
          <Field><FieldLabel>{t("auth.newMasterPassword")}
            <Input type="password" required autoFocus autoComplete="new-password" value={password} disabled={busy || disabled}
              onChange={(event) => setPassword(event.target.value)} />
          </FieldLabel></Field>
          <Field><FieldLabel>{t("auth.confirmPassword")}
            <Input type="password" required autoComplete="new-password" value={confirmation} disabled={busy || disabled}
              onChange={(event) => setConfirmation(event.target.value)} />
          </FieldLabel></Field>
          <fieldset className="passkey-recovery-options" disabled={busy || disabled}>
            <legend>{t("totp.title")}</legend>
            {status?.available && <label>
              <input type="radio" name="passkey-recovery-totp" value="replace" checked={mode === "replace"}
                onChange={() => setMode("replace")} />
              {t(status.enabled ? "passkeyRecovery.replaceTotp" : "passkeyRecovery.enableTotp")}
            </label>}
            <label>
              <input type="radio" name="passkey-recovery-totp" value="disable" checked={mode === "disable"}
                onChange={() => setMode("disable")} />
              {t(status?.enabled ? "totp.disable" : "passkeyRecovery.passwordOnly")}
            </label>
          </fieldset>
          {error && <p className="error" role="alert">{error}</p>}
          <Button type="submit" disabled={busy || !mode || disabled}>{t("passkeyRecovery.verify")}</Button>
        </form>}
    </AppDialog>}</DialogPresence>
  </>;
}
