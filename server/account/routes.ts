import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDatabase } from "../database.js";
import { logEvent, type LogReferenceFactory } from "../logging.js";
import { hashOpaqueSecret, hashToken, verifyOpaqueSecret } from "../security.js";
import type { SyncEventHub } from "../syncEvents.js";
import type { SessionUser } from "../types.js";
import { envelopeContextField, envelopeField, secretField, usernameField } from "../auth/routes.js";
import type { SessionService } from "../auth/sessionService.js";

const recoveryKeyResetSchema = z.object({
  currentAuthSecret: secretField,
  recoveryAuthSecret: secretField,
  recoveryWrappedVaultKey: envelopeField,
  recoveryWrappedVaultNonce: z.string().min(16).max(200)
});

const usernameChangeSchema = z.object({
  username: usernameField,
  currentAuthSecret: secretField,
  currentRecoveryAuthSecret: secretField.optional(),
  replacementRecoveryAuthSecret: secretField.optional(),
  envelopeVersion: z.literal(2),
  envelopeContext: envelopeContextField,
  wrappedVaultKey: envelopeField,
  wrappedVaultNonce: z.string().min(16).max(200),
  recoveryWrappedVaultKey: envelopeField,
  recoveryWrappedVaultNonce: z.string().min(16).max(200)
});

export interface AccountRoutesDeps {
  db: AppDatabase;
  syncEvents: SyncEventHub;
  sessionService: SessionService;
  logRefs: LogReferenceFactory;
}

export function registerAccountRoutes(app: FastifyInstance, { db, syncEvents, sessionService, logRefs }: AccountRoutesDeps) {
  const { authenticate, sessionCookie } = sessionService;

  app.post("/api/account/recovery-key", { preHandler: authenticate }, async (request, reply) => {
    const parsed = recoveryKeyResetSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid recovery key reset" });
    const user = request.sessionUser as SessionUser;
    const row = db.prepare("SELECT auth_salt, auth_hash FROM users WHERE id = ?").get(user.id) as { auth_salt: string; auth_hash: string } | undefined;
    if (!row || !verifyOpaqueSecret(parsed.data.currentAuthSecret, row.auth_salt, row.auth_hash)) {
      return reply.code(401).send({ error: "Current password is incorrect" });
    }
    const recovery = hashOpaqueSecret(parsed.data.recoveryAuthSecret);
    db.prepare(`
      UPDATE users SET recovery_auth_salt = ?, recovery_auth_hash = ?,
        recovery_wrapped_vault_key = ?, recovery_wrapped_vault_nonce = ?
      WHERE id = ?
    `).run(
      recovery.salt,
      recovery.hash,
      parsed.data.recoveryWrappedVaultKey,
      parsed.data.recoveryWrappedVaultNonce,
      user.id
    );
    logEvent(request.log, "info", "auth.recovery_key_rotated", {
      actorRef: logRefs.create("user", user.id)
    });
    return { ok: true };
  });

  app.patch(
    "/api/account/username",
    { preHandler: authenticate, config: { rateLimit: { max: 5, timeWindow: "30 minutes" } } },
    async (request, reply) => {
      const parsed = usernameChangeSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid username change" });
      const user = request.sessionUser as SessionUser;
      const body = parsed.data;
      if (Boolean(body.currentRecoveryAuthSecret) === Boolean(body.replacementRecoveryAuthSecret)) {
        return reply.code(400).send({ error: "Invalid username change" });
      }
      const row = db.prepare(`
        SELECT auth_salt, auth_hash, recovery_auth_salt, recovery_auth_hash,
          envelope_version, envelope_context
        FROM users WHERE id = ? AND disabled = 0
      `).get(user.id) as { auth_salt: string; auth_hash: string; recovery_auth_salt: string; recovery_auth_hash: string; envelope_version: 1 | 2; envelope_context: string | null } | undefined;
      if (!row || !verifyOpaqueSecret(body.currentAuthSecret, row.auth_salt, row.auth_hash)) {
        return reply.code(401).send({ error: "Current password is incorrect" });
      }
      if (body.currentRecoveryAuthSecret && !verifyOpaqueSecret(body.currentRecoveryAuthSecret, row.recovery_auth_salt, row.recovery_auth_hash)) {
        return reply.code(401).send({ error: "Recovery key is incorrect" });
      }
      if (row.envelope_version === 2 && row.envelope_context !== body.envelopeContext) {
        return reply.code(400).send({ error: "Invalid username change" });
      }
      if (body.username === user.username) return reply.code(409).send({ error: "Username is unchanged" });

      const rawToken = request.cookies[sessionCookie];
      const currentTokenHash = rawToken ? hashToken(rawToken) : "";
      const replacementRecovery = body.replacementRecoveryAuthSecret
        ? hashOpaqueSecret(body.replacementRecoveryAuthSecret)
        : { salt: row.recovery_auth_salt, hash: row.recovery_auth_hash };
      try {
        db.transaction(() => {
          if (
            db.prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE AND id <> ?").get(body.username, user.id)
            || db.prepare("SELECT 1 FROM account_setups WHERE username = ? COLLATE NOCASE").get(body.username)
          ) throw new Error("USERNAME_UNAVAILABLE");
          db.prepare(`
            UPDATE users SET username = ?, envelope_version = ?, envelope_context = ?,
              wrapped_vault_key = ?, wrapped_vault_nonce = ?, recovery_wrapped_vault_key = ?,
              recovery_wrapped_vault_nonce = ?, recovery_auth_salt = ?, recovery_auth_hash = ?
            WHERE id = ?
          `).run(
            body.username, body.envelopeVersion, body.envelopeContext,
            body.wrappedVaultKey, body.wrappedVaultNonce,
            body.recoveryWrappedVaultKey, body.recoveryWrappedVaultNonce,
            replacementRecovery.salt, replacementRecovery.hash, user.id
          );
          const now = new Date().toISOString();
          db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL")
            .run(now, user.id, currentTokenHash);
          db.prepare("UPDATE trusted_endpoints SET remembered = 0, revoked_at = ? WHERE user_id = ? AND endpoint_id <> ? AND revoked_at IS NULL")
            .run(now, user.id, request.sessionContext!.endpointId);
        })();
      } catch (error) {
        if (error instanceof Error && (error.message === "USERNAME_UNAVAILABLE" || error.message.includes("UNIQUE constraint failed: users.username"))) {
          return reply.code(409).send({ error: "Username is unavailable" });
        }
        throw error;
      }
      syncEvents.closeUser(user.id, request.sessionContext!.id);
      logEvent(request.log, "info", "account.username_changed", {
        actorRef: logRefs.create("user", user.id),
        recoveryKeyReplaced: Boolean(body.replacementRecoveryAuthSecret)
      });
      return { user: { ...user, username: body.username } };
    }
  );

  app.patch("/api/account/profile", { preHandler: authenticate }, async (request, reply) => {
    const parsed = z.object({ displayName: z.string().trim().min(1).max(80) }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid profile" });
    const user = request.sessionUser as SessionUser;
    db.prepare("UPDATE users SET display_name = ? WHERE id = ?").run(parsed.data.displayName, user.id);
    return { user: { ...user, displayName: parsed.data.displayName } };
  });

  app.get("/api/account/trash-retention", { preHandler: authenticate }, async (request) => {
    const user = request.sessionUser as SessionUser;
    const row = db.prepare("SELECT trash_retention_days FROM users WHERE id = ?").get(user.id) as { trash_retention_days: number | null };
    return { days: row.trash_retention_days };
  });

  app.patch("/api/account/trash-retention", { preHandler: authenticate }, async (request, reply) => {
    const parsed = z.object({ days: z.number().int().min(1).max(3650).nullable() }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid trash retention" });
    const user = request.sessionUser as SessionUser;
    db.prepare("UPDATE users SET trash_retention_days = ? WHERE id = ?").run(parsed.data.days, user.id);
    return { days: parsed.data.days };
  });
}
