import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDatabase } from "../database.js";
import { logEvent, type LogReferenceFactory } from "../logging.js";
import { hashToken } from "../security.js";
import type { SyncEventHub } from "../syncEvents.js";
import type { SessionUser } from "../types.js";
import { reauthTicketField, type ReauthService } from "../auth/reauthRoutes.js";
import { envelopeContextField, envelopeField, usernameField } from "../auth/routes.js";
import type { SessionService } from "../auth/sessionService.js";

const usernameChangeSchema = z.object({
  username: usernameField,
  ticket: reauthTicketField,
  envelopeVersion: z.literal(2).optional(),
  envelopeContext: envelopeContextField.optional(),
  wrappedVaultKey: envelopeField.optional(),
  wrappedVaultNonce: z.string().min(16).max(200).optional()
});

export interface AccountRoutesDeps {
  db: AppDatabase;
  syncEvents: SyncEventHub;
  sessionService: SessionService;
  reauthService: ReauthService;
  logRefs: LogReferenceFactory;
}

export function registerAccountRoutes(
  app: FastifyInstance,
  { db, syncEvents, sessionService, reauthService, logRefs }: AccountRoutesDeps
) {
  const { authenticate, sessionCookie } = sessionService;

  app.patch(
    "/api/account/username",
    { preHandler: authenticate, config: { rateLimit: { max: 5, timeWindow: "30 minutes" } } },
    async (request, reply) => {
      const parsed = usernameChangeSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid username change" });
      const user = request.sessionUser as SessionUser;
      const body = parsed.data;
      if (body.username === user.username) return reply.code(409).send({ error: "Username is unchanged" });

      const found = reauthService.readTicket(request, body.ticket, "username.change");
      if (!found) return reply.code(401).send(reauthService.ticketExpired);
      const { state } = found;
      const hasEnvelopeUpgrade = Boolean(
        body.envelopeVersion === 2 && body.envelopeContext && body.wrappedVaultKey && body.wrappedVaultNonce
      );
      if (state.envelopeVersion === 1 && !hasEnvelopeUpgrade) {
        return reply.code(400).send({ error: "Invalid username change" });
      }
      if (state.envelopeVersion === 2 && body.envelopeContext && body.envelopeContext !== state.envelopeContext) {
        return reply.code(400).send({ error: "Invalid username change" });
      }

      const rawToken = request.cookies[sessionCookie];
      const currentTokenHash = rawToken ? hashToken(rawToken) : "";
      try {
        const committed = db.transaction(() => {
          const consumed = reauthService.consumeTicket(request, body.ticket, "username.change");
          if (!consumed) return false;
          if (
            db.prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE AND id <> ?").get(body.username, user.id)
            || db.prepare("SELECT 1 FROM account_setups WHERE username = ? COLLATE NOCASE").get(body.username)
          ) throw new Error("USERNAME_UNAVAILABLE");

          if (hasEnvelopeUpgrade) {
            db.prepare(`
              UPDATE users SET username = ?, envelope_version = 2, envelope_context = ?,
                wrapped_vault_key = ?, wrapped_vault_nonce = ?
              WHERE id = ?
            `).run(
              body.username,
              body.envelopeContext!,
              body.wrappedVaultKey!,
              body.wrappedVaultNonce!,
              user.id
            );
          } else {
            db.prepare("UPDATE users SET username = ? WHERE id = ?").run(body.username, user.id);
          }
          const now = new Date().toISOString();
          db.prepare("DELETE FROM account_reauth_tickets WHERE user_id = ?").run(user.id);
          db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL")
            .run(now, user.id, currentTokenHash);
          db.prepare("UPDATE trusted_endpoints SET remembered = 0, revoked_at = ? WHERE user_id = ? AND endpoint_id <> ? AND revoked_at IS NULL")
            .run(now, user.id, request.sessionContext!.endpointId);
          return true;
        }).immediate();
        if (!committed) return reply.code(401).send(reauthService.ticketExpired);
      } catch (error) {
        if (error instanceof Error && (error.message === "USERNAME_UNAVAILABLE" || error.message.includes("UNIQUE constraint failed: users.username"))) {
          return reply.code(409).send({ error: "Username is unavailable" });
        }
        throw error;
      }
      syncEvents.closeUser(user.id, request.sessionContext!.id);
      logEvent(request.log, "info", "account.username_changed", {
        actorRef: logRefs.create("user", user.id)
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
