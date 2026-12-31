import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCryptoClient } from "../features/session/workspaceServices.testSupport";
import {
  canEnableLocalLock,
  clearPinRefreshGrant,
  devicePasskey,
  devicePasskeys,
  dropRevokedDevicePasskey,
  getRememberedOfflineDevice,
  hasConfiguredPin,
  hasDevicePin,
  isValidDevicePin,
  requiresDeviceUnlock,
  restoreDeviceUnlock,
  setDevicePin,
  setLocalLockEnabled,
  syncDevicePasskeys,
  unlockDeviceWithPasskey,
  unlockDeviceWithPin,
  updateVerifiedDeviceSession,
  verifiedSessionForCredential
} from "./deviceUnlock";
import {

  localDb,
  type DirectDeviceUnlockCredential,
  type LegacyDeviceUnlockCredential,
  type PinProtectedDeviceUnlockCredential
} from "../storage/database";

const cryptoClient = testCryptoClient();

vi.mock("./client", () => ({
  cryptoClient: {
    derivePinVerifier: vi.fn(),
    lock: vi.fn(),
    unlockVaultFromDevice: vi.fn(),
    unlockVaultFromDeviceWithPin: vi.fn(),
    unlockVaultWithPasskey: vi.fn(),
    wrapVaultForDevice: vi.fn(),
    wrapVaultForDeviceWithPin: vi.fn()
  }
}));

const protectedCredential: PinProtectedDeviceUnlockCredential = {
  userId: "user-id",
  endpointId: "endpoint-id",
  mode: "remembered",
  deviceKey: {} as CryptoKey,
  version: 3,
  protection: "pin",
  pinKdfVersion: 1,
  pinSalt: "salt",
  pinCiphertext: "pin-ciphertext",
  pinNonce: "pin-nonce",
  failedPinAttempts: 0,
  autoLockMinutes: 5,
  updatedAt: "2026-07-25T00:00:00.000Z"
};
const directCredential: DirectDeviceUnlockCredential = {
  userId: protectedCredential.userId,
  endpointId: protectedCredential.endpointId,
  mode: "remembered",
  deviceKey: protectedCredential.deviceKey,
  version: 3,
  protection: "device",
  ciphertext: "direct-ciphertext",
  nonce: "direct-nonce",
  failedPinAttempts: 0,
  autoLockMinutes: 0,
  updatedAt: protectedCredential.updatedAt
};
const verifiedDirectCredential: DirectDeviceUnlockCredential = {
  ...directCredential,
  verifiedSession: {
    version: 1,
    user: { id: directCredential.userId, username: "user", displayName: "User", role: "user" },
    endpoint: { id: directCredential.endpointId, remembered: true },
    verifiedAt: "2026-07-25T01:00:00.000Z"
  }
};
const legacyCredential: LegacyDeviceUnlockCredential = {
  ...directCredential,
  version: 2,
  pinSalt: "legacy-salt",
  pinVerifier: "legacy-verifier"
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  sessionStorage.clear();
});

describe("device PIN validation", () => {
  it("accepts any four or more characters", () => {
    expect(isValidDevicePin("1234")).toBe(true);
    expect(isValidDevicePin("a!好?")).toBe(true);
    expect(isValidDevicePin("🔒🔑🗝️密")).toBe(true);
  });

  it("rejects PINs shorter than four characters", () => {
    expect(isValidDevicePin("abc")).toBe(false);
    expect(isValidDevicePin("")).toBe(false);
  });
});

describe("a device with both PIN and passkey unlock", () => {
  const passkey = { credentialId: "selected-credential", rpId: "localhost", ciphertext: "wrapped", nonce: "nonce" };
  const dualCredential: PinProtectedDeviceUnlockCredential = { ...protectedCredential, passkey };

  it("keeps the PIN and independent recovery grant when only the local passkey was revoked", async () => {
    const { userId, endpointId } = protectedCredential;
    await localDb.deviceCredentials.put(dualCredential);
    await localDb.deviceGrants.put({ userId, endpointId, id: "password-grant", ciphertext: "sealed", nonce: "nonce", pending: false, version: 1 });
    try {
      const updated = await dropRevokedDevicePasskey(userId, endpointId, passkey.credentialId);
      expect(hasDevicePin(updated)).toBe(true);
      expect(devicePasskey(updated)).toBeUndefined();
      expect(updated?.autoLockMinutes).toBe(protectedCredential.autoLockMinutes);
      expect((await localDb.deviceGrants.get(userId))?.id).toBe("password-grant");
    } finally {
      await localDb.deviceCredentials.delete(userId);
      await localDb.deviceGrants.delete(userId);
    }
  });

  it("drops both local methods when the fifth PIN attempt expires device trust", async () => {
    const { userId, endpointId } = protectedCredential;
    await localDb.deviceCredentials.put({ ...dualCredential, failedPinAttempts: 4 });
    vi.mocked(cryptoClient.unlockVaultFromDeviceWithPin).mockRejectedValueOnce(new Error("Wrong PIN"));
    vi.mocked(cryptoClient.lock).mockResolvedValue(undefined);
    try {
      expect(await unlockDeviceWithPin(userId, endpointId, "wrong", cryptoClient, "session-id")).toBe("exhausted");
      expect(await localDb.deviceCredentials.get(userId)).toBeUndefined();
      expect(await localDb.pendingEndpointRevocations.get(endpointId)).toMatchObject({ userId, sessionId: "session-id" });
    } finally {
      await localDb.pendingEndpointRevocations.delete(endpointId);
      await localDb.deviceCredentials.delete(userId);
    }
  });
});

describe("remembered offline device trust", () => {
  it("accepts only matching remembered credentials with a verified session snapshot", () => {
    expect(verifiedSessionForCredential(verifiedDirectCredential)?.user.id).toBe(directCredential.userId);
    expect(verifiedSessionForCredential({ ...verifiedDirectCredential, mode: "session" })).toBeNull();
    expect(verifiedSessionForCredential({
      ...verifiedDirectCredential,
      verifiedSession: {
        ...verifiedDirectCredential.verifiedSession!,
        endpoint: { id: "different-endpoint", remembered: true }
      }
    })).toBeNull();
    expect(verifiedSessionForCredential(directCredential)).toBeNull();
  });

  it("selects the most recently verified eligible remembered device", async () => {
    const older = {
      ...verifiedDirectCredential,
      userId: "older-user",
      endpointId: "older-endpoint",
      verifiedSession: {
        ...verifiedDirectCredential.verifiedSession!,
        user: { ...verifiedDirectCredential.verifiedSession!.user, id: "older-user" },
        endpoint: { id: "older-endpoint", remembered: true },
        verifiedAt: "2026-07-24T01:00:00.000Z"
      }
    };
    vi.spyOn(localDb.deviceCredentials, "toArray").mockResolvedValue([
      older,
      verifiedDirectCredential,
      { ...verifiedDirectCredential, userId: "session-user", mode: "session" }
    ]);

    await expect(getRememberedOfflineDevice()).resolves.toEqual({
      credential: verifiedDirectCredential,
      session: verifiedDirectCredential.verifiedSession
    });
  });

  it("backfills the verified session without replacing the wrapped credential", async () => {
    const user = { id: directCredential.userId, username: "user", displayName: "Updated", role: "user" as const };
    const endpoint = { id: directCredential.endpointId, remembered: true };
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(directCredential);
    const put = vi.spyOn(localDb.deviceCredentials, "put").mockResolvedValue(directCredential.userId);

    await updateVerifiedDeviceSession(user, endpoint);

    expect(put).toHaveBeenCalledWith(expect.objectContaining({
      ciphertext: directCredential.ciphertext,
      nonce: directCredential.nonce,
      verifiedSession: expect.objectContaining({ version: 1, user, endpoint })
    }));
  });
});

describe("PIN-protected device unlock", () => {
  it("recognizes PIN encryption as the device lock boundary", () => {
    expect(hasDevicePin(protectedCredential)).toBe(true);
    expect(hasDevicePin(directCredential)).toBe(false);
  });

  it("replaces the directly usable credential with PIN ciphertext", async () => {
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(directCredential);
    const put = vi.spyOn(localDb.deviceCredentials, "put").mockResolvedValue(directCredential.userId);
    vi.mocked(cryptoClient.wrapVaultForDeviceWithPin).mockResolvedValue({
      ciphertext: "protected-ciphertext",
      nonce: "protected-nonce",
      version: 1
    });
    vi.mocked(cryptoClient.wrapVaultForDevice).mockResolvedValue({
      ciphertext: "refresh-ciphertext",
      nonce: "refresh-nonce",
      version: 1
    });

    await setDevicePin(directCredential.userId, directCredential.endpointId, "246810", cryptoClient);

    expect(put).toHaveBeenCalledWith(expect.objectContaining({
      version: 3,
      protection: "pin",
      pinCiphertext: "protected-ciphertext",
      pinNonce: "protected-nonce"
    }));
    const saved = put.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(saved).not.toHaveProperty("ciphertext");
    expect(saved).not.toHaveProperty("nonce");
  });

  it("does not restore a PIN-protected credential without an explicit refresh grant", async () => {
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(protectedCredential);

    await expect(restoreDeviceUnlock(protectedCredential.userId, protectedCredential.endpointId, false, cryptoClient)).resolves.toBe(false);

    expect(cryptoClient.unlockVaultFromDevice).not.toHaveBeenCalled();
    expect(cryptoClient.unlockVaultFromDeviceWithPin).not.toHaveBeenCalled();
  });

  it("restores a PIN-protected credential only from the current tab's refresh grant", async () => {
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(directCredential);
    const put = vi.spyOn(localDb.deviceCredentials, "put").mockResolvedValue(directCredential.userId);
    vi.mocked(cryptoClient.wrapVaultForDeviceWithPin).mockResolvedValue({
      ciphertext: "protected-ciphertext",
      nonce: "protected-nonce",
      version: 1
    });
    vi.mocked(cryptoClient.wrapVaultForDevice).mockResolvedValue({
      ciphertext: "refresh-ciphertext",
      nonce: "refresh-nonce",
      version: 1
    });
    await setDevicePin(directCredential.userId, directCredential.endpointId, "246810", cryptoClient);

    const stored = put.mock.lastCall![0] as PinProtectedDeviceUnlockCredential;
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(stored);
    vi.mocked(cryptoClient.unlockVaultFromDevice).mockResolvedValue({ unlocked: true });

    await expect(restoreDeviceUnlock(protectedCredential.userId, protectedCredential.endpointId, true, cryptoClient)).resolves.toBe(true);
    expect(cryptoClient.unlockVaultFromDevice).toHaveBeenCalledWith(
      protectedCredential.userId,
      protectedCredential.deviceKey,
      "refresh-ciphertext",
      "refresh-nonce"
    );
    expect(cryptoClient.unlockVaultFromDeviceWithPin).not.toHaveBeenCalled();
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue({ ...stored, pinSalt: "replaced-pin-salt" });
    await expect(restoreDeviceUnlock(stored.userId, stored.endpointId, true, cryptoClient)).resolves.toBe(false);
  });

  it("clears the refresh grant so a later refresh remains locked", async () => {
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(directCredential);
    vi.spyOn(localDb.deviceCredentials, "put").mockResolvedValue(directCredential.userId);
    vi.mocked(cryptoClient.wrapVaultForDeviceWithPin).mockResolvedValue({
      ciphertext: "protected-ciphertext",
      nonce: "protected-nonce",
      version: 1
    });
    vi.mocked(cryptoClient.wrapVaultForDevice).mockResolvedValue({
      ciphertext: "refresh-ciphertext",
      nonce: "refresh-nonce",
      version: 1
    });
    await setDevicePin(directCredential.userId, directCredential.endpointId, "246810", cryptoClient);
    clearPinRefreshGrant();

    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(protectedCredential);
    await expect(restoreDeviceUnlock(protectedCredential.userId, protectedCredential.endpointId, true, cryptoClient)).resolves.toBe(false);
    expect(cryptoClient.unlockVaultFromDevice).not.toHaveBeenCalled();
  });

  it("does not let a refresh bypass the configured inactivity timeout", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValueOnce(1_000);
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(directCredential);
    vi.spyOn(localDb.deviceCredentials, "put").mockResolvedValue(directCredential.userId);
    vi.mocked(cryptoClient.wrapVaultForDeviceWithPin).mockResolvedValue({
      ciphertext: "protected-ciphertext",
      nonce: "protected-nonce",
      version: 1
    });
    vi.mocked(cryptoClient.wrapVaultForDevice).mockResolvedValue({
      ciphertext: "refresh-ciphertext",
      nonce: "refresh-nonce",
      version: 1
    });
    await setDevicePin(directCredential.userId, directCredential.endpointId, "246810", cryptoClient);

    now.mockReturnValue(5 * 60 * 1000 + 1_000);
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(protectedCredential);

    await expect(restoreDeviceUnlock(protectedCredential.userId, protectedCredential.endpointId, true, cryptoClient)).resolves.toBe(false);
    expect(cryptoClient.unlockVaultFromDevice).not.toHaveBeenCalled();
  });

  it("passes the entered PIN to the worker before releasing the vault", async () => {
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(protectedCredential);
    const put = vi.spyOn(localDb.deviceCredentials, "put").mockResolvedValue(protectedCredential.userId);
    vi.mocked(cryptoClient.unlockVaultFromDeviceWithPin).mockResolvedValue({ unlocked: true });
    vi.mocked(cryptoClient.wrapVaultForDevice).mockResolvedValue({
      ciphertext: "refresh-ciphertext",
      nonce: "refresh-nonce",
      version: 1
    });

    await expect(unlockDeviceWithPin(protectedCredential.userId, protectedCredential.endpointId, "246810", cryptoClient)).resolves.toBe("ok");

    expect(cryptoClient.unlockVaultFromDeviceWithPin).toHaveBeenCalledWith(
      protectedCredential.userId,
      protectedCredential.endpointId,
      protectedCredential.deviceKey,
      "246810",
      protectedCredential.pinSalt,
      protectedCredential.pinCiphertext,
      protectedCredential.pinNonce,
      1
    );
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ failedPinAttempts: 0 }));
  });

  it("upgrades a legacy verifier credential after the correct PIN unlocks it", async () => {
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(legacyCredential);
    const put = vi.spyOn(localDb.deviceCredentials, "put").mockResolvedValue(legacyCredential.userId);
    vi.mocked(cryptoClient.derivePinVerifier).mockResolvedValue({ verifier: legacyCredential.pinVerifier! });
    vi.mocked(cryptoClient.unlockVaultFromDevice).mockResolvedValue({ unlocked: true });
    vi.mocked(cryptoClient.wrapVaultForDeviceWithPin).mockResolvedValue({
      ciphertext: "migrated-ciphertext",
      nonce: "migrated-nonce",
      version: 1
    });
    vi.mocked(cryptoClient.wrapVaultForDevice).mockResolvedValue({
      ciphertext: "refresh-ciphertext",
      nonce: "refresh-nonce",
      version: 1
    });

    await expect(unlockDeviceWithPin(legacyCredential.userId, legacyCredential.endpointId, "246810", cryptoClient)).resolves.toBe("ok");

    expect(put).toHaveBeenCalledWith(expect.objectContaining({
      version: 3,
      protection: "pin",
      pinCiphertext: "migrated-ciphertext",
      pinNonce: "migrated-nonce"
    }));
    const saved = put.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(saved).not.toHaveProperty("ciphertext");
    expect(saved).not.toHaveProperty("pinVerifier");
  });

  it("does not release the vault for an incorrect PIN", async () => {
    vi.spyOn(localDb.deviceCredentials, "get").mockResolvedValue(protectedCredential);
    const put = vi.spyOn(localDb.deviceCredentials, "put").mockResolvedValue(protectedCredential.userId);
    vi.mocked(cryptoClient.unlockVaultFromDeviceWithPin).mockRejectedValue(new Error("decrypt failed"));
    vi.mocked(cryptoClient.lock).mockResolvedValue({ locked: true });

    await expect(unlockDeviceWithPin(protectedCredential.userId, protectedCredential.endpointId, "wrong", cryptoClient)).resolves.toBe("invalid");

    expect(cryptoClient.lock).toHaveBeenCalled();
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ failedPinAttempts: 1 }));
  });
});

describe("local lock switch and multi-passkey sync", () => {
  const directory = {
    rpId: "notes.example.test",
    passkeys: [
      {
        id: "pk-1",
        name: "MacBook",
        rpId: "notes.example.test",
        createdAt: "2026-12-21T00:00:00.000Z",
        lastUsedAt: null,
        envelope: { ciphertext: "env-1", nonce: "nonce-1" }
      },
      {
        id: "pk-2",
        name: "iPhone",
        rpId: "notes.example.test",
        createdAt: "2026-12-21T01:00:00.000Z",
        lastUsedAt: null,
        envelope: { ciphertext: "env-2", nonce: "nonce-2" }
      }
    ]
  };

  it("auto-enables local lock on passkey sync, respects manual disable opt-out, and re-enables when a new PIN is set", async () => {
    const { userId, endpointId } = directCredential;
    await localDb.deviceCredentials.put(directCredential);
    vi.mocked(cryptoClient.wrapVaultForDevice).mockResolvedValue({ ciphertext: "direct-new", nonce: "nonce-new", version: 1 });
    vi.mocked(cryptoClient.wrapVaultForDeviceWithPin).mockResolvedValue({ ciphertext: "pin-new", nonce: "pin-nonce-new", version: 1 });
    vi.mocked(cryptoClient.unlockVaultWithPasskey).mockResolvedValue({ unlocked: true });

    try {
      // 1. Syncing passkeys auto-enables local lock and removes direct unlock envelope
      const enabled = await syncDevicePasskeys(userId, endpointId, directory, cryptoClient, "gen-1", true);
      expect(requiresDeviceUnlock(enabled)).toBe(true);
      expect(canEnableLocalLock(enabled, true)).toBe(true);
      expect(devicePasskeys(enabled)).toHaveLength(2);
      expect(enabled).not.toHaveProperty("ciphertext");

      // Any cached passkey can unlock the vault
      const prf = new Uint8Array(32).buffer;
      await expect(unlockDeviceWithPasskey(enabled!, "pk-2", "notes.example.test", prf, cryptoClient, "gen-1")).resolves.toBe(true);
      expect(cryptoClient.unlockVaultWithPasskey).toHaveBeenCalledWith(
        { userId, credentialId: "pk-2", rpId: "notes.example.test" },
        expect.any(ArrayBuffer),
        { ciphertext: "env-2", nonce: "nonce-2" }
      );

      // 2. Manual disable sets opt-out, clears idle lock, and restores direct envelope
      const disabled = await setLocalLockEnabled(userId, endpointId, false, cryptoClient, "gen-1", true);
      expect(requiresDeviceUnlock(disabled)).toBe(false);
      expect(disabled.localLockUserOptOut).toBe(true);
      expect(disabled.autoLockMinutes).toBe(0);

      // 3. Subsequent passkey sync MUST NOT auto-re-enable after manual disable
      const afterSync = await syncDevicePasskeys(userId, endpointId, directory, cryptoClient, "gen-1", true);
      expect(requiresDeviceUnlock(afterSync)).toBe(false);
      expect(afterSync?.localLockUserOptOut).toBe(true);

      // 4. Setting a new PIN on this device automatically re-enables local lock and clears opt-out
      await setDevicePin(userId, endpointId, "9876", cryptoClient, "gen-1");
      const withPin = await localDb.deviceCredentials.get(userId);
      expect(requiresDeviceUnlock(withPin)).toBe(true);
      expect(hasConfiguredPin(withPin)).toBe(true);
      expect(withPin?.localLockUserOptOut).toBe(false);

      // 5. Disabling local lock preserves saved PIN so turning it back ON restores PIN protection
      const disabledWithPin = await setLocalLockEnabled(userId, endpointId, false, cryptoClient, "gen-1", true);
      expect(requiresDeviceUnlock(disabledWithPin)).toBe(false);
      expect(hasConfiguredPin(disabledWithPin)).toBe(true);
      const reenabled = await setLocalLockEnabled(userId, endpointId, true, cryptoClient, "gen-1", true);
      expect(requiresDeviceUnlock(reenabled)).toBe(true);
      expect(hasDevicePin(reenabled)).toBe(true);
    } finally {
      await localDb.deviceCredentials.delete(userId);
    }
  });

  it("auto-disables local lock if the last passkey is revoked and no PIN is configured", async () => {
    const { userId, endpointId } = directCredential;
    await localDb.deviceCredentials.put(directCredential);
    vi.mocked(cryptoClient.wrapVaultForDevice).mockResolvedValue({ ciphertext: "direct-fallback", nonce: "nonce-fallback", version: 1 });
    try {
      await syncDevicePasskeys(userId, endpointId, directory, cryptoClient, "gen-1", true);
      const degraded = await syncDevicePasskeys(userId, endpointId, { rpId: "notes.example.test", passkeys: [] }, cryptoClient, "gen-1", true);
      expect(requiresDeviceUnlock(degraded)).toBe(false);
      expect(canEnableLocalLock(degraded, true)).toBe(false);
      expect(degraded?.autoLockMinutes).toBe(0);
    } finally {
      await localDb.deviceCredentials.delete(userId);
    }
  });
});
