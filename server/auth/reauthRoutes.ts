import { generateAuthenticationOptions, verifyAuthenticationResponse } from "@simplewebauthn/server";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ServerConfig } from "../config.js";
import type { AppDatabase } from "../database.js";
import { createSessionToken, hashToken, verifyOpaqueSecret } from "../security.js";
import { passkeyOrigin } from "./passkeyOrigin.js";
import type { SessionService } from "./sessionService.js";
import { totpErrors, type PendingTotpCredential, type TotpFactor, type TotpService } from "./totpService.js";

export const reauthPurposes = [
  "password.change",
  "totp.setup",
  "totp.rebind",
  "totp.disable",
  "totp.backup-codes",
  "passkey.add",
  "passkey.revoke",
  "recovery-key.set",
  "recovery-key.revoke",
  "local-lock.manage",
  "username.change"
] as const;

export type ReauthPurpose = (typeof reauthPurposes)[number];
export type ReauthMethod = "password" | "passkey" | "onboarding";

const purposeField = z.enum(reauthPurposes);
export const reauthTicketField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const secretField = z.string().min(20).max(1024);
const factorField = z.string().trim().max(45).transform((code) => code.replace(/[\s-]/g, "").toLowerCase())
  .refine((code) => /^\d{6}$|^[a-f0-9]{32}$/.test(code));
const encoded = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/);
const passkeyAssertion = z.object({
  flow: reauthTicketField,
  credential: z.object({
    id: encoded(1400),
    rawId: encoded(1400),
    type: z.literal("public-key"),
    clientExtensionResults: z.object({}).default({}),
    response: z.object({
      clientDataJSON: encoded(12_000),
      authenticatorData: encoded(16_384),
      signature: encoded(4096),
      userHandle: encoded(86).optional()
    })
  })
});

export interface AccountState {
  id: string;
  username: string;
  displayName: string;
  authSalt: string;
  authHash: string;
  envelopeVersion: 1 | 2;
  envelopeContext: string | null;
  envelopeBinding: { version: 1 | 2; context: string };
  totpCredentialId: string | null;
  version: string;
}

export interface ReauthTicketContext {
  passkeyId?: string;
  pendingTotp?: PendingTotpCredential | null;
  totpUsed?: boolean;
  passkeyUsed?: boolean;
}

export interface ReauthTicketRecord {
  userId: string;
  sessionId: string;
  endpointId: string;
  purpose: string;
  method: ReauthMethod;
  authVersion: string;
  context: ReauthTicketContext;
}

type PasskeyRow = {
  id: string;
  user_id: string;
  rp_id: string;
  public_key: Buffer;
  counter: number;
  ciphertext: string;
  nonce: string;
};

const flowLifetimeMs = 3 * 60_000;
const onboardingLifetimeMs = 15 * 60_000;

function ticketLifetimeMs(purpose: ReauthPurpose) {
  return purpose === "recovery-key.set" || purpose === "password.change" ? 10 * 60_000 : 5 * 60_000;
}

export function registerReauthRoutes(
  app: FastifyInstance,
  { db, config, sessionService, totpService }: {
    db: AppDatabase;
    config: ServerConfig;
    sessionService: SessionService;
    totpService: TotpService;
  }
) {
  const { authenticate, browserHash } = sessionService;
  const rate = { rateLimit: { max: 20, timeWindow: "5 minutes" } };
  const authenticated = { preHandler: authenticate, config: rate };
  const passkeyRejected = { error: "Passkey verification failed", code: "PASSKEY_VERIFICATION_FAILED" };
  const ticketExpired = { error: "Verification expired", code: "REAUTH_EXPIRED" };

  const rpFor = (request: FastifyRequest) => {
    const rp = passkeyOrigin(config, request);
    return request.headers.origin === rp?.origin ? rp : undefined;
  };

  function accountState(request: FastifyRequest): AccountState | undefined {
    const userId = request.sessionUser?.id;
    const sessionId = request.sessionContext?.id;
    if (!userId || !sessionId) return undefined;
    const row = db.prepare(`
      SELECT u.id, u.username, u.display_name, u.auth_salt, u.auth_hash, u.envelope_version, u.envelope_context,
        t.credential_id
      FROM users u
      JOIN sessions s ON s.user_id = u.id
      JOIN trusted_endpoints e ON e.endpoint_id = s.endpoint_id AND e.user_id = u.id
      LEFT JOIN auth_totp t ON t.user_id = u.id
      WHERE u.id = ? AND u.disabled = 0 AND s.session_id = ?
        AND s.revoked_at IS NULL AND s.expires_at > ? AND e.revoked_at IS NULL
    `).get(userId, sessionId, new Date().toISOString()) as {
      id: string; username: string; display_name: string; auth_salt: string; auth_hash: string;
      envelope_version: 1 | 2; envelope_context: string | null; credential_id: string | null;
    } | undefined;
    if (!row) return undefined;
    const envelopeBinding = {
      version: row.envelope_version,
      context: row.envelope_version === 2 && row.envelope_context ? row.envelope_context : row.username
    };
    const version = hashToken(JSON.stringify([row.auth_hash, envelopeBinding, row.credential_id]));
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      authSalt: row.auth_salt,
      authHash: row.auth_hash,
      envelopeVersion: row.envelope_version,
      envelopeContext: row.envelope_context,
      envelopeBinding,
      totpCredentialId: row.credential_id,
      version
    };
  }

  function issueTicket(
    userId: string,
    sessionId: string,
    endpointId: string,
    purpose: ReauthPurpose | "onboarding",
    method: ReauthMethod,
    authVersion: string,
    context: ReauthTicketContext = {},
    lifetimeMs?: number
  ) {
    const id = createSessionToken();
    const now = Date.now();
    db.prepare("DELETE FROM account_reauth_tickets WHERE expires_at <= ?").run(new Date(now).toISOString());
    const ttl = lifetimeMs ?? (purpose === "onboarding" ? onboardingLifetimeMs : ticketLifetimeMs(purpose));
    db.prepare(`
      INSERT INTO account_reauth_tickets (id_hash, user_id, session_id, endpoint_id, purpose, method, auth_version, context, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      hashToken(id),
      userId,
      sessionId,
      endpointId,
      purpose,
      method,
      authVersion,
      JSON.stringify(context),
      new Date(now + ttl).toISOString()
    );
    return id;
  }

  function issueOnboarding(userId: string, sessionId: string, endpointId: string) {
    const row = db.prepare(`
      SELECT u.username, u.auth_hash, u.envelope_version, u.envelope_context, t.credential_id
      FROM users u LEFT JOIN auth_totp t ON t.user_id = u.id
      WHERE u.id = ? AND u.disabled = 0
    `).get(userId) as {
      username: string; auth_hash: string; envelope_version: 1 | 2;
      envelope_context: string | null; credential_id: string | null;
    } | undefined;
    if (!row) return undefined;
    const binding = {
      version: row.envelope_version,
      context: row.envelope_version === 2 && row.envelope_context ? row.envelope_context : row.username
    };
    const version = hashToken(JSON.stringify([row.auth_hash, binding, row.credential_id]));
    return issueTicket(userId, sessionId, endpointId, "onboarding", "onboarding", version, {
      totpUsed: false,
      passkeyUsed: false
    }, onboardingLifetimeMs);
  }

  function readTicket(
    request: FastifyRequest,
    ticket: string,
    allowedPurposes: ReauthPurpose | readonly ReauthPurpose[]
  ): { record: ReauthTicketRecord; state: AccountState } | undefined {
    const state = accountState(request);
    if (!state) return undefined;
    const purposes = Array.isArray(allowedPurposes) ? allowedPurposes : [allowedPurposes];
    const row = db.prepare(`
      SELECT user_id, session_id, endpoint_id, purpose, method, auth_version, context
      FROM account_reauth_tickets
      WHERE id_hash = ? AND user_id = ? AND session_id = ? AND endpoint_id = ? AND expires_at > ?
    `).get(
      hashToken(ticket),
      state.id,
      request.sessionContext!.id,
      request.sessionContext!.endpointId,
      new Date().toISOString()
    ) as {
      user_id: string; session_id: string; endpoint_id: string; purpose: string;
      method: ReauthMethod; auth_version: string; context: string;
    } | undefined;
    if (!row || !purposes.includes(row.purpose as ReauthPurpose) || row.auth_version !== state.version) return undefined;
    return {
      state,
      record: {
        userId: row.user_id,
        sessionId: row.session_id,
        endpointId: row.endpoint_id,
        purpose: row.purpose,
        method: row.method,
        authVersion: row.auth_version,
        context: JSON.parse(row.context) as ReauthTicketContext
      }
    };
  }

  function updateContext(ticket: string, nextContext: ReauthTicketContext): boolean {
    return db.prepare(`
      UPDATE account_reauth_tickets SET context = ? WHERE id_hash = ? AND expires_at > ?
    `).run(JSON.stringify(nextContext), hashToken(ticket), new Date().toISOString()).changes === 1;
  }

  function consumeTicket(
    request: FastifyRequest,
    ticket: string,
    allowedPurposes: ReauthPurpose | readonly ReauthPurpose[]
  ): { record: ReauthTicketRecord; state: AccountState } | undefined {
    const found = readTicket(request, ticket, allowedPurposes);
    if (!found) return undefined;
    const deleted = db.prepare(`
      DELETE FROM account_reauth_tickets
      WHERE id_hash = ? AND user_id = ? AND session_id = ? AND purpose = ? AND auth_version = ? AND expires_at > ?
    `).run(
      hashToken(ticket),
      found.state.id,
      request.sessionContext!.id,
      found.record.purpose,
      found.state.version,
      new Date().toISOString()
    ).changes === 1;
    return deleted ? found : undefined;
  }

  function consumeOnboardingSlot(
    request: FastifyRequest,
    ticket: string,
    slot: "totp" | "passkey"
  ): { state: AccountState } | undefined {
    const state = accountState(request);
    if (!state) return undefined;
    const row = db.prepare(`
      SELECT context, auth_version FROM account_reauth_tickets
      WHERE id_hash = ? AND user_id = ? AND session_id = ? AND endpoint_id = ? AND purpose = 'onboarding' AND expires_at > ?
    `).get(
      hashToken(ticket),
      state.id,
      request.sessionContext!.id,
      request.sessionContext!.endpointId,
      new Date().toISOString()
    ) as { context: string; auth_version: string } | undefined;
    if (!row) return undefined;
    const context = JSON.parse(row.context) as ReauthTicketContext;
    if (slot === "totp") {
      if (context.totpUsed || state.totpCredentialId) return undefined;
      context.totpUsed = true;
    } else {
      if (context.passkeyUsed) return undefined;
      context.passkeyUsed = true;
    }
    if (context.totpUsed && context.passkeyUsed) {
      db.prepare("DELETE FROM account_reauth_tickets WHERE id_hash = ?").run(hashToken(ticket));
    } else {
      db.prepare("UPDATE account_reauth_tickets SET context = ? WHERE id_hash = ?").run(JSON.stringify(context), hashToken(ticket));
    }
    return { state };
  }

  function clearUserTickets(userId: string) {
    db.prepare("DELETE FROM account_reauth_tickets WHERE user_id = ?").run(userId);
  }

  app.post("/api/account/reauth/password", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const parsed = z.object({
      purpose: purposeField,
      authSecret: secretField,
      code: factorField.optional()
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid credentials" });
    const state = accountState(request);
    if (!state || !verifyOpaqueSecret(parsed.data.authSecret, state.authSalt, state.authHash)) {
      return reply.code(401).send({ error: "Current password is incorrect", code: "CURRENT_PASSWORD_INCORRECT" });
    }
    const { purpose, code } = parsed.data;
    const currentTotp = totpService.credential(state.id);
    if (purpose === "totp.setup" && currentTotp) {
      return reply.code(409).send(totpErrors.rejected);
    }
    if ((purpose === "totp.rebind" || purpose === "totp.disable" || purpose === "totp.backup-codes") && !currentTotp) {
      return reply.code(401).send(totpErrors.expired);
    }
    const sessionId = request.sessionContext!.id;
    const rebindGrace = purpose === "totp.rebind" && currentTotp
      && totpService.rebindAllowed(state.id, sessionId, currentTotp.credential_id);

    let factor: TotpFactor | undefined;
    if (currentTotp && !rebindGrace) {
      if (!code) return reply.code(401).send(totpErrors.rejected);
      if (!totpService.chargeAttempt(state.id, currentTotp.credential_id)) {
        return reply.code(429).send(totpErrors.limited);
      }
      factor = await totpService.verifyFactor(state.id, currentTotp, code);
      if (!factor) return reply.code(401).send(totpErrors.rejected);
    }

    const ticket = db.transaction(() => {
      const latest = accountState(request);
      if (!latest || latest.version !== state.version) return undefined;
      if (currentTotp) {
        if (rebindGrace) {
          if (!totpService.rebindAllowed(state.id, sessionId, currentTotp.credential_id)) return undefined;
        } else if (!factor || !totpService.consumeFactor(state.id, currentTotp.credential_id, factor)) {
          return undefined;
        }
      }
      return issueTicket(state.id, sessionId, request.sessionContext!.endpointId, purpose, "password", state.version);
    }).immediate();

    if (!ticket) return reply.code(401).send(currentTotp ? totpErrors.rejected : { error: "Invalid credentials" });
    return { ticket, method: "password" as const, envelopeBinding: state.envelopeBinding };
  });

  app.post("/api/account/reauth/passkey/options", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const rp = rpFor(request);
    const browser = browserHash(request);
    const parsed = z.object({ purpose: purposeField }).safeParse(request.body);
    const state = accountState(request);
    if (!rp || !browser || !parsed.success || !state) return reply.code(400).send(passkeyRejected);
    const keys = db.prepare("SELECT id FROM passkeys WHERE user_id = ? AND rp_id = ?")
      .all(state.id, rp.rpId) as Array<{ id: string }>;
    if (!keys.length) return reply.code(401).send(passkeyRejected);
    const options = await generateAuthenticationOptions({
      rpID: rp.rpId,
      userVerification: "required",
      timeout: 90_000,
      allowCredentials: keys
    });
    const flow = createSessionToken();
    const now = Date.now();
    db.prepare("DELETE FROM passkey_flows WHERE expires_at <= ?").run(new Date(now).toISOString());
    db.prepare(`
      INSERT INTO passkey_flows (id_hash, purpose, origin, browser_hash, user_id, passkey_id, context, expires_at)
      VALUES (?, 'reauth', ?, ?, ?, NULL, ?, ?)
    `).run(
      hashToken(flow),
      rp.origin,
      browser,
      state.id,
      JSON.stringify({
        challenge: options.challenge,
        sessionId: request.sessionContext!.id,
        version: state.version,
        targetPurpose: parsed.data.purpose
      }),
      new Date(now + flowLifetimeMs).toISOString()
    );
    return { flow, options };
  });

  app.post("/api/account/reauth/passkey/verify", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const rp = rpFor(request);
    const browser = browserHash(request);
    const parsed = passkeyAssertion.safeParse(request.body);
    const state = accountState(request);
    if (!rp || !browser || !parsed.success || !state) return reply.code(400).send(passkeyRejected);
    const flowRow = db.prepare(`
      DELETE FROM passkey_flows
      WHERE id_hash = ? AND purpose = 'reauth' AND origin = ? AND browser_hash = ? AND expires_at > ?
      RETURNING user_id, context
    `).get(hashToken(parsed.data.flow), rp.origin, browser, new Date().toISOString()) as
      { user_id: string | null; context: string } | undefined;
    if (!flowRow || flowRow.user_id !== state.id) return reply.code(401).send(passkeyRejected);
    const flow = JSON.parse(flowRow.context) as {
      challenge: string;
      sessionId: string;
      version: string;
      targetPurpose: ReauthPurpose;
    };
    const sessionId = request.sessionContext!.id;
    if (flow.sessionId !== sessionId || flow.version !== state.version) return reply.code(401).send(passkeyRejected);

    const input = parsed.data.credential;
    const key = db.prepare("SELECT id, user_id, rp_id, public_key, counter, ciphertext, nonce FROM passkeys WHERE id = ? AND user_id = ? AND rp_id = ?")
      .get(input.id, state.id, rp.rpId) as PasskeyRow | undefined;
    if (!key || (input.response.userHandle !== undefined
      && input.response.userHandle !== Buffer.from(state.id).toString("base64url"))) {
      return reply.code(401).send(passkeyRejected);
    }
    const verified = await verifyAuthenticationResponse({
      response: input,
      expectedChallenge: flow.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpId,
      requireUserVerification: true,
      credential: { id: key.id, counter: key.counter, publicKey: Uint8Array.from(key.public_key) }
    }).catch(() => null);
    if (!verified?.verified) return reply.code(401).send(passkeyRejected);

    const ticket = db.transaction(() => {
      if (accountState(request)?.version !== state.version) return undefined;
      const advanced = db.prepare(`
        UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ? AND counter = ?
          AND EXISTS (SELECT 1 FROM users WHERE id = passkeys.user_id AND disabled = 0)
      `).run(verified.authenticationInfo.newCounter, new Date().toISOString(), key.id, key.counter).changes === 1;
      if (!advanced) return undefined;
      return issueTicket(
        state.id,
        sessionId,
        request.sessionContext!.endpointId,
        flow.targetPurpose,
        "passkey",
        state.version,
        { passkeyId: key.id, pendingTotp: null }
      );
    }).immediate();

    if (!ticket) return reply.code(401).send(passkeyRejected);
    return {
      ticket,
      method: "passkey" as const,
      envelopeBinding: state.envelopeBinding,
      ...(flow.targetPurpose === "password.change"
        ? { envelope: { ciphertext: key.ciphertext, nonce: key.nonce } }
        : {})
    };
  });

  app.post("/api/account/reauth/consume", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const parsed = z.object({
      ticket: reauthTicketField,
      purpose: z.literal("local-lock.manage")
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(ticketExpired);
    const consumed = db.transaction(() => consumeTicket(request, parsed.data.ticket, parsed.data.purpose)).immediate();
    if (!consumed) return reply.code(401).send(ticketExpired);
    return { ok: true };
  });

  app.post("/api/account/reauth/onboarding/finish", authenticated, async (request) => {
    const parsed = z.object({ ticket: reauthTicketField }).safeParse(request.body);
    if (parsed.success) {
      db.prepare(`
        DELETE FROM account_reauth_tickets
        WHERE id_hash = ? AND user_id = ? AND session_id = ? AND purpose = 'onboarding'
      `).run(hashToken(parsed.data.ticket), request.sessionUser!.id, request.sessionContext!.id);
    }
    return { ok: true };
  });

  return {
    accountState,
    issueOnboarding,
    readTicket,
    updateContext,
    consumeTicket,
    consumeOnboardingSlot,
    clearUserTickets,
    ticketExpired
  };
}

export type ReauthService = ReturnType<typeof registerReauthRoutes>;
