import { randomBytes, randomUUID, webcrypto } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Secret, TOTP } from "otpauth";
import { z } from "zod";
import type { ServerConfig } from "../config.js";
import type { AppDatabase } from "../database.js";
import { createSessionToken, hashToken, verifyOpaqueSecret } from "../security.js";
import type { SyncEventHub } from "../syncEvents.js";
import { revokePasswordDevices } from "./credentialRevocation.js";
import type { SessionService } from "./sessionService.js";

const rate = { rateLimit: { max: 20, timeWindow: "5 minutes" } };
const ticketField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const passwordField = z.string().min(20).max(1024);
const otpField = z.string().regex(/^\d{6}$/);
const factorField = z.string().trim().max(45).transform((code) => code.replace(/[\s-]/g, "").toLowerCase())
  .refine((code) => /^\d{6}$|^[a-f0-9]{32}$/.test(code));
const challengeLifetime = 3 * 60_000;
const setupLifetime = 10 * 60_000;
const rejected = { error: "Invalid or already used verification code", code: "TOTP_INVALID" };
const expired = { error: "Verification expired", code: "TOTP_EXPIRED" };
const unavailable = { error: "Verification unavailable", code: "TOTP_UNAVAILABLE" };
const limited = { error: "Too many verification attempts", code: "TOTP_RATE_LIMITED" };

type EncryptedSecret = { ciphertext: string; nonce: string };
export type PendingTotpCredential = EncryptedSecret & { credentialId: string };
type TotpRow = EncryptedSecret & { credential_id: string; last_counter: number };
type Factor = { counter: number } | { backupHash: string };
type LoginContext = { authHash: string; credentialId: string; origin: string; sessionHash: string; rememberDevice: boolean };
type SetupContext = EncryptedSecret & { authHash: string; credentialId: string; oldId: string | null };

export type PasswordAccount = {
  id: string;
  username: string;
  display_name: string;
  role: "admin" | "user";
  disabled: number;
  auth_salt: string;
  auth_hash: string;
  wrapped_vault_key: string;
  wrapped_vault_nonce: string;
};

interface TotpOptions {
  db: AppDatabase;
  config: ServerConfig;
  sessionService: SessionService;
  syncEvents: SyncEventHub;
  finishPasswordLogin: (request: FastifyRequest, reply: FastifyReply, account: PasswordAccount, remembered: boolean, totpId?: string) => {
    sessionId: string;
  };
}

export function registerTotpRoutes(app: FastifyInstance, { db, config, sessionService, syncEvents, finishPasswordLogin }: TotpOptions) {
  const { browserHash, authenticate, sessionCookie } = sessionService;
  const browserSessionHash = (request: FastifyRequest) => hashToken(request.cookies[sessionCookie] ?? "");
  const authenticated = { preHandler: authenticate, config: rate };
  const key = config.totpEncryptionKey && webcrypto.subtle.importKey(
    "raw", Uint8Array.from(config.totpEncryptionKey), "AES-GCM", false, ["encrypt", "decrypt"]
  );

  const credential = (userId: string) => db.prepare(`
    SELECT credential_id, last_counter, ciphertext, nonce FROM auth_totp WHERE user_id = ?
  `).get(userId) as TotpRow | undefined;

  function accountForSession(request: FastifyRequest) {
    return db.prepare(`
      SELECT u.* FROM users u JOIN sessions s ON s.user_id = u.id
      JOIN trusted_endpoints e ON s.endpoint_id = e.endpoint_id AND e.user_id = u.id
      WHERE u.id = ? AND u.disabled = 0 AND s.session_id = ?
        AND s.revoked_at IS NULL AND s.expires_at > ? AND e.revoked_at IS NULL
    `).get(request.sessionUser!.id, request.sessionContext!.id, new Date().toISOString()) as PasswordAccount | undefined;
  }

  function issue(purpose: "login" | "setup" | "rebind", userId: string, binding: string, context: object, lifetime: number) {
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
    const credentialId = randomUUID();
    const secret = new Secret({ size: 20 });
    const otp = new TOTP({ issuer: "Mint Notes", label: user.username, secret });
    const nonce = Uint8Array.from(randomBytes(12));
    try {
      const ciphertext = await webcrypto.subtle.encrypt(cipherParams(user.id, credentialId, nonce), (await key)!, secret.bytes as Uint8Array<ArrayBuffer>);
      return {
        secret: secret.base32,
        uri: otp.toString(),
        encrypted: { credentialId, ciphertext: Buffer.from(ciphertext).toString("base64url"), nonce: Buffer.from(nonce).toString("base64url") }
      };
    } finally {
      secret.bytes.fill(0);
    }
  }

  async function verifyOtp(userId: string, id: string, stored: EncryptedSecret, code: string, afterCounter: number | null) {
    if (!key) throw Object.assign(new Error(unavailable.error), { statusCode: 503, code: unavailable.code });
    let plaintext: ArrayBuffer;
    try {
      plaintext = await webcrypto.subtle.decrypt(
        cipherParams(userId, id, Uint8Array.from(Buffer.from(stored.nonce, "base64url"))),
        await key, Buffer.from(stored.ciphertext, "base64url")
      );
    } catch {
      throw Object.assign(new Error(unavailable.error), { statusCode: 503, code: unavailable.code });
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

  async function verifyFactor(userId: string, stored: TotpRow, code: string): Promise<Factor | undefined> {
    if (code.length === 32) return { backupHash: hashToken(code) };
    const counter = await verifyOtp(userId, stored.credential_id, stored, code, stored.last_counter);
    return counter === null ? undefined : { counter };
  }

  function consumeFactor(userId: string, id: string, factor: Factor) {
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

  function enableOnDevice(request: FastifyRequest, userId: string, id: string) {
    const { id: sessionId, endpointId } = request.sessionContext!;
    db.prepare("UPDATE sessions SET totp_id = ? WHERE session_id = ?").run(id, sessionId);
    db.prepare("UPDATE device_grants SET totp_id = ? WHERE endpoint_id = ? AND passkey_id IS NULL").run(id, endpointId);
    return revokePasswordDevices(db, userId, sessionId, endpointId);
  }

  app.post("/api/auth/totp", { config: rate }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = z.object({ ticket: ticketField, code: factorField }).safeParse(request.body);
    const browser = browserHash(request);
    if (!body.success || !browser) return reply.code(401).send(expired);
    const flow = readFlow<LoginContext>(body.data.ticket, "login", browser);
    if (!flow || flow.context.origin !== request.headers.origin
      || flow.context.sessionHash !== browserSessionHash(request)) return reply.code(401).send(expired);
    const row = credential(flow.userId);
    if (!row || row.credential_id !== flow.context.credentialId) return reply.code(401).send(expired);
    if (!chargeAttempt(flow.userId, row.credential_id)) return reply.code(429).send(limited);
    const factor = await verifyFactor(flow.userId, row, body.data.code);
    if (!factor) return reply.code(401).send(rejected);
    const result = db.transaction(() => {
      const account = db.prepare("SELECT * FROM users WHERE id = ? AND disabled = 0 AND auth_hash = ?")
        .get(flow.userId, flow.context.authHash) as PasswordAccount | undefined;
      if (!account || !readFlow(body.data.ticket, "login", browser)) return { expired: true as const };
      if (!consumeFactor(account.id, row.credential_id, factor)) return { rejected: true as const };
      consumeFlow(body.data.ticket);
      const session = finishPasswordLogin(request, reply, account, flow.context.rememberDevice, row.credential_id);
      if ("backupHash" in factor) issue("rebind", account.id, session.sessionId, { credentialId: row.credential_id }, setupLifetime);
      return { session };
    }).immediate();
    if ("expired" in result) return reply.code(401).send(expired);
    if ("rejected" in result) return reply.code(401).send(rejected);
    return result.session;
  });

  app.post("/api/auth/totp/cancel", { config: rate }, async (request) => {
    const body = z.object({ ticket: ticketField }).safeParse(request.body);
    const browser = browserHash(request);
    if (body.success && browser) db.prepare(`
      DELETE FROM auth_totp_flows WHERE id_hash = ? AND binding = ? AND purpose = 'login'
    `).run(hashToken(body.data.ticket), browser);
    return { ok: true };
  });

  app.get("/api/account/totp", { preHandler: authenticate }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const userId = request.sessionUser!.id;
    const row = credential(userId);
    const count = db.prepare("SELECT COUNT(*) AS count FROM auth_totp_backup_codes WHERE user_id = ?")
      .get(userId) as { count: number };
    return { available: Boolean(key), enabled: Boolean(row), remainingCodes: count.count,
      canRebind: Boolean(row && rebindAllowed(userId, request.sessionContext!.id, row.credential_id)) };
  });

  app.post("/api/account/totp/setup", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!key) return reply.code(503).send(unavailable);
    const input = z.object({ authSecret: passwordField, code: factorField.optional() }).safeParse(request.body);
    if (!input.success) return reply.code(400).send(rejected);
    const user = accountForSession(request);
    if (!user || !verifyOpaqueSecret(input.data.authSecret, user.auth_salt, user.auth_hash)) {
      return reply.code(401).send({ error: "Current password is incorrect", code: "CURRENT_PASSWORD_INCORRECT" });
    }
    const current = credential(user.id);
    const sessionId = request.sessionContext!.id;
    const rebind = current && rebindAllowed(user.id, sessionId, current.credential_id);
    let factor: Factor | undefined;
    if (current && !rebind) {
      if (!input.data.code) return reply.code(401).send(rejected);
      if (!chargeAttempt(user.id, current.credential_id)) return reply.code(429).send(limited);
      factor = await verifyFactor(user.id, current, input.data.code);
      if (!factor) return reply.code(401).send(rejected);
    }
    const next = await provision(user);
    const ticket = db.transaction(() => {
      if (accountForSession(request)?.auth_hash !== user.auth_hash
        || credential(user.id)?.credential_id !== current?.credential_id) return;
      if (current && (rebind ? !rebindAllowed(user.id, sessionId, current.credential_id)
        : !factor || !consumeFactor(user.id, current.credential_id, factor))) return;
      db.prepare("DELETE FROM auth_totp_flows WHERE purpose = 'setup' AND binding = ?").run(sessionId);
      return issue("setup", user.id, sessionId, { ...next.encrypted, oldId: current?.credential_id ?? null, authHash: user.auth_hash }, setupLifetime);
    }).immediate();
    if (!ticket) return reply.code(401).send(rejected);
    return { ticket, secret: next.secret, uri: next.uri };
  });

  app.post("/api/account/totp/confirm", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const input = z.object({ ticket: ticketField, code: otpField }).safeParse(request.body);
    const sessionId = request.sessionContext!.id;
    const flow = input.success && readFlow<SetupContext>(input.data.ticket, "setup", sessionId);
    if (!input.success || !flow || flow.userId !== request.sessionUser!.id) return reply.code(401).send(expired);
    const { context, userId } = flow;
    const counter = await verifyOtp(userId, context.credentialId, context, input.data.code, null);
    if (counter === null) return reply.code(401).send(rejected);
    const result = db.transaction(() => {
      if (accountForSession(request)?.auth_hash !== context.authHash
        || (credential(userId)?.credential_id ?? null) !== context.oldId || !consumeFlow(input.data.ticket)) return;
      const backupCodes = bindCredential(userId, context, counter);
      db.prepare("DELETE FROM auth_totp_flows WHERE user_id = ?").run(userId);
      return { backupCodes, revoked: enableOnDevice(request, userId, context.credentialId) };
    }).immediate();
    if (!result) return reply.code(401).send(expired);
    for (const { session_id } of result.revoked) syncEvents.closeSession(session_id);
    return { backupCodes: result.backupCodes };
  });

  for (const action of ["disable", "backup-codes"] as const) {
    app.post(`/api/account/totp/${action}`, authenticated, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const input = z.object({ authSecret: passwordField, code: factorField }).safeParse(request.body);
      if (!input.success) return reply.code(400).send(rejected);
      const user = accountForSession(request);
      if (!user || !verifyOpaqueSecret(input.data.authSecret, user.auth_salt, user.auth_hash)) {
        return reply.code(401).send({ error: "Current password is incorrect", code: "CURRENT_PASSWORD_INCORRECT" });
      }
      const row = credential(user.id);
      if (!row) return reply.code(401).send(expired);
      if (!chargeAttempt(user.id, row.credential_id)) return reply.code(429).send(limited);
      const factor = await verifyFactor(user.id, row, input.data.code);
      if (!factor) return reply.code(401).send(rejected);
      const result = db.transaction(() => {
        if (accountForSession(request)?.auth_hash !== user.auth_hash || !consumeFactor(user.id, row.credential_id, factor)) return;
        if (action === "backup-codes") return { backupCodes: replaceBackupCodes(user.id) };
        db.prepare("DELETE FROM auth_totp WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM auth_totp_flows WHERE user_id = ?").run(user.id);
        return { ok: true };
      }).immediate();
      return result ?? reply.code(401).send(rejected);
    });
  }

  return {
    available: Boolean(key),
    provision,
    verifyProvisionedCode: (userId: string, pending: PendingTotpCredential, code: string) =>
      verifyOtp(userId, pending.credentialId, pending, code, null),
    bindCredential,
    beginLogin(request: FastifyRequest, reply: FastifyReply, account: PasswordAccount, rememberDevice: boolean) {
      const row = credential(account.id);
      if (!row) return undefined;
      reply.header("Cache-Control", "no-store");
      if (request.headers["x-webmd-totp"] !== "1") {
        return reply.code(426).send({ error: "Client upgrade required", code: "BROWSER_UPGRADE_REQUIRED" });
      }
      const browser = browserHash(request, reply)!;
      db.prepare("DELETE FROM auth_totp_flows WHERE binding = ? AND purpose = 'login'").run(browser);
      const ticket = issue("login", account.id, browser, {
        authHash: account.auth_hash, credentialId: row.credential_id, origin: request.headers.origin,
        sessionHash: browserSessionHash(request), rememberDevice
      }, challengeLifetime);
      return { status: "totp_required", ticket, expiresIn: challengeLifetime };
    }
  };
}
