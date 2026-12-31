import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDatabase } from "../database.js";
import { logEvent, type LogReferenceFactory } from "../logging.js";
import { hashOpaqueSecret } from "../security.js";
import { reauthTicketField, type ReauthService } from "../auth/reauthRoutes.js";
import { envelopeField, secretField } from "../auth/routes.js";
import type { SessionService } from "../auth/sessionService.js";

const setRecoveryKeySchema = z.object({
  ticket: reauthTicketField,
  recoveryAuthSecret: secretField,
  wrappedVaultKey: envelopeField,
  wrappedVaultNonce: z.string().min(16).max(200)
});

const revokeRecoveryKeySchema = z.object({
  ticket: reauthTicketField
});

export function registerRecoveryKeyRoutes(
  app: FastifyInstance,
  { db, sessionService, reauthService, logRefs }: {
    db: AppDatabase;
    sessionService: SessionService;
    reauthService: ReauthService;
    logRefs: LogReferenceFactory;
  }
) {
  const { authenticate } = sessionService;
  const rate = { rateLimit: { max: 20, timeWindow: "5 minutes" } };

  app.get("/api/account/recovery-key", { preHandler: authenticate }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const row = db.prepare("SELECT created_at FROM account_recovery_keys WHERE user_id = ?")
      .get(request.sessionUser!.id) as { created_at: string } | undefined;
    return {
      enabled: Boolean(row),
      createdAt: row?.created_at ?? null
    };
  });

  app.post("/api/account/recovery-key", { preHandler: authenticate, config: rate }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const parsed = setRecoveryKeySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid recovery key request" });
    const userId = request.sessionUser!.id;
    const recovery = hashOpaqueSecret(parsed.data.recoveryAuthSecret);
    const now = new Date().toISOString();
    const keyId = randomUUID();
    const result = db.transaction(() => {
      const consumed = reauthService.consumeTicket(request, parsed.data.ticket, "recovery-key.set");
      if (!consumed) return undefined;
      const existed = Boolean(db.prepare("SELECT 1 FROM account_recovery_keys WHERE user_id = ?").get(userId));
      db.prepare(`
        INSERT INTO account_recovery_keys (
          user_id, key_id, auth_salt, auth_hash, wrapped_vault_key, wrapped_vault_nonce, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          key_id = excluded.key_id,
          auth_salt = excluded.auth_salt,
          auth_hash = excluded.auth_hash,
          wrapped_vault_key = excluded.wrapped_vault_key,
          wrapped_vault_nonce = excluded.wrapped_vault_nonce,
          created_at = excluded.created_at
      `).run(
        userId,
        keyId,
        recovery.salt,
        recovery.hash,
        parsed.data.wrappedVaultKey,
        parsed.data.wrappedVaultNonce,
        now
      );
      db.prepare("DELETE FROM account_recovery_flows WHERE user_id = ?").run(userId);
      return { existed, createdAt: now };
    }).immediate();

    if (!result) return reply.code(401).send(reauthService.ticketExpired);
    logEvent(request.log, "info", result.existed ? "auth.recovery_key_rotated" : "auth.recovery_key_added", {
      actorRef: logRefs.create("user", userId)
    });
    return { enabled: true, createdAt: result.createdAt };
  });

  app.post("/api/account/recovery-key/revoke", { preHandler: authenticate, config: rate }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const parsed = revokeRecoveryKeySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid recovery key revocation" });
    const userId = request.sessionUser!.id;
    const revoked = db.transaction(() => {
      const consumed = reauthService.consumeTicket(request, parsed.data.ticket, "recovery-key.revoke");
      if (!consumed) return false;
      db.prepare("DELETE FROM account_recovery_keys WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM account_recovery_flows WHERE user_id = ?").run(userId);
      return true;
    }).immediate();

    if (!revoked) return reply.code(401).send(reauthService.ticketExpired);
    logEvent(request.log, "info", "auth.recovery_key_revoked", {
      actorRef: logRefs.create("user", userId)
    });
    return { enabled: false, createdAt: null };
  });
}
