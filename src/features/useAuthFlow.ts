import { useCallback, useEffect, useState } from "react";
import { api, apiFailureDiagnostic } from "../api";
import type { CryptoClient, RegistrationCrypto } from "../crypto/client";
import { translateError, useI18n, UserFacingError } from "../i18n";
import type { AuthParameters, BrowserSession } from "../types";
import { diagnosticEvent, type DiagnosticEvent } from "./diagnostics/events";

export interface AuthConfig {
  allowRegistration: boolean;
  bootstrapAllowed: boolean;
}

export type AuthConfigState =
  | { status: "loading" }
  | { status: "ready"; value: AuthConfig }
  | { status: "error" };

interface UseAuthFlowOptions {
  onUnlocked: (session: BrowserSession, worker: CryptoClient, authSecret?: string) => Promise<void>;
  getWorker: () => CryptoClient;
  runAuthentication: <T>(task: () => Promise<T>) => Promise<T>;
  offlineUnavailable?: boolean;
}

export function useAuthFlow({
  onUnlocked,
  getWorker,
  runAuthentication,
  offlineUnavailable = false
}: UseAuthFlowOptions) {
  const { t } = useI18n();
  const [authConfig, setAuthConfig] = useState<AuthConfigState>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [diagnostic, setDiagnostic] = useState<DiagnosticEvent>();
  const [configDiagnostic, setConfigDiagnostic] = useState<DiagnosticEvent>();
  const [notice, setNotice] = useState(false);
  const [newRecovery, setNewRecovery] = useState<{ code: string; session: BrowserSession } | null>(null);

  const open = useCallback(
    (session: BrowserSession, authSecret?: string) => onUnlocked(session, getWorker(), authSecret),
    [getWorker, onUnlocked]
  );

  const loadAuthConfig = useCallback(async (): Promise<AuthConfig | null> => {
    setAuthConfig({ status: "loading" });
    setConfigDiagnostic(undefined);
    try {
      const value = await api<AuthConfig>("/api/auth/config");
      setAuthConfig({ status: "ready", value });
      return value;
    } catch (error) {
      setConfigDiagnostic(diagnosticEvent({ phase: "auth", outcome: "failed", ...apiFailureDiagnostic(error, "UNEXPECTED_ERROR") }));
      setAuthConfig({ status: "error" });
      return null;
    }
  }, []);

  useEffect(() => {
    if (!offlineUnavailable) void loadAuthConfig();
  }, [loadAuthConfig, offlineUnavailable]);

  const runAction = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setDiagnostic(undefined);
    setNotice(false);
    try {
      await runAuthentication(action);
      return true;
    } catch (value) {
      if (!(value instanceof UserFacingError)) {
        setDiagnostic(diagnosticEvent({ phase: "auth", outcome: "failed", ...apiFailureDiagnostic(value, "UNEXPECTED_ERROR") }));
      }
      setError(translateError(value, t, "auth.operationFailed"));
      await getWorker().lock().catch(() => undefined);
      return false;
    } finally {
      setBusy(false);
    }
  }, [getWorker, runAuthentication, t]);

  const login = useCallback((username: string, password: string, rememberDevice: boolean) => runAction(async () => {
    const parameters = await api<AuthParameters>(`/api/auth/parameters/${encodeURIComponent(username.trim().toLowerCase())}`);
    const derived = await getWorker().prepareLogin(password, parameters.kdfSalt, parameters.kdfParams);
    const result = await api<BrowserSession & { wrappedVaultKey: string; wrappedVaultNonce: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, authSecret: derived.authSecret, rememberDevice })
    });
    await getWorker().unlockVault(parameters.envelopeBinding, result.wrappedVaultKey, result.wrappedVaultNonce);
    await open(result, derived.authSecret);
  }), [getWorker, open, runAction]);

  const register = useCallback((username: string, displayName: string, password: string, confirmPassword: string) => runAction(async () => {
    if (password.length < 10) throw new UserFacingError("auth.passwordMin");
    if (password !== confirmPassword) throw new UserFacingError("auth.passwordMismatch");
    const normalizedUsername = username.trim().toLowerCase();
    const encrypted: RegistrationCrypto = await getWorker().createRegistration(normalizedUsername, password);
    const result = await api<BrowserSession>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        username: normalizedUsername,
        displayName,
        ...encrypted,
        envelopeVersion: encrypted.envelopeBinding.version,
        envelopeContext: encrypted.envelopeBinding.context,
        recoveryCode: undefined
      })
    });
    setNewRecovery({ code: encrypted.recoveryCode, session: result });
  }), [getWorker, runAction]);

  const activate = useCallback((username: string, activationCode: string, password: string, confirmPassword: string) => runAction(async () => {
    if (password.length < 10) throw new UserFacingError("auth.passwordMin");
    if (password !== confirmPassword) throw new UserFacingError("auth.passwordMismatch");
    const normalizedUsername = username.trim().toLowerCase();
    const encrypted = await getWorker().createRegistration(normalizedUsername, password);
    const result = await api<BrowserSession>("/api/auth/activate", {
      method: "POST",
      body: JSON.stringify({
        username: normalizedUsername,
        displayName: "activation",
        activationCode,
        ...encrypted,
        envelopeVersion: encrypted.envelopeBinding.version,
        envelopeContext: encrypted.envelopeBinding.context,
        recoveryCode: undefined
      })
    });
    setNewRecovery({ code: encrypted.recoveryCode, session: result });
  }), [getWorker, runAction]);

  const recover = useCallback((username: string, recoveryCode: string, password: string, confirmPassword: string) => runAction(async () => {
    if (password.length < 10) throw new UserFacingError("auth.newPasswordMin");
    if (password !== confirmPassword) throw new UserFacingError("auth.newPasswordMismatch");
    const normalizedUsername = username.trim().toLowerCase();
    const parameters = await api<AuthParameters>(`/api/auth/parameters/${encodeURIComponent(normalizedUsername)}`);
    const recovery = await getWorker().unlockRecovery(
      parameters.envelopeBinding,
      recoveryCode,
      parameters.recoveryWrappedVaultKey,
      parameters.recoveryWrappedVaultNonce
    );
    const next = await getWorker().rewrapPassword(parameters.envelopeBinding, password);
    await api("/api/auth/recover", {
      method: "POST",
      body: JSON.stringify({
        username: normalizedUsername,
        recoveryAuthSecret: recovery.recoveryAuthSecret,
        newAuthSecret: next.authSecret,
        newKdfSalt: next.kdfSalt,
        newKdfParams: next.kdfParams,
        newWrappedVaultKey: next.wrappedVaultKey,
        newWrappedVaultNonce: next.wrappedVaultNonce
      })
    });
    await getWorker().lock();
    setError(t("auth.passwordReset"));
    setNotice(true);
  }), [getWorker, runAction, t]);

  const confirmRecovery = useCallback(async () => {
    if (!newRecovery || busy) return;
    setBusy(true);
    setError("");
    setDiagnostic(undefined);
    try { await runAuthentication(() => open(newRecovery.session)); }
    catch (reason) {
      setDiagnostic(diagnosticEvent({ phase: "auth", outcome: "failed", ...apiFailureDiagnostic(reason, "UNEXPECTED_ERROR") }));
      setError(translateError(reason, t, "auth.operationFailed"));
    }
    finally { setBusy(false); }
  }, [busy, newRecovery, open, runAuthentication, t]);

  return {
    authConfig,
    busy,
    error,
    diagnostic,
    configDiagnostic,
    setError,
    notice,
    setNotice,
    newRecovery,
    setNewRecovery,
    loadAuthConfig,
    login,
    register,
    activate,
    recover,
    confirmRecovery
  };
}
