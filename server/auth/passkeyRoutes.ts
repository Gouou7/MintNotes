import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse
} from "@simplewebauthn/server";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { revokeApplicationConnections } from "../applications/service.js";
import type { ServerConfig } from "../config.js";
import type { AppDatabase } from "../database.js";
import { logEvent, type LogReferenceFactory } from "../logging.js";
import { createSessionToken, hashOpaqueSecret, hashToken, verifyOpaqueSecret } from "../security.js";
import type { SyncEventHub } from "../syncEvents.js";
import { revokePasswordDevices } from "./credentialRevocation.js";
import { passkeyOrigin } from "./passkeyOrigin.js";
import { passwordReplacement, replacePasswordCredentials } from "./passwordCredentials.js";
import type { SessionService } from "./sessionService.js";
import type { PendingTotpCredential, registerTotpRoutes } from "./totpRoutes.js";

const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const encoded = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/);
const commonResponse = {
  id: encoded(1400),
  rawId: encoded(1400),
  type: z.literal("public-key"),
  clientExtensionResults: z.object({}).default({})
};
const registration = z.object({
  flow: token,
  credential: z.object({
    ...commonResponse,
    response: z.object({ clientDataJSON: encoded(12_000), attestationObject: encoded(65_536) })
  }),
  envelope: z.object({ ciphertext: encoded(64).length(64), nonce: encoded(16).length(16) })
});
const assertion = z.object({
  flow: token,
  credential: z.object({
    ...commonResponse,
    response: z.object({
      clientDataJSON: encoded(12_000),
      authenticatorData: encoded(16_384),
      signature: encoded(4096),
    userHandle: encoded(86).optional()
    })
  })
});
const completion = z.object({
  ticket: token,
  grant: z.object({ id: z.string().uuid(), secret: token }).optional()
});
const registrationDetails = z.object({ name: z.string().trim().min(1).max(80), authSecret: z.string().min(20).max(1024) });
const passwordRecoveryOptions = z.object({ totp: z.enum(["replace", "disable"]) });
const passwordRecoveryCommit = passwordReplacement.extend({ ticket: token, code: z.string().regex(/^\d{6}$/).optional() });
const flowLifetimeMs = 3 * 60_000;

type PasskeyRow = {
  id: string;
  user_id: string;
  rp_id: string;
  name: string;
  public_key: Buffer;
  counter: number;
  ciphertext: string;
  nonce: string;
  created_at: string;
  last_used_at: string | null;
};

type Flow<T> = { user_id: string | null; passkey_id: string | null; context: T };
type Purpose = "register" | "login" | "complete" | "recover-password" | "replace-password";
type PasswordRecoveryRequest = z.infer<typeof passwordRecoveryOptions> & { challenge: string; sessionId: string; version: string };
type PasswordRecoveryProof = Pick<PasswordRecoveryRequest, "sessionId" | "version"> & { totp: PendingTotpCredential | null };

export function registerPasskeyRoutes(
  app: FastifyInstance,
  { db, config, sessionService, syncEvents, logRefs, totp }: {
    db: AppDatabase; config: ServerConfig; sessionService: SessionService; syncEvents: SyncEventHub;
    logRefs: LogReferenceFactory; totp: ReturnType<typeof registerTotpRoutes>;
  }
) {
  const { authenticate, browserHash, reserveEndpoint, setSession } = sessionService;
  const rate = { rateLimit: { max: 20, timeWindow: "5 minutes" } };
  const authenticated = { preHandler: authenticate, config: rate };
  const rejected = { error: "Passkey verification failed", code: "PASSKEY_VERIFICATION_FAILED" };
  const rpFor = (request: FastifyRequest) => {
    const rp = passkeyOrigin(config, request);
    return request.headers.origin === rp?.origin ? rp : undefined;
  };

  function issue(purpose: Purpose, origin: string, browser: string, context: object, userId?: string, passkeyId?: string) {
    const id = createSessionToken();
    const now = Date.now();
    db.prepare("DELETE FROM passkey_flows WHERE expires_at <= ?").run(new Date(now).toISOString());
    db.prepare(`
      INSERT INTO passkey_flows (id_hash, purpose, origin, browser_hash, user_id, passkey_id, context, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(hashToken(id), purpose, origin, browser, userId ?? null, passkeyId ?? null,
      JSON.stringify(context), new Date(now + flowLifetimeMs).toISOString());
    return id;
  }

  function consume<T>(id: string, purpose: Purpose, origin: string, browser: string): Flow<T> | undefined {
    const row = db.prepare(`
      DELETE FROM passkey_flows WHERE id_hash = ? AND purpose = ? AND origin = ? AND browser_hash = ? AND expires_at > ?
      RETURNING user_id, passkey_id, context
    `).get(hashToken(id), purpose, origin, browser, new Date().toISOString()) as Flow<string> | undefined;
    return row && { ...row, context: JSON.parse(row.context) as T };
  }

  function readPasswordProof(id: string, origin: string, browser: string) {
    const row = db.prepare(`
      SELECT user_id, passkey_id, context FROM passkey_flows
      WHERE id_hash = ? AND purpose = 'replace-password' AND origin = ? AND browser_hash = ? AND expires_at > ?
    `).get(hashToken(id), origin, browser, new Date().toISOString()) as Flow<string> | undefined;
    return row && { ...row, context: JSON.parse(row.context) as PasswordRecoveryProof };
  }

  function passwordState(request: FastifyRequest) {
    const row = db.prepare(`
      SELECT u.id, u.username, u.auth_hash, u.envelope_version, u.envelope_context, t.credential_id
      FROM users u JOIN sessions s ON s.user_id = u.id
      JOIN trusted_endpoints e ON e.endpoint_id = s.endpoint_id AND e.user_id = u.id
      LEFT JOIN auth_totp t ON t.user_id = u.id
      WHERE u.id = ? AND u.disabled = 0 AND s.session_id = ?
        AND s.revoked_at IS NULL AND s.expires_at > ? AND e.revoked_at IS NULL
    `).get(request.sessionUser!.id, request.sessionContext!.id, new Date().toISOString()) as {
      id: string; username: string; auth_hash: string; envelope_version: 1 | 2;
      envelope_context: string | null; credential_id: string | null;
    } | undefined;
    if (!row) return undefined;
    const envelopeBinding = {
      version: row.envelope_version,
      context: row.envelope_version === 2 && row.envelope_context ? row.envelope_context : row.username
    };
    const version = hashToken(JSON.stringify([row.auth_hash, envelopeBinding, row.credential_id]));
    return { id: row.id, username: row.username, envelopeBinding, version };
  }

  function verifyAssertion(input: z.infer<typeof assertion>["credential"], key: PasskeyRow, challenge: string,
    rp: NonNullable<ReturnType<typeof rpFor>>) {
    return verifyAuthenticationResponse({
      response: input, expectedChallenge: challenge,
      expectedOrigin: rp.origin, expectedRPID: rp.rpId, requireUserVerification: true,
      credential: { id: key.id, counter: key.counter, publicKey: Uint8Array.from(key.public_key) }
    }).catch(() => null);
  }

  function advancePasskeyCounter(key: PasskeyRow, counter: number) {
    return db.prepare(`
      UPDATE passkeys SET counter = ? WHERE id = ? AND counter = ?
        AND EXISTS (SELECT 1 FROM users WHERE id = passkeys.user_id AND disabled = 0)
    `).run(counter, key.id, key.counter).changes === 1;
  }

  app.get("/api/account/passkeys", { preHandler: authenticate }, async (request) => {
    const rp = passkeyOrigin(config, request);
    const rows = db.prepare("SELECT id, rp_id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at")
      .all(request.sessionUser!.id) as PasskeyRow[];
    return {
      rpId: rp?.rpId,
      passkeys: rows.map((row) => ({
        id: row.id, rpId: row.rp_id, name: row.name, createdAt: row.created_at, lastUsedAt: row.last_used_at
      }))
    };
  });

  app.post("/api/auth/device/status", { preHandler: authenticate }, async (request, reply) => {
    const input = z.object({ passkeyId: encoded(1400).optional(), grantId: z.string().uuid().optional() }).safeParse(request.body);
    if (!input.success) return reply.code(400).send(rejected);
    const userId = request.sessionUser!.id;
    const { passkeyId, grantId } = input.data;
    const passkeyValid = !passkeyId || Boolean(db.prepare("SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?").get(passkeyId, userId));
    const grantValid = !grantId || Boolean(db.prepare(`
      SELECT 1 FROM device_grants g JOIN trusted_endpoints e USING (endpoint_id)
      WHERE g.grant_id = ? AND g.endpoint_id = ? AND e.user_id = ? AND e.revoked_at IS NULL AND g.expires_at > ?
    `).get(grantId, request.sessionContext!.endpointId, userId, new Date().toISOString()));
    return { passkeyValid, grantValid };
  });

  app.post("/api/account/passkeys/options", authenticated, async (request, reply) => {
    const rp = rpFor(request);
    const browser = browserHash(request);
    const body = registrationDetails.safeParse(request.body);
    if (!rp || !browser || !body.success) return reply.code(400).send(rejected);
    const user = request.sessionUser!;
    const credentials = db.prepare("SELECT auth_salt, auth_hash FROM users WHERE id = ? AND disabled = 0").get(user.id) as
      { auth_salt: string; auth_hash: string } | undefined;
    if (!credentials || !verifyOpaqueSecret(body.data.authSecret, credentials.auth_salt, credentials.auth_hash)) {
      return reply.code(401).send({ error: "Current password is incorrect" });
    }
    const existing = db.prepare("SELECT id FROM passkeys WHERE user_id = ?").all(user.id) as Array<{ id: string }>;
    if (existing.length >= 20) return reply.code(409).send(rejected);
    const options = await generateRegistrationOptions({
      rpName: "Mint Notes", rpID: rp.rpId, userID: new TextEncoder().encode(user.id),
      userName: user.username, userDisplayName: user.displayName,
      attestationType: "none", excludeCredentials: existing,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      timeout: 90_000
    });
    const flow = issue("register", rp.origin, browser, {
      challenge: options.challenge, name: body.data.name, sessionId: request.sessionContext!.id,
      authVersion: hashToken(credentials.auth_hash)
    }, user.id);
    return { flow, options };
  });

  app.post("/api/account/passkeys", authenticated, async (request, reply) => {
    const rp = rpFor(request);
    const browser = browserHash(request);
    const body = registration.safeParse(request.body);
    if (!rp || !browser || !body.success) return reply.code(400).send(rejected);
    const user = request.sessionUser!;
    const flow = consume<{ challenge: string; sessionId: string; authVersion: string; name: string }>(
      body.data.flow, "register", rp.origin, browser
    );
    if (flow?.user_id !== user.id || flow.context.sessionId !== request.sessionContext!.id) return reply.code(401).send(rejected);
    const verified = await verifyRegistrationResponse({
      response: body.data.credential, expectedChallenge: flow.context.challenge,
      expectedOrigin: rp.origin, expectedRPID: rp.rpId, requireUserVerification: true
    }).catch(() => null);
    if (!verified?.verified || !verified.registrationInfo) return reply.code(401).send(rejected);
    const { id, publicKey, counter } = verified.registrationInfo.credential;
    const stored = db.transaction(() => {
      const account = db.prepare("SELECT auth_hash FROM users WHERE id = ? AND disabled = 0").get(user.id) as
        { auth_hash: string } | undefined;
      const session = db.prepare("SELECT 1 FROM sessions WHERE session_id = ? AND revoked_at IS NULL AND expires_at > ?")
        .get(flow.context.sessionId, new Date().toISOString());
      if (!account || !session || hashToken(account.auth_hash) !== flow.context.authVersion) return false;
      const count = db.prepare("SELECT COUNT(*) AS count FROM passkeys WHERE user_id = ?").get(user.id) as { count: number };
      if (count.count >= 20) return false;
      return db.prepare(`
        INSERT INTO passkeys(id, user_id, rp_id, name, public_key, counter, ciphertext, nonce, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
      `).run(id, user.id, rp.rpId, flow.context.name, Buffer.from(publicKey), counter,
        body.data.envelope.ciphertext, body.data.envelope.nonce, new Date().toISOString()).changes === 1;
    }).immediate();
    return stored ? { id } : reply.code(409).send(rejected);
  });

  app.delete("/api/account/passkeys/:id", authenticated, async (request, reply) => {
    const input = z.object({ id: encoded(1400) }).safeParse(request.params);
    if (!input.success) return reply.code(400).send(rejected);
    const { id } = input.data;
    const userId = request.sessionUser!.id;
    const sessions = db.transaction(() => {
      if (!db.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, userId).changes) return null;
      db.prepare(`
        UPDATE trusted_endpoints SET remembered = 0
        WHERE user_id = ? AND endpoint_id IN (SELECT endpoint_id FROM device_grants WHERE passkey_id = ?)
      `).run(userId, id);
      db.prepare("DELETE FROM device_grants WHERE passkey_id = ?").run(id);
      return db.prepare(`
        UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND passkey_id = ? AND revoked_at IS NULL
        RETURNING session_id
      `).all(new Date().toISOString(), userId, id) as Array<{ session_id: string }>;
    }).immediate();
    if (!sessions) return reply.code(404).send(rejected);
    sessions.forEach(({ session_id }) => syncEvents.closeSession(session_id));
    return { ok: true };
  });

  app.post("/api/auth/passkey/options", { config: rate }, async (request, reply) => {
    const rp = rpFor(request);
    const body = z.object({ rememberDevice: z.boolean() }).safeParse(request.body);
    if (!rp || !body.success) return reply.code(400).send(rejected);
    const options = await generateAuthenticationOptions({ rpID: rp.rpId, userVerification: "required", timeout: 90_000 });
    const browser = browserHash(request, reply)!;
    return { options, flow: issue("login", rp.origin, browser, { challenge: options.challenge, rememberDevice: body.data.rememberDevice }) };
  });

  app.post("/api/auth/passkey/verify", { config: rate }, async (request, reply) => {
    const rp = rpFor(request);
    const browser = browserHash(request);
    const body = assertion.safeParse(request.body);
    if (!rp || !browser || !body.success) return reply.code(400).send(rejected);
    const flow = consume<{ challenge: string; rememberDevice: boolean }>(body.data.flow, "login", rp.origin, browser);
    const key = db.prepare(`
      SELECT p.* FROM passkeys p JOIN users u ON u.id = p.user_id
      WHERE p.id = ? AND p.rp_id = ? AND u.disabled = 0
    `).get(body.data.credential.id, rp.rpId) as PasskeyRow | undefined;
    if (!flow || !key || body.data.credential.response.userHandle !== Buffer.from(key.user_id).toString("base64url")) {
      return reply.code(401).send(rejected);
    }
    const verified = await verifyAssertion(body.data.credential, key, flow.context.challenge, rp);
    if (!verified?.verified) return reply.code(401).send(rejected);
    const endpointId = reserveEndpoint(key.user_id, browser);
    const ticket = db.transaction(() => {
      if (!advancePasskeyCounter(key, verified.authenticationInfo.newCounter)) return undefined;
      return issue("complete", rp.origin, browser, { endpointId, rememberDevice: flow.context.rememberDevice }, key.user_id, key.id);
    }).immediate();
    if (!ticket) return reply.code(401).send(rejected);
    return { ticket, endpointId, userId: key.user_id, envelope: { ciphertext: key.ciphertext, nonce: key.nonce } };
  });

  app.post("/api/auth/passkey/complete", { config: rate }, async (request, reply) => {
    const rp = rpFor(request);
    const browser = browserHash(request);
    const body = completion.safeParse(request.body);
    if (!rp || !browser || !body.success) return reply.code(400).send(rejected);
    const { ticket, grant } = body.data;
    const result = db.transaction(() => {
      const flow = consume<{ endpointId: string; rememberDevice: boolean }>(ticket, "complete", rp.origin, browser);
      if (!flow?.passkey_id || flow.context.rememberDevice !== Boolean(grant)) return undefined;
      const user = db.prepare(`
        SELECT u.id, u.username, u.display_name AS displayName, u.role
        FROM users u JOIN passkeys p ON p.user_id = u.id WHERE u.id = ? AND p.id = ? AND u.disabled = 0
      `).get(flow.user_id, flow.passkey_id);
      if (!user || (grant && db.prepare("SELECT 1 FROM device_grants WHERE grant_id = ?").get(grant.id))) return undefined;
      const session = setSession(request, reply, flow.user_id!, Boolean(grant), {
        passkeyId: flow.passkey_id, endpointId: flow.context.endpointId, rememberedGrant: grant
      });
      db.prepare("UPDATE passkeys SET last_used_at = ? WHERE id = ?").run(new Date().toISOString(), flow.passkey_id);
      return { ...session, user, grantId: grant?.id };
    }).immediate();
    return result ?? reply.code(401).send(rejected);
  });

  app.post("/api/account/passkeys/password-recovery/options", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const rp = rpFor(request);
    const browser = browserHash(request);
    const body = passwordRecoveryOptions.safeParse(request.body);
    const state = passwordState(request);
    if (!rp || !browser || !body.success || !state) return reply.code(400).send(rejected);
    if (body.data.totp === "replace" && !totp.available) {
      return reply.code(503).send({ error: "Verification unavailable", code: "TOTP_UNAVAILABLE" });
    }
    const keys = db.prepare("SELECT id FROM passkeys WHERE user_id = ? AND rp_id = ?")
      .all(state.id, rp.rpId) as Array<{ id: string }>;
    if (!keys.length) return reply.code(401).send(rejected);
    const options = await generateAuthenticationOptions({
      rpID: rp.rpId, userVerification: "required", timeout: 90_000, allowCredentials: keys
    });
    const flow = issue("recover-password", rp.origin, browser, {
      challenge: options.challenge, sessionId: request.sessionContext!.id, version: state.version, totp: body.data.totp
    } satisfies PasswordRecoveryRequest, state.id);
    return { flow, options };
  });

  app.post("/api/account/passkeys/password-recovery/verify", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const rp = rpFor(request);
    const browser = browserHash(request);
    const body = assertion.safeParse(request.body);
    const state = passwordState(request);
    if (!rp || !browser || !body.success || !state) return reply.code(400).send(rejected);
    const flow = consume<PasswordRecoveryRequest>(body.data.flow, "recover-password", rp.origin, browser);
    const sessionId = request.sessionContext!.id;
    if (!flow || flow.user_id !== state.id || flow.context.sessionId !== sessionId || flow.context.version !== state.version) {
      return reply.code(401).send(rejected);
    }
    const input = body.data.credential;
    const key = db.prepare("SELECT * FROM passkeys WHERE id = ? AND user_id = ? AND rp_id = ?")
      .get(input.id, state.id, rp.rpId) as PasskeyRow | undefined;
    if (!key || (input.response.userHandle !== undefined
      && input.response.userHandle !== Buffer.from(state.id).toString("base64url"))) return reply.code(401).send(rejected);
    const verified = await verifyAssertion(input, key, flow.context.challenge, rp);
    if (!verified?.verified) return reply.code(401).send(rejected);
    const replacement = flow.context.totp === "replace" ? await totp.provision(state) : null;
    const ticket = db.transaction(() => {
      if (passwordState(request)?.version !== state.version || !advancePasskeyCounter(key, verified.authenticationInfo.newCounter)) return;
      return issue("replace-password", rp.origin, browser, {
        sessionId, version: state.version, totp: replacement?.encrypted ?? null
      } satisfies PasswordRecoveryProof, state.id, key.id);
    }).immediate();
    if (!ticket) return reply.code(401).send(rejected);
    return {
      ticket, envelopeBinding: state.envelopeBinding, envelope: { ciphertext: key.ciphertext, nonce: key.nonce },
      setup: replacement && { secret: replacement.secret, uri: replacement.uri }
    };
  });

  app.post("/api/account/passkeys/password-recovery/complete", authenticated, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const rp = rpFor(request);
    const browser = browserHash(request);
    const body = passwordRecoveryCommit.safeParse(request.body);
    const state = passwordState(request);
    if (!rp || !browser || !body.success || !state) return reply.code(400).send(rejected);
    const { ticket, code } = body.data;
    const proof = readPasswordProof(ticket, rp.origin, browser);
    const sessionId = request.sessionContext!.id;
    const expired = { error: "Verification expired", code: "TOTP_EXPIRED" };
    if (!proof?.passkey_id || proof.user_id !== state.id || proof.context.sessionId !== sessionId
      || proof.context.version !== state.version) return reply.code(401).send(expired);
    const pending = proof.context.totp;
    const counter = pending && code ? await totp.verifyProvisionedCode(state.id, pending, code) : null;
    if (pending && counter === null) {
      return reply.code(401).send({ error: "Invalid verification code", code: "TOTP_INVALID" });
    }
    const auth = hashOpaqueSecret(body.data.newAuthSecret);
    const result = db.transaction(() => {
      if (passwordState(request)?.version !== state.version
        || !consume(ticket, "replace-password", rp.origin, browser)) return;
      replacePasswordCredentials(db, state.id, body.data, auth);
      db.prepare("DELETE FROM auth_totp_flows WHERE user_id = ?").run(state.id);
      db.prepare(`
        DELETE FROM passkey_flows WHERE user_id = ? AND purpose IN ('register', 'recover-password', 'replace-password')
      `).run(state.id);
      let backupCodes: string[] | undefined;
      if (pending && counter !== null) backupCodes = totp.bindCredential(state.id, pending, counter);
      else db.prepare("DELETE FROM auth_totp WHERE user_id = ?").run(state.id);
      revokeApplicationConnections(db, state.id);
      const revoked = revokePasswordDevices(db, state.id, sessionId);
      return { backupCodes, revoked };
    }).immediate();
    if (!result) return reply.code(401).send(expired);
    for (const { session_id } of result.revoked) syncEvents.closeSession(session_id);
    logEvent(request.log, "info", "auth.password_changed", { actorRef: logRefs.create("user", state.id) });
    return { ok: true, backupCodes: result.backupCodes };
  });
}
