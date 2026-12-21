import { Field, FieldLabel } from "@/components/ui/field";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { type FormEvent, useState } from "react";
import { BadgeCheck, Check, Copy, Download, KeyRound, LogIn, UserRoundPlus } from "lucide-react";
import { AppIcon } from "../components/AppIcon";
import { LanguageSelect } from "../components/LanguageSelect";
import type { CryptoClient } from "../crypto/client";
import { supportsPasskeys } from "../crypto/passkey";
import { useI18n } from "../i18n";
import { submitFormOnEnter } from "./formKeyboard";
import { downloadRecoveryKey } from "./recoveryKey";
import { AuthBackButton } from "./session/AuthBackButton";
import { useAuthFlow } from "./useAuthFlow";
import { TotpBackupCodes, TotpSetupForm } from "./TotpSetup";
import { DiagnosticCopyButton } from "./diagnostics/DiagnosticCopyButton";
import type { BrowserSession } from "../types";

interface Props {
  onUnlocked: (session: BrowserSession, worker: CryptoClient, authSecret?: string, source?: "passkey") => Promise<void>;
  getWorker: () => CryptoClient;
  runAuthentication: <T>(task: () => Promise<T>, expectedGeneration?: string | null) => Promise<T>;
  initialUsername?: string;
  initialRememberDevice?: boolean;
  onBack?: () => void;
  offlineUnavailable?: boolean;
}

type Mode = "login" | "register" | "activate" | "recover";

const submitActions = {
  login: { icon: LogIn, label: "auth.login" },
  register: { icon: UserRoundPlus, label: "auth.createAccount" },
  activate: { icon: BadgeCheck, label: "auth.activateCreate" },
  recover: { icon: KeyRound, label: "auth.resetPassword" }
} as const;

export function AuthScreen({
  onUnlocked, getWorker, runAuthentication, initialUsername = "", initialRememberDevice = false,
  onBack, offlineUnavailable = false
}: Props) {
  const { languagePreference, setLanguagePreference, t } = useI18n();
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState(initialUsername);
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [activationCode, setActivationCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [rememberDevice, setRememberDevice] = useState(initialRememberDevice);
  const [recoveryConfirmed, setRecoveryConfirmed] = useState(false);
  const [recoveryCopyState, setRecoveryCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [totpCode, setTotpCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);

  const flow = useAuthFlow({ onUnlocked, getWorker, runAuthentication, offlineUnavailable });
  const { authConfig, busy, error, setError, notice, setNotice, newRecovery, setNewRecovery, diagnostic, configDiagnostic } = flow;
  const config = authConfig.status === "ready" ? authConfig.value : null;

  const openRegistration = async () => {
    if (authConfig.status === "loading") return;
    const config = authConfig.status === "ready" ? authConfig.value : await flow.loadAuthConfig();
    if (!config) return;
    setError("");
    setNotice(false);
    setMode(config.bootstrapAllowed || config.allowRegistration ? "register" : "activate");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (mode === "login") {
      if (await flow.login(username, password, rememberDevice)) {
        setPassword("");
        setTotpCode("");
        setUseBackupCode(false);
      }
    } else if (mode === "register") {
      await flow.register(username, displayName, password, confirmPassword);
    } else if (mode === "activate") {
      await flow.activate(username, activationCode, password, confirmPassword);
    } else {
      const ok = await flow.recover(username, recoveryCode, password, confirmPassword);
      if (ok) {
        setMode("login");
        setRecoveryCode("");
        setConfirmPassword("");
      }
    }
  };

  const copyRecoveryKey = async () => {
    if (!newRecovery) return;
    try {
      await navigator.clipboard.writeText(newRecovery.code);
      setRecoveryCopyState("copied");
    } catch {
      setRecoveryCopyState("failed");
    }
  };

  if (flow.totpPending) {
    return <main className="auth-shell auth-entry">
      <AuthBackButton disabled={busy} onClick={() => { void flow.discardTotp(); setTotpCode(""); setError(""); }} />
      <section className="auth-card">
        <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
        <h1>{t("totp.title")}</h1>
        <form onSubmit={(event) => { event.preventDefault(); if (!busy) void flow.completeTotp(totpCode); }}>
          <Field><FieldLabel>{t(useBackupCode ? "totp.backupCode" : "totp.code")}
            <Input autoFocus required value={totpCode} maxLength={useBackupCode ? 45 : 6}
              inputMode={useBackupCode ? "text" : "numeric"} autoComplete={useBackupCode ? "off" : "one-time-code"}
              autoCapitalize="none" spellCheck={false}
              onChange={(event) => setTotpCode(useBackupCode ? event.target.value : event.target.value.replace(/\D/g, "").slice(0, 6))} />
          </FieldLabel></Field>
          {error && <p className="error" role="alert">{error}</p>}
          <Button type="submit" size="lg" disabled={busy || !totpCode}>{t("totp.verify")}</Button>
        </form>
        <div className="auth-actions">
          <Button type="button" variant="ghost" disabled={busy} onClick={() => {
            setUseBackupCode(!useBackupCode); setTotpCode(""); setError("");
          }}>{t(useBackupCode ? "totp.useAuthenticator" : "totp.useBackup")}</Button>
          {config?.passkeys && supportsPasskeys() && <Button type="button" variant="secondary" disabled={busy}
            onClick={() => { setTotpCode(""); void flow.loginWithPasskey(rememberDevice); }}>{t("auth.passkeyLogin")}</Button>}
        </div>
      </section>
    </main>;
  }

  if (flow.registrationTotp) {
    const step = flow.registrationTotp;
    return <main className="auth-shell auth-entry">
      <section className="auth-card recovery-card">
        <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
        <h1>{t(step !== "offer" && "backupCodes" in step ? "totp.backupCodes" : "totp.title")}</h1>
        {step === "offer" ? <>
          <p>{t("totp.description")}</p>
          <Button type="button" disabled={busy} onClick={() => void flow.startRegistrationTotp()}>{t("totp.setup")}</Button>
        </> : "backupCodes" in step
          ? <TotpBackupCodes codes={step.backupCodes} busy={busy} onDone={() => void flow.finishRegistration()} />
          : <TotpSetupForm setup={step} busy={busy} error={error} onConfirm={(code) => void flow.confirmRegistrationTotp(step.ticket, code)} />}
        {error && (step === "offer" || "backupCodes" in step) && <p className="error" role="alert">{error}</p>}
        {(step === "offer" || "ticket" in step) && <Button type="button" variant="ghost" disabled={busy}
          onClick={() => void flow.finishRegistration()}>{t("totp.skip")}</Button>}
      </section>
    </main>;
  }

  if (newRecovery) {
    return (
      <main className="auth-shell auth-entry">
        {error && <AuthBackButton disabled={busy} onClick={() => {
          setNewRecovery(null);
          setMode("login");
          setError("");
        }} />}
        <section className="auth-card recovery-card">
          <div className="auth-language"><LanguageSelect value={languagePreference} onChange={setLanguagePreference} /></div>
          <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
          <h1>{t("auth.recovery.title")}</h1>
          <p>{t("auth.recovery.description")}</p>
          <Textarea readOnly value={newRecovery.code} rows={3} />
          <div className="recovery-actions">
            <Button variant="secondary" onClick={() => void copyRecoveryKey()}>
              <AppIcon icon={recoveryCopyState === "copied" ? Check : Copy} data-icon="inline-start" />
              {recoveryCopyState === "copied" ? t("auth.recovery.copied") : t("auth.recovery.copy")}
            </Button>
            <Button variant="secondary" onClick={() => downloadRecoveryKey(newRecovery.session.user.username, newRecovery.code)}>
              <AppIcon icon={Download} data-icon="inline-start" />
              {t("auth.recovery.download")}
            </Button>
          </div>
          {recoveryCopyState === "failed" && <p className="error recovery-feedback" role="alert">{t("auth.recovery.copyFailed")}</p>}
          <label className="recovery-confirm">
            <Checkbox checked={recoveryConfirmed} onCheckedChange={(checked) => setRecoveryConfirmed(checked)} />
            <span>{t("auth.recovery.confirm")}</span>
          </label>
          {error && <p className="error recovery-feedback" role="alert">{error}</p>}
          {error && !notice && diagnostic && <DiagnosticCopyButton key={diagnostic.at} event={diagnostic} />}
          <Button size="lg" disabled={!recoveryConfirmed || busy} onClick={() => void flow.confirmRecovery()}>{t("auth.recovery.saved")}</Button>
        </section>
      </main>
    );
  }

  const publicRegistrationClosed = Boolean(config && !config.bootstrapAllowed && !config.allowRegistration);
  const submitAction = submitActions[mode];
  const goBack = mode === "login" ? onBack : () => setMode("login");
  const showPasswordHint = mode !== "login" && password.length > 0 && password.length < 10;
  const showConfirmHint = mode !== "login" && confirmPassword.length > 0 && password !== confirmPassword;

  return (
    <main className="auth-shell auth-entry">
      {goBack && <AuthBackButton disabled={busy} onClick={goBack} />}
      <section className="auth-card">
        <div className="auth-language"><LanguageSelect value={languagePreference} onChange={setLanguagePreference} /></div>
        <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
        <h1>{mode === "login" ? "Mint Notes" : mode === "register" ? t("auth.register.title") : mode === "activate" ? t("auth.activate.title") : t("auth.recover.title")}</h1>
        {mode === "register" && config?.bootstrapAllowed && <p className="auth-guidance">{t("auth.bootstrap.guidance")}</p>}
        {mode === "activate" && publicRegistrationClosed && <p className="auth-guidance warning">{t("auth.registration.closed")}</p>}
        {mode === "recover" && <p className="auth-guidance">{t("auth.recover.guidance")}</p>}
        {mode === "recover" && !offlineUnavailable && config?.passkeys && supportsPasskeys() &&
          <p className="auth-guidance">{t("passkeyRecovery.signInHelp")}</p>}
        <form onSubmit={submit}>
          <Field><FieldLabel>{t("auth.username")}<Input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required /></FieldLabel></Field>
          {mode === "register" && <Field><FieldLabel>{t("auth.displayName")}<Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} required /></FieldLabel></Field>}
          {mode === "activate" && <Field><FieldLabel>{t("auth.activationCode")}<Input type="text" value={activationCode} onChange={(event) => setActivationCode(event.target.value)} autoCapitalize="none" spellCheck={false} required /></FieldLabel></Field>}
          {mode === "recover" && <Field><FieldLabel>{t("auth.recoveryKey")}<Input type="text" value={recoveryCode} onChange={(event) => setRecoveryCode(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} required /></FieldLabel></Field>}
          <Field>
            <FieldLabel>{mode === "recover" ? t("auth.newMasterPassword") : t("auth.masterPassword")}<Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={submitFormOnEnter} autoComplete={mode === "login" ? "current-password" : "new-password"} enterKeyHint={mode === "login" ? "done" : "next"} required /></FieldLabel>
            {showPasswordHint && <p className="settings-help" role="status">{t(mode === "recover" ? "auth.newPasswordMin" : "auth.passwordMin")}</p>}
          </Field>
          {mode === "login" && <label className="remember-device"><Checkbox checked={rememberDevice} onCheckedChange={setRememberDevice} /><span>{t("auth.rememberDevice")}</span></label>}
          {mode !== "login" && <Field>
            <FieldLabel>{t("auth.confirmPassword")}<Input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} onKeyDown={submitFormOnEnter} autoComplete="new-password" enterKeyHint="done" required /></FieldLabel>
            {showConfirmHint && <p className="settings-help" role="status">{t(mode === "recover" ? "auth.newPasswordMismatch" : "auth.passwordMismatch")}</p>}
          </Field>}
          {error && <p className={notice ? "notice" : "error"}>{error}</p>}
          {error && !notice && diagnostic && <DiagnosticCopyButton key={diagnostic.at} event={diagnostic} />}
          <Button type="submit" size="lg" disabled={busy}>
            <AppIcon icon={submitAction.icon} data-icon="inline-start" />
            {t(busy ? "auth.processingKeys" : submitAction.label)}
          </Button>
          {(mode === "login" || mode === "recover") && !offlineUnavailable && config?.passkeys && supportsPasskeys() &&
            <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={() => void flow.loginWithPasskey(rememberDevice)}>
              <AppIcon icon={KeyRound} data-icon="inline-start" />{t("auth.passkeyLogin")}
            </Button>}
        </form>
        {mode === "login" && offlineUnavailable && <p className="auth-config-error">{t("auth.offlineUnavailable")}</p>}
        {mode === "login" && !offlineUnavailable && authConfig.status === "error" && <p className="auth-config-error">{t("auth.configError")}</p>}
        {mode === "login" && !offlineUnavailable && authConfig.status === "error" && configDiagnostic && <DiagnosticCopyButton key={configDiagnostic.at} event={configDiagnostic} />}
        <div className="auth-actions">
          {mode === "login" && <Button variant="ghost" size="lg" disabled={authConfig.status === "loading"} onClick={() => void openRegistration()}><AppIcon icon={UserRoundPlus} data-icon="inline-start" />{t("auth.register")}</Button>}
          {mode === "login" && <Button variant="ghost" size="lg" onClick={() => setMode("recover")}><AppIcon icon={KeyRound} data-icon="inline-start" />{t("auth.forgotPassword")}</Button>}
          {mode === "register" && Boolean(config?.allowRegistration && !config.bootstrapAllowed) && <Button variant="ghost" size="lg" onClick={() => setMode("activate")}><AppIcon icon={BadgeCheck} data-icon="inline-start" />{t("auth.activate.title")}</Button>}
          {mode === "activate" && Boolean(config?.allowRegistration && !config.bootstrapAllowed) && <Button variant="ghost" size="lg" onClick={() => setMode("register")}><AppIcon icon={UserRoundPlus} data-icon="inline-start" />{t("auth.normalRegistration")}</Button>}
        </div>
      </section>
    </main>
  );
}
