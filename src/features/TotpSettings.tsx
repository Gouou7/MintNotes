import { useEffect, useState, type FormEvent } from "react";
import { ShieldCheck } from "lucide-react";
import { AppDialog } from "../components/AppDialog";
import { SettingsButton } from "../components/SettingsButton";
import { SettingsItem } from "../components/SettingsItem";
import { Button } from "../components/ui/button";
import { DialogPresence } from "../components/ui/dialog-presence";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { translateError, useI18n } from "../i18n";
import { TotpBackupCodes, TotpSetupForm, type TotpSetup, type TotpStatus } from "./TotpSetup";
import type { useAccountCredentials } from "./useAccountCredentials";

type Actions = Pick<ReturnType<typeof useAccountCredentials>, "totpStatus" | "setupTotp" | "confirmTotp" | "changeTotp">;
type Action = "manage" | "setup" | "disable" | "backup-codes";
const labels = { manage: "totp.title", setup: "totp.setup", disable: "totp.disable", "backup-codes": "totp.regenerate" } as const;

export function TotpSettings({ actions, online }: { actions: Actions; online: boolean }) {
  const { t } = useI18n();
  const { totpStatus, setupTotp, confirmTotp, changeTotp } = actions;
  const [status, setStatus] = useState<TotpStatus>();
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<TotpSetup>();
  const [codes, setCodes] = useState<string[]>();
  useEffect(() => {
    if (!online) return;
    let active = true;
    void totpStatus().then((value) => { if (active) setStatus(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [online, totpStatus]);

  function reset(next: Action | null) {
    setAction(next);
    setError("");
    setPassword("");
    setCode("");
    setSetup(undefined);
    setCodes(undefined);
  }

  async function refreshStatus() {
    await totpStatus().then(setStatus).catch(() => undefined);
  }

  async function perform(operation: () => Promise<void>) {
    if (busy || !online) return;
    setBusy(true);
    setError("");
    try { await operation(); }
    catch (reason) { setError(translateError(reason, t, "auth.operationFailed")); }
    finally { setBusy(false); }
  }

  function authorize(event: FormEvent, pending: Exclude<Action, "manage">) {
    event.preventDefault();
    void perform(async () => {
      if (pending === "setup") {
        setSetup(await setupTotp(password, code || undefined));
      } else {
        const result = await changeTotp(pending, password, code);
        if ("backupCodes" in result) setCodes(result.backupCodes);
        else reset(null);
        await refreshStatus();
      }
      setPassword("");
      setCode("");
    });
  }

  function confirm(code: string) {
    if (!setup) return;
    void perform(async () => {
      const result = await confirmTotp(setup.ticket, code);
      setSetup(undefined);
      setCodes(result.backupCodes);
      await refreshStatus();
    });
  }

  if (!status || (!status.available && !status.enabled)) return null;
  const canRebind = status.canRebind;
  return <>
    <SettingsItem title={t("totp.title")} description={t(status.enabled ? "totp.enabledDescription" : "totp.description")}>
      <SettingsButton icon={ShieldCheck} disabled={!online || busy}
        onClick={() => reset(status.enabled ? "manage" : "setup")}>{t(status.enabled ? "totp.manage" : "totp.setup")}</SettingsButton>
    </SettingsItem>
    <DialogPresence value={action}>{(pending) => <AppDialog className="settings-section totp-dialog"
      title={t(codes ? "totp.backupCodes" : labels[pending])} onClose={() => reset(null)} dismissible={!busy && !codes}>
      {codes ? <TotpBackupCodes codes={codes} busy={busy} onDone={() => reset(null)} />
        : setup ? <TotpSetupForm setup={setup} busy={busy} error={error} onConfirm={confirm} />
        : pending === "manage" ? <div className="totp-backup-codes">
          <p>{t("totp.remainingCodes", { count: status.remainingCodes })}</p>
          <Button type="button" variant="secondary" disabled={!online || !status.available} onClick={() => reset("setup")}>{t("totp.replace")}</Button>
          <Button type="button" variant="secondary" disabled={!online} onClick={() => reset("backup-codes")}>{t("totp.regenerate")}</Button>
          <Button type="button" variant="destructive" disabled={!online} onClick={() => reset("disable")}>{t("totp.disable")}</Button>
        </div>
        : <form className="totp-form" onSubmit={(event) => authorize(event, pending)}>
          {pending === "setup" && <p>{t("totp.deviceNotice")}</p>}
          {pending === "backup-codes" && <p>{t("totp.regenerateHelp")}</p>}
          <Field><FieldLabel>{t("auth.currentPassword")}
            <Input type="password" autoFocus required autoComplete="current-password" value={password}
              onChange={(event) => setPassword(event.target.value)} />
          </FieldLabel></Field>
          {status.enabled && !(pending === "setup" && canRebind) && <Field><FieldLabel>{t("totp.codeOrBackup")}
            <Input required autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} value={code}
              onChange={(event) => setCode(event.target.value)} maxLength={45} />
          </FieldLabel></Field>}
          {error && <p className="error" role="alert">{error}</p>}
          <Button type="submit" variant={pending === "disable" ? "destructive" : "default"} disabled={busy || !online}>
            {t(pending === "setup" ? "totp.next" : labels[pending])}
          </Button>
        </form>}
    </AppDialog>}</DialogPresence>
  </>;
}
