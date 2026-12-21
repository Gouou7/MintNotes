import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { TOTP } from "otpauth";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { loadServerConfig } from "../config.js";
import { openDatabase } from "../database.js";
import { createSessionToken, hashToken } from "../security.js";
import { browserInject } from "./browserInject.testSupport.js";

const dirs: string[] = [];
const origin = "https://notes.example.test";
const kdfParams = { algorithm: "argon2id", opsLimit: 3, memLimit: 67_108_864, version: 1 };

function cookies(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value : value ? [value] : []).map((part) => part.split(";", 1)[0]).join("; ");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function setupFixture() {
  const directory = mkdtempSync(join(tmpdir(), "mint-recovery-test-"));
  dirs.push(directory);
  const db = openDatabase(directory);
  const app = await createApp({
    db,
    maintenance: false,
    config: { ...loadServerConfig({ TOTP_ENCRYPTION_KEY: "cd".repeat(32) }), dataDirectory: directory, appOrigin: origin }
  });
  const post = (url: string, payload: object, cookie = "") => browserInject(app, {
    method: "POST",
    url,
    headers: { origin, cookie, "x-webmd-totp": "1" },
    payload
  });
  const patch = (url: string, payload: object, cookie = "") => browserInject(app, {
    method: "PATCH",
    url,
    headers: { origin, cookie },
    payload
  });
  const get = (url: string, cookie = "") => browserInject(app, {
    method: "GET",
    url,
    headers: { origin, cookie }
  });
  const authSecret = "user-derived-auth-secret-000001";
  const reg = await post("/api/auth/register", {
    username: "alice",
    displayName: "Alice",
    authSecret,
    kdfSalt: "s".repeat(24),
    kdfParams,
    wrappedVaultKey: "v".repeat(32),
    wrappedVaultNonce: "n".repeat(24),
    envelopeVersion: 2,
    envelopeContext: "alice_context_1234567890"
  });
  expect(reg.statusCode).toBe(201);
  const body = reg.json<{ user: { id: string }; sessionId: string; endpoint: { id: string }; onboardingTicket: string }>();
  const cookie = cookies(reg.headers["set-cookie"]);
  return {
    app,
    db,
    post,
    patch,
    get,
    authSecret,
    cookie,
    userId: body.user.id,
    sessionId: body.sessionId,
    endpointId: body.endpoint.id,
    onboardingTicket: body.onboardingTicket,
    close: async () => { await app.close(); db.close(); }
  };
}

describe("opt-in recovery key, unified reauth, and account recovery", () => {
  it("keeps recovery key disabled by default and commits rotation only after confirmation", async () => {
    const f = await setupFixture();
    try {
      const initial = await f.get("/api/account/recovery-key", f.cookie);
      expect(initial.statusCode).toBe(200);
      expect(initial.json()).toEqual({ enabled: false, createdAt: null });

      // Add recovery key
      const addTicket = (await f.post("/api/account/reauth/password", {
        purpose: "recovery-key.set",
        authSecret: f.authSecret
      }, f.cookie)).json<{ ticket: string }>().ticket;
      const firstSecret = "first-recovery-auth-secret-0001";
      const added = await f.post("/api/account/recovery-key", {
        ticket: addTicket,
        recoveryAuthSecret: firstSecret,
        wrappedVaultKey: "r".repeat(32),
        wrappedVaultNonce: "m".repeat(24)
      }, f.cookie);
      expect(added.statusCode).toBe(200);
      expect(added.json()).toMatchObject({ enabled: true });
      const status = await f.get("/api/account/recovery-key", f.cookie);
      expect(status.json().enabled).toBe(true);
      expect(typeof status.json().createdAt).toBe("string");

      // Starting rotation (issuing ticket) and cancelling does NOT invalidate the existing key
      const abandonedTicket = (await f.post("/api/account/reauth/password", {
        purpose: "recovery-key.set",
        authSecret: f.authSecret
      }, f.cookie)).json<{ ticket: string }>().ticket;
      expect(abandonedTicket).toHaveLength(43);
      expect((await f.post("/api/auth/recovery/verify", {
        username: "alice",
        recoveryAuthSecret: firstSecret
      })).statusCode).toBe(200);

      // Committing rotation atomically replaces the old key
      const secondSecret = "second-recovery-auth-secret-002";
      const rotated = await f.post("/api/account/recovery-key", {
        ticket: abandonedTicket,
        recoveryAuthSecret: secondSecret,
        wrappedVaultKey: "s".repeat(32),
        wrappedVaultNonce: "t".repeat(24)
      }, f.cookie);
      expect(rotated.statusCode).toBe(200);
      expect((await f.post("/api/auth/recovery/verify", { username: "alice", recoveryAuthSecret: firstSecret })).statusCode).toBe(401);
      expect((await f.post("/api/auth/recovery/verify", { username: "alice", recoveryAuthSecret: secondSecret })).statusCode).toBe(200);

      // Revoking removes the recovery key
      const revokeTicket = (await f.post("/api/account/reauth/password", {
        purpose: "recovery-key.revoke",
        authSecret: f.authSecret
      }, f.cookie)).json<{ ticket: string }>().ticket;
      expect((await f.post("/api/account/recovery-key/revoke", { ticket: revokeTicket }, f.cookie)).statusCode).toBe(200);
      expect((await f.get("/api/account/recovery-key", f.cookie)).json()).toEqual({ enabled: false, createdAt: null });
      expect((await f.post("/api/auth/recovery/verify", { username: "alice", recoveryAuthSecret: secondSecret })).statusCode).toBe(401);
    } finally {
      await f.close();
    }
  });

  it("enforces TOTP during password reauth for sensitive actions and allows passkey reauth to manage TOTP and passkeys", async () => {
    const f = await setupFixture();
    try {
      // Onboarding ticket allows enabling TOTP without re-entering password
      const totpSetup = await f.post("/api/account/totp/setup", { onboardingTicket: f.onboardingTicket }, f.cookie);
      expect(totpSetup.statusCode).toBe(200);
      const { ticket: setupTicket, secret } = totpSetup.json<{ ticket: string; secret: string }>();
      const confirmed = await f.post("/api/account/totp/confirm", {
        ticket: setupTicket,
        code: TOTP.generate({ secret })
      }, f.cookie);
      expect(confirmed.statusCode).toBe(200);
      const backupCodes = confirmed.json<{ backupCodes: string[] }>().backupCodes;

      // With TOTP enabled, password reauth without code MUST fail for password.change, passkey.add, passkey.revoke, local-lock.manage, recovery-key.set
      for (const purpose of ["password.change", "passkey.add", "passkey.revoke", "local-lock.manage", "recovery-key.set", "totp.disable"]) {
        expect((await f.post("/api/account/reauth/password", { purpose, authSecret: f.authSecret }, f.cookie)).statusCode).toBe(401);
      }

      // With backup code, local-lock.manage reauth succeeds and can be consumed once
      const lockTicket = (await f.post("/api/account/reauth/password", {
        purpose: "local-lock.manage",
        authSecret: f.authSecret,
        code: backupCodes[0]
      }, f.cookie)).json<{ ticket: string }>().ticket;
      expect((await f.post("/api/account/reauth/consume", { ticket: lockTicket, purpose: "local-lock.manage" }, f.cookie)).statusCode).toBe(200);
      expect((await f.post("/api/account/reauth/consume", { ticket: lockTicket, purpose: "local-lock.manage" }, f.cookie)).statusCode).toBe(401);

      // Insert a passkey and verify GET /api/account/passkeys returns its envelope for same rpId
      const keyId = "passkey-one";
      f.db.prepare(`
        INSERT INTO passkeys(id, user_id, rp_id, name, public_key, counter, ciphertext, nonce, created_at)
        VALUES (?, ?, 'notes.example.test', 'MacBook', ?, 0, 'enc-envelope', 'enc-nonce', ?)
      `).run(keyId, f.userId, Buffer.from([1]), new Date().toISOString());
      const listed = await f.get("/api/account/passkeys", f.cookie);
      expect(listed.statusCode).toBe(200);
      expect(listed.json().passkeys[0]).toMatchObject({
        id: keyId,
        envelope: { ciphertext: "enc-envelope", nonce: "enc-nonce" }
      });

      // Revoking a passkey requires a valid passkey.revoke ticket
      expect((await f.post(`/api/account/passkeys/${keyId}/revoke`, { ticket: "z".repeat(43) }, f.cookie)).statusCode).toBe(401);
      // Rename passkey succeeds for owner, rejects blank names, and rejects unknown IDs
      expect((await f.patch(`/api/account/passkeys/${keyId}`, { name: "   " }, f.cookie)).statusCode).toBe(400);
      expect((await f.patch("/api/account/passkeys/missing-key", { name: "Renamed" }, f.cookie)).statusCode).toBe(404);
      const renamed = await f.patch(`/api/account/passkeys/${keyId}`, { name: "  MacBook Touch ID  " }, f.cookie);
      expect(renamed.statusCode).toBe(200);
      expect(renamed.json()).toEqual({ id: keyId, name: "MacBook Touch ID" });
      const afterRename = await f.get("/api/account/passkeys", f.cookie);
      expect(afterRename.json<{ passkeys: Array<{ id: string; name: string }> }>().passkeys).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: keyId, name: "MacBook Touch ID" })])
      );
      const revokePasskeyTicket = (await f.post("/api/account/reauth/password", {
        purpose: "passkey.revoke",
        authSecret: f.authSecret,
        code: backupCodes[1]
      }, f.cookie)).json<{ ticket: string }>().ticket;
      expect((await f.post(`/api/account/passkeys/${keyId}/revoke`, { ticket: revokePasskeyTicket }, f.cookie)).statusCode).toBe(200);

      // Passkey reauth ticket can disable TOTP directly
      const state = f.db.prepare(`
        SELECT u.auth_hash, u.envelope_version, u.envelope_context, t.credential_id
        FROM users u JOIN auth_totp t ON t.user_id = u.id WHERE u.id = ?
      `).get(f.userId) as { auth_hash: string; envelope_version: 1 | 2; envelope_context: string; credential_id: string };
      const version = hashToken(JSON.stringify([state.auth_hash, { version: state.envelope_version, context: state.envelope_context }, state.credential_id]));
      const passkeyDisableTicket = createSessionToken();
      f.db.prepare(`
        INSERT INTO account_reauth_tickets (id_hash, user_id, session_id, endpoint_id, purpose, method, auth_version, context, expires_at)
        VALUES (?, ?, ?, ?, 'totp.disable', 'passkey', ?, '{}', ?)
      `).run(hashToken(passkeyDisableTicket), f.userId, f.sessionId, f.endpointId, version, new Date(Date.now() + 60_000).toISOString());
      expect((await f.post("/api/account/totp/disable", { ticket: passkeyDisableTicket }, f.cookie)).statusCode).toBe(200);
      expect((await f.get("/api/account/totp", f.cookie)).json().enabled).toBe(false);
    } finally {
      await f.close();
    }
  });

  it("revokes passkeys, TOTP, sessions, and remembered devices on recovery while keeping recovery key valid", async () => {
    const f = await setupFixture();
    try {
      const recoverySecret = "long-lived-recovery-secret-0001";
      const addTicket = (await f.post("/api/account/reauth/password", {
        purpose: "recovery-key.set",
        authSecret: f.authSecret
      }, f.cookie)).json<{ ticket: string }>().ticket;
      expect((await f.post("/api/account/recovery-key", {
        ticket: addTicket,
        recoveryAuthSecret: recoverySecret,
        wrappedVaultKey: "r".repeat(32),
        wrappedVaultNonce: "m".repeat(24)
      }, f.cookie)).statusCode).toBe(200);

      f.db.prepare(`
        INSERT INTO passkeys(id, user_id, rp_id, name, public_key, counter, ciphertext, nonce, created_at)
        VALUES ('pk-1', ?, 'notes.example.test', 'Phone', ?, 0, 'env', 'non', ?)
      `).run(f.userId, Buffer.from([1]), new Date().toISOString());

      const verified = await f.post("/api/auth/recovery/verify", { username: "alice", recoveryAuthSecret: recoverySecret });
      expect(verified.statusCode).toBe(200);
      const recoveryCookie = cookies(verified.headers["set-cookie"]);
      const completed = await f.post("/api/auth/recovery/complete", {
        ticket: verified.json<{ ticket: string }>().ticket,
        newAuthSecret: "brand-new-auth-secret-00000001",
        newKdfSalt: "x".repeat(24),
        newKdfParams: kdfParams,
        newWrappedVaultKey: "y".repeat(32),
        newWrappedVaultNonce: "z".repeat(24),
        totpMode: "disable"
      }, recoveryCookie);
      expect(completed.statusCode).toBe(200);

      expect(f.db.prepare("SELECT COUNT(*) AS count FROM passkeys WHERE user_id = ?").get(f.userId)).toEqual({ count: 0 });
      expect((await f.get("/api/auth/me", f.cookie)).statusCode).toBe(401);
      // Original recovery key remains valid after completing recovery
      expect((await f.post("/api/auth/recovery/verify", { username: "alice", recoveryAuthSecret: recoverySecret })).statusCode).toBe(200);
    } finally {
      await f.close();
    }
  });

  it("migrates a schema v9 database to v10 by dropping legacy recovery columns", () => {
    const directory = mkdtempSync(join(tmpdir(), "mint-v9-migration-"));
    dirs.push(directory);
    const dbPath = join(directory, "notes.sqlite");
    // Bootstrap a real v10 db, then simulate a v9 db containing legacy recovery columns
    const initial = openDatabase(directory);
    initial.close();
    const raw = new Database(dbPath);
    raw.exec(`
      ALTER TABLE users ADD COLUMN recovery_auth_salt TEXT NOT NULL DEFAULT 'old-salt';
      ALTER TABLE users ADD COLUMN recovery_auth_hash TEXT NOT NULL DEFAULT 'old-hash';
      ALTER TABLE users ADD COLUMN recovery_wrapped_vault_key TEXT NOT NULL DEFAULT 'old-key';
      ALTER TABLE users ADD COLUMN recovery_wrapped_vault_nonce TEXT NOT NULL DEFAULT 'old-nonce';
      DROP TABLE account_recovery_keys;
      DROP TABLE account_recovery_flows;
      DROP TABLE account_reauth_tickets;
      INSERT INTO users (
        id, username, display_name, role, auth_salt, auth_hash, kdf_salt, kdf_params,
        wrapped_vault_key, wrapped_vault_nonce, recovery_auth_salt, recovery_auth_hash,
        recovery_wrapped_vault_key, recovery_wrapped_vault_nonce, created_at
      ) VALUES ('u1', 'legacy', 'Legacy', 'admin', 'a', 'b', 'c', '{}', 'd', 'e', 'old-s', 'old-h', 'old-k', 'old-n', '2026-01-01T00:00:00.000Z');
      PRAGMA user_version = 9;
    `);
    raw.close();

    const migrationSteps: Array<Record<string, unknown>> = [];
    const upgraded = openDatabase(directory, (step) => { migrationSteps.push(step); });
    try {
      expect(Number(upgraded.pragma("user_version", { simple: true }))).toBe(10);
      expect(migrationSteps).toEqual([
        { phase: "database_open" },
        { phase: "migration_backup", fromSchema: 9, toSchema: 10 },
        { phase: "migration_apply", fromSchema: 9, toSchema: 10 },
        { phase: "database_ready", schemaVersion: 10, fromSchema: 9, migrated: true }
      ]);
      const columns = (upgraded.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map((c) => c.name);
      expect(columns).not.toContain("recovery_auth_salt");
      expect(columns).not.toContain("recovery_auth_hash");
      expect(columns).not.toContain("recovery_wrapped_vault_key");
      expect(columns).not.toContain("recovery_wrapped_vault_nonce");
      expect(upgraded.prepare("SELECT username FROM users WHERE id = 'u1'").get()).toEqual({ username: "legacy" });
      expect(upgraded.prepare("SELECT COUNT(*) AS count FROM account_recovery_keys").get()).toEqual({ count: 0 });
    } finally {
      upgraded.close();
    }
    const reopenSteps: Array<Record<string, unknown>> = [];
    const reopened = openDatabase(directory, (step) => { reopenSteps.push(step); });
    try {
      expect(reopenSteps).toEqual([
        { phase: "database_open" },
        { phase: "database_ready", schemaVersion: 10, migrated: false }
      ]);
    } finally {
      reopened.close();
    }
  });
});
