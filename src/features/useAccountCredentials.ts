import { useCallback, useState } from "react";
import type { ToastTone } from "../components/Toast";
import { createCryptoClient, createVaultEnvelopeBinding } from "../crypto/client";
import {
  devicePasskey, dropRevokedDevicePasskey, enableDevicePasskey, getDeviceUnlock, removeDevicePasskey,
  removeDevicePin, requiresDeviceUnlock, setAutoLockMinutes, setDevicePin
} from "../crypto/deviceUnlock";
import { authenticatePasskey, createPasskey, type AccountPasskey, type PasskeyDirectory, type PasskeyEnvelope } from "../crypto/passkey";
import { translateError, useI18n, UserFacingError } from "../i18n";
import type { DeviceUnlockCredential } from "../storage/database";
import type { AuthEndpoint, AuthParameters, User, VaultEnvelopeBinding } from "../types";
import { prepareProfileAvatar } from "./profileAvatar";
import { useWorkspaceServices } from "./session/workspaceServices";
import type { TotpSetup, TotpStatus } from "./TotpSetup";

export interface PendingUsernameRecoveryReset {
  binding: VaultEnvelopeBinding;
  recoveryAuthSecret: string;
  recoveryWrappedVaultKey: string;
  recoveryWrappedVaultNonce: string;
  recoveryCode: string;
}

type PasskeyRecoveryMode = "replace" | "disable";
export interface PasskeyPasswordReplacement {
  ticket: string;
  authSecret: string;
  kdfSalt: string;
  kdfParams: AuthParameters["kdfParams"];
  wrappedVaultKey: string;
  wrappedVaultNonce: string;
  setup: Omit<TotpSetup, "ticket"> | null;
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

  const withMasterPassword = useCallback(async <T,>(
    password: string,
    run: (context: { authSecret: string; parameters: AuthParameters }) => Promise<T>
  ): Promise<T> => {
    if (!serverSessionVerified) throw new UserFacingError("notice.onlineSessionRequired");
    try {
      const parameters = await api<AuthParameters>(`/api/auth/parameters/${encodeURIComponent(user.username)}`);
      const derived = await cryptoClient.prepareLogin(password, parameters.kdfSalt, parameters.kdfParams);
      return await run({ authSecret: derived.authSecret, parameters });
    } finally {
      await cryptoClient.discardPendingLogin().catch(() => undefined);
    }
  }, [api, cryptoClient, serverSessionVerified, user.username]);

  const discardPending = useCallback(() => {
    void cryptoClient.discardPendingLogin().catch(() => undefined);
  }, [cryptoClient]);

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

  const saveUsername = useCallback(async (nextUsername: string, password: string, recoveryKey: string): Promise<string | null> => {
    setBusy(true);
    try {
      const result = await withMasterPassword(password, async ({ authSecret, parameters }) => {
        const binding = parameters.envelopeBinding.version === 2
          ? parameters.envelopeBinding
          : createVaultEnvelopeBinding();
        const wrapped = await cryptoClient.rewrapVaultEnvelopes(binding, recoveryKey);
        return api<{ user: User }>("/api/account/username", {
          method: "PATCH",
          body: JSON.stringify({
            username: nextUsername,
            currentAuthSecret: authSecret,
            currentRecoveryAuthSecret: wrapped.recoveryAuthSecret,
            envelopeVersion: binding.version,
            envelopeContext: binding.context,
            wrappedVaultKey: wrapped.wrappedVaultKey,
            wrappedVaultNonce: wrapped.wrappedVaultNonce,
            recoveryWrappedVaultKey: wrapped.recoveryWrappedVaultKey,
            recoveryWrappedVaultNonce: wrapped.recoveryWrappedVaultNonce
          })
        });
      });
      onUsername(result.user.username);
      onNotify(t("notice.usernameUpdated"), "info");
      return result.user.username;
    } catch (value) {
      onNotify(translateError(value, t, "notice.usernameFailed"), "warning");
      return null;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, onNotify, onUsername, t, withMasterPassword]);

  const prepareUsernameRecoveryReset = useCallback(async (password: string): Promise<PendingUsernameRecoveryReset | null> => {
    setBusy(true);
    try {
      return await withMasterPassword(password, async ({ authSecret, parameters }) => {
        await api("/api/auth/reauth", { method: "POST", body: JSON.stringify({ authSecret }) });
        const binding = parameters.envelopeBinding.version === 2
          ? parameters.envelopeBinding
          : createVaultEnvelopeBinding();
        const recovery = await cryptoClient.rotateRecoveryKey(binding);
        return { binding, ...recovery };
      });
    } catch (value) {
      onNotify(translateError(value, t, "notice.recoveryResetFailed"), "warning");
      return null;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, onNotify, t, withMasterPassword]);

  const saveUsernameWithRecoveryReset = useCallback(async (
    nextUsername: string,
    password: string,
    pending: PendingUsernameRecoveryReset
  ): Promise<string | null> => {
    setBusy(true);
    try {
      const result = await withMasterPassword(password, async ({ authSecret }) => {
        const passwordWrapped = await cryptoClient.rewrapPasswordEnvelope(pending.binding);
        return api<{ user: User }>("/api/account/username", {
          method: "PATCH",
          body: JSON.stringify({
            username: nextUsername,
            currentAuthSecret: authSecret,
            replacementRecoveryAuthSecret: pending.recoveryAuthSecret,
            envelopeVersion: pending.binding.version,
            envelopeContext: pending.binding.context,
            ...passwordWrapped,
            recoveryWrappedVaultKey: pending.recoveryWrappedVaultKey,
            recoveryWrappedVaultNonce: pending.recoveryWrappedVaultNonce
          })
        });
      });
      onUsername(result.user.username);
      onNotify(t("notice.usernameRecoveryReset"), "info");
      return result.user.username;
    } catch (value) {
      onNotify(translateError(value, t, "notice.usernameFailed"), "warning");
      return null;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, onNotify, onUsername, t, withMasterPassword]);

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

  const savePin = useCallback(async (password: string, pin: string): Promise<boolean> => {
    setBusy(true);
    try {
      await withMasterPassword(password, async ({ authSecret }) => {
        await api("/api/auth/reauth", { method: "POST", body: JSON.stringify({ authSecret }) });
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
  }, [api, cryptoClient, endpoint.id, generation, onCredentialChange, onNotify, t, user.id, withMasterPassword]);

  const removePin = useCallback(async (password: string): Promise<boolean> => {
    setBusy(true);
    try {
      await withMasterPassword(password, async ({ authSecret }) => {
        await api("/api/auth/reauth", { method: "POST", body: JSON.stringify({ authSecret }) });
      });
      await removeDevicePin(user.id, endpoint.id, cryptoClient);
      onCredentialChange(await getDeviceUnlock(user.id, endpoint.id) ?? null);
      onNotify(t("notice.pinRemoved"), "info");
      return true;
    } catch (value) {
      onNotify(translateError(value, t, "notice.pinRemoveFailed"), "warning");
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, endpoint.id, onCredentialChange, onNotify, t, user.id, withMasterPassword]);

  const updateAutoLock = useCallback(async (minutes: number): Promise<boolean> => {
    if (minutes > 0 && !requiresDeviceUnlock(credential)) {
      onNotify(t("notice.setPinFirst"), "warning");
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
  const setupTotp = useCallback((password: string, code?: string) => withMasterPassword(password, ({ authSecret }) =>
    api<TotpSetup>("/api/account/totp/setup", { method: "POST", body: JSON.stringify({ authSecret, code }) })
  ), [api, withMasterPassword]);
  const confirmTotp = useCallback((ticket: string, code: string) => api<{ backupCodes: string[] }>("/api/account/totp/confirm", {
    method: "POST", body: JSON.stringify({ ticket, code })
  }), [api]);
  const changeTotp = useCallback((action: "disable" | "backup-codes", password: string, code: string) =>
    withMasterPassword(password, ({ authSecret }) => api<{ ok: true } | { backupCodes: string[] }>(`/api/account/totp/${action}`, {
      method: "POST", body: JSON.stringify({ authSecret, code })
    }))
  , [api, withMasterPassword]);

  const addPasskey = useCallback((name: string, password: string) => withMasterPassword(password, async ({ authSecret }) => {
    const { flow, options } = await api<{ flow: string; options: PublicKeyCredentialCreationOptionsJSON }>("/api/account/passkeys/options", {
      method: "POST", body: JSON.stringify({ name, authSecret })
    });
    const { credential, prf, rpId } = await createPasskey(options);
    try {
      const envelope = await cryptoClient.wrapVaultForPasskey({ userId: user.id, credentialId: credential.id, rpId }, prf);
      await api("/api/account/passkeys", { method: "POST", body: JSON.stringify({ flow, credential, envelope }) });
    } finally {
      if (prf.byteLength) new Uint8Array(prf).fill(0);
    }
  }), [api, cryptoClient, user.id, withMasterPassword]);

  const revokePasskey = useCallback(async (id: string) => {
    await api(`/api/account/passkeys/${encodeURIComponent(id)}`, { method: "DELETE" });
    const current = await getDeviceUnlock(user.id, endpoint.id);
    if (devicePasskey(current)?.credentialId === id) {
      const updated = await dropRevokedDevicePasskey(user.id, endpoint.id, id);
      onCredentialChange(updated ?? null);
    }
  }, [api, endpoint.id, onCredentialChange, user.id]);

  const preparePasskeyPasswordRecovery = useCallback(async (
    password: string, confirmation: string, totp: PasskeyRecoveryMode
  ): Promise<PasskeyPasswordReplacement> => {
    if (!serverSessionVerified) throw new UserFacingError("notice.onlineSessionRequired");
    if (password.length < 10) throw new UserFacingError("auth.newPasswordMin");
    if (password !== confirmation) throw new UserFacingError("auth.newPasswordMismatch");
    const { flow, options } = await api<{ flow: string; options: PublicKeyCredentialRequestOptionsJSON }>(
      "/api/account/passkeys/password-recovery/options", { method: "POST", body: JSON.stringify({ totp }) }
    );
    const { credential, prf, rpId } = await authenticatePasskey(options);
    let worker: ReturnType<typeof createCryptoClient> | undefined;
    try {
      const proof = await api<{
        ticket: string; envelopeBinding: VaultEnvelopeBinding; envelope: PasskeyEnvelope;
        setup: Omit<TotpSetup, "ticket"> | null;
      }>("/api/account/passkeys/password-recovery/verify", { method: "POST", body: JSON.stringify({ flow, credential }) });
      worker = createCryptoClient();
      await worker.unlockVaultWithPasskey({ userId: user.id, credentialId: credential.id, rpId }, prf, proof.envelope);
      const replacement = await worker.rewrapPassword(proof.envelopeBinding, password);
      return { ticket: proof.ticket, setup: proof.setup, ...replacement };
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "OperationError") throw new UserFacingError("auth.passkeyFailed");
      throw reason;
    } finally {
      if (prf.byteLength) new Uint8Array(prf).fill(0);
      worker?.dispose();
    }
  }, [api, serverSessionVerified, user.id]);

  const completePasskeyPasswordRecovery = useCallback(async (replacement: PasskeyPasswordReplacement, code?: string) => {
    const result = await api<{ ok: true; backupCodes?: string[] }>("/api/account/passkeys/password-recovery/complete", {
      method: "POST",
      body: JSON.stringify({
        ticket: replacement.ticket, code, newAuthSecret: replacement.authSecret,
        newKdfSalt: replacement.kdfSalt, newKdfParams: replacement.kdfParams,
        newWrappedVaultKey: replacement.wrappedVaultKey, newWrappedVaultNonce: replacement.wrappedVaultNonce
      })
    });
    onNotify(t("passkeyRecovery.completed"), "info");
    await onPasswordChanged?.();
    return result;
  }, [api, onNotify, onPasswordChanged, t]);

  const enablePasskeyUnlock = useCallback(async (key: AccountPasskey, password: string) => {
    const updated = await withMasterPassword(password, async ({ authSecret }) => {
      await api("/api/auth/reauth", { method: "POST", body: JSON.stringify({ authSecret }) });
      return enableDevicePasskey(user.id, endpoint.id, key, cryptoClient);
    });
    onCredentialChange(updated);
  }, [api, cryptoClient, endpoint.id, onCredentialChange, user.id, withMasterPassword]);

  const disablePasskeyUnlock = useCallback(async (password: string) => {
    const updated = await withMasterPassword(password, async ({ authSecret }) => {
      await api("/api/auth/reauth", { method: "POST", body: JSON.stringify({ authSecret }) });
      return removeDevicePasskey(user.id, endpoint.id, cryptoClient);
    });
    onCredentialChange(updated ?? null);
  }, [api, cryptoClient, endpoint.id, onCredentialChange, user.id, withMasterPassword]);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string, confirmPassword: string): Promise<boolean> => {
    if (!requireServerSession()) return false;
    if (newPassword.length < 10) { onNotify(t("auth.newPasswordMin"), "warning"); return false; }
    if (newPassword !== confirmPassword) { onNotify(t("auth.newPasswordMismatch"), "warning"); return false; }
    setBusy(true);
    try {
      await withMasterPassword(currentPassword, async ({ authSecret, parameters }) => {
        const next = await cryptoClient.rewrapPassword(parameters.envelopeBinding, newPassword);
        await api("/api/auth/password", {
          method: "POST",
          body: JSON.stringify({
            currentAuthSecret: authSecret,
            newAuthSecret: next.authSecret,
            newKdfSalt: next.kdfSalt,
            newKdfParams: next.kdfParams,
            newWrappedVaultKey: next.wrappedVaultKey,
            newWrappedVaultNonce: next.wrappedVaultNonce
          })
        });
      });
      onNotify(t("notice.passwordChanged"), "info");
      await onPasswordChanged?.();
      return true;
    } catch (value) {
      onNotify(translateError(value, t, "notice.passwordChangeFailed"), "warning");
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, onNotify, onPasswordChanged, requireServerSession, t, withMasterPassword]);

  const resetRecoveryKey = useCallback(async (password: string): Promise<string | null> => {
    if (!requireServerSession()) return null;
    setBusy(true);
    try {
      const recoveryCode = await withMasterPassword(password, async ({ authSecret, parameters }) => {
        const recovery = await cryptoClient.rotateRecoveryKey(parameters.envelopeBinding);
        await api("/api/account/recovery-key", {
          method: "POST",
          body: JSON.stringify({
            currentAuthSecret: authSecret,
            recoveryAuthSecret: recovery.recoveryAuthSecret,
            recoveryWrappedVaultKey: recovery.recoveryWrappedVaultKey,
            recoveryWrappedVaultNonce: recovery.recoveryWrappedVaultNonce
          })
        });
        return recovery.recoveryCode;
      });
      onNotify(t("notice.recoveryReset"), "info");
      return recoveryCode;
    } catch (value) {
      onNotify(translateError(value, t, "notice.recoveryResetFailed"), "warning");
      return null;
    } finally {
      setBusy(false);
    }
  }, [api, cryptoClient, onNotify, requireServerSession, t, withMasterPassword]);

  return {
    busy,
    setBusy,
    requireServerSession,
    discardPending,
    saveDisplayName,
    saveUsername,
    prepareUsernameRecoveryReset,
    saveUsernameWithRecoveryReset,
    uploadAvatar,
    removeAvatar,
    savePin,
    removePin,
    updateAutoLock,
    listPasskeys,
    totpStatus,
    setupTotp,
    confirmTotp,
    changeTotp,
    addPasskey,
    revokePasskey,
    preparePasskeyPasswordRecovery,
    completePasskeyPasswordRecovery,
    enablePasskeyUnlock,
    disablePasskeyUnlock,
    changePassword,
    resetRecoveryKey
  };
}
