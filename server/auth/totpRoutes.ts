import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppDatabase } from "../database.js";
import { hashToken } from "../security.js";
import type { SyncEventHub } from "../syncEvents.js";
import { reauthTicketField, type ReauthService } from "./reauthRoutes.js";
import type { SessionService } from "./sessionService.js";
import { totpErrors, type EncryptedSecret, type TotpService } from "./totpService.js";

const rate = { rateLimit: { max: 20, timeWindow: "5 minutes" } };
const otpField = z.string().regex(/^\d{6}$/);
const factorField = z.string().trim().max(45).transform((code) => code.replace(/[\s-]/g, "").toLowerCase())
  .refine((code) => /^\d{6}$|^[a-f0-9]{32}$/.test(code));
const challengeLifetime = 3 * 60_000;
const setupLifetime = 10 * 60_000;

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
  sessionService: SessionService;
  syncEvents: SyncEventHub;
  totpService: TotpService;
  reauthService: ReauthService;
  finishPasswordLogin: (
    request: FastifyRequest,
    reply: FastifyReply,
    account: PasswordAccount,
    remembered: boolean,
    totpId?: string
  ) => { sessionId: string };
}

export function registerTotpRoutes(
  app: FastifyInstance,
  { db, sessionService, syncEvents, totpService, reauthService, finishPasswordLogin }: TotpOptions
) {
  const { browserHash, authenticate, sessionCookie } = sessionService;
  const browserSessionHash = (request: FastifyRequest) => hashToken(request.cookies[sessionCookie] ?? "");
  const authenticated = { preHandler: authenticate, config: rate };

  app.post("/api/auth/totp", { config: rate }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = z.object({ ticket: reauthTicketField, code: factorField }).safeParse(request.body);
    const browser = browserHash(request);
    if (!body.success || !browser) return reply.code(401).send(totpErrors.expired);
    const flow = totpService.readFlow<LoginContext>(body.data.ticket, "login", browser);
    if (!flow || flow.context.origin !== request.headers.origin
      || flow.context.sessionHash !== browserSessionHash(request)) return reply.code(401).send(totpErrors.expired);
    const row = totpService.credential(flow.userId);
    if (!row || row.credential_id !== flow.context.credentialId) return reply.code(401).send(totpErrors.expired);
    if (!totpService.chargeAttempt(flow.userId, row.credential_id)) return reply.code(429).send(totpErrors.limited);
    const factor = await totpService.verifyFactor(flow.userId, row, body.data.code);
    if (!factor) return reply.code(401).send(totpErrors.rejected);
    const result = db.transaction(() => {
      const account = db.prepare("SELECT * FROM users WHERE id = ? AND disabled = 0 AND auth_hash = ?")
        .get(flow.userId, flow.context.authHash) as PasswordAccount | undefined;
      if (!account || !totpService.readFlow(body.data.ticket, "login", browser)) return { expired: true as const };
      if (!totpService.consumeFactor(account.id, row.credential_id, factor)) return { rejected: true as const };
      totpService.consumeFlow(body.data.ticket);
      const session = finishPasswordLogin(request, reply, account, flow.context.rememberDevice, row.credential_id);
      if ("backupHash" in factor) {
        totpService.issueFlow("rebind", account.id, session.sessionId, { credentialId: row.credential_id }, setupLifetime);
      }
      return { session };
    }).immediate();
    if ("expired" in result) return reply.code(401).send(totpErrors.expired);
    if ("rejected" in result) return reply.code(401).send(totpErrors.rejected);
    return result.session;
  });

  app.post("/api/auth/totp/cancel", { config: rate }, async (request) => {
    const body = z.object({ ticket: reauthTicketField }).safeParse(request.body);
    const browser = browserHash(request);
    if (body.success && browser) {
      db.prepare("DELETE FROM auth_totp_flows WHERE id_hash = ? AND binding = ? AND purpose = 'login'")
        .run(hashToken(body.data.ticket), browser);
    }
    return { ok: true };
  });

  app.get("/api/account/totp", { preHandler: authenticate }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const userId = request.sessionUser!.id;
    const row = totpService.credential(userId);
    const count = db.prepare("SELECT COUNT(*) AS count FROM auth_totp_backup_codes WHERE user_id = ?")
      .get(userId) as { count: number };
    return {
      available: totpService.available,
      enabled: Boolean(row),
      remainingCodes: count.count,
      canRebind: Boolean(row && totpService.rebindAllowed(userId, request.sessionContext!.id, row.credential_id))
    };
  });

  app.post("/api/account/totp/setup", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!totpService.available) return reply.code(503).send(totpErrors.unavailable);
    const input = z.object({
      ticket: reauthTicketField.optional(),
      onboardingTicket: reauthTicketField.optional()
    }).refine((value) => Boolean(value.ticket) !== Boolean(value.onboardingTicket)).safeParse(request.body);
    if (!input.success) return reply.code(400).send(totpErrors.rejected);
    const state = reauthService.accountState(request);
    if (!state) return reply.code(401).send(reauthService.ticketExpired);
    const current = totpService.credential(state.id);
    if (input.data.onboardingTicket && current) return reply.code(401).send(reauthService.ticketExpired);

    const next = await totpService.provision({ id: state.id, username: state.username });
    const sessionId = request.sessionContext!.id;
    const ticket = db.transaction(() => {
      const latest = reauthService.accountState(request);
      if (!latest || latest.version !== state.version) return undefined;
      if (input.data.onboardingTicket) {
        if (!reauthService.consumeOnboardingSlot(request, input.data.onboardingTicket, "totp")) return undefined;
      } else {
        const expectedPurpose = current ? "totp.rebind" : "totp.setup";
        if (!reauthService.consumeTicket(request, input.data.ticket!, expectedPurpose)) return undefined;
      }
      db.prepare("DELETE FROM auth_totp_flows WHERE purpose = 'setup' AND binding = ?").run(sessionId);
      return totpService.issueFlow(
        "setup",
        state.id,
        sessionId,
        { ...next.encrypted, oldId: current?.credential_id ?? null, authHash: state.authHash },
        setupLifetime
      );
    }).immediate();

    if (!ticket) return reply.code(401).send(reauthService.ticketExpired);
    return { ticket, secret: next.secret, uri: next.uri };
  });

  app.post("/api/account/totp/confirm", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const input = z.object({ ticket: reauthTicketField, code: otpField }).safeParse(request.body);
    const sessionId = request.sessionContext!.id;
    const flow = input.success && totpService.readFlow<SetupContext>(input.data.ticket, "setup", sessionId);
    if (!input.success || !flow || flow.userId !== request.sessionUser!.id) return reply.code(401).send(totpErrors.expired);
    const { context, userId } = flow;
    const counter = await totpService.verifyOtp(userId, context.credentialId, context, input.data.code, null);
    if (counter === null) return reply.code(401).send(totpErrors.rejected);
    const result = db.transaction(() => {
      const state = reauthService.accountState(request);
      if (!state || state.authHash !== context.authHash
        || (totpService.credential(userId)?.credential_id ?? null) !== context.oldId
        || !totpService.consumeFlow(input.data.ticket)) return undefined;
      const backupCodes = totpService.bindCredential(userId, context, counter);
      db.prepare("DELETE FROM auth_totp_flows WHERE user_id = ?").run(userId);
      // Keep any active onboarding ticket valid so post-registration passkey setup can continue.
      db.prepare("DELETE FROM account_reauth_tickets WHERE user_id = ? AND purpose <> 'onboarding'").run(userId);
      return { backupCodes, revoked: totpService.enableOnDevice(request, userId, context.credentialId) };
    }).immediate();
    if (!result) return reply.code(401).send(totpErrors.expired);
    for (const { session_id } of result.revoked) syncEvents.closeSession(session_id);
    return { backupCodes: result.backupCodes };
  });

  for (const action of ["disable", "backup-codes"] as const) {
    app.post(`/api/account/totp/${action}`, authenticated, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const input = z.object({ ticket: reauthTicketField }).safeParse(request.body);
      if (!input.success) return reply.code(400).send(totpErrors.rejected);
      const expectedPurpose = action === "disable" ? "totp.disable" : "totp.backup-codes";
      const result = db.transaction(() => {
        const consumed = reauthService.consumeTicket(request, input.data.ticket, expectedPurpose);
        if (!consumed) return undefined;
        const userId = consumed.state.id;
        if (!totpService.credential(userId)) return undefined;
        if (action === "backup-codes") return { backupCodes: totpService.replaceBackupCodes(userId) };
        totpService.removeCredential(userId);
        reauthService.clearUserTickets(userId);
        return { ok: true as const };
      }).immediate();
      return result ?? reply.code(401).send(reauthService.ticketExpired);
    });
  }

  return {
    available: totpService.available,
    beginLogin(request: FastifyRequest, reply: FastifyReply, account: PasswordAccount, rememberDevice: boolean) {
      const row = totpService.credential(account.id);
      if (!row) return undefined;
      reply.header("Cache-Control", "no-store");
      if (request.headers["x-webmd-totp"] !== "1") {
        return reply.code(426).send({ error: "Client upgrade required", code: "BROWSER_UPGRADE_REQUIRED" });
      }
      const browser = browserHash(request, reply)!;
      db.prepare("DELETE FROM auth_totp_flows WHERE binding = ? AND purpose = 'login'").run(browser);
      const ticket = totpService.issueFlow("login", account.id, browser, {
        authHash: account.auth_hash,
        credentialId: row.credential_id,
        origin: request.headers.origin,
        sessionHash: browserSessionHash(request),
        rememberDevice
      }, challengeLifetime);
      return { status: "totp_required", ticket, expiresIn: challengeLifetime };
    }
  };
}
