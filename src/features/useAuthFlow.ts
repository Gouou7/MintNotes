import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, apiFailureDiagnostic } from "../api";
import type { CryptoClient, RegistrationCrypto } from "../crypto/client";
import { authenticatePasskey, createPasskey, supportsPasskeys, type PasskeyEnvelope } from "../crypto/passkey";
import { translateError, useI18n, UserFacingError } from "../i18n";
import type { AuthParameters, BrowserSession } from "../types";
import { diagnosticEvent, type DiagnosticEvent } from "./diagnostics/events";
import { confirmPasskeyGrant, stagePasskeyGrant } from "./session/deviceSession";
import { readSelection } from "./session/browserCoordinator";
import type { TotpSetup } from "./TotpSetup";

export interface AuthConfig {
  allowRegistration: boolean;
  bootstrapAllowed: boolean;
  passkeys?: boolean;
  totp?: boolean;
}

export type AuthConfigState =
  | { status: "loading" }
  | { status: "ready"; value: AuthConfig }
  | { status: "error" };

type PasswordSession = BrowserSession & { wrappedVaultKey: string; wrappedVaultNonce: string };
type RegisteredSession = BrowserSession & { onboardingTicket?: string };
type TotpChallenge = { status: "totp_required"; ticket: string; expiresIn: number };
type PendingTotp = {
  ticket: string;
  generation: string | null;
  worker: CryptoClient;
  authSecret: string;
  binding: AuthParameters["envelopeBinding"];
  timer: ReturnType<typeof setTimeout>;
};

export type RegistrationOnboarding =
  | { step: "totp-offer"; session: BrowserSession; onboardingTicket?: string }
  | { step: "totp-setup"; session: BrowserSession; onboardingTicket?: string; setup: TotpSetup }
  | { step: "totp-backup"; session: BrowserSession; onboardingTicket?: string; backupCodes: string[] }
  | { step: "passkey-offer"; session: BrowserSession; onboardingTicket?: string };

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
  const [onboarding, setOnboarding] = useState<RegistrationOnboarding | null>(null);
  const [totpPending, setTotpPending] = useState(false);
  const pendingTotp = useRef<PendingTotp | null>(null);
  const mounted = useRef(false);

  const discardTotp = useCallback(async () => {
    const pending = pendingTotp.current;
    pendingTotp.current = null;
    if (mounted.current) setTotpPending(false);
    if (!pending) return;
    clearTimeout(pending.timer);
    void api("/api/auth/totp/cancel", { method: "POST", body: JSON.stringify({ ticket: pending.ticket }) }).catch(() => undefined);
    await pending.worker.discardPendingLogin().catch(() => undefined);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; void discardTotp(); };
  }, [discardTotp]);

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

  const runAction = useCallback(async (action: () => Promise<void>, coordinate = true, preserveWorker = false) => {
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
      if (mounted.current && !preserveWorker) await getWorker().lock().catch(() => undefined);
      return false;
    } finally {
      setBusy(false);
    }
  }, [getWorker, runAuthentication, t]);

  const canOfferPasskeyOnboarding = useCallback(() => (
    authConfig.status === "ready" && Boolean(authConfig.value.passkeys) && supportsPasskeys()
  ), [authConfig]);

  const finishRegistration = useCallback(async (target?: { session: BrowserSession; onboardingTicket?: string }) => {
    const active = target ?? onboarding;
    if (!active || busy) return;
    setBusy(true);
    setError("");
    setDiagnostic(undefined);
    try {
      if (active.onboardingTicket) {
        void api("/api/account/reauth/onboarding/finish", {
          method: "POST",
          headers: { "X-WebMD-Session": active.session.sessionId },
          body: JSON.stringify({ ticket: active.onboardingTicket })
        }).catch(() => undefined);
      }
      await runAuthentication(() => open(active.session));
      setOnboarding(null);
    } catch (reason) {
      setDiagnostic(diagnosticEvent({ phase: "auth", outcome: "failed", ...apiFailureDiagnostic(reason, "UNEXPECTED_ERROR") }));
      setError(translateError(reason, t, "auth.operationFailed"));
    } finally {
      setBusy(false);
    }
  }, [busy, onboarding, open, runAuthentication, t]);

  const beginPostRegistration = useCallback(async (result: RegisteredSession) => {
    const config = authConfig.status === "ready" ? authConfig.value : null;
    if (config?.totp && result.onboardingTicket) {
      setOnboarding({ step: "totp-offer", session: result, onboardingTicket: result.onboardingTicket });
      return;
    }
    if (config?.passkeys && supportsPasskeys() && result.onboardingTicket) {
      setOnboarding({ step: "passkey-offer", session: result, onboardingTicket: result.onboardingTicket });
      return;
    }
    await open(result);
  }, [authConfig, open]);

  const advanceAfterTotpOnboarding = useCallback(async () => {
    if (!onboarding) return;
    if (canOfferPasskeyOnboarding() && onboarding.onboardingTicket) {
      setError("");
      setOnboarding({
        step: "passkey-offer",
        session: onboarding.session,
        onboardingTicket: onboarding.onboardingTicket
      });
      return;
    }
    await finishRegistration(onboarding);
  }, [canOfferPasskeyOnboarding, finishRegistration, onboarding]);

  const login = useCallback((username: string, password: string, rememberDevice: boolean) => runAction(async () => {
    const parameters = await api<AuthParameters>(`/api/auth/parameters/${encodeURIComponent(username.trim().toLowerCase())}`);
    const worker = getWorker();
    const derived = await worker.prepareLogin(password, parameters.kdfSalt, parameters.kdfParams);
    const generation = (await readSelection())?.generation ?? null;
    const result = await api<PasswordSession | TotpChallenge>("/api/auth/login", {
      method: "POST",
      headers: { "X-WebMD-TOTP": "1" },
      body: JSON.stringify({ username, authSecret: derived.authSecret, rememberDevice })
    });
    if ("ticket" in result) {
      if (!mounted.current) {
        await worker.discardPendingLogin().catch(() => undefined);
        return;
      }
      const timer = setTimeout(() => {
        void discardTotp();
        setError(t("totp.expired"));
      }, result.expiresIn);
      pendingTotp.current = { ticket: result.ticket, timer, generation, worker, authSecret: derived.authSecret, binding: parameters.envelopeBinding };
      setTotpPending(true);
      return;
    }
    await worker.unlockVault(parameters.envelopeBinding, result.wrappedVaultKey, result.wrappedVaultNonce);
    await open(result, derived.authSecret);
  }), [discardTotp, getWorker, open, runAction, t]);

  const completeTotp = useCallback((code: string) => runAction(async () => {
    const pending = pendingTotp.current;
    if (!pending) return;
    try {
      await runAuthentication(async () => {
        pending.generation = (await readSelection())?.generation ?? null;
        const result = await api<PasswordSession>("/api/auth/totp", {
          method: "POST", body: JSON.stringify({ ticket: pending.ticket, code })
        });
        if (!mounted.current || pendingTotp.current !== pending) return;
        clearTimeout(pending.timer);
        pendingTotp.current = null;
        setTotpPending(false);
        try {
          await pending.worker.unlockVault(pending.binding, result.wrappedVaultKey, result.wrappedVaultNonce);
          await onUnlocked(result, pending.worker, pending.authSecret);
        } catch (reason) {
          await pending.worker.lock().catch(() => undefined);
          throw reason;
        }
      }, pending.generation);
    } catch (reason) {
      if (!(reason instanceof ApiError && (reason.data.code === "TOTP_INVALID" || reason.status === 429))) {
        await discardTotp();
      }
      throw reason;
    }
  }, false, true), [discardTotp, onUnlocked, runAction, runAuthentication]);

  const loginWithPasskey = useCallback((rememberDevice: boolean) => runAction(async () => {
    await discardTotp();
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
  }, false), [discardTotp, getWorker, onUnlocked, runAction, runAuthentication]);

  const register = useCallback((username: string, displayName: string, password: string, confirmPassword: string) => runAction(async () => {
    if (password.length < 10) throw new UserFacingError("auth.passwordMin");
    if (password !== confirmPassword) throw new UserFacingError("auth.passwordMismatch");
    const normalizedUsername = username.trim().toLowerCase();
    const encrypted: RegistrationCrypto = await getWorker().createRegistration(normalizedUsername, password);
    const result = await api<RegisteredSession>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        username: normalizedUsername,
        displayName,
        authSecret: encrypted.authSecret,
        kdfSalt: encrypted.kdfSalt,
        kdfParams: encrypted.kdfParams,
        wrappedVaultKey: encrypted.wrappedVaultKey,
        wrappedVaultNonce: encrypted.wrappedVaultNonce,
        envelopeVersion: encrypted.envelopeBinding.version,
        envelopeContext: encrypted.envelopeBinding.context
      })
    });
    await beginPostRegistration(result);
  }), [beginPostRegistration, getWorker, runAction]);

  const activate = useCallback((username: string, activationCode: string, password: string, confirmPassword: string) => runAction(async () => {
    if (password.length < 10) throw new UserFacingError("auth.passwordMin");
    if (password !== confirmPassword) throw new UserFacingError("auth.passwordMismatch");
    const normalizedUsername = username.trim().toLowerCase();
    const encrypted = await getWorker().createRegistration(normalizedUsername, password);
    const result = await api<RegisteredSession>("/api/auth/activate", {
      method: "POST",
      body: JSON.stringify({
        username: normalizedUsername,
        displayName: "activation",
        activationCode,
        authSecret: encrypted.authSecret,
        kdfSalt: encrypted.kdfSalt,
        kdfParams: encrypted.kdfParams,
        wrappedVaultKey: encrypted.wrappedVaultKey,
        wrappedVaultNonce: encrypted.wrappedVaultNonce,
        envelopeVersion: encrypted.envelopeBinding.version,
        envelopeContext: encrypted.envelopeBinding.context
      })
    });
    await beginPostRegistration(result);
  }), [beginPostRegistration, getWorker, runAction]);

  const startOnboardingTotp = useCallback(() => runAction(async () => {
    if (!onboarding || !onboarding.onboardingTicket) return;
    const setup = await api<TotpSetup>("/api/account/totp/setup", {
      method: "POST",
      headers: { "X-WebMD-Session": onboarding.session.sessionId },
      body: JSON.stringify({ onboardingTicket: onboarding.onboardingTicket })
    });
    setOnboarding({
      step: "totp-setup",
      session: onboarding.session,
      onboardingTicket: onboarding.onboardingTicket,
      setup
    });
  }, false, true), [onboarding, runAction]);

  const confirmOnboardingTotp = useCallback((ticket: string, code: string) => runAction(async () => {
    if (!onboarding) return;
    const result = await api<{ backupCodes: string[] }>("/api/account/totp/confirm", {
      method: "POST",
      headers: { "X-WebMD-Session": onboarding.session.sessionId },
      body: JSON.stringify({ ticket, code })
    });
    setOnboarding({
      step: "totp-backup",
      session: onboarding.session,
      onboardingTicket: onboarding.onboardingTicket,
      backupCodes: result.backupCodes
    });
  }, false, true), [onboarding, runAction]);

  const addOnboardingPasskey = useCallback((name: string) => runAction(async () => {
    if (!onboarding || !onboarding.onboardingTicket) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    const { flow, options } = await api<{ flow: string; options: PublicKeyCredentialCreationOptionsJSON }>(
      "/api/account/passkeys/options",
      {
        method: "POST",
        headers: { "X-WebMD-Session": onboarding.session.sessionId },
        body: JSON.stringify({ name: trimmed, onboardingTicket: onboarding.onboardingTicket })
      }
    );
    const { credential, prf, rpId } = await createPasskey(options);
    try {
      const envelope = await getWorker().wrapVaultForPasskey(
        { userId: onboarding.session.user.id, credentialId: credential.id, rpId },
        prf
      );
      await api("/api/account/passkeys", {
        method: "POST",
        headers: { "X-WebMD-Session": onboarding.session.sessionId },
        body: JSON.stringify({ flow, credential, envelope })
      });
    } finally {
      if (prf.byteLength) new Uint8Array(prf).fill(0);
    }
    await runAuthentication(() => open(onboarding.session));
    setOnboarding(null);
  }, false, true), [getWorker, onboarding, open, runAction, runAuthentication]);

  return {
    authConfig,
    busy,
    error,
    diagnostic,
    configDiagnostic,
    setError,
    notice,
    setNotice,
    loadAuthConfig,
    login,
    totpPending,
    discardTotp,
    completeTotp,
    loginWithPasskey,
    register,
    activate,
    onboarding,
    startOnboardingTotp,
    confirmOnboardingTotp,
    advanceAfterTotpOnboarding,
    addOnboardingPasskey,
    finishRegistration
  };
}
