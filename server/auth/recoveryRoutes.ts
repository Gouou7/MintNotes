import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDatabase } from "../database.js";
import { logEvent, type LogReferenceFactory } from "../logging.js";
import { createSessionToken, hashOpaqueSecret, hashToken, verifyOpaqueSecret } from "../security.js";
import type { SyncEventHub } from "../syncEvents.js";
import { revokeUserCredentials } from "./credentialRevocation.js";
import { passwordReplacement, replacePasswordCredentials } from "./passwordCredentials.js";
import { secretField, usernameField } from "./routes.js";
import type { SessionService } from "./sessionService.js";
import { totpErrors, type PendingTotpCredential, type TotpService } from "./totpService.js";

const ticketField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const otpField = z.string().regex(/^\d{6}$/);
const verifySchema = z.object({
  username: usernameField,
  recoveryAuthSecret: secretField
});
const totpSetupSchema = z.object({
  ticket: ticketField
});
const completeSchema = passwordReplacement.extend({
  ticket: ticketField,
  totpMode: z.enum(["replace", "disable"]),
  totpCode: otpField.optional()
});

const recoveryFlowLifetimeMs = 10 * 60_000;

interface RecoveryAccountRow {
  id: string;
  username: string;
  disabled: number;
  auth_hash: string;
  envelope_version: 1 | 2;
  envelope_context: string | null;
  key_id: string;
  recovery_auth_salt: string;
  recovery_auth_hash: string;
  recovery_wrapped_vault_key: string;
  recovery_wrapped_vault_nonce: string;
  totp_credential_id: string | null;
}

interface RecoveryFlowRow {
  user_id: string;
  origin: string;
  browser_hash: string;
  auth_version: string;
  pending_totp: string | null;
}

export function registerRecoveryRoutes(
  app: FastifyInstance,
  { db, sessionService, totpService, syncEvents, logRefs }: {
    db: AppDatabase;
    sessionService: SessionService;
    totpService: TotpService;
    syncEvents: SyncEventHub;
    logRefs: LogReferenceFactory;
  }
) {
  const { browserHash } = sessionService;
  const expiredError = { error: "Verification expired", code: "RECOVERY_EXPIRED" };

  function loadAccountForRecovery(username: string): RecoveryAccountRow | undefined {
    return db.prepare(`
      SELECT u.id, u.username, u.disabled, u.auth_hash, u.envelope_version, u.envelope_context,
        r.key_id, r.auth_salt AS recovery_auth_salt, r.auth_hash AS recovery_auth_hash,
        r.wrapped_vault_key AS recovery_wrapped_vault_key, r.wrapped_vault_nonce AS recovery_wrapped_vault_nonce,
        t.credential_id AS totp_credential_id
      FROM users u
      JOIN account_recovery_keys r ON r.user_id = u.id
      LEFT JOIN auth_totp t ON t.user_id = u.id
      WHERE u.username = ? COLLATE NOCASE AND u.disabled = 0
    `).get(username) as RecoveryAccountRow | undefined;
  }

  function currentAuthVersion(userId: string) {
    const row = db.prepare(`
      SELECT u.username, u.auth_hash, u.envelope_version, u.envelope_context,
        r.key_id, t.credential_id
      FROM users u
      JOIN account_recovery_keys r ON r.user_id = u.id
      LEFT JOIN auth_totp t ON t.user_id = u.id
      WHERE u.id = ? AND u.disabled = 0
    `).get(userId) as {
      username: string; auth_hash: string; envelope_version: 1 | 2;
      envelope_context: string | null; key_id: string; credential_id: string | null;
    } | undefined;
    if (!row) return undefined;
    const envelopeBinding = {
      version: row.envelope_version,
      context: row.envelope_version === 2 && row.envelope_context ? row.envelope_context : row.username
    };
    return {
      username: row.username,
      envelopeBinding,
      version: hashToken(JSON.stringify([row.auth_hash, envelopeBinding, row.key_id, row.credential_id]))
    };
  }

  function readFlow(ticket: string, origin: string, browser: string): RecoveryFlowRow | undefined {
    return db.prepare(`
      SELECT user_id, origin, browser_hash, auth_version, pending_totp
      FROM account_recovery_flows
      WHERE id_hash = ? AND origin = ? AND browser_hash = ? AND expires_at > ?
    `).get(hashToken(ticket), origin, browser, new Date().toISOString()) as RecoveryFlowRow | undefined;
  }

  app.post(
    "/api/auth/recovery/verify",
    { config: { rateLimit: { max: 5, timeWindow: "30 minutes" } } },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const parsed = verifySchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid recovery request" });
      const origin = String(request.headers.origin ?? "");
      const row = loadAccountForRecovery(parsed.data.username);
      if (!row || !verifyOpaqueSecret(parsed.data.recoveryAuthSecret, row.recovery_auth_salt, row.recovery_auth_hash)) {
        return reply.code(401).send({ error: "Recovery failed", code: "RECOVERY_FAILED" });
      }
      const state = currentAuthVersion(row.id);
      if (!state) return reply.code(401).send({ error: "Recovery failed", code: "RECOVERY_FAILED" });
      const browser = browserHash(request, reply)!;
      const ticket = createSessionToken();
      const now = Date.now();
      db.transaction(() => {
        db.prepare("DELETE FROM account_recovery_flows WHERE expires_at <= ?").run(new Date(now).toISOString());
        db.prepare("DELETE FROM account_recovery_flows WHERE user_id = ? AND browser_hash = ?").run(row.id, browser);
        db.prepare(`
          INSERT INTO account_recovery_flows (id_hash, user_id, origin, browser_hash, auth_version, pending_totp, expires_at)
          VALUES (?, ?, ?, ?, ?, NULL, ?)
        `).run(
          hashToken(ticket),
          row.id,
          origin,
          browser,
          state.version,
          new Date(now + recoveryFlowLifetimeMs).toISOString()
        );
      }).immediate();
      return {
        ticket,
        userId: row.id,
        envelopeBinding: state.envelopeBinding,
        recoveryEnvelope: {
          ciphertext: row.recovery_wrapped_vault_key,
          nonce: row.recovery_wrapped_vault_nonce
        },
        totpAvailable: totpService.available,
        totpEnabled: Boolean(row.totp_credential_id)
      };
    }
  );

  app.post(
    "/api/auth/recovery/totp/setup",
    { config: { rateLimit: { max: 15, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!totpService.available) return reply.code(503).send(totpErrors.unavailable);
      const parsed = totpSetupSchema.safeParse(request.body);
      const browser = browserHash(request);
      const origin = String(request.headers.origin ?? "");
      if (!parsed.success || !browser) return reply.code(401).send(expiredError);
      const flow = readFlow(parsed.data.ticket, origin, browser);
      if (!flow) return reply.code(401).send(expiredError);
      const state = currentAuthVersion(flow.user_id);
      if (!state || state.version !== flow.auth_version) return reply.code(401).send(expiredError);
      const next = await totpService.provision({ id: flow.user_id, username: state.username });
      const updated = db.prepare(`
        UPDATE account_recovery_flows SET pending_totp = ?
        WHERE id_hash = ? AND origin = ? AND browser_hash = ? AND expires_at > ?
      `).run(
        JSON.stringify(next.encrypted),
        hashToken(parsed.data.ticket),
        origin,
        browser,
        new Date().toISOString()
      ).changes === 1;
      if (!updated) return reply.code(401).send(expiredError);
      return { secret: next.secret, uri: next.uri };
    }
  );

  app.post(
    "/api/auth/recovery/complete",
    { config: { rateLimit: { max: 10, timeWindow: "30 minutes" } } },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const parsed = completeSchema.safeParse(request.body);
      const browser = browserHash(request);
      const origin = String(request.headers.origin ?? "");
      if (!parsed.success || !browser) return reply.code(400).send({ error: "Invalid recovery request" });
      const body = parsed.data;
      const flow = readFlow(body.ticket, origin, browser);
      if (!flow) return reply.code(401).send(expiredError);
      const state = currentAuthVersion(flow.user_id);
      if (!state || state.version !== flow.auth_version) return reply.code(401).send(expiredError);

      let pendingTotp: PendingTotpCredential | null = null;
      let counter: number | null = null;
      if (body.totpMode === "replace") {
        if (!totpService.available) return reply.code(503).send(totpErrors.unavailable);
        if (!flow.pending_totp || !body.totpCode) return reply.code(401).send(totpErrors.rejected);
        pendingTotp = JSON.parse(flow.pending_totp) as PendingTotpCredential;
        counter = await totpService.verifyProvisionedCode(flow.user_id, pendingTotp, body.totpCode);
        if (counter === null) return reply.code(401).send(totpErrors.rejected);
      }

      const nextAuth = hashOpaqueSecret(body.newAuthSecret);
      const committed = db.transaction(() => {
        const latest = currentAuthVersion(flow.user_id);
        if (!latest || latest.version !== flow.auth_version) return undefined;
        const consumed = db.prepare(`
          DELETE FROM account_recovery_flows
          WHERE id_hash = ? AND origin = ? AND browser_hash = ? AND expires_at > ?
        `).run(hashToken(body.ticket), origin, browser, new Date().toISOString()).changes === 1;
        if (!consumed) return undefined;

        replacePasswordCredentials(db, flow.user_id, body, nextAuth);
        let backupCodes: string[] | undefined;
        if (pendingTotp && counter !== null) {
          backupCodes = totpService.bindCredential(flow.user_id, pendingTotp, counter);
        } else {
          totpService.removeCredential(flow.user_id);
        }
        // Full credential revocation: invalidates passkeys, old TOTP flows, sessions,
        // remembered devices, and application connections while keeping account_recovery_keys intact.
        revokeUserCredentials(db, flow.user_id);
        db.prepare("DELETE FROM account_recovery_flows WHERE user_id = ?").run(flow.user_id);
        return { backupCodes };
      }).immediate();

      if (!committed) return reply.code(401).send(expiredError);
      syncEvents.closeUser(flow.user_id);
      logEvent(request.log, "info", "auth.recovery_succeeded", {
        actorRef: logRefs.create("user", flow.user_id)
      });
      return {
        ok: true,
        totpEnabled: body.totpMode === "replace",
        backupCodes: committed.backupCodes
      };
    }
  );
}
