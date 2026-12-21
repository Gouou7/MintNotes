import type { ApplicationCredential, EncryptedNoteCatalog, EncryptedObject, EncryptedObjectEncoding, VaultDocument } from "@mint-notes/application-client";
import { localDb, localKey } from "../storage/database";
import { bodyBlocksFor } from "../storage/noteBodies";
import type { PasskeyBinding, PasskeyEnvelope } from "./passkey";
import type {
  EncryptedAttachmentChunk,
  HistoryCaptureKind,
  KdfParams,
  NoteHistoryMetadataPayload,
  NoteHistoryPayload,
  ObjectType,
  VaultAttachment,
  VaultEnvelopeBinding,
  VaultObject
} from "../types";

export interface RegistrationCrypto {
  authSecret: string;
  kdfSalt: string;
  kdfParams: KdfParams;
  wrappedVaultKey: string;
  wrappedVaultNonce: string;
  recoveryAuthSecret: string;
  recoveryWrappedVaultKey: string;
  recoveryWrappedVaultNonce: string;
  recoveryCode: string;
  envelopeBinding: VaultEnvelopeBinding;
}

export interface EncryptedProfileAvatar {
  ciphertext: string;
  nonce: string;
  encryptionVersion: 1;
}

export function createVaultEnvelopeBinding(): VaultEnvelopeBinding {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return {
    version: 2,
    context: btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
  };
}

export interface CryptoClient {
  createApplicationCredential(userId: string): Promise<ApplicationCredential>;
  createRegistration(username: string, password: string): Promise<RegistrationCrypto>;
  prepareLogin(password: string, kdfSalt: string, kdfParams: KdfParams): Promise<{ authSecret: string }>;
  discardPendingLogin(): Promise<unknown>;
  unlockVault(binding: VaultEnvelopeBinding, wrappedVaultKey: string, wrappedVaultNonce: string): Promise<unknown>;
  wrapVaultForPasskey(binding: PasskeyBinding, prf: ArrayBuffer): Promise<PasskeyEnvelope>;
  unlockVaultWithPasskey(binding: PasskeyBinding, prf: ArrayBuffer, envelope: PasskeyEnvelope): Promise<unknown>;
  unlockRecovery(binding: VaultEnvelopeBinding, recoveryCode: string, wrappedVaultKey: string, wrappedVaultNonce: string): Promise<{ recoveryAuthSecret: string }>;
  rewrapPassword(binding: VaultEnvelopeBinding, password: string): Promise<Omit<RegistrationCrypto, "recoveryAuthSecret" | "recoveryWrappedVaultKey" | "recoveryWrappedVaultNonce" | "recoveryCode" | "envelopeBinding">>;
  rotateRecoveryKey(binding: VaultEnvelopeBinding): Promise<Pick<RegistrationCrypto, "recoveryAuthSecret" | "recoveryWrappedVaultKey" | "recoveryWrappedVaultNonce" | "recoveryCode">>;
  rewrapPasswordEnvelope(binding: VaultEnvelopeBinding): Promise<{ wrappedVaultKey: string; wrappedVaultNonce: string }>;
  rewrapVaultEnvelopes(binding: VaultEnvelopeBinding, recoveryCode: string): Promise<{
    wrappedVaultKey: string;
    wrappedVaultNonce: string;
    recoveryAuthSecret: string;
    recoveryWrappedVaultKey: string;
    recoveryWrappedVaultNonce: string;
  }>;
  encryptProfileAvatar(userId: string, mime: string, data: ArrayBuffer): Promise<EncryptedProfileAvatar>;
  decryptProfileAvatar(userId: string, avatar: EncryptedProfileAvatar): Promise<{ mime: string; data: ArrayBuffer }>;
  wrapVaultForDevice(userId: string, deviceKey: CryptoKey): Promise<{ ciphertext: string; nonce: string; version: 1 }>;
  unlockVaultFromDevice(userId: string, deviceKey: CryptoKey, ciphertext: string, nonce: string): Promise<unknown>;
  wrapVaultForDeviceWithPin(userId: string, endpointId: string, deviceKey: CryptoKey, pin: string, salt: string): Promise<{ ciphertext: string; nonce: string; version: 1 }>;
  unlockVaultFromDeviceWithPin(userId: string, endpointId: string, deviceKey: CryptoKey, pin: string, salt: string, ciphertext: string, nonce: string, kdfVersion: 1): Promise<unknown>;
  derivePinVerifier(pin: string, salt: string): Promise<{ verifier: string }>;
  encryptObject(userId: string, objectId: string, objectType: ObjectType, revision: number, object: VaultObject): Promise<EncryptedObjectEncoding>;
  decryptObject(userId: string, objectId: string, objectType: ObjectType, revision: number, ciphertext: string, nonce: string, envelope?: EncryptedObject): Promise<VaultObject>;
  encodeNoteCatalog(userId: string, object: EncryptedObject, document: VaultDocument): Promise<EncryptedNoteCatalog>;
  decodeNoteCatalog(userId: string, object: EncryptedObject): Promise<Omit<VaultDocument, "markdown">>;
  encryptHistory(userId: string, noteId: string, historyId: string, capturedAt: string, captureKind: HistoryCaptureKind, payload: NoteHistoryPayload): Promise<{ ciphertext: string; nonce: string; encryptionVersion: 1 }>;
  decryptHistory(userId: string, noteId: string, historyId: string, capturedAt: string, captureKind: HistoryCaptureKind, ciphertext: string, nonce: string): Promise<NoteHistoryPayload>;
  encryptHistoryMetadata(userId: string, noteId: string, historyId: string, capturedAt: string, payload: NoteHistoryMetadataPayload): Promise<{ ciphertext: string; nonce: string; encryptionVersion: 1 }>;
  decryptHistoryMetadata(userId: string, noteId: string, historyId: string, capturedAt: string, ciphertext: string, nonce: string): Promise<NoteHistoryMetadataPayload>;
  createAttachment(input: { userId: string; attachmentId: string; ownerNoteId: string; originalName: string; mime: VaultAttachment["mime"]; data: ArrayBuffer; chunkSize: number }): Promise<{ metadata: VaultAttachment; chunks: EncryptedAttachmentChunk[] }>;
  decryptAttachment(userId: string, attachmentId: string, metadata: VaultAttachment, chunks: EncryptedAttachmentChunk[]): Promise<ArrayBuffer>;
  sealDeviceGrant(userId: string, endpointId: string, id: string, secret: string): Promise<{ ciphertext: string; nonce: string }>;
  openDeviceGrant(userId: string, endpointId: string, id: string, ciphertext: string, nonce: string): Promise<string>;
  sealDiagnostic(userId: string, id: string, record: string): Promise<{ ciphertext: string; nonce: string }>;
  openDiagnostic(userId: string, id: string, ciphertext: string, nonce: string): Promise<string>;
  lock(): Promise<unknown>;
  dispose(): void;
}

export function createCryptoClient(): CryptoClient {
  const worker = new Worker(new URL("./crypto.worker.ts", import.meta.url), { type: "module" });
  let requestId = 0;
  let unavailableError: Error | null = null;
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();

  const makeUnavailable = (message: string) => {
    if (unavailableError) return;
    unavailableError = new Error(message);
    for (const entry of pending.values()) entry.reject(unavailableError);
    pending.clear();
    worker.terminate();
  };

  worker.onmessage = (event: MessageEvent<{ id: number; result?: any; error?: string }>) => {
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    // Web Crypto can reject with an empty message; the error field still means failure.
    if ("error" in event.data) entry.reject(new Error(event.data.error || "Cryptographic operation failed"));
    else entry.resolve(event.data.result);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    makeUnavailable("Crypto worker became unavailable");
  };
  worker.onmessageerror = () => makeUnavailable("Crypto worker returned an unreadable response");

  const call = <T,>(operation: string, payload?: unknown, transfer: Transferable[] = []): Promise<T> => {
    if (unavailableError) return Promise.reject(unavailableError);
    const id = ++requestId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, operation, payload }, transfer);
      } catch (error) {
        pending.delete(id);
        reject(error instanceof Error ? error : new Error("Unable to send request to crypto worker"));
      }
    });
  };

  return {
    createApplicationCredential: (userId) => call("createApplicationCredential", { userId }),
    createRegistration: (username, password) => call("createRegistration", { username, password }),
    prepareLogin: (password, kdfSalt, kdfParams) => call("prepareLogin", { password, kdfSalt, kdfParams }),
    discardPendingLogin: () => call("discardPendingLogin"),
    unlockVault: (binding, wrappedVaultKey, wrappedVaultNonce) => call("unlockVault", { envelopeBinding: binding, wrappedVaultKey, wrappedVaultNonce }),
    wrapVaultForPasskey: (binding, prf) => call("wrapVaultForPasskey", { binding, prf }, [prf]),
    unlockVaultWithPasskey: (binding, prf, envelope) => call("unlockVaultWithPasskey", { binding, prf, envelope }, [prf]),
    unlockRecovery: (binding, recoveryCode, wrappedVaultKey, wrappedVaultNonce) => call("unlockRecovery", { envelopeBinding: binding, recoveryCode, wrappedVaultKey, wrappedVaultNonce }),
    rewrapPassword: (binding, password) => call("rewrapPassword", { envelopeBinding: binding, password }),
    rotateRecoveryKey: (binding) => call("rotateRecoveryKey", { envelopeBinding: binding }),
    rewrapPasswordEnvelope: (binding) => call("rewrapPasswordEnvelope", { envelopeBinding: binding }),
    rewrapVaultEnvelopes: (binding, recoveryCode) => call("rewrapVaultEnvelopes", { envelopeBinding: binding, recoveryCode }),
    encryptProfileAvatar: (userId, mime, data) => call("encryptProfileAvatar", { userId, mime, data }, [data]),
    decryptProfileAvatar: (userId, avatar) => call("decryptProfileAvatar", { userId, ...avatar }),
    wrapVaultForDevice: (userId, deviceKey) => call("wrapVaultForDevice", { userId, deviceKey }),
    unlockVaultFromDevice: (userId, deviceKey, ciphertext, nonce) => call("unlockVaultFromDevice", { userId, deviceKey, ciphertext, nonce }),
    wrapVaultForDeviceWithPin: (userId, endpointId, deviceKey, pin, salt) => call("wrapVaultForDeviceWithPin", { userId, endpointId, deviceKey, pin, salt }),
    unlockVaultFromDeviceWithPin: (userId, endpointId, deviceKey, pin, salt, ciphertext, nonce, kdfVersion) => call("unlockVaultFromDeviceWithPin", { userId, endpointId, deviceKey, pin, salt, ciphertext, nonce, kdfVersion }),
    derivePinVerifier: (pin, salt) => call("derivePinVerifier", { pin, salt }),
    encryptObject: async (userId, objectId, objectType, revision, object) => {
      const previous = objectType === "note" ? await localDb.objects.get(localKey(userId, objectId)) : undefined;
      const blocks = previous?.encryptionVersion === 2 ? await bodyBlocksFor(userId, objectId, previous.bodyBlockIds) : [];
      const enabled = (await localDb.meta.get(`body-chunking:${userId}`))?.value !== "false";
      const catalogEnabled = (await localDb.meta.get(`note-catalog:${userId}`))?.value === "true";
      return call("encryptObject", { userId, objectId, objectType, revision, document: object, previous, blocks, enabled, catalogEnabled });
    },
    decryptObject: async (userId, objectId, objectType, revision, ciphertext, nonce, envelope) => {
      const stored = envelope ?? await localDb.objects.get(localKey(userId, objectId));
      const exact = stored?.ciphertext === ciphertext && stored.nonce === nonce && stored.revision === revision ? stored : undefined;
      const blocks = exact?.encryptionVersion === 2 ? [...await bodyBlocksFor(userId, objectId, exact.bodyBlockIds), ...(exact.bodyBlocks ?? [])] : [];
      return call("decryptObject", { userId, objectId, objectType, revision, ciphertext, nonce, envelope: exact, blocks });
    },
    encodeNoteCatalog: (userId, object, document) => call("encodeNoteCatalog", { userId, object, document }),
    decodeNoteCatalog: (userId, object) => call("decodeNoteCatalog", { userId, object }),
    encryptHistory: (userId, noteId, historyId, capturedAt, captureKind, payload) => call("encryptHistory", { userId, noteId, historyId, capturedAt, captureKind, document: payload }),
    decryptHistory: (userId, noteId, historyId, capturedAt, captureKind, ciphertext, nonce) => call("decryptHistory", { userId, noteId, historyId, capturedAt, captureKind, ciphertext, nonce }),
    encryptHistoryMetadata: (userId, noteId, historyId, capturedAt, metadata) => call("encryptHistoryMetadata", { userId, noteId, historyId, capturedAt, metadata }),
    decryptHistoryMetadata: (userId, noteId, historyId, capturedAt, ciphertext, nonce) => call("decryptHistoryMetadata", { userId, noteId, historyId, capturedAt, ciphertext, nonce }),
    createAttachment: (input) => call("createAttachment", input, [input.data]),
    decryptAttachment: (userId, attachmentId, metadata, chunks) => call(
      "decryptAttachment",
      { userId, attachmentId, metadata, chunks },
      chunks.map((chunk) => chunk.ciphertext)
    ),
    sealDeviceGrant: (userId, endpointId, id, secret) => call("sealDeviceGrant", { userId, endpointId, id, secret }),
    openDeviceGrant: (userId, endpointId, id, ciphertext, nonce) => call("openDeviceGrant", { userId, endpointId, id, ciphertext, nonce }),
    sealDiagnostic: (userId, id, record) => call("sealDiagnostic", { userId, id, record }),
    openDiagnostic: (userId, id, ciphertext, nonce) => call("openDiagnostic", { userId, id, ciphertext, nonce }),
    lock: () => call("lock"),
    dispose: () => {
      makeUnavailable("Crypto worker was terminated");
    }
  };
}
