import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ServerConfig } from "../config.js";
import { runRegistrationTransaction, type AppDatabase } from "../database.js";
import { logEvent, type LogReferenceFactory } from "../logging.js";
import { hashOpaqueSecret, hashToken, verifyOpaqueSecret } from "../security.js";
import type { SyncEventHub } from "../syncEvents.js";
import type { SessionUser } from "../types.js";
import { revokeUserCredentials } from "./credentialRevocation.js";
import type { SessionService } from "./sessionService.js";

export const secretField = z.string().min(20).max(1024);
export const envelopeField = z.string().min(16).max(2_000_000);
export const usernameField = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,47}$/);
export const envelopeContextField = z.string().regex(/^[A-Za-z0-9_-]{20,64}$/);
export const envelopeBindingFields = {
  envelopeVersion: z.union([z.literal(1), z.literal(2)]).default(1),
  envelopeContext: envelopeContextField.optional()
};

const registerSchema = z.object({
  username: usernameField,
  displayName: z.string().trim().min(1).max(80),
  authSecret: secretField,
  kdfSalt: z.string().min(16).max(200),
  kdfParams: z.object({
    algorithm: z.literal("argon2id"),
    opsLimit: z.number().int().positive(),
    memLimit: z.number().int().positive(),
    version: z.number().int().positive()
  }),
  wrappedVaultKey: envelopeField,
  wrappedVaultNonce: z.string().min(16).max(200),
  recoveryAuthSecret: secretField,
  recoveryWrappedVaultKey: envelopeField,
  recoveryWrappedVaultNonce: z.string().min(16).max(200),
  ...envelopeBindingFields
});

const loginSchema = z.object({
  username: usernameField,
  authSecret: secretField,
  rememberDevice: z.boolean().default(false)
});

const recoverySchema = z.object({
  username: usernameField,
  recoveryAuthSecret: secretField,
  newAuthSecret: secretField,
  newKdfSalt: z.string().min(16).max(200),
  newKdfParams: registerSchema.shape.kdfParams,
  newWrappedVaultKey: envelopeField,
  newWrappedVaultNonce: z.string().min(16).max(200)
});

const passwordSchema = z.object({
  currentAuthSecret: secretField,
  newAuthSecret: secretField,
  newKdfSalt: z.string().min(16).max(200),
  newKdfParams: registerSchema.shape.kdfParams,
  newWrappedVaultKey: envelopeField,
  newWrappedVaultNonce: z.string().min(16).max(200)
});

function hasValidEnvelopeBinding(value: { envelopeVersion: 1 | 2; envelopeContext?: string }): boolean {
  return value.envelopeVersion === 1 || Boolean(value.envelopeContext);
}

export interface AuthRoutesDeps {
  db: AppDatabase;
  config: ServerConfig;
  syncEvents: SyncEventHub;
  sessionService: SessionService;
  logRefs: LogReferenceFactory;
}

export function registerAuthRoutes(app: FastifyInstance, { db, config, syncEvents, sessionService, logRefs }: AuthRoutesDeps) {
  const { authenticate, setSession, sessionCookie } = sessionService;

  function insertUser(body: z.infer<typeof registerSchema>, role: "admin" | "user") {
    if (db.prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE").get(body.username)) {
      throw new Error("USERNAME_UNAVAILABLE");
    }
    const id = randomUUID();
    const auth = hashOpaqueSecret(body.authSecret);
    const recovery = hashOpaqueSecret(body.recoveryAuthSecret);
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (
        id, username, display_name, role, auth_salt, auth_hash, kdf_salt, kdf_params,
        wrapped_vault_key, wrapped_vault_nonce, recovery_auth_salt, recovery_auth_hash,
        recovery_wrapped_vault_key, recovery_wrapped_vault_nonce, envelope_version,
        envelope_context, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, body.username, body.displayName, role, auth.salt, auth.hash,
      body.kdfSalt, JSON.stringify(body.kdfParams), body.wrappedVaultKey, body.wrappedVaultNonce,
      recovery.salt, recovery.hash, body.recoveryWrappedVaultKey, body.recoveryWrappedVaultNonce,
      body.envelopeVersion, body.envelopeVersion === 2 ? body.envelopeContext : null, now
    );
    return { id, now };
  }

  app.get("/api/auth/config", async (request) => {
    const count = (db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count;
    return { allowRegistration: config.allowRegistration, bootstrapAllowed: count === 0, passkeys: Boolean(passkeyOrigin(config, request)) };
  });

  app.post(
    "/api/auth/register",
    { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const parsed = registerSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid registration data" });
      const body = parsed.data;
      if (!hasValidEnvelopeBinding(body)) return reply.code(400).send({ error: "Invalid registration data" });
      let registration: { id: string; role: "admin" | "user" };
      try {
        const result = runRegistrationTransaction(db, config.allowRegistration, (role) => {
          db.prepare("DELETE FROM account_setups WHERE expires_at <= ?").run(new Date().toISOString());
          if (db.prepare("SELECT 1 FROM account_setups WHERE username = ? COLLATE NOCASE").get(body.username)) {
            throw new Error("USERNAME_RESERVED");
          }
          return insertUser(body, role).id;
        });
        registration = { id: result.value, role: result.role };
      } catch (error) {
        if (error instanceof Error && error.message === "REGISTRATION_CLOSED") return reply.code(403).send({ error: "Registration is closed" });
        if (error instanceof Error && error.message === "USERNAME_RESERVED") return reply.code(409).send({ error: "Username is reserved for account activation" });
        if (error instanceof Error && error.message === "USERNAME_UNAVAILABLE") return reply.code(409).send({ error: "Username is unavailable" });
        throw error;
      }
      const { endpoint, sessionId } = setSession(request, reply, registration.id, false);
      logEvent(request.log, "info", "auth.registered", {
        actorRef: logRefs.create("user", registration.id),
        role: registration.role
      });
      return reply.code(201).send({ user: { id: registration.id, username: body.username, displayName: body.displayName, role: registration.role }, endpoint, sessionId });
    }
  );

  app.post(
    "/api/auth/activate",
    { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const parsed = registerSchema.extend({ activationCode: z.string().min(20).max(300) }).safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid account activation" });
      const body = parsed.data;
      if (!hasValidEnvelopeBinding(body)) return reply.code(400).send({ error: "Invalid account activation" });
      const setup = db.prepare(`
        SELECT id, username, display_name, storage_quota_mode, storage_quota_bytes FROM account_setups
        WHERE username = ? COLLATE NOCASE AND code_hash = ? AND expires_at > ?
      `).get(body.username, hashToken(body.activationCode), new Date().toISOString()) as { id: string; username: string; display_name: string; storage_quota_mode: string; storage_quota_bytes: number | null } | undefined;
      if (!setup) return reply.code(403).send({ error: "Activation code is invalid or expired" });
      let id = "";
      try {
        db.transaction(() => {
          id = insertUser({ ...body, username: setup.username, displayName: setup.display_name }, "user").id;
          db.prepare("UPDATE users SET storage_quota_mode = ?, storage_quota_bytes = ? WHERE id = ?")
            .run(setup.storage_quota_mode, setup.storage_quota_bytes, id);
          db.prepare("DELETE FROM account_setups WHERE id = ?").run(setup.id);
        })();
      } catch (error) {
        if (error instanceof Error && error.message === "USERNAME_UNAVAILABLE") return reply.code(409).send({ error: "Username is unavailable" });
        throw error;
      }
      const { endpoint, sessionId } = setSession(request, reply, id, false);
      logEvent(request.log, "info", "auth.activated", {
        actorRef: logRefs.create("user", id)
      });
      return reply.code(201).send({ user: { id, username: setup.username, displayName: setup.display_name, role: "user" }, endpoint, sessionId });
    }
  );

  app.get("/api/auth/parameters/:username", async (request, reply) => {
    const parsed = usernameField.safeParse((request.params as { username: string }).username);
    if (!parsed.success) return reply.code(404).send({ error: "Account not found" });
    const row = db.prepare(`
      SELECT username, kdf_salt, kdf_params, recovery_wrapped_vault_key, recovery_wrapped_vault_nonce,
        envelope_version, envelope_context
      FROM users WHERE username = ? COLLATE NOCASE AND disabled = 0
    `).get(parsed.data) as { username: string; kdf_salt: string; kdf_params: string; recovery_wrapped_vault_key: string; recovery_wrapped_vault_nonce: string; envelope_version: 1 | 2; envelope_context: string | null } | undefined;
    if (!row) return reply.code(404).send({ error: "Account not found" });
    return {
      kdfSalt: row.kdf_salt,
      kdfParams: JSON.parse(row.kdf_params),
      recoveryWrappedVaultKey: row.recovery_wrapped_vault_key,
      recoveryWrappedVaultNonce: row.recovery_wrapped_vault_nonce,
      envelopeBinding: {
        version: row.envelope_version,
        context: row.envelope_version === 2 && row.envelope_context ? row.envelope_context : row.username
      }
    };
  });

  app.post(
    "/api/auth/login",
    { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const parsed = loginSchema.safeParse(request.body);
      if (!parsed.success) {
        logEvent(request.log, "warn", "auth.login_failed", { reason: "invalid_request" });
        return reply.code(400).send({ error: "Invalid credentials" });
      }
      const row = db.prepare(`
        SELECT id, username, display_name, role, disabled, auth_salt, auth_hash, wrapped_vault_key, wrapped_vault_nonce
        FROM users WHERE username = ? COLLATE NOCASE
      `).get(parsed.data.username) as any;
      if (!row || row.disabled || !verifyOpaqueSecret(parsed.data.authSecret, row.auth_salt, row.auth_hash)) {
        logEvent(request.log, "warn", "auth.login_failed", { reason: "invalid_credentials" });
        return reply.code(401).send({ error: "Invalid credentials" });
      }
      const { endpoint, sessionId } = setSession(request, reply, row.id, parsed.data.rememberDevice);
      logEvent(request.log, "info", "auth.login_succeeded", {
        actorRef: logRefs.create("user", row.id),
        endpointRef: logRefs.create("endpoint", endpoint.id),
        remembered: parsed.data.rememberDevice
      });
      return {
        user: { id: row.id, username: row.username, displayName: row.display_name, role: row.role },
        wrappedVaultKey: row.wrapped_vault_key,
        wrappedVaultNonce: row.wrapped_vault_nonce,
        sessionId,
        endpoint
      };
    }
  );

  app.post(
    "/api/auth/reauth",
    { preHandler: authenticate, config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const parsed = z.object({ authSecret: secretField }).safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid credentials" });
      const user = request.sessionUser as SessionUser;
      const row = db.prepare(`
        SELECT auth_salt, auth_hash, wrapped_vault_key, wrapped_vault_nonce
        FROM users WHERE id = ? AND disabled = 0
      `).get(user.id) as { auth_salt: string; auth_hash: string; wrapped_vault_key: string; wrapped_vault_nonce: string } | undefined;
      if (!row || !verifyOpaqueSecret(parsed.data.authSecret, row.auth_salt, row.auth_hash)) {
        return reply.code(401).send({ error: "Invalid credentials" });
      }
      return { wrappedVaultKey: row.wrapped_vault_key, wrappedVaultNonce: row.wrapped_vault_nonce };
    }
  );

  app.post(
    "/api/auth/recover",
    { config: { rateLimit: { max: 5, timeWindow: "30 minutes" } } },
    async (request, reply) => {
      const parsed = recoverySchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid recovery request" });
      const body = parsed.data;
      const row = db.prepare("SELECT id, recovery_auth_salt, recovery_auth_hash FROM users WHERE username = ? COLLATE NOCASE").get(body.username) as any;
      if (!row || !verifyOpaqueSecret(body.recoveryAuthSecret, row.recovery_auth_salt, row.recovery_auth_hash)) {
        return reply.code(401).send({ error: "Recovery failed" });
      }
      const nextAuth = hashOpaqueSecret(body.newAuthSecret);
      db.transaction(() => {
        db.prepare(`
          UPDATE users SET auth_salt = ?, auth_hash = ?, kdf_salt = ?, kdf_params = ?,
            wrapped_vault_key = ?, wrapped_vault_nonce = ? WHERE id = ?
        `).run(nextAuth.salt, nextAuth.hash, body.newKdfSalt, JSON.stringify(body.newKdfParams), body.newWrappedVaultKey, body.newWrappedVaultNonce, row.id);
        revokeUserCredentials(db, row.id);
      })();
      syncEvents.closeUser(row.id);
      logEvent(request.log, "info", "auth.recovery_succeeded", {
        actorRef: logRefs.create("user", row.id)
      });
      return { ok: true };
    }
  );

  app.post("/api/auth/password", { preHandler: authenticate }, async (request, reply) => {
    const parsed = passwordSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid password change" });
    const user = request.sessionUser as SessionUser;
    const row = db.prepare("SELECT auth_salt, auth_hash FROM users WHERE id = ?").get(user.id) as { auth_salt: string; auth_hash: string };
    if (!verifyOpaqueSecret(parsed.data.currentAuthSecret, row.auth_salt, row.auth_hash)) {
      return reply.code(401).send({ error: "Current password is incorrect" });
    }
    const nextAuth = hashOpaqueSecret(parsed.data.newAuthSecret);
    const rawToken = request.cookies[sessionCookie];
    const currentTokenHash = rawToken ? hashToken(rawToken) : "";
    db.transaction(() => {
      db.prepare(`
        UPDATE users SET auth_salt = ?, auth_hash = ?, kdf_salt = ?, kdf_params = ?,
          wrapped_vault_key = ?, wrapped_vault_nonce = ? WHERE id = ?
      `).run(
        nextAuth.salt, nextAuth.hash, parsed.data.newKdfSalt, JSON.stringify(parsed.data.newKdfParams),
        parsed.data.newWrappedVaultKey, parsed.data.newWrappedVaultNonce, user.id
      );
      revokeUserCredentials(db, user.id, { tokenHash: currentTokenHash, endpointId: request.sessionContext!.endpointId });
    })();
    syncEvents.closeUser(user.id, request.sessionContext!.id);
    logEvent(request.log, "info", "auth.password_changed", {
      actorRef: logRefs.create("user", user.id)
    });
    return { ok: true };
  });
}
import { passkeyOrigin } from "./passkeyOrigin.js";
