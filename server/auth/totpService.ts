import { randomBytes, randomUUID, webcrypto } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { Secret, TOTP } from "otpauth";
import type { ServerConfig } from "../config.js";
import type { AppDatabase } from "../database.js";
import { createSessionToken, hashToken } from "../security.js";
import { revokePasswordDevices } from "./credentialRevocation.js";

export type EncryptedSecret = { ciphertext: string; nonce: string };
export type PendingTotpCredential = EncryptedSecret & { credentialId: string };
export type TotpRow = EncryptedSecret & { credential_id: string; last_counter: number };
export type TotpFactor = { counter: number } | { backupHash: string };

export const totpErrors = {
  rejected: { error: "Invalid or already used verification code", code: "TOTP_INVALID" },
  expired: { error: "Verification expired", code: "TOTP_EXPIRED" },
  unavailable: { error: "Verification unavailable", code: "TOTP_UNAVAILABLE" },
  limited: { error: "Too many verification attempts", code: "TOTP_RATE_LIMITED" }
} as const;

export function createTotpService({ db, config }: { db: AppDatabase; config: ServerConfig }) {
  const key = config.totpEncryptionKey && webcrypto.subtle.importKey(
    "raw", Uint8Array.from(config.totpEncryptionKey), "AES-GCM", false, ["encrypt", "decrypt"]
  );

  const credential = (userId: string) => db.prepare(`
    SELECT credential_id, last_counter, ciphertext, nonce FROM auth_totp WHERE user_id = ?
  `).get(userId) as TotpRow | undefined;

  function issueFlow(purpose: "login" | "setup" | "rebind", userId: string, binding: string, context: object, lifetime: number) {
    const id = createSessionToken();
    const now = Date.now();
    db.prepare("DELETE FROM auth_totp_flows WHERE expires_at <= ?").run(now);
    db.prepare(`
      INSERT INTO auth_totp_flows (id_hash, user_id, purpose, binding, context, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(hashToken(id), userId, purpose, binding, JSON.stringify(context), now + lifetime);
    return id;
  }

  function readFlow<T>(id: string, purpose: "login" | "setup", binding: string) {
    const row = db.prepare(`
      SELECT user_id, context FROM auth_totp_flows
      WHERE id_hash = ? AND purpose = ? AND binding = ? AND expires_at > ?
    `).get(hashToken(id), purpose, binding, Date.now()) as { user_id: string; context: string } | undefined;
    return row && { userId: row.user_id, context: JSON.parse(row.context) as T };
  }

  function consumeFlow(id: string) {
    return db.prepare("DELETE FROM auth_totp_flows WHERE id_hash = ? AND expires_at > ?").run(hashToken(id), Date.now()).changes === 1;
  }

  function rebindAllowed(userId: string, sessionId: string, credentialId: string) {
    return Boolean(db.prepare(`
      SELECT 1 FROM auth_totp_flows WHERE user_id = ? AND purpose = 'rebind'
        AND binding = ? AND context = ? AND expires_at > ?
    `).get(userId, sessionId, JSON.stringify({ credentialId }), Date.now()));
  }

  function chargeAttempt(userId: string, credentialId: string) {
    const now = Date.now();
    const cutoff = now - 5 * 60_000;
    return db.prepare(`
      UPDATE auth_totp
      SET attempts = CASE WHEN attempt_window <= ? THEN 1 ELSE attempts + 1 END,
          attempt_window = CASE WHEN attempt_window <= ? THEN ? ELSE attempt_window END
      WHERE user_id = ? AND credential_id = ? AND (attempt_window <= ? OR attempts < 10)
    `).run(cutoff, cutoff, now, userId, credentialId, cutoff).changes === 1;
  }

  function cipherParams(userId: string, id: string, nonce: Uint8Array<ArrayBuffer>) {
    return { name: "AES-GCM", iv: nonce, additionalData: new TextEncoder().encode(JSON.stringify(["mint-notes:totp:v1", userId, id])) };
  }

  async function provision(user: { id: string; username: string }) {
    if (!key) throw Object.assign(new Error(totpErrors.unavailable.error), { statusCode: 503, code: totpErrors.unavailable.code });
    const credentialId = randomUUID();
    const secret = new Secret({ size: 20 });
    const otp = new TOTP({ issuer: "Mint Notes", label: user.username, secret });
    const nonce = Uint8Array.from(randomBytes(12));
    try {
      const ciphertext = await webcrypto.subtle.encrypt(
        cipherParams(user.id, credentialId, nonce),
        await key,
        secret.bytes as Uint8Array<ArrayBuffer>
      );
      return {
        secret: secret.base32,
        uri: otp.toString(),
        encrypted: {
          credentialId,
          ciphertext: Buffer.from(ciphertext).toString("base64url"),
          nonce: Buffer.from(nonce).toString("base64url")
        }
      };
    } finally {
      secret.bytes.fill(0);
    }
  }

  async function verifyOtp(userId: string, id: string, stored: EncryptedSecret, code: string, afterCounter: number | null) {
    if (!key) throw Object.assign(new Error(totpErrors.unavailable.error), { statusCode: 503, code: totpErrors.unavailable.code });
    let plaintext: ArrayBuffer;
    try {
      plaintext = await webcrypto.subtle.decrypt(
        cipherParams(userId, id, Uint8Array.from(Buffer.from(stored.nonce, "base64url"))),
        await key,
        Buffer.from(stored.ciphertext, "base64url")
      );
    } catch {
      throw Object.assign(new Error(totpErrors.unavailable.error), { statusCode: 503, code: totpErrors.unavailable.code });
    }
    const secret = new Secret({ buffer: plaintext });
    try {
      const timestamp = Date.now();
      const delta = TOTP.validate({ token: code, secret, timestamp, window: 1, afterCounter });
      return delta === null ? null : TOTP.counter({ timestamp }) + delta;
    } finally {
      secret.bytes.fill(0);
      new Uint8Array(plaintext).fill(0);
    }
  }

  async function verifyFactor(userId: string, stored: TotpRow, code: string): Promise<TotpFactor | undefined> {
    if (code.length === 32) return { backupHash: hashToken(code) };
    const counter = await verifyOtp(userId, stored.credential_id, stored, code, stored.last_counter);
    return counter === null ? undefined : { counter };
  }

  function consumeFactor(userId: string, id: string, factor: TotpFactor) {
    if ("counter" in factor) {
      return db.prepare(`
        UPDATE auth_totp SET last_counter = ?, attempts = 0
        WHERE user_id = ? AND credential_id = ? AND last_counter < ?
      `).run(factor.counter, userId, id, factor.counter).changes === 1;
    }
    const used = db.prepare(`
      DELETE FROM auth_totp_backup_codes WHERE user_id = ? AND code_hash = ?
        AND EXISTS (SELECT 1 FROM auth_totp WHERE user_id = ? AND credential_id = ?)
    `).run(userId, factor.backupHash, userId, id).changes === 1;
    if (used) db.prepare("UPDATE auth_totp SET attempts = 0 WHERE user_id = ?").run(userId);
    return used;
  }

  function replaceBackupCodes(userId: string) {
    const save = db.prepare("INSERT INTO auth_totp_backup_codes (user_id, code_hash) VALUES (?, ?)");
    db.prepare("DELETE FROM auth_totp_backup_codes WHERE user_id = ?").run(userId);
    return Array.from({ length: 8 }, () => {
      const code = randomBytes(16).toString("hex");
      save.run(userId, hashToken(code));
      return code.match(/.{8}/g)!.join("-");
    });
  }

  function bindCredential(userId: string, pending: PendingTotpCredential, counter: number) {
    db.prepare(`
      INSERT INTO auth_totp (user_id, credential_id, ciphertext, nonce, last_counter) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET credential_id = excluded.credential_id, ciphertext = excluded.ciphertext,
        nonce = excluded.nonce, last_counter = excluded.last_counter, attempts = 0, attempt_window = 0
    `).run(userId, pending.credentialId, pending.ciphertext, pending.nonce, counter);
    return replaceBackupCodes(userId);
  }

  function removeCredential(userId: string) {
    db.prepare("DELETE FROM auth_totp WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM auth_totp_flows WHERE user_id = ?").run(userId);
  }

  function enableOnDevice(request: FastifyRequest, userId: string, id: string) {
    const { id: sessionId, endpointId } = request.sessionContext!;
    db.prepare("UPDATE sessions SET totp_id = ? WHERE session_id = ?").run(id, sessionId);
    db.prepare("UPDATE device_grants SET totp_id = ? WHERE endpoint_id = ? AND passkey_id IS NULL").run(id, endpointId);
    return revokePasswordDevices(db, userId, sessionId, endpointId);
  }

  return {
    available: Boolean(key),
    credential,
    issueFlow,
    readFlow,
    consumeFlow,
    rebindAllowed,
    chargeAttempt,
    provision,
    verifyOtp,
    verifyProvisionedCode: (userId: string, pending: PendingTotpCredential, code: string) =>
      verifyOtp(userId, pending.credentialId, pending, code, null),
    verifyFactor,
    consumeFactor,
    replaceBackupCodes,
    bindCredential,
    removeCredential,
    enableOnDevice
  };
}

export type TotpService = ReturnType<typeof createTotpService>;
