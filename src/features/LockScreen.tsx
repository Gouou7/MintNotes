import { Field, FieldLabel } from "@/components/ui/field";
import { Alert } from "@/components/ui/alert";
import { ConfirmationDialog } from "../components/Confirmation";
import { DialogPresence } from "../components/ui/dialog-presence";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type FormEvent, useState } from "react";
import { KeyRound, LockKeyhole, LockKeyholeOpen, LogOut, UserRoundCog, X } from "lucide-react";
import { AppIcon } from "../components/AppIcon";
import { translateError, useI18n } from "../i18n";
import { submitFormOnEnter } from "./formKeyboard";
import type { User } from "../types";
import { apiFailureDiagnostic } from "../api";
import { DiagnosticCopyButton } from "./diagnostics/DiagnosticCopyButton";
import { diagnosticEvent, type DiagnosticEvent } from "./diagnostics/events";

interface Props {
  user: User;
  browserOnline: boolean;
  onPin: (pin: string) => Promise<"ok" | "invalid" | "exhausted" | undefined>;
  hasPin?: boolean;
  onPasskey?: () => Promise<"ok" | "invalid" | "exhausted" | undefined>;
  onPasswordLogin: () => void;
  onSwitch?: () => void;
  onLogout: () => Promise<void>;
}

export function LockScreen({ user, browserOnline, onPin, hasPin = true, onPasskey, onPasswordLogin, onSwitch, onLogout }: Props) {
  const { t } = useI18n();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [diagnostic, setDiagnostic] = useState<DiagnosticEvent>();
  const [logoutConfirming, setLogoutConfirming] = useState(false);

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setDiagnostic(undefined);
    try {
      if (await onPin(pin) === "invalid") setError(t("lock.invalidPin"));
    } catch (reason) {
      setDiagnostic(diagnosticEvent({ phase: "auth", outcome: "failed", ...apiFailureDiagnostic(reason, "UNEXPECTED_ERROR") }));
      setError(translateError(reason, t, "lock.cannotUnlock"));
    } finally { setBusy(false); }
  };

  const logout = async () => {
    setBusy(true);
    try { await onLogout(); }
    finally { setBusy(false); }
  };

  const unlockWithPasskey = async () => {
    setBusy(true);
    setError("");
    setDiagnostic(undefined);
    try {
      if (await onPasskey?.() === "invalid") setError(t("auth.passkeyFailed"));
    } catch (reason) {
      if (!(reason instanceof DOMException && ["AbortError", "NotAllowedError"].includes(reason.name))) {
        setError(translateError(reason, t, "auth.passkeyFailed"));
      }
    } finally { setBusy(false); }
  };

  return <main className="auth-shell">
    <section className="auth-card lock-card">
      <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
      <h1 className="lock-user-name" title={user.displayName}>{user.displayName}</h1>
      <p className="lock-status"><AppIcon icon={LockKeyhole} size={16} />{t("lock.title")}</p>
      {!browserOnline && <p className="auth-guidance warning">{t("lock.offline")}</p>}
      <form onSubmit={unlock}>
        {hasPin && <Field><FieldLabel>{t("lock.devicePin")}<Input type="password" value={pin} onChange={(event) => setPin(event.target.value)} onKeyDown={submitFormOnEnter} enterKeyHint="done" autoFocus required /></FieldLabel></Field>}
        {error && <Alert className="error" variant="destructive">{error}</Alert>}
        {error && diagnostic && <DiagnosticCopyButton key={diagnostic.at} event={diagnostic} />}
        {hasPin && <Button type="submit" size="lg" disabled={busy}><AppIcon icon={LockKeyholeOpen} data-icon="inline-start" />{busy ? t("lock.unlocking") : t("lock.unlockWithPin")}</Button>}
        {onPasskey && <Button type="button" size="lg" variant={hasPin ? "secondary" : "default"} disabled={busy} onClick={() => void unlockWithPasskey()}>
          <AppIcon icon={KeyRound} data-icon="inline-start" />{t("lock.unlockWithPasskey")}
        </Button>}
        {browserOnline && <Button variant="secondary" size="lg" type="button" disabled={busy} onClick={onPasswordLogin}><AppIcon icon={KeyRound} data-icon="inline-start" />{t("lock.usePassword")}</Button>}
      </form>
      <div className="auth-account-actions">
        <Button variant="ghost" size="lg" type="button" disabled={busy} onClick={() => setLogoutConfirming(true)}><AppIcon icon={LogOut} data-icon="inline-start" />{t("lock.logout")}</Button>
        {onSwitch && <Button variant="ghost" size="lg" type="button" disabled={busy} onClick={onSwitch}><AppIcon icon={UserRoundCog} data-icon="inline-start" />{t("account.switch")}</Button>}
      </div>
    </section>
    <DialogPresence value={logoutConfirming}>{() => <ConfirmationDialog className="logout-confirm" title={t("settings.logoutTitle")}
      message={t("settings.logoutWarning")} action={t("app.logout")} icon={LogOut} destructive
      busy={busy} onCancel={() => setLogoutConfirming(false)} onConfirm={() => void logout()} />}</DialogPresence>
  </main>;
}
