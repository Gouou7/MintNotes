import { useState, type FormEvent } from "react";
import { CheckCircle2, KeyRound, LogIn, RefreshCw } from "lucide-react";
import { api, ApiError, apiFailureDiagnostic } from "../api";
import { AppIcon } from "../components/AppIcon";
import { LanguageSelect } from "../components/LanguageSelect";
import { Button } from "../components/ui/button";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import type { CryptoClient } from "../crypto/client";
import { translateError, useI18n, UserFacingError } from "../i18n";
import type { VaultEnvelopeBinding } from "../types";
import { DiagnosticCopyButton } from "./diagnostics/DiagnosticCopyButton";
import { diagnosticEvent, type DiagnosticEvent } from "./diagnostics/events";
import { submitFormOnEnter } from "./formKeyboard";
import { setPendingRecoveryRotate } from "./recoveryKey";
import { AuthBackButton } from "./session/AuthBackButton";
import { TotpBackupCodes, TotpSetupForm, type TotpSetup } from "./TotpSetup";

interface VerifiedRecovery {
  ticket: string;
  username: string;
  userId: string;
  envelopeBinding: VaultEnvelopeBinding;
  totpAvailable: boolean;
  totpEnabled: boolean;
}

interface CompletedRecovery {
  username: string;
  totpEnabled: boolean;
  backupCodes?: string[];
  backupCodesSaved: boolean;
}

export function AccountRecoveryFlow({
  initialUsername = "",
  getWorker,
  runAuthentication,
  onBackToLogin
}: {
  initialUsername?: string;
  getWorker: () => CryptoClient;
  runAuthentication: <T>(task: () => Promise<T>, expectedGeneration?: string | null) => Promise<T>;
  onBackToLogin: (username?: string, noticeText?: string) => void;
}) {
  const { languagePreference, setLanguagePreference, t } = useI18n();
  const [username, setUsername] = useState(initialUsername);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [verified, setVerified] = useState<VerifiedRecovery | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [totpMode, setTotpMode] = useState<"replace" | "disable" | null>(null);
  const [totpSetup, setTotpSetup] = useState<Omit<TotpSetup, "ticket"> | null>(null);
  const [completed, setCompleted] = useState<CompletedRecovery | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [diagnostic, setDiagnostic] = useState<DiagnosticEvent>();

  const resetToVerify = async (message?: string) => {
    await getWorker().lock().catch(() => undefined);
    setVerified(null);
    setNewPassword("");
    setConfirmPassword("");
    setTotpMode(null);
    setTotpSetup(null);
    setError(message ?? "");
    setDiagnostic(undefined);
  };

  const verifyRecoveryKey = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setDiagnostic(undefined);
    try {
      await runAuthentication(async () => {
        const normalizedUsername = username.trim().toLowerCase();
        const worker = getWorker();
        const { recoveryAuthSecret } = await worker.deriveRecoveryAuthSecret(recoveryCode);
        const result = await api<{
          ticket: string;
          userId: string;
          envelopeBinding: VaultEnvelopeBinding;
          recoveryEnvelope: { ciphertext: string; nonce: string };
          totpAvailable: boolean;
          totpEnabled: boolean;
        }>("/api/auth/recovery/verify", {
          method: "POST",
          body: JSON.stringify({ username: normalizedUsername, recoveryAuthSecret })
        });
        await worker.unlockAccountRecovery(
          result.userId,
          recoveryCode,
          result.recoveryEnvelope.ciphertext,
          result.recoveryEnvelope.nonce
        );
        setRecoveryCode("");
        setVerified({
          ticket: result.ticket,
          username: normalizedUsername,
          userId: result.userId,
          envelopeBinding: result.envelopeBinding,
          totpAvailable: result.totpAvailable,
          totpEnabled: result.totpEnabled
        });
        setTotpMode(result.totpAvailable ? null : "disable");
      });
    } catch (reason) {
      await getWorker().lock().catch(() => undefined);
      if (!(reason instanceof UserFacingError)) {
        setDiagnostic(diagnosticEvent({ phase: "auth", outcome: "failed", ...apiFailureDiagnostic(reason, "UNEXPECTED_ERROR") }));
      }
      setError(translateError(reason, t, "auth.operationFailed"));
    } finally {
      setBusy(false);
    }
  };

  const beginReset = async (event: FormEvent) => {
    event.preventDefault();
    if (!verified || !totpMode || busy) return;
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
    setDiagnostic(undefined);
    try {
      if (totpMode === "replace") {
        const setup = await api<Omit<TotpSetup, "ticket">>("/api/auth/recovery/totp/setup", {
          method: "POST",
          body: JSON.stringify({ ticket: verified.ticket })
        });
        setTotpSetup(setup);
      } else {
        await commitRecovery("disable");
      }
    } catch (reason) {
      if (reason instanceof ApiError && reason.data.code === "RECOVERY_EXPIRED") {
        await resetToVerify(translateError(reason, t, "auth.operationFailed"));
      } else {
        setError(translateError(reason, t, "auth.operationFailed"));
      }
    } finally {
      setBusy(false);
    }
  };

  const commitRecovery = async (mode: "replace" | "disable", totpCode?: string) => {
    if (!verified) return;
    const worker = getWorker();
    const next = await worker.rewrapPassword(verified.envelopeBinding, newPassword);
    const result = await api<{ ok: true; totpEnabled: boolean; backupCodes?: string[] }>("/api/auth/recovery/complete", {
      method: "POST",
      body: JSON.stringify({
        ticket: verified.ticket,
        newAuthSecret: next.authSecret,
        newKdfSalt: next.kdfSalt,
        newKdfParams: next.kdfParams,
        newWrappedVaultKey: next.wrappedVaultKey,
        newWrappedVaultNonce: next.wrappedVaultNonce,
        totpMode: mode,
        ...(totpCode ? { totpCode } : {})
      })
    });
    await worker.lock().catch(() => undefined);
    setNewPassword("");
    setConfirmPassword("");
    setTotpSetup(null);
    setCompleted({
      username: verified.username,
      totpEnabled: result.totpEnabled,
      backupCodes: result.backupCodes,
      backupCodesSaved: !result.backupCodes?.length
    });
    setVerified(null);
  };

  const confirmRecoveryTotp = async (code: string) => {
    if (!verified || busy) return;
    setBusy(true);
    setError("");
    setDiagnostic(undefined);
    try {
      await commitRecovery("replace", code);
    } catch (reason) {
      if (reason instanceof ApiError && reason.data.code === "RECOVERY_EXPIRED") {
        await resetToVerify(translateError(reason, t, "auth.operationFailed"));
      } else {
        setError(translateError(reason, t, "auth.operationFailed"));
      }
    } finally {
      setBusy(false);
    }
  };

  if (completed) {
    if (completed.backupCodes?.length && !completed.backupCodesSaved) {
      return <main className="auth-shell auth-entry">
        <section className="auth-card recovery-card">
          <div className="auth-language"><LanguageSelect value={languagePreference} onChange={setLanguagePreference} /></div>
          <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
          <h1>{t("totp.backupCodes")}</h1>
          <TotpBackupCodes
            codes={completed.backupCodes}
            onDone={() => setCompleted({ ...completed, backupCodesSaved: true })}
          />
        </section>
      </main>;
    }
    return <main className="auth-shell auth-entry">
      <section className="auth-card recovery-card">
        <div className="auth-language"><LanguageSelect value={languagePreference} onChange={setLanguagePreference} /></div>
        <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
        <h1>{t("accountRecovery.completedTitle")}</h1>
        <p className="auth-guidance">{t("accountRecovery.completedLead")}</p>
        <ul className="recovery-summary-list">
          <li><AppIcon icon={CheckCircle2} size={16} /><span>{t("accountRecovery.summaryPassword")}</span></li>
          <li><AppIcon icon={CheckCircle2} size={16} /><span>{t(completed.totpEnabled ? "accountRecovery.summaryTotpBound" : "accountRecovery.summaryTotpDisabled")}</span></li>
          <li><AppIcon icon={CheckCircle2} size={16} /><span>{t("accountRecovery.summaryRevoked")}</span></li>
          <li><AppIcon icon={CheckCircle2} size={16} /><span>{t("accountRecovery.summaryRecoveryStillValid")}</span></li>
        </ul>
        <p className="settings-help">{t("accountRecovery.addPasskeyAfterLogin")}</p>
        <div className="auth-actions">
          <Button
            type="button"
            size="lg"
            onClick={() => onBackToLogin(completed.username, t("accountRecovery.loginNotice"))}
          >
            <AppIcon icon={LogIn} data-icon="inline-start" />
            {t("accountRecovery.goToLogin")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            onClick={() => {
              setPendingRecoveryRotate(completed.username);
              onBackToLogin(completed.username, t("accountRecovery.rotateAfterLoginNotice"));
            }}
          >
            <AppIcon icon={RefreshCw} data-icon="inline-start" />
            {t("recoveryKey.rotate")}
          </Button>
        </div>
      </section>
    </main>;
  }

  if (verified && totpSetup) {
    return <main className="auth-shell auth-entry">
      <AuthBackButton disabled={busy} onClick={() => { setTotpSetup(null); setError(""); }} />
      <section className="auth-card recovery-card">
        <div className="auth-language"><LanguageSelect value={languagePreference} onChange={setLanguagePreference} /></div>
        <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
        <h1>{t("accountRecovery.bindTotpTitle")}</h1>
        <TotpSetupForm
          setup={{ ...totpSetup, ticket: verified.ticket }}
          busy={busy}
          error={error}
          submitLabel={t("accountRecovery.commitWithTotp")}
          onConfirm={(code) => void confirmRecoveryTotp(code)}
        />
      </section>
    </main>;
  }

  if (verified) {
    const showPasswordMin = newPassword.length > 0 && newPassword.length < 10;
    const showMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
    return <main className="auth-shell auth-entry">
      <AuthBackButton disabled={busy} onClick={() => void resetToVerify()} />
      <section className="auth-card recovery-card">
        <div className="auth-language"><LanguageSelect value={languagePreference} onChange={setLanguagePreference} /></div>
        <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
        <h1>{t("accountRecovery.resetTitle")}</h1>
        <p className="auth-guidance warning">{t("accountRecovery.revocationWarning")}</p>
        <form onSubmit={(event) => void beginReset(event)}>
          <Field>
            <FieldLabel>{t("auth.newMasterPassword")}
              <Input
                type="password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                onKeyDown={submitFormOnEnter}
                autoComplete="new-password"
                enterKeyHint="next"
                autoFocus
                required
              />
            </FieldLabel>
            {showPasswordMin && <p className="settings-help" role="status">{t("auth.newPasswordMin")}</p>}
          </Field>
          <Field>
            <FieldLabel>{t("auth.confirmPassword")}
              <Input
                type="password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                onKeyDown={submitFormOnEnter}
                autoComplete="new-password"
                enterKeyHint="done"
                required
              />
            </FieldLabel>
            {showMismatch && <p className="settings-help" role="status">{t("auth.newPasswordMismatch")}</p>}
          </Field>
          {verified.totpAvailable && (
            <fieldset className="passkey-recovery-options" disabled={busy}>
              <legend>{t("totp.title")}</legend>
              <label>
                <input
                  type="radio"
                  name="account-recovery-totp"
                  value="replace"
                  checked={totpMode === "replace"}
                  onChange={() => setTotpMode("replace")}
                />
                {t("accountRecovery.bindNewTotp")}
              </label>
              <label>
                <input
                  type="radio"
                  name="account-recovery-totp"
                  value="disable"
                  checked={totpMode === "disable"}
                  onChange={() => setTotpMode("disable")}
                />
                {t("accountRecovery.disableTotpTemporarily")}
              </label>
            </fieldset>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <Button type="submit" size="lg" disabled={busy || !totpMode}>
            <AppIcon icon={KeyRound} data-icon="inline-start" />
            {t(totpMode === "replace" ? "totp.next" : "accountRecovery.commit")}
          </Button>
        </form>
      </section>
    </main>;
  }

  return <main className="auth-shell auth-entry">
    <AuthBackButton disabled={busy} onClick={() => { void Promise.resolve(getWorker().lock()).catch(() => undefined); onBackToLogin(); }} />
    <section className="auth-card">
      <div className="auth-language"><LanguageSelect value={languagePreference} onChange={setLanguagePreference} /></div>
      <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
      <h1>{t("accountRecovery.title")}</h1>
      <p className="auth-guidance">{t("accountRecovery.verifyGuidance")}</p>
      <form onSubmit={(event) => void verifyRecoveryKey(event)}>
        <Field><FieldLabel>{t("auth.username")}
          <Input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" autoFocus required />
        </FieldLabel></Field>
        <Field><FieldLabel>{t("auth.recoveryKey")}
          <Input
            type="text"
            value={recoveryCode}
            onChange={(event) => setRecoveryCode(event.target.value)}
            onKeyDown={submitFormOnEnter}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
          />
        </FieldLabel></Field>
        {error && <p className="error" role="alert">{error}</p>}
        {error && diagnostic && <DiagnosticCopyButton key={diagnostic.at} event={diagnostic} />}
        <Button type="submit" size="lg" disabled={busy}>
          <AppIcon icon={KeyRound} data-icon="inline-start" />
          {t(busy ? "auth.processingKeys" : "accountRecovery.verify")}
        </Button>
      </form>
    </section>
  </main>;
}
