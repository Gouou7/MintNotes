import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { TOTP } from "otpauth";
import { createApp } from "../app.js";
import { loadServerConfig } from "../config.js";
import { openDatabase } from "../database.js";
import { createSessionToken, hashToken } from "../security.js";
import { browserInject } from "./browserInject.testSupport.js";

const username = "totp-fixture";
const authSecret = "test-client-derived-auth-secret";
const recoveryAuthSecret = "test-client-derived-recovery-secret";
const origin = "https://notes.example.test";
const kdfParams = { algorithm: "argon2id", opsLimit: 3, memLimit: 67_108_864, version: 1 };
const login = { username, authSecret, rememberDevice: true };

function cookies(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value : value ? [value] : []).map((part) => part.split(";", 1)[0]).join("; ");
}

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "mint-totp-test-"));
  const db = openDatabase(directory);
  const app = await createApp({
    db,
    maintenance: false,
    config: { ...loadServerConfig({ TOTP_ENCRYPTION_KEY: "ab".repeat(32) }), dataDirectory: directory, appOrigin: origin }
  });
  const post = (url: string, payload: object, cookie = "", supportsTotp = true) => browserInject(app, {
    method: "POST",
    url,
    headers: { origin, cookie, ...(supportsTotp ? { "x-webmd-totp": "1" } : {}) },
    payload
  });
  const getMe = (cookie: string) => browserInject(app, { url: "/api/auth/me", headers: { origin, cookie } });
  const registered = await post("/api/auth/register", {
    username,
    displayName: "TOTP fixture",
    authSecret,
    kdfParams,
    kdfSalt: "s".repeat(24),
    wrappedVaultKey: "v".repeat(32),
    wrappedVaultNonce: "n".repeat(24)
  });
  expect(registered.statusCode).toBe(201);
  const mainCookie = cookies(registered.headers["set-cookie"]);
  const reauthPassword = async (purpose: string, session = mainCookie, code?: string) => {
    const response = await post("/api/account/reauth/password", { purpose, authSecret, ...(code ? { code } : {}) }, session);
    expect(response.statusCode).toBe(200);
    return response.json<{ ticket: string }>().ticket;
  };
  const setup = async (session = mainCookie, purpose: "totp.setup" | "totp.rebind" = "totp.setup", code?: string) => {
    const ticket = await reauthPassword(purpose, session, code);
    const response = await post("/api/account/totp/setup", { ticket }, session);
    expect(response.statusCode).toBe(200);
    return response.json<{ ticket: string; secret: string; uri: string }>();
  };
  const enable = async () => {
    const pending = await setup();
    const confirmed = await post("/api/account/totp/confirm", { ticket: pending.ticket, code: TOTP.generate({ secret: pending.secret }) }, mainCookie);
    expect(confirmed.statusCode).toBe(200);
    return { ...pending, ...confirmed.json<{ backupCodes: string[] }>() };
  };
  const addRecoveryKey = async (code?: string) => {
    const ticket = await reauthPassword("recovery-key.set", mainCookie, code);
    const response = await post("/api/account/recovery-key", {
      ticket,
      recoveryAuthSecret,
      wrappedVaultKey: "w".repeat(32),
      wrappedVaultNonce: "q".repeat(24)
    }, mainCookie);
    expect(response.statusCode).toBe(200);
  };
  const challenge = async (cookie?: string) => {
    const response = await post("/api/auth/login", login, cookie);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "totp_required" });
    expect(response.json()).not.toHaveProperty("wrappedVaultKey");
    expect(cookies(response.headers["set-cookie"])).not.toContain("webmd_session=");
    return { ticket: response.json<{ ticket: string }>().ticket, cookie: cookie ?? cookies(response.headers["set-cookie"]) };
  };
  const close = async () => {
    await app.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  };
  return { app, db, post, getMe, mainCookie, reauthPassword, enable, setup, addRecoveryKey, challenge, close, registered };
}

afterEach(() => vi.useRealTimers());

it("revokes old password device access and issues a fresh session and grant only after TOTP", async () => {
  vi.setSystemTime(new Date("2026-12-21T12:00:05Z"));
  const f = await fixture();
  try {
    const previous = await f.post("/api/auth/login", login);
    const previousCookie = cookies(previous.headers["set-cookie"]);
    const grant = { id: randomUUID(), secret: "b".repeat(43) };
    const enroll = (cookie: string) => browserInject(f.app, {
      method: "PUT", url: "/api/auth/device-grant", headers: { origin, cookie }, payload: { ...grant, authSecret }
    });
    expect((await enroll(previousCookie)).statusCode).toBe(200);
    const { secret, backupCodes, uri } = await f.enable();
    expect(uri).toContain("otpauth://totp/");
    const stored = f.db.prepare("SELECT ciphertext FROM auth_totp").pluck().get();
    expect(stored).not.toBe(secret);
    expect(f.db.prepare("SELECT code_hash FROM auth_totp_backup_codes").pluck().all()).not.toContain(backupCodes[0]);
    expect((await f.getMe(f.mainCookie)).statusCode).toBe(200);
    expect((await f.getMe(previousCookie)).statusCode).toBe(401);
    expect((await f.post("/api/auth/session/resume", grant, previousCookie)).statusCode).toBe(401);
    const legacy = await f.post("/api/auth/login", login, "", false);
    expect(legacy.statusCode).toBe(426);
    expect(legacy.headers["set-cookie"]).toBeUndefined();

    vi.setSystemTime(new Date("2026-12-21T12:00:35Z"));
    const first = await f.challenge();
    const second = await f.challenge();
    const input = { ticket: first.ticket, code: TOTP.generate({ secret }) };
    expect((await f.post("/api/auth/totp", input, second.cookie)).statusCode).toBe(401);
    expect((await f.getMe(first.cookie)).statusCode).toBe(401);
    const responses = await Promise.all([
      f.post("/api/auth/totp", input, first.cookie),
      f.post("/api/auth/totp", { ...input, ticket: second.ticket }, second.cookie)
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 401]);
    const signedIn = responses.find((response) => response.statusCode === 200)!;
    const active = cookies(signedIn.headers["set-cookie"]);
    expect((await f.getMe(active)).statusCode).toBe(200);
    expect((await enroll(active)).statusCode).toBe(200);
    expect((await f.post("/api/auth/session/resume", grant, active)).statusCode).toBe(200);
  } finally {
    await f.close();
  }
});

it("allows a consumed backup code to authorize replacement in its own session", async () => {
  const f = await fixture();
  try {
    const { backupCodes } = await f.enable();
    const pending = await f.challenge();
    const backupLogin = await f.post("/api/auth/totp", { ticket: pending.ticket, code: backupCodes[0] }, pending.cookie);
    expect(backupLogin.statusCode).toBe(200);
    const recoveryCookie = cookies(backupLogin.headers["set-cookie"]);
    const second = await f.challenge();
    expect((await f.post("/api/auth/totp", { ticket: second.ticket, code: backupCodes[0] }, second.cookie)).statusCode).toBe(401);
    // Main session without TOTP code cannot reauth for totp.rebind
    expect((await f.post("/api/account/reauth/password", { purpose: "totp.rebind", authSecret }, f.mainCookie)).statusCode).toBe(401);
    // Backup-code session can reauth for totp.rebind with password alone
    const next = await f.setup(recoveryCookie, "totp.rebind");
    const confirmed = await f.post("/api/account/totp/confirm", { ticket: next.ticket, code: TOTP.generate({ secret: next.secret }) }, recoveryCookie);
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().backupCodes).not.toContain(backupCodes[0]);
    expect((await f.post("/api/auth/totp", { ticket: second.ticket, code: backupCodes[1] }, second.cookie)).statusCode).toBe(401);
  } finally {
    await f.close();
  }
});

it("invalidates pending login challenges and replaces or disables TOTP on account recovery while keeping the recovery key valid", async () => {
  const f = await fixture();
  try {
    await f.addRecoveryKey();
    const { backupCodes } = await f.enable();
    const pending = await f.challenge();
    const verified = await f.post("/api/auth/recovery/verify", { username, recoveryAuthSecret });
    expect(verified.statusCode).toBe(200);
    const recoveryCookie = cookies(verified.headers["set-cookie"]);
    const recoveryTicket = verified.json<{ ticket: string }>().ticket;
    const totpSetup = await f.post("/api/auth/recovery/totp/setup", { ticket: recoveryTicket }, recoveryCookie);
    expect(totpSetup.statusCode).toBe(200);
    const nextSecret = totpSetup.json<{ secret: string }>().secret;
    const recovered = await f.post("/api/auth/recovery/complete", {
      ticket: recoveryTicket,
      newAuthSecret: authSecret + "-new",
      newKdfParams: kdfParams,
      newKdfSalt: "t".repeat(24),
      newWrappedVaultKey: "v".repeat(32),
      newWrappedVaultNonce: "n".repeat(24),
      totpMode: "replace",
      totpCode: TOTP.generate({ secret: nextSecret })
    }, recoveryCookie);
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json().backupCodes).toHaveLength(8);
    // Recovery ticket is strictly single-use
    expect((await f.post("/api/auth/recovery/complete", {
      ticket: recoveryTicket,
      newAuthSecret: authSecret + "-new2",
      newKdfParams: kdfParams,
      newKdfSalt: "t".repeat(24),
      newWrappedVaultKey: "v".repeat(32),
      newWrappedVaultNonce: "n".repeat(24),
      totpMode: "disable"
    }, recoveryCookie)).statusCode).toBe(401);
    // Old pending login challenge and old session are invalidated
    expect((await f.post("/api/auth/totp", { ticket: pending.ticket, code: backupCodes[0] }, pending.cookie)).statusCode).toBe(401);
    expect((await f.getMe(f.mainCookie)).statusCode).toBe(401);
    // New login requires new TOTP
    const next = await f.post("/api/auth/login", { ...login, authSecret: authSecret + "-new" });
    expect(next.json()).toMatchObject({ status: "totp_required" });
    // Original recovery key remains valid for future recovery
    expect((await f.post("/api/auth/recovery/verify", { username, recoveryAuthSecret })).statusCode).toBe(200);
  } finally {
    await f.close();
  }
});

it("applies a fresh passkey password-change ticket only to its session and preserves passkey device access", async () => {
  const f = await fixture();
  try {
    const { backupCodes } = await f.enable();
    const makePasswordSession = async (code: string) => {
      const pending = await f.challenge();
      const response = await f.post("/api/auth/totp", { ticket: pending.ticket, code }, pending.cookie);
      expect(response.statusCode).toBe(200);
      return { cookie: cookies(response.headers["set-cookie"]), ...response.json<{ sessionId: string; endpoint: { id: string } }>() };
    };
    const otherPassword = await makePasswordSession(backupCodes[0]!);
    const passkeySession = await makePasswordSession(backupCodes[1]!);
    const nextPending = await f.challenge();
    const userId = f.registered.json().user.id as string;
    const keyId = "fixture-passkey";
    const sessionId = f.registered.json().sessionId as string;
    const endpointId = f.registered.json().endpoint.id as string;
    const state = f.db.prepare(`
      SELECT u.auth_hash, t.credential_id FROM users u JOIN auth_totp t ON t.user_id = u.id WHERE u.id = ?
    `).get(userId) as { auth_hash: string; credential_id: string };
    f.db.prepare(`
      INSERT INTO passkeys(id, user_id, rp_id, name, public_key, counter, ciphertext, nonce, created_at)
      VALUES (?, ?, 'notes.example.test', 'Test key', ?, 0, 'envelope', 'nonce', ?)
    `).run(keyId, userId, Buffer.from([1]), new Date().toISOString());
    f.db.prepare("UPDATE sessions SET passkey_id = ? WHERE session_id IN (?, ?)").run(keyId, sessionId, passkeySession.sessionId);
    const grant = { id: randomUUID(), secret: "C".repeat(43) };
    f.db.prepare(`
      INSERT INTO device_grants(endpoint_id, grant_id, secret_hash, expires_at, passkey_id)
      VALUES (?, ?, ?, ?, ?)
    `).run(passkeySession.endpoint.id, grant.id, hashToken(grant.secret), new Date(Date.now() + 60_000).toISOString(), keyId);
    const ticket = createSessionToken();
    const version = hashToken(JSON.stringify([state.auth_hash, { version: 1, context: username }, state.credential_id]));
    f.db.prepare(`
      INSERT INTO account_reauth_tickets (id_hash, user_id, session_id, endpoint_id, purpose, method, auth_version, context, expires_at)
      VALUES (?, ?, ?, ?, 'password.change', 'passkey', ?, ?, ?)
    `).run(
      hashToken(ticket),
      userId,
      sessionId,
      endpointId,
      version,
      JSON.stringify({ passkeyId: keyId, pendingTotp: null }),
      new Date(Date.now() + 60_000).toISOString()
    );
    const replacement = {
      ticket,
      newAuthSecret: authSecret + "-replaced",
      newKdfSalt: "t".repeat(24),
      newKdfParams: kdfParams,
      newWrappedVaultKey: "x".repeat(32),
      newWrappedVaultNonce: "y".repeat(24),
      totpMode: "disable" as const
    };
    const complete = (cookie: string) => f.post("/api/auth/password", replacement, cookie);
    expect((await complete(passkeySession.cookie)).statusCode).toBe(401);
    expect((await complete(f.mainCookie)).statusCode).toBe(200);
    expect((await complete(f.mainCookie)).statusCode).toBe(401);
    expect((await f.getMe(otherPassword.cookie)).statusCode).toBe(401);
    expect((await f.getMe(passkeySession.cookie)).statusCode).toBe(200);
    expect((await f.post("/api/auth/session/resume", grant, passkeySession.cookie)).statusCode).toBe(200);
    expect((await f.post("/api/auth/totp", { ticket: nextPending.ticket, code: backupCodes[2] }, nextPending.cookie)).statusCode).toBe(401);
    expect((await f.post("/api/auth/login", login)).statusCode).toBe(401);
    const signedIn = await f.post("/api/auth/login", { ...login, authSecret: replacement.newAuthSecret });
    expect(signedIn.json()).toMatchObject({ wrappedVaultKey: replacement.newWrappedVaultKey });
    expect(f.db.prepare("SELECT 1 FROM auth_totp_backup_codes WHERE user_id = ?").get(userId)).toBeUndefined();
  } finally {
    await f.close();
  }
});
