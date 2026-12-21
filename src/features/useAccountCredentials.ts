import { useCallback, useState } from "react";
import type { ToastTone } from "../components/Toast";
import { createCryptoClient, createVaultEnvelopeBinding, type AccountRecoveryCrypto } from "../crypto/client";
import {
  getDeviceUnlock,
  removeDevicePin,
  requiresDeviceUnlock,
  setAutoLockMinutes,
  setDevicePin,
  setLocalLockEnabled,
  syncDevicePasskeys
} from "../crypto/deviceUnlock";
import { authenticatePasskey, createPasskey, type PasskeyDirectory, type PasskeyEnvelope } from "../crypto/passkey";
import { translateError, useI18n, UserFacingError } from "../i18n";
import type { DeviceUnlockCredential } from "../storage/database";
import type { AuthEndpoint, AuthParameters, User, VaultEnvelopeBinding } from "../types";
import { prepareProfileAvatar } from "./profileAvatar";
import { useWorkspaceServices } from "./session/workspaceServices";
import type { TotpSetup, TotpStatus } from "./TotpSetup";

export type ReauthPurpose =
  | "password.change"
  | "totp.setup"
  | "totp.rebind"
  | "totp.disable"
  | "totp.backup-codes"
  | "passkey.add"
  | "passkey.revoke"
  | "recovery-key.set"
  | "recovery-key.revoke"
  | "local-lock.manage"
  | "username.change";

export interface ReauthPasskeyProof {
  credentialId: string;
  rpId: string;
  prf: ArrayBuffer;
  envelope: PasskeyEnvelope;
}

export interface ReauthProof {
  ticket: string;
  method: "password" | "passkey";
  envelopeBinding: VaultEnvelopeBinding;
  passkeyProof?: ReauthPasskeyProof;
}

export interface RecoveryKeyStatus {
  enabled: boolean;
  createdAt: string | null;
}

export type PasswordTotpMode = "keep" | "replace" | "disable";

export interface PreparedPasswordChange {
  ticket: string;
  method: "password" | "passkey";
  authSecret: string;
  kdfSalt: string;
  kdfParams: AuthParameters["kdfParams"];
  wrappedVaultKey: string;
  wrappedVaultNonce: string;
  totpMode: PasswordTotpMode;
  totpSetup?: Omit<TotpSetup, "ticket">;
}

export function clearReauthProof(proof: ReauthProof | null | undefined): void {
  if (proof?.passkeyProof?.prf?.byteLength) {
    new Uint8Array(proof.passkeyProof.prf).fill(0);
  }
}

interface UseAccountCredentialsOptions {
  user: User;
  endpoint: AuthEndpoint;
  credential: DeviceUnlockCredential | null;
  serverSessionVerified: boolean;
  onCredentialChange: (credential: DeviceUnlockCredential | null) => void;
  onDisplayName: (displayName: string) => void;
  onUsername: (username: string) => void;
  onAvatarChange: (avatar: { mime: string; data: ArrayBuffer } | null) => void;
  onNotify: (text: string, tone: ToastTone) => void;
  onPasswordChanged?: () => Promise<void>;
}

export function useAccountCredentials({
  user,
  endpoint,
  credential,
  serverSessionVerified,
  onCredentialChange,
  onDisplayName,
  onUsername,
  onAvatarChange,
  onNotify,
  onPasswordChanged
}: UseAccountCredentialsOptions) {
  const { transport: { api }, cryptoClient, generation } = useWorkspaceServices();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  const requireServerSession = useCallback(() => {
    if (serverSessionVerified) return true;
    onNotify(t("notice.onlineSessionRequired"), "warning");
    return false;
  }, [onNotify, serverSessionVerified, t]);

  const discardPending = useCallback(() => {
    void cryptoClient.discardPendingLogin().catch(() => undefined);
  }, [cryptoClient]);

  const reauthWithPassword = useCallback(async (
    purpose: ReauthPurpose,
    password: string,
    totpCode?: string,
    keepPendingWrapKey = false
  ): Promise<ReauthProof> => {
    if (!serverSessionVerified) throw new UserFacingError("notice.onlineSessionRequired");
    try {
      const parameters = await api<AuthParameters>(`/api/auth/parameters/${encodeURIComponent(user.username)}`);
      const derived = await cryptoClient.prepareLogin(password, parameters.kdfSalt, parameters.kdfParams);
      const result = await api<{
        ticket: string;
        method: "password";
        envelopeBinding: VaultEnvelopeBinding;
      }>("/api/account/reauth/password", {
        method: "POST",
        body: JSON.stringify({
          purpose,
          authSecret: derived.authSecret,
          ...(totpCode ? { code: totpCode } : {})
        })
      });
      if (!keepPendingWrapKey || result.envelopeBinding.version !== 1) {
        await cryptoClient.discardPendingLogin().catch(() => undefined);
      }
      return result;
    } catch (error) {
      await cryptoClient.discardPendingLogin().catch(() => undefined);
      throw error;
    }
  }, [api, cryptoClient, serverSessionVerified, user.username]);

  const reauthWithPasskey = useCallback(async (purpose: ReauthPurpose): Promise<ReauthProof> => {
    if (!serverSessionVerified) throw new UserFacingError("notice.onlineSessionRequired");
    const { flow, options } = await api<{ flow: string; options: PublicKeyCredentialRequestOptionsJSON }>(
      "/api/account/reauth/passkey/options",
      { method: "POST", body: JSON.stringify({ purpose }) }
    );
    const { credential: assertion, prf, rpId } = await authenticatePasskey(options);
    try {
      const result = await api<{
        ticket: string;
        method: "passkey";
        envelopeBinding: VaultEnvelopeBinding;
        envelope?: PasskeyEnvelope;
      }>("/api/account/reauth/passkey/verify", {
        method: "POST",
        body: JSON.stringify({ flow, credential: assertion })
      });
      if (purpose === "password.change" && result.envelope) {
        return {
          ticket: result.ticket,
          method: "passkey",
          envelopeBinding: result.envelopeBinding,
          passkeyProof: { credentialId: assertion.id, rpId, prf, envelope: result.envelope }
        };
      }
      if (prf.byteLength) new Uint8Array(prf).fill(0);
      return {
        ticket: result.ticket,
        method: "passkey",
        envelopeBinding: result.envelopeBinding
      };
    } catch (error) {
      if (prf.byteLength) new Uint8Array(prf).fill(0);
      throw error;
    }
  }, [api, serverSessionVerified]);

  const syncPasskeysToDevice = useCallback(async (directory?: PasskeyDirectory) => {
    try {
      const latest = directory ?? await api<PasskeyDirectory>("/api/account/passkeys");
      const updated = await syncDevicePasskeys(user.id, endpoint.id, latest, cryptoClient, generation);
      if (updated) onCredentialChange(updated);
      return latest;
    } catch {
      return directory;
    }
  }, [api, cryptoClient, endpoint.id, generation, onCredentialChange, user.id]);

  const saveDisplayName = useCallback(async (displayName: string): Promise<string | null> => {
    if (!requireServerSession() || displayName === user.displayName) return null;
    setBusy(true);
    try {
      const result = await api<{ user: User }>("/api/account/profile", {
        method: "PATCH",
        body: JSON.stringify({ displayName })
      });
      onDisplayName(result.user.displayName);
      onNotify(t("notice.displayNameUpdated"), "info");
      return result.user.displayName;
    } catch (value) {
      onNotify(translateError(value, t, "notice.displayNameFailed"), "warning");
      return null;
    } finally {
      setBusy(false);
    }
  }, [api, onDisplayName, onNotify, requireServerSession, t, user.displayName]);

  const saveUsername = useCallback(async (nextUsername: string, proof: ReauthProof): Promise<string | null> => {
    setBusy(true);
    try {
      let envelopePatch: {
        envelopeVersion: 2;
        envelopeContext: string;
        wrappedVaultKey: string;
        wrappedVaultNonce: string;
      } | undefined;
      if (proof.envelopeBinding.version === 1) {
        const binding = createVaultEnvelopeBinding();
        const wrapped = await cryptoClient.rewrapPasswordEnvelope(binding);
        envelopePatch = {
          envelopeVersion: 2,
          envelopeContext: binding.context,
          wrappedVaultKey: wrapped.wrappedVaultKey,
          wrappedVaultNonce: wrapped.wrappedVaultNonce
        };
      }
      const result = await api<{ user: User }>("/api/account/username", {
        method: "PATCH",
        body: JSON.stringify({
          username: nextUsername,
          ticket: proof.ticket,
          ...envelopePatch
        })
      });
      onUsername(result.user.username);
      onNotify(t("notice.usernameUpdated"), "info");
      return result.user.username;
    } catch (value) {
      onNotify(translateError(value, t, "notice.usernameFailed"), "warning");
      return null;
    } finally {
      clearReauthProof(proof);
      await cryptoClient.discardPendingLogin().catch(() => undefined);
      setBusy(false);
    }
  }, [api, cryptoClient, onNotify, onUsername, t]);

  const uploadAvatar = useCallback(async (file: File): Promise<boolean> => {
    if (!requireServerSession()) return false;
    setBusy(true);
    try {
      const prepared = await prepareProfileAvatar(file);
      const encrypted = await cryptoClient.encryptProfileAvatar(user.id, prepared.mime, prepared.data);
      await api("/api/account/avatar", { method: "PUT", body: JSON.stringify(encrypted) });
      onAvatarChange(await cryptoClient.decryptProfileAvatar(user.id, encrypted));
      onNotify(t("notice.avatarUpdated"), "info");
      return true;
    } catch (value) {
      onNotify(translateError(value, t, "notice.avatarUpdateFailed"), "warning");
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, onAvatarChange, onNotify, requireServerSession, t, user.id]);

  const removeAvatar = useCallback(async (): Promise<boolean> => {
    if (!requireServerSession()) return false;
    setBusy(true);
    try {
      await api("/api/account/avatar", { method: "DELETE" });
      onAvatarChange(null);
      onNotify(t("notice.avatarRemoved"), "info");
      return true;
    } catch (value) {
      onNotify(translateError(value, t, "notice.avatarRemoveFailed"), "warning");
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, onAvatarChange, onNotify, requireServerSession, t]);

  const savePin = useCallback(async (ticket: string, pin: string): Promise<boolean> => {
    setBusy(true);
    try {
      await api("/api/account/reauth/consume", {
        method: "POST",
        body: JSON.stringify({ ticket, purpose: "local-lock.manage" })
      });
      await setDevicePin(user.id, endpoint.id, pin, cryptoClient, generation);
      onCredentialChange(await getDeviceUnlock(user.id, endpoint.id) ?? null);
      onNotify(t("notice.pinSaved"), "info");
      return true;
    } catch (value) {
      onNotify(translateError(value, t, "notice.pinSaveFailed"), "warning");
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, endpoint.id, generation, onCredentialChange, onNotify, t, user.id]);

  const removePin = useCallback(async (ticket: string): Promise<boolean> => {
    setBusy(true);
    try {
      await api("/api/account/reauth/consume", {
        method: "POST",
        body: JSON.stringify({ ticket, purpose: "local-lock.manage" })
      });
      await removeDevicePin(user.id, endpoint.id, cryptoClient, generation);
      onCredentialChange(await getDeviceUnlock(user.id, endpoint.id) ?? null);
      onNotify(t("notice.pinRemoved"), "info");
      return true;
    } catch (value) {
      onNotify(translateError(value, t, "notice.pinRemoveFailed"), "warning");
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, endpoint.id, generation, onCredentialChange, onNotify, t, user.id]);

  const toggleLocalLock = useCallback(async (enabled: boolean, ticket?: string): Promise<boolean> => {
    if (!enabled && !ticket) return false;
    setBusy(true);
    try {
      if (!enabled) {
        if (!requireServerSession()) return false;
        await api("/api/account/reauth/consume", {
          method: "POST",
          body: JSON.stringify({ ticket, purpose: "local-lock.manage" })
        });
      }
      const updated = await setLocalLockEnabled(user.id, endpoint.id, enabled, cryptoClient, generation);
      onCredentialChange(updated);
      onNotify(t(enabled ? "localLock.enabledNotice" : "localLock.disabledNotice"), "info");
      return true;
    } catch (value) {
      onNotify(translateError(value, t, "localLock.toggleFailed"), "warning");
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, endpoint.id, generation, onCredentialChange, onNotify, requireServerSession, t, user.id]);

  const updateAutoLock = useCallback(async (minutes: number): Promise<boolean> => {
    if (minutes > 0 && !requiresDeviceUnlock(credential)) {
      onNotify(t("localLock.enableFirst"), "warning");
      return false;
    }
    setBusy(true);
    try {
      await setAutoLockMinutes(user.id, endpoint.id, minutes);
      onCredentialChange(await getDeviceUnlock(user.id, endpoint.id) ?? null);
      onNotify(minutes ? t("notice.autoLockEnabled", { count: minutes }) : t("notice.autoLockDisabled"), "info");
      return true;
    } catch (value) {
      onNotify(translateError(value, t, "notice.autoLockSaveFailed"), "warning");
      return false;
    } finally {
      setBusy(false);
    }
  }, [credential, endpoint.id, onCredentialChange, onNotify, t, user.id]);

  const listPasskeys = useCallback(() => api<PasskeyDirectory>("/api/account/passkeys"), [api]);

  const totpStatus = useCallback(() => api<TotpStatus>("/api/account/totp"), [api]);
  const setupTotp = useCallback((ticket: string) =>
    api<TotpSetup>("/api/account/totp/setup", { method: "POST", body: JSON.stringify({ ticket }) })
  , [api]);
  const confirmTotp = useCallback((ticket: string, code: string) =>
    api<{ backupCodes: string[] }>("/api/account/totp/confirm", { method: "POST", body: JSON.stringify({ ticket, code }) })
  , [api]);
  const disableTotp = useCallback((ticket: string) =>
    api<{ ok: true }>("/api/account/totp/disable", { method: "POST", body: JSON.stringify({ ticket }) })
  , [api]);
  const regenerateBackupCodes = useCallback((ticket: string) =>
    api<{ backupCodes: string[] }>("/api/account/totp/backup-codes", { method: "POST", body: JSON.stringify({ ticket }) })
  , [api]);

  const prepareAddPasskey = useCallback(async (name: string, ticket: string) => {
    const { flow, options } = await api<{ flow: string; options: PublicKeyCredentialCreationOptionsJSON }>(
      "/api/account/passkeys/options",
      { method: "POST", body: JSON.stringify({ name, ticket }) }
    );
    return { flow, options, name };
  }, [api]);

  const completeAddPasskey = useCallback(async (flow: string, options: PublicKeyCredentialCreationOptionsJSON) => {
    const { credential: created, prf, rpId } = await createPasskey(options);
    try {
      const envelope = await cryptoClient.wrapVaultForPasskey({ userId: user.id, credentialId: created.id, rpId }, prf);
      await api("/api/account/passkeys", { method: "POST", body: JSON.stringify({ flow, credential: created, envelope }) });
    } finally {
      if (prf.byteLength) new Uint8Array(prf).fill(0);
    }
    return syncPasskeysToDevice();
  }, [api, cryptoClient, syncPasskeysToDevice, user.id]);

  const renamePasskey = useCallback(async (id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return false;
    await api<{ id: string; name: string }>(`/api/account/passkeys/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ name: trimmed })
    });
    onNotify(t("notice.passkeyRenamed"), "info");
    return true;
  }, [api, onNotify, t]);

  const revokePasskey = useCallback(async (id: string, ticket: string) => {
    await api(`/api/account/passkeys/${encodeURIComponent(id)}/revoke`, {
      method: "POST",
      body: JSON.stringify({ ticket })
    });
    return syncPasskeysToDevice();
  }, [api, syncPasskeysToDevice]);

  const preparePasswordChange = useCallback(async (
    proof: ReauthProof,
    newPassword: string,
    confirmPassword: string,
    totpMode: PasswordTotpMode = "keep"
  ): Promise<PreparedPasswordChange> => {
    if (!serverSessionVerified) throw new UserFacingError("notice.onlineSessionRequired");
    if (newPassword.length < 10) throw new UserFacingError("auth.newPasswordMin");
    if (newPassword !== confirmPassword) throw new UserFacingError("auth.newPasswordMismatch");

    if (proof.method === "passkey" && proof.passkeyProof) {
      const { credentialId, rpId, prf, envelope } = proof.passkeyProof;
      let isolatedWorker: ReturnType<typeof createCryptoClient> | undefined;
      try {
        isolatedWorker = createCryptoClient();
        await isolatedWorker.unlockVaultWithPasskey({ userId: user.id, credentialId, rpId }, prf, envelope);
        const replacement = await isolatedWorker.rewrapPassword(proof.envelopeBinding, newPassword);
        let totpSetup: Omit<TotpSetup, "ticket"> | undefined;
        if (totpMode === "replace") {
          totpSetup = await api<Omit<TotpSetup, "ticket">>("/api/auth/password/totp-setup", {
            method: "POST",
            body: JSON.stringify({ ticket: proof.ticket })
          });
        }
        return {
          ticket: proof.ticket,
          method: "passkey",
          totpMode,
          totpSetup,
          ...replacement
        };
      } catch (reason) {
        if (reason instanceof DOMException && reason.name === "OperationError") throw new UserFacingError("auth.passkeyFailed");
        throw reason;
      } finally {
        clearReauthProof(proof);
        isolatedWorker?.dispose();
      }
    }

    const replacement = await cryptoClient.rewrapPassword(proof.envelopeBinding, newPassword);
    return {
      ticket: proof.ticket,
      method: "password",
      totpMode: "keep",
      ...replacement
    };
  }, [api, cryptoClient, serverSessionVerified, user.id]);

  const commitPasswordChange = useCallback(async (prepared: PreparedPasswordChange, totpCode?: string) => {
    const result = await api<{ ok: true; backupCodes?: string[] }>("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({
        ticket: prepared.ticket,
        newAuthSecret: prepared.authSecret,
        newKdfSalt: prepared.kdfSalt,
        newKdfParams: prepared.kdfParams,
        newWrappedVaultKey: prepared.wrappedVaultKey,
        newWrappedVaultNonce: prepared.wrappedVaultNonce,
        ...(prepared.method === "passkey" ? { totpMode: prepared.totpMode } : {}),
        ...(totpCode ? { totpCode } : {})
      })
    });
    onNotify(t("notice.passwordChanged"), "info");
    await onPasswordChanged?.();
    return result;
  }, [api, onNotify, onPasswordChanged, t]);

  const recoveryKeyStatus = useCallback(() => api<RecoveryKeyStatus>("/api/account/recovery-key"), [api]);

  const generateRecoveryKey = useCallback((): Promise<AccountRecoveryCrypto> => {
    return cryptoClient.createRecoveryKey(user.id);
  }, [cryptoClient, user.id]);

  const commitRecoveryKey = useCallback(async (
    ticket: string,
    draft: AccountRecoveryCrypto,
    rotated: boolean
  ): Promise<RecoveryKeyStatus> => {
    const result = await api<RecoveryKeyStatus>("/api/account/recovery-key", {
      method: "POST",
      body: JSON.stringify({
        ticket,
        recoveryAuthSecret: draft.recoveryAuthSecret,
        wrappedVaultKey: draft.wrappedVaultKey,
        wrappedVaultNonce: draft.wrappedVaultNonce
      })
    });
    onNotify(t(rotated ? "recoveryKey.rotatedNotice" : "recoveryKey.addedNotice"), "info");
    return result;
  }, [api, onNotify, t]);

  const revokeRecoveryKey = useCallback(async (ticket: string): Promise<RecoveryKeyStatus> => {
    const result = await api<RecoveryKeyStatus>("/api/account/recovery-key/revoke", {
      method: "POST",
      body: JSON.stringify({ ticket })
    });
    onNotify(t("recoveryKey.revokedNotice"), "info");
    return result;
  }, [api, onNotify, t]);

  return {
    busy,
    setBusy,
    requireServerSession,
    discardPending,
    reauthWithPassword,
    reauthWithPasskey,
    syncPasskeysToDevice,
    saveDisplayName,
    saveUsername,
    uploadAvatar,
    removeAvatar,
    savePin,
    removePin,
    toggleLocalLock,
    updateAutoLock,
    listPasskeys,
    totpStatus,
    setupTotp,
    confirmTotp,
    disableTotp,
    regenerateBackupCodes,
    prepareAddPasskey,
    completeAddPasskey,
    renamePasskey,
    revokePasskey,
    preparePasswordChange,
    commitPasswordChange,
    recoveryKeyStatus,
    generateRecoveryKey,
    commitRecoveryKey,
    revokeRecoveryKey
  };
}
