import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { revokeApplicationConnections } from "../applications/service.js";
import type { ServerConfig } from "../config.js";
import { runRegistrationTransaction, type AppDatabase } from "../database.js";
import { logEvent, type LogReferenceFactory } from "../logging.js";
import { hashOpaqueSecret, hashToken, verifyOpaqueSecret } from "../security.js";
import type { SyncEventHub } from "../syncEvents.js";
import { revokePasswordDevices, revokeUserCredentials } from "./credentialRevocation.js";
import { passkeyOrigin } from "./passkeyOrigin.js";
import { passwordKdf, passwordReplacement, replacePasswordCredentials } from "./passwordCredentials.js";
import { reauthTicketField, type ReauthService } from "./reauthRoutes.js";
import type { SessionService } from "./sessionService.js";
import { registerTotpRoutes, type PasswordAccount } from "./totpRoutes.js";
import { totpErrors, type PendingTotpCredential, type TotpService } from "./totpService.js";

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
  kdfParams: passwordKdf,
  wrappedVaultKey: envelopeField,
  wrappedVaultNonce: z.string().min(16).max(200),
  ...envelopeBindingFields
});

const loginSchema = z.object({
  username: usernameField,
  authSecret: secretField,
  rememberDevice: z.boolean().default(false)
});

const passwordChangeSchema = passwordReplacement.extend({
  ticket: reauthTicketField,
  totpMode: z.enum(["keep", "replace", "disable"]).optional(),
  totpCode: z.string().regex(/^\d{6}$/).optional()
});

function hasValidEnvelopeBinding(value: { envelopeVersion: 1 | 2; envelopeContext?: string }): boolean {
  return value.envelopeVersion === 1 || Boolean(value.envelopeContext);
}

export interface AuthRoutesDeps {
  db: AppDatabase;
  config: ServerConfig;
  syncEvents: SyncEventHub;
  sessionService: SessionService;
  totpService: TotpService;
  reauthService: ReauthService;
  logRefs: LogReferenceFactory;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  { db, config, syncEvents, sessionService, totpService, reauthService, logRefs }: AuthRoutesDeps
) {
  const { authenticate, setSession, sessionCookie } = sessionService;
  const totp = registerTotpRoutes(app, {
    db,
    sessionService,
    syncEvents,
    totpService,
    reauthService,
    finishPasswordLogin
  });

  function finishPasswordLogin(
    request: Parameters<typeof setSession>[0],
    reply: Parameters<typeof setSession>[1],
    row: PasswordAccount,
    rememberDevice: boolean,
    totpId?: string
  ) {
    const { endpoint, sessionId } = setSession(request, reply, row.id, rememberDevice, { totpId });
    logEvent(request.log, "info", "auth.login_succeeded", {
      actorRef: logRefs.create("user", row.id),
      endpointRef: logRefs.create("endpoint", endpoint.id),
      remembered: rememberDevice
    });
    return {
      user: { id: row.id, username: row.username, displayName: row.display_name, role: row.role },
      wrappedVaultKey: row.wrapped_vault_key,
      wrappedVaultNonce: row.wrapped_vault_nonce,
      sessionId,
      endpoint
    };
  }

  function insertUser(body: z.infer<typeof registerSchema>, role: "admin" | "user") {
    if (db.prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE").get(body.username)) {
      throw new Error("USERNAME_UNAVAILABLE");
    }
    const id = randomUUID();
    const auth = hashOpaqueSecret(body.authSecret);
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (
        id, username, display_name, role, auth_salt, auth_hash, kdf_salt, kdf_params,
        wrapped_vault_key, wrapped_vault_nonce, envelope_version, envelope_context, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      body.username,
      body.displayName,
      role,
      auth.salt,
      auth.hash,
      body.kdfSalt,
      JSON.stringify(body.kdfParams),
      body.wrappedVaultKey,
      body.wrappedVaultNonce,
      body.envelopeVersion,
      body.envelopeVersion === 2 ? body.envelopeContext : null,
      now
    );
    return { id, now };
  }

  app.get("/api/auth/config", async (request) => {
    const count = (db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count;
    return {
      allowRegistration: config.allowRegistration,
      bootstrapAllowed: count === 0,
      passkeys: Boolean(passkeyOrigin(config, request)),
      totp: totp.available
    };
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
      const onboardingTicket = reauthService.issueOnboarding(registration.id, sessionId, endpoint.id);
      logEvent(request.log, "info", "auth.registered", {
        actorRef: logRefs.create("user", registration.id),
        role: registration.role
      });
      return reply.code(201).send({
        user: { id: registration.id, username: body.username, displayName: body.displayName, role: registration.role },
        endpoint,
        sessionId,
        onboardingTicket
      });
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
      `).get(body.username, hashToken(body.activationCode), new Date().toISOString()) as {
        id: string; username: string; display_name: string; storage_quota_mode: string; storage_quota_bytes: number | null;
      } | undefined;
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
      const onboardingTicket = reauthService.issueOnboarding(id, sessionId, endpoint.id);
      logEvent(request.log, "info", "auth.activated", {
        actorRef: logRefs.create("user", id)
      });
      return reply.code(201).send({
        user: { id, username: setup.username, displayName: setup.display_name, role: "user" },
        endpoint,
        sessionId,
        onboardingTicket
      });
    }
  );

  app.get("/api/auth/parameters/:username", async (request, reply) => {
    const parsed = usernameField.safeParse((request.params as { username: string }).username);
    if (!parsed.success) return reply.code(404).send({ error: "Account not found" });
    const row = db.prepare(`
      SELECT username, kdf_salt, kdf_params, envelope_version, envelope_context
      FROM users WHERE username = ? COLLATE NOCASE AND disabled = 0
    `).get(parsed.data) as {
      username: string; kdf_salt: string; kdf_params: string; envelope_version: 1 | 2; envelope_context: string | null;
    } | undefined;
    if (!row) return reply.code(404).send({ error: "Account not found" });
    return {
      kdfSalt: row.kdf_salt,
      kdfParams: JSON.parse(row.kdf_params),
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
      `).get(parsed.data.username) as PasswordAccount | undefined;
      if (!row || row.disabled || !verifyOpaqueSecret(parsed.data.authSecret, row.auth_salt, row.auth_hash)) {
        logEvent(request.log, "warn", "auth.login_failed", { reason: "invalid_credentials" });
        return reply.code(401).send({ error: "Invalid credentials" });
      }
      return totp.beginLogin(request, reply, row, parsed.data.rememberDevice)
        ?? finishPasswordLogin(request, reply, row, parsed.data.rememberDevice);
    }
  );

  app.post(
    "/api/auth/password/totp-setup",
    { preHandler: authenticate, config: { rateLimit: { max: 20, timeWindow: "5 minutes" } } },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!totpService.available) return reply.code(503).send(totpErrors.unavailable);
      const parsed = z.object({ ticket: reauthTicketField }).safeParse(request.body);
      if (!parsed.success) return reply.code(400).send(reauthService.ticketExpired);
      const found = reauthService.readTicket(request, parsed.data.ticket, "password.change");
      if (!found || found.record.method !== "passkey") return reply.code(401).send(reauthService.ticketExpired);
      const next = await totpService.provision({ id: found.state.id, username: found.state.username });
      const updated = reauthService.updateContext(parsed.data.ticket, {
        ...found.record.context,
        pendingTotp: next.encrypted
      });
      if (!updated) return reply.code(401).send(reauthService.ticketExpired);
      return { secret: next.secret, uri: next.uri };
    }
  );

  app.post(
    "/api/auth/password",
    { preHandler: authenticate, config: { rateLimit: { max: 20, timeWindow: "5 minutes" } } },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const parsed = passwordChangeSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid password change" });
      const body = parsed.data;
      const found = reauthService.readTicket(request, body.ticket, "password.change");
      if (!found) return reply.code(401).send(reauthService.ticketExpired);
      const { record, state } = found;
      const totpMode = record.method === "passkey" ? (body.totpMode ?? "keep") : "keep";

      let pendingTotp: PendingTotpCredential | null = null;
      let totpCounter: number | null = null;
      if (totpMode === "replace") {
        if (!totpService.available) return reply.code(503).send(totpErrors.unavailable);
        pendingTotp = record.context.pendingTotp ?? null;
        if (!pendingTotp || !body.totpCode) return reply.code(401).send(totpErrors.rejected);
        totpCounter = await totpService.verifyProvisionedCode(state.id, pendingTotp, body.totpCode);
        if (totpCounter === null) return reply.code(401).send(totpErrors.rejected);
      }

      const nextAuth = hashOpaqueSecret(body.newAuthSecret);
      const rawToken = request.cookies[sessionCookie];
      const currentTokenHash = rawToken ? hashToken(rawToken) : "";
      const sessionId = request.sessionContext!.id;

      const committed = db.transaction(() => {
        const consumed = reauthService.consumeTicket(request, body.ticket, "password.change");
        if (!consumed) return undefined;
        replacePasswordCredentials(db, state.id, body, nextAuth);
        let backupCodes: string[] | undefined;
        let revokedPasskeyPathSessions: Array<{ session_id: string }> | undefined;
        if (record.method === "passkey") {
          db.prepare("DELETE FROM auth_totp_flows WHERE user_id = ?").run(state.id);
          db.prepare("DELETE FROM passkey_flows WHERE user_id = ? AND purpose IN ('register', 'reauth')").run(state.id);
          reauthService.clearUserTickets(state.id);
          if (totpMode === "replace" && pendingTotp && totpCounter !== null) {
            backupCodes = totpService.bindCredential(state.id, pendingTotp, totpCounter);
          } else if (totpMode === "disable") {
            totpService.removeCredential(state.id);
          }
          revokeApplicationConnections(db, state.id);
          revokedPasskeyPathSessions = revokePasswordDevices(db, state.id, sessionId);
        } else {
          revokeUserCredentials(db, state.id, { tokenHash: currentTokenHash, endpointId: request.sessionContext!.endpointId });
        }
        return { backupCodes, revokedPasskeyPathSessions };
      }).immediate();

      if (!committed) return reply.code(401).send(reauthService.ticketExpired);
      if (committed.revokedPasskeyPathSessions) {
        for (const { session_id } of committed.revokedPasskeyPathSessions) syncEvents.closeSession(session_id);
      } else {
        syncEvents.closeUser(state.id, sessionId);
      }
      logEvent(request.log, "info", "auth.password_changed", {
        actorRef: logRefs.create("user", state.id)
      });
      return { ok: true, ...(committed.backupCodes ? { backupCodes: committed.backupCodes } : {}) };
    }
  );

  return totp;
}
