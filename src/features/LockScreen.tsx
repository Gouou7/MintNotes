import { Field, FieldLabel } from "@/components/ui/field";
import { Alert } from "@/components/ui/alert";
import { ConfirmationDialog } from "../components/Confirmation";
import { DialogPresence } from "../components/ui/dialog-presence";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { KeyRound, LockKeyhole, LockKeyholeOpen, LogOut, UserRoundCog } from "lucide-react";
import { AppIcon } from "../components/AppIcon";
import { hasPlatformAuthenticator } from "../crypto/passkey";
import { translateError, useI18n } from "../i18n";
import { submitFormOnEnter } from "./formKeyboard";
import type { User } from "../types";
import { apiFailureDiagnostic } from "../api";
import { DiagnosticCopyButton } from "./diagnostics/DiagnosticCopyButton";
import { diagnosticEvent, type DiagnosticEvent } from "./diagnostics/events";

const DISMISS_REARM_HIDDEN_MS = 3_000;

interface Props {
  user: User;
  browserOnline: boolean;
  onPin: (pin: string) => Promise<"ok" | "invalid" | "exhausted" | undefined>;
  hasPin?: boolean;
  onPasskey?: (signal?: AbortSignal) => Promise<"ok" | "invalid" | "exhausted" | undefined>;
  autoPasskeyOnMount?: boolean;
  onPasswordLogin: () => void;
  onSwitch?: () => void;
  onLogout: () => Promise<void>;
}

export function LockScreen({
  user,
  browserOnline,
  onPin,
  hasPin = true,
  onPasskey,
  autoPasskeyOnMount = false,
  onPasswordLogin,
  onSwitch,
  onLogout
}: Props) {
  const { t } = useI18n();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [diagnostic, setDiagnostic] = useState<DiagnosticEvent>();
  const [logoutConfirming, setLogoutConfirming] = useState(false);

  const onPasskeyRef = useRef(onPasskey);
  onPasskeyRef.current = onPasskey;
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const logoutConfirmingRef = useRef(logoutConfirming);
  logoutConfirmingRef.current = logoutConfirming;
  const autoPasskeyOnMountRef = useRef(autoPasskeyOnMount);
  autoPasskeyOnMountRef.current = autoPasskeyOnMount;

  const mountedRef = useRef(false);
  const inFlightRef = useRef(false);
  const attemptTokenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const userDismissedRef = useRef(false);
  const hiddenAtRef = useRef<number | null>(
    typeof document !== "undefined" && document.visibilityState === "hidden" ? Date.now() : null
  );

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

  const unlockWithPasskey = useCallback(async (automatic = false) => {
    const passkeyHandler = onPasskeyRef.current;
    if (!passkeyHandler || inFlightRef.current) return;
    if (automatic && (
      document.visibilityState !== "visible"
      || logoutConfirmingRef.current
      || pinRef.current.length > 0
    )) return;

    const token = ++attemptTokenRef.current;
    inFlightRef.current = true;
    let controller: AbortController | null = null;
    try {
      if (automatic) {
        const available = await hasPlatformAuthenticator();
        if (
          !available
          || !mountedRef.current
          || token !== attemptTokenRef.current
          || document.visibilityState !== "visible"
          || logoutConfirmingRef.current
          || pinRef.current.length > 0
        ) return;
      } else {
        userDismissedRef.current = false;
        setError("");
        setDiagnostic(undefined);
      }

      setBusy(true);
      controller = new AbortController();
      abortRef.current = controller;
      const result = await passkeyHandler(controller.signal);
      if (result === "invalid") {
        userDismissedRef.current = true;
        if (!automatic && mountedRef.current) setError(t("auth.passkeyFailed"));
      }
    } catch (reason) {
      const cancelled = reason instanceof DOMException && ["AbortError", "NotAllowedError"].includes(reason.name);
      if (cancelled) {
        if (!controller?.signal.aborted) userDismissedRef.current = true;
      } else {
        userDismissedRef.current = true;
        if (!automatic && mountedRef.current) setError(translateError(reason, t, "auth.passkeyFailed"));
      }
    } finally {
      if (controller && abortRef.current === controller) abortRef.current = null;
      if (token === attemptTokenRef.current) inFlightRef.current = false;
      if (mountedRef.current && controller) setBusy(false);
    }
  }, [t]);

  useEffect(() => {
    mountedRef.current = true;
    if (autoPasskeyOnMountRef.current && onPasskeyRef.current && document.visibilityState === "visible") {
      void unlockWithPasskey(true);
    }
    return () => {
      mountedRef.current = false;
      attemptTokenRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      inFlightRef.current = false;
    };
  }, [unlockWithPasskey]);

  const hasPasskey = Boolean(onPasskey);
  useEffect(() => {
    if (!hasPasskey) return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenAtRef.current = Date.now();
        abortRef.current?.abort();
        return;
      }
      if (document.visibilityState !== "visible") return;
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (hiddenAt === null) return;
      if (userDismissedRef.current) {
        if (Date.now() - hiddenAt < DISMISS_REARM_HIDDEN_MS) return;
        userDismissedRef.current = false;
      }
      void unlockWithPasskey(true);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [hasPasskey, unlockWithPasskey]);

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
        {onPasskey && <Button type="button" size="lg" variant={hasPin ? "secondary" : "default"} disabled={busy} onClick={() => void unlockWithPasskey(false)}>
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
