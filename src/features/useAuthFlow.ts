import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, apiFailureDiagnostic } from "../api";
import type { CryptoClient, RegistrationCrypto } from "../crypto/client";
import { authenticatePasskey, type PasskeyEnvelope } from "../crypto/passkey";
import { translateError, useI18n, UserFacingError } from "../i18n";
import type { AuthParameters, BrowserSession } from "../types";
import { diagnosticEvent, type DiagnosticEvent } from "./diagnostics/events";
import { confirmPasskeyGrant, stagePasskeyGrant } from "./session/deviceSession";
import { readSelection } from "./session/browserCoordinator";

export interface AuthConfig {
  allowRegistration: boolean;
  bootstrapAllowed: boolean;
  passkeys?: boolean;
}

export type AuthConfigState =
  | { status: "loading" }
  | { status: "ready"; value: AuthConfig }
  | { status: "error" };

interface UseAuthFlowOptions {
  onUnlocked: (session: BrowserSession, worker: CryptoClient, authSecret?: string, source?: "passkey") => Promise<void>;
  getWorker: () => CryptoClient;
  runAuthentication: <T>(task: () => Promise<T>, expectedGeneration?: string | null) => Promise<T>;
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
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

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

  const runAction = useCallback(async (action: () => Promise<void>, coordinate = true) => {
    setBusy(true);
    setError("");
    setDiagnostic(undefined);
    setNotice(false);
    try {
      if (coordinate) await runAuthentication(action);
      else await action();
      return true;
    } catch (value) {
      if (value instanceof DOMException && ["AbortError", "NotAllowedError"].includes(value.name)) return false;
      if (!(value instanceof UserFacingError)) {
        setDiagnostic(diagnosticEvent({ phase: "auth", outcome: "failed", ...apiFailureDiagnostic(value, "UNEXPECTED_ERROR") }));
      }
      setError(translateError(value, t, "auth.operationFailed"));
      if (mounted.current) await getWorker().lock().catch(() => undefined);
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

  const loginWithPasskey = useCallback((rememberDevice: boolean) => runAction(async () => {
    const generation = (await readSelection())?.generation ?? null;
    const { flow, options } = await api<{ flow: string; options: PublicKeyCredentialRequestOptionsJSON }>("/api/auth/passkey/options", {
      method: "POST", body: JSON.stringify({ rememberDevice })
    });
    const { prf, rpId, credential } = await authenticatePasskey(options);
    try {
      if (!mounted.current) return;
      const verified = await api<{ ticket: string; userId: string; endpointId: string; envelope: PasskeyEnvelope }>("/api/auth/passkey/verify", {
        method: "POST", body: JSON.stringify({ flow, credential })
      });
      if (!mounted.current) return;
      await runAuthentication(async () => {
        if (!mounted.current) return;
        const worker = getWorker();
        const { userId, endpointId, ticket, envelope } = verified;
        await worker.unlockVaultWithPasskey({ userId, credentialId: credential.id, rpId }, prf, envelope);
        const grant = rememberDevice ? await stagePasskeyGrant(worker, userId, endpointId, credential.id) : undefined;
        const session = await api<BrowserSession & { grantId?: string }>("/api/auth/passkey/complete", {
          method: "POST", body: JSON.stringify({ ticket, grant })
        }).catch(async (error: unknown) => {
          if (!grant || (error instanceof ApiError && error.status < 500)) throw error;
          const recovered = await api<BrowserSession>("/api/auth/session/resume", { method: "POST", body: JSON.stringify(grant) });
          return { ...recovered, grantId: grant.id };
        });
        if (session.user.id !== userId || session.endpoint.id !== endpointId || session.grantId !== grant?.id) {
          throw new UserFacingError("auth.passkeyFailed");
        }
        if (grant) await confirmPasskeyGrant(userId, endpointId, grant.id);
        await onUnlocked(session, worker, undefined, "passkey");
      }, generation);
    } catch (error) {
      if (error instanceof DOMException && error.name === "OperationError") throw new UserFacingError("auth.passkeyFailed");
      throw error;
    } finally {
      if (prf.byteLength) new Uint8Array(prf).fill(0);
    }
  }, false), [getWorker, onUnlocked, runAction, runAuthentication]);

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
    loginWithPasskey,
    register,
    activate,
    recover,
    confirmRecovery
  };
}
