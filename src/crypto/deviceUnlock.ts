import type { CryptoClient } from "./client";
import {
  localDb,
  type DeviceUnlockCredential,
  type DirectDeviceUnlockCredential,
  type LegacyDeviceUnlockCredential,
  type LocalPasskeyEnvelope,
  type PasskeyDeviceUnlockCredential,
  type PinProtectedDeviceUnlockCredential,
  type SavedLocalPin,
  type VerifiedDeviceSession
} from "../storage/database";
import { supportsPasskeys, type PasskeyDirectory } from "./passkey";
import type { AuthEndpoint, User } from "../types";

const PIN_REFRESH_GRANT_KEY = "webmd-pin-refresh-grant-v1";

interface PinRefreshGrant {
  userId: string;
  endpointId: string;
  ciphertext: string;
  nonce: string;
  lastActivityAt: number;
  generation?: string;
  pinSalt?: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function equalVerifier(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

async function generateDeviceKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export function clearPinRefreshGrant(): void {
  sessionStorage.removeItem(PIN_REFRESH_GRANT_KEY);
}

export function devicePasskeys(credential: DeviceUnlockCredential | null | undefined): LocalPasskeyEnvelope[] {
  if (!credential) return [];
  if (credential.passkeys?.length) return credential.passkeys;
  if (credential.version === 4 && credential.passkey) {
    return [{ ...credential.passkey, scope: credential.passkey.scope ?? "device" }];
  }
  if (credential.version === 3 && credential.protection === "pin" && credential.passkey) {
    return [{ ...credential.passkey, scope: credential.passkey.scope ?? "device" }];
  }
  return [];
}

export function devicePasskey(credential: DeviceUnlockCredential | null | undefined): LocalPasskeyEnvelope | undefined {
  return devicePasskeys(credential)[0];
}

function isDirectCredential(credential: DeviceUnlockCredential): credential is DirectDeviceUnlockCredential {
  return credential.version === 3 && credential.protection === "device";
}

function isPinProtectedCredential(credential: DeviceUnlockCredential): credential is PinProtectedDeviceUnlockCredential {
  return credential.version === 3 && credential.protection === "pin";
}

function isLegacyPinCredential(credential: DeviceUnlockCredential): credential is LegacyDeviceUnlockCredential & {
  pinSalt: string;
  pinVerifier: string;
} {
  return credential.version === 2 && Boolean(credential.pinSalt && credential.pinVerifier);
}

export function hasDevicePin(credential: DeviceUnlockCredential | null | undefined):
  credential is PinProtectedDeviceUnlockCredential | (LegacyDeviceUnlockCredential & { pinSalt: string; pinVerifier: string }) {
  return Boolean(credential && (isPinProtectedCredential(credential) || isLegacyPinCredential(credential)));
}

export function hasConfiguredPin(credential: DeviceUnlockCredential | null | undefined): boolean {
  if (!credential) return false;
  return hasDevicePin(credential) || (isDirectCredential(credential) && Boolean(credential.savedPin));
}

export function canEnableLocalLock(credential: DeviceUnlockCredential | null | undefined, passkeysSupported = supportsPasskeys()): boolean {
  if (!credential) return false;
  return hasConfiguredPin(credential) || (passkeysSupported && devicePasskeys(credential).length > 0);
}

export function requiresDeviceUnlock(credential: DeviceUnlockCredential | null | undefined): boolean {
  if (!credential) return false;
  if (hasDevicePin(credential)) return true;
  if (credential.version === 4 && devicePasskeys(credential).length > 0) return true;
  return false;
}

export async function rememberDeviceUnlock(
  user: User,
  endpoint: AuthEndpoint,
  mode: "remembered" | "session",
  cryptoClient: CryptoClient,
  allowPinRefresh = true
): Promise<DeviceUnlockCredential> {
  const userId = user.id;
  const endpointId = endpoint.id;
  const previous = await localDb.deviceCredentials.get(userId);
  const verifiedSession = createVerifiedSession(user, endpoint);
  if (previous?.endpointId === endpointId && requiresDeviceUnlock(previous)) {
    const credential: DeviceUnlockCredential = {
      ...previous,
      mode,
      verifiedSession,
      failedPinAttempts: 0,
      updatedAt: new Date().toISOString()
    };
    await localDb.deviceCredentials.put(credential);
    if (allowPinRefresh) await grantPinRefresh(credential, cryptoClient);
    else clearPinRefreshGrant();
    return credential;
  }
  const preservePrevious = previous?.endpointId === endpointId && previous.version === 3 && previous.protection === "device";
  const deviceKey = preservePrevious ? previous.deviceKey : await generateDeviceKey();
  const wrapped = await cryptoClient.wrapVaultForDevice(userId, deviceKey);
  const credential: DirectDeviceUnlockCredential = {
    userId,
    endpointId,
    mode,
    deviceKey,
    verifiedSession,
    ciphertext: wrapped.ciphertext,
    nonce: wrapped.nonce,
    version: 3,
    protection: "device",
    failedPinAttempts: 0,
    autoLockMinutes: 0,
    localLockUserOptOut: preservePrevious ? previous.localLockUserOptOut : false,
    savedPin: preservePrevious ? previous.savedPin : undefined,
    passkeys: preservePrevious ? previous.passkeys : undefined,
    updatedAt: new Date().toISOString()
  };
  await localDb.deviceCredentials.put(credential);
  return credential;
}

export async function getDeviceUnlock(userId: string, endpointId?: string): Promise<DeviceUnlockCredential | undefined> {
  const credential = await localDb.deviceCredentials.get(userId);
  if (!credential || (credential.version !== 2 && credential.version !== 3 && credential.version !== 4)
    || (endpointId && credential.endpointId !== endpointId)) return undefined;
  if (credential.version === 3 && credential.protection !== "device" && credential.protection !== "pin") return undefined;
  if (credential.version === 4 && credential.protection !== "passkey") return undefined;
  return credential;
}

function createVerifiedSession(user: User, endpoint: AuthEndpoint): VerifiedDeviceSession {
  return {
    version: 1,
    user,
    endpoint,
    verifiedAt: new Date().toISOString()
  };
}

export function verifiedSessionForCredential(
  credential: DeviceUnlockCredential | null | undefined
): VerifiedDeviceSession | null {
  const verified = credential?.verifiedSession;
  if (
    !credential
    || credential.mode !== "remembered"
    || !verified
    || verified.version !== 1
    || verified.user.id !== credential.userId
    || verified.endpoint.id !== credential.endpointId
    || !verified.endpoint.remembered
    || Number.isNaN(Date.parse(verified.verifiedAt))
  ) return null;
  return verified;
}

export async function getRememberedOfflineDevice(): Promise<{
  credential: DeviceUnlockCredential;
  session: VerifiedDeviceSession;
} | null> {
  const candidates = (await localDb.deviceCredentials.toArray())
    .map((credential) => ({ credential, session: verifiedSessionForCredential(credential) }))
    .filter((entry): entry is { credential: DeviceUnlockCredential; session: VerifiedDeviceSession } => Boolean(entry.session))
    .sort((left, right) => Date.parse(right.session.verifiedAt) - Date.parse(left.session.verifiedAt));
  return candidates[0] ?? null;
}

export async function updateVerifiedDeviceSession(
  user: User,
  endpoint: AuthEndpoint
): Promise<DeviceUnlockCredential | undefined> {
  const credential = await getDeviceUnlock(user.id, endpoint.id);
  if (!credential) return undefined;
  const updated: DeviceUnlockCredential = {
    ...credential,
    mode: endpoint.remembered ? "remembered" : "session",
    verifiedSession: createVerifiedSession(user, endpoint),
    updatedAt: new Date().toISOString()
  };
  await localDb.deviceCredentials.put(updated);
  return updated;
}

async function replaceDeviceCredential(previous: DeviceUnlockCredential, next: DeviceUnlockCredential) {
  await localDb.transaction("rw", localDb.deviceCredentials, async () => {
    const current = await localDb.deviceCredentials.get(previous.userId);
    if (current?.endpointId !== previous.endpointId || current.updatedAt !== previous.updatedAt) {
      throw new Error("DEVICE_CREDENTIAL_CHANGED");
    }
    await localDb.deviceCredentials.put(next);
  });
}

function samePasskeyList(left: LocalPasskeyEnvelope[], right: LocalPasskeyEnvelope[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => {
    const other = right[index];
    return item.credentialId === other.credentialId
      && item.rpId === other.rpId
      && item.ciphertext === other.ciphertext
      && item.nonce === other.nonce
      && (item.scope ?? "account") === (other.scope ?? "account");
  });
}

export async function syncDevicePasskeys(
  userId: string,
  endpointId: string,
  directory: PasskeyDirectory,
  worker: CryptoClient,
  generation?: string,
  passkeysSupported = supportsPasskeys()
): Promise<DeviceUnlockCredential | undefined> {
  const credential = await getDeviceUnlock(userId, endpointId);
  if (!credential) return undefined;
  const synced: LocalPasskeyEnvelope[] = directory.passkeys
    .filter((entry) => directory.rpId && entry.rpId === directory.rpId && entry.envelope)
    .map((entry) => ({
      credentialId: entry.id,
      rpId: entry.rpId,
      ciphertext: entry.envelope!.ciphertext,
      nonce: entry.envelope!.nonce,
      scope: "account" as const
    }));
  const currentPasskeys = devicePasskeys(credential);
  const updatedAt = new Date().toISOString();

  if (isDirectCredential(credential)) {
    const shouldAutoEnable = !credential.localLockUserOptOut
      && (Boolean(credential.savedPin) || (passkeysSupported && synced.length > 0));
    if (shouldAutoEnable) {
      const next: DeviceUnlockCredential = credential.savedPin
        ? {
            userId,
            endpointId,
            mode: credential.mode,
            deviceKey: credential.deviceKey,
            verifiedSession: credential.verifiedSession,
            version: 3,
            protection: "pin",
            ...credential.savedPin,
            passkeys: synced,
            failedPinAttempts: 0,
            autoLockMinutes: credential.autoLockMinutes,
            localLockUserOptOut: false,
            updatedAt
          }
        : {
            userId,
            endpointId,
            mode: credential.mode,
            deviceKey: credential.deviceKey,
            verifiedSession: credential.verifiedSession,
            version: 4,
            protection: "passkey",
            passkeys: synced,
            failedPinAttempts: 0,
            autoLockMinutes: credential.autoLockMinutes,
            localLockUserOptOut: false,
            updatedAt
          };
      await replaceDeviceCredential(credential, next);
      await grantPinRefresh(next, worker, generation);
      return next;
    }
    if (samePasskeyList(currentPasskeys, synced) && credential.passkeys !== undefined) return credential;
    const next: DirectDeviceUnlockCredential = { ...credential, passkeys: synced, updatedAt };
    await replaceDeviceCredential(credential, next);
    return next;
  }

  if (isPinProtectedCredential(credential)) {
    if (samePasskeyList(currentPasskeys, synced) && !credential.passkey) return credential;
    const next: PinProtectedDeviceUnlockCredential = {
      ...credential,
      passkey: undefined,
      passkeys: synced,
      updatedAt
    };
    await replaceDeviceCredential(credential, next);
    return next;
  }

  if (credential.version === 4) {
    if (!passkeysSupported || synced.length === 0) {
      const deviceKey = credential.deviceKey ?? await generateDeviceKey();
      const wrapped = await worker.wrapVaultForDevice(userId, deviceKey);
      const next: DirectDeviceUnlockCredential = {
        userId,
        endpointId,
        mode: credential.mode,
        deviceKey,
        verifiedSession: credential.verifiedSession,
        version: 3,
        protection: "device",
        ciphertext: wrapped.ciphertext,
        nonce: wrapped.nonce,
        passkeys: synced,
        failedPinAttempts: 0,
        autoLockMinutes: 0,
        localLockUserOptOut: false,
        updatedAt
      };
      await replaceDeviceCredential(credential, next);
      clearPinRefreshGrant();
      return next;
    }
    if (samePasskeyList(currentPasskeys, synced) && !credential.passkey && credential.deviceKey) return credential;
    const deviceKey = credential.deviceKey ?? await generateDeviceKey();
    const next: PasskeyDeviceUnlockCredential = {
      ...credential,
      deviceKey,
      passkey: undefined,
      passkeys: synced,
      updatedAt
    };
    await replaceDeviceCredential(credential, next);
    await grantPinRefresh(next, worker, generation);
    return next;
  }

  return credential;
}

export async function setLocalLockEnabled(
  userId: string,
  endpointId: string,
  enabled: boolean,
  worker: CryptoClient,
  generation?: string,
  passkeysSupported = supportsPasskeys()
): Promise<DeviceUnlockCredential> {
  const credential = await getDeviceUnlock(userId, endpointId);
  if (!credential) throw new Error("当前设备没有可用的本机解锁凭据");
  const updatedAt = new Date().toISOString();
  const passkeys = devicePasskeys(credential);

  if (enabled) {
    if (!canEnableLocalLock(credential, passkeysSupported)) {
      throw new Error("请先添加通行密钥或设置 PIN");
    }
    if (requiresDeviceUnlock(credential)) return credential;
    if (isDirectCredential(credential) && credential.savedPin) {
      const next: PinProtectedDeviceUnlockCredential = {
        userId,
        endpointId,
        mode: credential.mode,
        deviceKey: credential.deviceKey,
        verifiedSession: credential.verifiedSession,
        version: 3,
        protection: "pin",
        ...credential.savedPin,
        passkeys,
        failedPinAttempts: 0,
        autoLockMinutes: 0,
        localLockUserOptOut: false,
        updatedAt
      };
      await replaceDeviceCredential(credential, next);
      await grantPinRefresh(next, worker, generation);
      return next;
    }
    const deviceKey = "deviceKey" in credential && credential.deviceKey ? credential.deviceKey : await generateDeviceKey();
    const next: PasskeyDeviceUnlockCredential = {
      userId,
      endpointId,
      mode: credential.mode,
      deviceKey,
      verifiedSession: credential.verifiedSession,
      version: 4,
      protection: "passkey",
      passkeys,
      failedPinAttempts: 0,
      autoLockMinutes: 0,
      localLockUserOptOut: false,
      updatedAt
    };
    await replaceDeviceCredential(credential, next);
    await grantPinRefresh(next, worker, generation);
    return next;
  }

  // Disabling local lock: wrap vault directly for startup unlock and remember user opt-out.
  const deviceKey = "deviceKey" in credential && credential.deviceKey ? credential.deviceKey : await generateDeviceKey();
  const wrapped = await worker.wrapVaultForDevice(userId, deviceKey);
  const savedPin: SavedLocalPin | undefined = isPinProtectedCredential(credential)
    ? {
        pinKdfVersion: credential.pinKdfVersion,
        pinSalt: credential.pinSalt,
        pinCiphertext: credential.pinCiphertext,
        pinNonce: credential.pinNonce
      }
    : isDirectCredential(credential)
      ? credential.savedPin
      : undefined;
  const next: DirectDeviceUnlockCredential = {
    userId,
    endpointId,
    mode: credential.mode,
    deviceKey,
    verifiedSession: credential.verifiedSession,
    version: 3,
    protection: "device",
    ciphertext: wrapped.ciphertext,
    nonce: wrapped.nonce,
    savedPin,
    passkeys,
    failedPinAttempts: 0,
    autoLockMinutes: 0,
    localLockUserOptOut: true,
    updatedAt
  };
  await replaceDeviceCredential(credential, next);
  clearPinRefreshGrant();
  return next;
}

export async function unlockDeviceWithPasskey(
  credential: DeviceUnlockCredential,
  credentialId: string,
  rpId: string,
  prf: ArrayBuffer,
  worker: CryptoClient,
  generation?: string
) {
  const passkey = devicePasskeys(credential).find(
    (entry) => entry.credentialId === credentialId && entry.rpId === rpId
  );
  if (!passkey) return false;
  try {
    const { userId, endpointId } = credential;
    const current = await getDeviceUnlock(userId, endpointId);
    if (current?.updatedAt !== credential.updatedAt) return false;
    const binding = (passkey.scope ?? "account") === "device"
      ? { userId, endpointId, credentialId: passkey.credentialId, rpId: passkey.rpId }
      : { userId, credentialId: passkey.credentialId, rpId: passkey.rpId };
    await worker.unlockVaultWithPasskey(binding, prf, { ciphertext: passkey.ciphertext, nonce: passkey.nonce });
    await grantPinRefresh(current, worker, generation);
    return true;
  } finally {
    if (prf.byteLength) new Uint8Array(prf).fill(0);
  }
}

export async function dropRevokedDevicePasskeys(
  userId: string,
  endpointId: string,
  revokedIds: string[]
): Promise<DeviceUnlockCredential | undefined> {
  if (!revokedIds.length) return getDeviceUnlock(userId, endpointId);
  const revoked = new Set(revokedIds);
  return localDb.transaction("rw", localDb.deviceCredentials, async () => {
    const current = await getDeviceUnlock(userId, endpointId);
    if (!current) return undefined;
    const existing = devicePasskeys(current);
    const remaining = existing.filter((entry) => !revoked.has(entry.credentialId));
    if (remaining.length === existing.length) return current;
    clearPinRefreshGrant();
    const updatedAt = new Date().toISOString();
    if (isPinProtectedCredential(current)) {
      const next: PinProtectedDeviceUnlockCredential = {
        ...current,
        passkey: undefined,
        passkeys: remaining,
        updatedAt
      };
      await localDb.deviceCredentials.put(next);
      return next;
    }
    if (isDirectCredential(current)) {
      const next: DirectDeviceUnlockCredential = { ...current, passkeys: remaining, updatedAt };
      await localDb.deviceCredentials.put(next);
      return next;
    }
    if (current.version === 4) {
      if (remaining.length > 0) {
        const next: PasskeyDeviceUnlockCredential = { ...current, passkey: undefined, passkeys: remaining, updatedAt };
        await localDb.deviceCredentials.put(next);
        return next;
      }
      await localDb.deviceCredentials.delete(userId);
      return undefined;
    }
    return current;
  });
}

export async function dropRevokedDevicePasskey(userId: string, endpointId: string, credentialId: string) {
  return dropRevokedDevicePasskeys(userId, endpointId, [credentialId]);
}

function readPinRefreshGrant(userId: string, endpointId: string): PinRefreshGrant | null {
  try {
    const grant = JSON.parse(sessionStorage.getItem(PIN_REFRESH_GRANT_KEY) ?? "null") as Partial<PinRefreshGrant> | null;
    if (
      grant?.userId !== userId
      || grant.endpointId !== endpointId
      || typeof grant.ciphertext !== "string"
      || typeof grant.nonce !== "string"
      || typeof grant.lastActivityAt !== "number"
      || !Number.isFinite(grant.lastActivityAt)
    ) return null;
    return grant as PinRefreshGrant;
  } catch {
    return null;
  }
}

export async function grantPinRefresh(
  credential: DeviceUnlockCredential, cryptoClient: CryptoClient, generation?: string
): Promise<void> {
  if (!requiresDeviceUnlock(credential) || !("deviceKey" in credential) || !credential.deviceKey) {
    clearPinRefreshGrant();
    return;
  }
  try {
    const wrapped = await cryptoClient.wrapVaultForDevice(credential.userId, credential.deviceKey);
    const grant: PinRefreshGrant = {
      userId: credential.userId,
      endpointId: credential.endpointId,
      ciphertext: wrapped.ciphertext,
      nonce: wrapped.nonce,
      lastActivityAt: Date.now(),
      generation,
      pinSalt: hasDevicePin(credential) ? credential.pinSalt : undefined
    };
    sessionStorage.setItem(PIN_REFRESH_GRANT_KEY, JSON.stringify(grant));
  } catch {
    clearPinRefreshGrant();
  }
}

export function touchPinRefreshGrant(userId: string, endpointId: string): void {
  const grant = readPinRefreshGrant(userId, endpointId);
  if (!grant) return;
  sessionStorage.setItem(PIN_REFRESH_GRANT_KEY, JSON.stringify({ ...grant, lastActivityAt: Date.now() }));
}

export async function restoreDeviceUnlock(
  userId: string,
  endpointId: string,
  allowPinRefresh = false,
  cryptoClient: CryptoClient,
  generation?: string
): Promise<boolean> {
  const credential = await getDeviceUnlock(userId, endpointId);
  if (!credential) return false;
  if (requiresDeviceUnlock(credential)) {
    if (!("deviceKey" in credential) || !credential.deviceKey) return false;
    const grant = allowPinRefresh ? readPinRefreshGrant(userId, endpointId) : null;
    const expired = Boolean(
      grant
      && credential.autoLockMinutes > 0
      && Date.now() - grant.lastActivityAt >= credential.autoLockMinutes * 60 * 1000
    );
    const expectedPinSalt = hasDevicePin(credential) ? credential.pinSalt : undefined;
    if (!grant || expired || grant.generation !== generation || grant.pinSalt !== expectedPinSalt) {
      clearPinRefreshGrant();
      return false;
    }
    try {
      await cryptoClient.unlockVaultFromDevice(userId, credential.deviceKey, grant.ciphertext, grant.nonce);
      touchPinRefreshGrant(userId, endpointId);
      return true;
    } catch {
      clearPinRefreshGrant();
      await cryptoClient.lock().catch(() => undefined);
      return false;
    }
  }
  if (credential.version === 4 || isPinProtectedCredential(credential)) return false;
  try {
    await cryptoClient.unlockVaultFromDevice(userId, credential.deviceKey, credential.ciphertext, credential.nonce);
    if (credential.version === 2) {
      const migrated: DirectDeviceUnlockCredential = {
        userId: credential.userId,
        endpointId: credential.endpointId,
        mode: credential.mode,
        deviceKey: credential.deviceKey,
        verifiedSession: credential.verifiedSession,
        ciphertext: credential.ciphertext,
        nonce: credential.nonce,
        version: 3,
        protection: "device",
        failedPinAttempts: 0,
        autoLockMinutes: 0,
        localLockUserOptOut: false,
        updatedAt: new Date().toISOString()
      };
      await localDb.deviceCredentials.put(migrated);
    }
    return true;
  } catch {
    await cryptoClient.lock().catch(() => undefined);
    return false;
  }
}

export function isValidDevicePin(pin: string): boolean {
  return [...pin].length >= 4;
}

export async function setDevicePin(
  userId: string,
  endpointId: string,
  pin: string,
  cryptoClient: CryptoClient,
  generation?: string
): Promise<void> {
  if (!isValidDevicePin(pin)) throw new Error("PIN 至少需要 4 个字符");
  const credential = await getDeviceUnlock(userId, endpointId);
  if (!credential) throw new Error("当前设备没有可用的本机解锁凭据");
  const salt = toBase64(crypto.getRandomValues(new Uint8Array(16)));
  const deviceKey = "deviceKey" in credential && credential.deviceKey
    ? credential.deviceKey
    : await generateDeviceKey();
  const wrapped = await cryptoClient.wrapVaultForDeviceWithPin(userId, endpointId, deviceKey, pin, salt);
  // Setting a new PIN on this device automatically enables local lock and clears opt-out.
  const protectedCredential: PinProtectedDeviceUnlockCredential = {
    userId,
    endpointId,
    mode: credential.mode,
    deviceKey,
    verifiedSession: credential.verifiedSession,
    version: 3,
    protection: "pin",
    pinKdfVersion: 1,
    pinSalt: salt,
    pinCiphertext: wrapped.ciphertext,
    pinNonce: wrapped.nonce,
    passkeys: devicePasskeys(credential),
    failedPinAttempts: 0,
    autoLockMinutes: credential.autoLockMinutes,
    localLockUserOptOut: false,
    updatedAt: new Date().toISOString()
  };
  await replaceDeviceCredential(credential, protectedCredential);
  await grantPinRefresh(protectedCredential, cryptoClient, generation);
}

export async function removeDevicePin(
  userId: string,
  endpointId: string,
  cryptoClient: CryptoClient,
  generation?: string,
  passkeysSupported = supportsPasskeys()
): Promise<void> {
  const credential = await getDeviceUnlock(userId, endpointId);
  if (!credential) return;
  const updatedAt = new Date().toISOString();
  if (isDirectCredential(credential)) {
    if (!credential.savedPin) return;
    await replaceDeviceCredential(credential, { ...credential, savedPin: undefined, updatedAt });
    return;
  }
  if (credential.version === 4) return;
  const passkeys = devicePasskeys(credential);
  if (passkeysSupported && passkeys.length > 0) {
    const next: PasskeyDeviceUnlockCredential = {
      userId,
      endpointId,
      mode: credential.mode,
      deviceKey: credential.deviceKey,
      version: 4,
      protection: "passkey",
      passkeys,
      verifiedSession: credential.verifiedSession,
      failedPinAttempts: 0,
      autoLockMinutes: credential.autoLockMinutes,
      localLockUserOptOut: false,
      updatedAt
    };
    await replaceDeviceCredential(credential, next);
    await grantPinRefresh(next, cryptoClient, generation);
    return;
  }
  const wrapped = await cryptoClient.wrapVaultForDevice(userId, credential.deviceKey);
  const directCredential: DirectDeviceUnlockCredential = {
    userId,
    endpointId,
    mode: credential.mode,
    deviceKey: credential.deviceKey,
    verifiedSession: credential.verifiedSession,
    version: 3,
    protection: "device",
    ciphertext: wrapped.ciphertext,
    nonce: wrapped.nonce,
    passkeys,
    failedPinAttempts: 0,
    autoLockMinutes: 0,
    localLockUserOptOut: false,
    updatedAt
  };
  await replaceDeviceCredential(credential, directCredential);
  clearPinRefreshGrant();
}

async function recordFailedPin(
  credential: DeviceUnlockCredential,
  sessionId?: string
): Promise<"invalid" | "exhausted"> {
  clearPinRefreshGrant();
  return localDb.transaction("rw", localDb.deviceCredentials, localDb.deviceGrants, localDb.pendingDeviceGrants, localDb.pendingEndpointRevocations, async () => {
    const latest = await localDb.deviceCredentials.get(credential.userId);
    if (!latest || latest.endpointId !== credential.endpointId) return "exhausted";
    if (!hasDevicePin(latest) || !hasDevicePin(credential)
      || latest.pinSalt !== credential.pinSalt) return "invalid";
    const failedPinAttempts = latest.failedPinAttempts + 1;
    if (failedPinAttempts >= 5) {
      const grant = await localDb.deviceGrants.get(credential.userId);
      await localDb.pendingEndpointRevocations.put({
        userId: credential.userId, endpointId: credential.endpointId,
        grantId: grant?.endpointId === credential.endpointId ? grant.id : undefined, sessionId, createdAt: new Date().toISOString()
      });
      await localDb.deviceCredentials.delete(credential.userId);
      await localDb.deviceGrants.delete(credential.userId);
      await localDb.pendingDeviceGrants.delete(credential.userId);
      return "exhausted";
    }
    await localDb.deviceCredentials.put({ ...latest, failedPinAttempts, updatedAt: new Date().toISOString() });
    return "invalid";
  });
}

export async function unlockDeviceWithPin(
  userId: string, endpointId: string, pin: string, cryptoClient: CryptoClient, sessionId?: string
): Promise<"ok" | "invalid" | "exhausted"> {
  const credential = await getDeviceUnlock(userId, endpointId);
  if (!credential || !hasDevicePin(credential)) return "invalid";

  if (isPinProtectedCredential(credential)) {
    try {
      await cryptoClient.unlockVaultFromDeviceWithPin(
        userId,
        endpointId,
        credential.deviceKey,
        pin,
        credential.pinSalt,
        credential.pinCiphertext,
        credential.pinNonce,
        credential.pinKdfVersion
      );
    } catch {
      await cryptoClient.lock().catch(() => undefined);
      return recordFailedPin(credential, sessionId);
    }
    await replaceDeviceCredential(credential, { ...credential, failedPinAttempts: 0, updatedAt: new Date().toISOString() });
    await grantPinRefresh(credential, cryptoClient);
    return "ok";
  }

  if (!isLegacyPinCredential(credential)) return "invalid";
  const { verifier } = await cryptoClient.derivePinVerifier(pin, credential.pinSalt);
  if (!equalVerifier(verifier, credential.pinVerifier)) return recordFailedPin(credential, sessionId);

  try {
    await cryptoClient.unlockVaultFromDevice(userId, credential.deviceKey, credential.ciphertext, credential.nonce);
    const wrapped = await cryptoClient.wrapVaultForDeviceWithPin(userId, endpointId, credential.deviceKey, pin, credential.pinSalt);
    const migrated: PinProtectedDeviceUnlockCredential = {
      userId,
      endpointId,
      mode: credential.mode,
      deviceKey: credential.deviceKey,
      verifiedSession: credential.verifiedSession,
      version: 3,
      protection: "pin",
      pinKdfVersion: 1,
      pinSalt: credential.pinSalt,
      pinCiphertext: wrapped.ciphertext,
      pinNonce: wrapped.nonce,
      failedPinAttempts: 0,
      autoLockMinutes: credential.autoLockMinutes,
      localLockUserOptOut: false,
      updatedAt: new Date().toISOString()
    };
    await replaceDeviceCredential(credential, migrated);
    await grantPinRefresh(migrated, cryptoClient);
    return "ok";
  } catch (error) {
    await cryptoClient.lock().catch(() => undefined);
    throw error;
  }
}

export async function setAutoLockMinutes(userId: string, endpointId: string, autoLockMinutes: number): Promise<void> {
  if (![0, 1, 2, 5, 10, 15, 30, 60].includes(autoLockMinutes)) throw new Error("不支持的自动锁定时间");
  const credential = await getDeviceUnlock(userId, endpointId);
  if (!credential) throw new Error("当前设备没有可用的本机解锁凭据");
  await localDb.deviceCredentials.put({ ...credential, autoLockMinutes, updatedAt: new Date().toISOString() });
  if (autoLockMinutes > 0) touchPinRefreshGrant(userId, endpointId);
}

export async function clearPendingEndpointRevocation(endpointId: string): Promise<void> {
  await localDb.pendingEndpointRevocations.delete(endpointId);
}

export async function flushPendingEndpointRevocations(signal?: AbortSignal): Promise<void> {
  const pending = await localDb.pendingEndpointRevocations.toArray();
  for (const entry of pending) {
    if (signal?.aborted) return;
    try {
      const timeout = AbortSignal.timeout(2500);
      const response = await fetch("/api/auth/device-grant/revoke", {
        method: "POST", signal: signal ? AbortSignal.any([signal, timeout]) : timeout, credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpointId: entry.endpointId, grantId: entry.grantId, sessionId: entry.sessionId })
      });
      const result = await response.json().catch(() => null) as { endpointId?: string; grantId?: string; sessionId?: string } | null;
      if (response.ok && result?.endpointId === entry.endpointId && result.grantId === entry.grantId && result.sessionId === entry.sessionId) {
        await localDb.transaction("rw", localDb.pendingEndpointRevocations, async () => {
          const latest = await localDb.pendingEndpointRevocations.get(entry.endpointId);
          if (latest?.grantId === entry.grantId && latest?.sessionId === entry.sessionId && latest?.createdAt === entry.createdAt) {
            await localDb.pendingEndpointRevocations.delete(entry.endpointId);
          }
        });
      }
    } catch {
      // Keep the pending revocation until the matching browser can confirm it.
    }
  }
}
