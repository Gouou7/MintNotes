import { browserInject } from "./auth/browserInject.testSupport.js";
import { operationId as newOperationId } from "@mint-notes/application-client";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./testSupport";
import { loadServerConfig } from "./config";
import { openDatabase } from "./database";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function cookieHeader(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.map((value) => value.split(";", 1)[0]).join("; ");
}

function registrationBody(username: string) {
  return {
    username,
    displayName: username,
    authSecret: `${username}-client-derived-secret-000001`,
    kdfSalt: "s".repeat(24),
    kdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 67_108_864, version: 1 },
    wrappedVaultKey: "v".repeat(32),
    wrappedVaultNonce: "n".repeat(24),
    recoveryAuthSecret: `${username}-recovery-derived-secret-000001`,
    recoveryWrappedVaultKey: "w".repeat(32),
    recoveryWrappedVaultNonce: "q".repeat(24)
  };
}

describe("createApp", () => {
  it("allows HTTPS image hosts while keeping other remote resource types restricted", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mint-notes-image-csp-test-"));
    temporaryDirectories.push(directory);
    const db = openDatabase(directory);
    const config = { ...loadServerConfig({ NODE_ENV: "production", LOG_LEVEL: "silent" }), dataDirectory: directory };
    const app = await createApp({ config, db, maintenance: false });
    try {
      const response = await browserInject(app, { method: "GET", url: "/api/health" });
      expect(response.statusCode).toBe(200);
      const directives = new Map(String(response.headers["content-security-policy"])
        .split(";").map((directive) => {
          const [name, ...sources] = directive.trim().split(/\s+/);
          return [name, sources];
        }));
      expect(directives.get("img-src")).toEqual(["'self'", "data:", "blob:", "https:"]);
      expect(directives.get("default-src")).toEqual(["'self'"]);
      expect(directives.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
      expect(directives.get("connect-src")).toEqual(["'self'"]);
      expect(directives.get("font-src")).toEqual(["'self'"]);
      expect(directives.get("object-src")).toEqual(["'none'"]);
      expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
    } finally {
      await app.close();
      db.close();
    }
  });

  it.each(["notes.example.test", "notes.example.test:8443"])("supports registration, login and sync at %s with the unchanged deployment environment", async (host) => {
    const directory = mkdtempSync(join(tmpdir(), "mint-notes-default-deployment-test-"));
    temporaryDirectories.push(directory);
    const db = openDatabase(directory);
    const config = {
      ...loadServerConfig({
        ...parseEnv(readFileSync(".env.example", "utf8")),
        NODE_ENV: "production",
        LOG_LEVEL: "silent"
      }),
      dataDirectory: directory
    };
    expect(config.appOrigin).toBeUndefined();
    expect(config.trustProxy).toBe(true);
    const app = await createApp({ config, db, maintenance: false });
    try {
      const proxyHeaders = {
        host,
        origin: `https://${host}`,
        "x-forwarded-proto": "https",
        "x-forwarded-for": "192.0.2.10"
      };
      const registration = await browserInject(app, {
        method: "POST", url: "/api/auth/register", headers: proxyHeaders, payload: registrationBody("alpha")
      });
      expect(registration.statusCode).toBe(201);
      const cookies = registration.headers["set-cookie"];
      expect(Array.isArray(cookies)).toBe(true);
      for (const cookie of cookies as string[]) {
        expect(cookie).toContain("Secure");
        expect(cookie).toContain("HttpOnly");
        expect(cookie).toContain("SameSite=Strict");
      }
      const login = await browserInject(app, {
        method: "POST", url: "/api/auth/login", headers: proxyHeaders,
        payload: { username: "alpha", authSecret: registrationBody("alpha").authSecret }
      });
      expect(login.statusCode).toBe(200);
      expect(db.prepare("SELECT DISTINCT ip_address FROM trusted_endpoints").all()).toEqual([{ ip_address: "192.0.2.10" }]);
      const headers = { ...proxyHeaders, cookie: cookieHeader(login.headers["set-cookie"]) };
      const objectId = "00000000-0000-4000-8000-000000000123";
      const payload = {
        objectType: "note", ciphertext: "A".repeat(32), nonce: "z".repeat(24), encryptionVersion: 1,
        baseRevision: 0, idempotencyKey: newOperationId(), deleted: false
      };
      expect((await browserInject(app, {
        method: "PUT", url: `/api/objects/${objectId}`, headers: { ...headers, origin: "https://evil.example.test" }, payload
      })).statusCode).toBe(403);
      expect((await browserInject(app, { method: "PUT", url: `/api/objects/${objectId}`, headers, payload })).statusCode).toBe(200);
      const pull = await browserInject(app, { method: "GET", url: "/api/sync?since=0", headers });
      expect(pull.statusCode).toBe(200);
      expect(pull.json().changes).toEqual([expect.objectContaining({ objectId, ciphertext: payload.ciphertext })]);

      // Separate clients behind the same proxy retain separate login rate limits.
      const invalidLogin = (ip: string) => browserInject(app, {
        method: "POST", url: "/api/auth/login", headers: { ...proxyHeaders, "x-forwarded-for": ip },
        payload: { username: "unknown", authSecret: "invalid-client-secret-000001" }
      });
      for (let attempt = 0; attempt < 10; attempt += 1) {
        expect((await invalidLogin("192.0.2.11")).statusCode).toBe(401);
      }
      expect((await invalidLogin("192.0.2.11")).statusCode).toBe(429);
      expect((await invalidLogin("192.0.2.12")).statusCode).toBe(401);
    } finally {
      await app.close();
      db.close();
    }
  });

  it("registers security hooks and keeps object reads scoped to the authenticated account", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mint-notes-app-test-"));
    temporaryDirectories.push(directory);
    const db = openDatabase(directory);
    const config = {
      ...loadServerConfig({ NODE_ENV: "development" }),
      dataDirectory: directory,
      allowRegistration: true,
      appOrigin: "https://notes.example.test"
    };
    const app = await createApp({ config, db, maintenance: false });

    expect((await browserInject(app, { method: "GET", url: "/api/health" })).statusCode).toBe(200);
    expect((await browserInject(app, {
      method: "POST",
      url: "/api/auth/register",
      payload: registrationBody("missing-origin")
    })).statusCode).toBe(403);
    expect((await browserInject(app, {
      method: "POST",
      url: "/api/auth/register",
      headers: { origin: "https://evil.example.test" },
      payload: registrationBody("blocked")
    })).statusCode).toBe(403);

    const alphaRegistration = await browserInject(app, {
      method: "POST",
      url: "/api/auth/register",
      headers: { origin: config.appOrigin },
      payload: registrationBody("alpha")
    });
    const bravoRegistration = await browserInject(app, {
      method: "POST",
      url: "/api/auth/register",
      headers: { origin: config.appOrigin },
      payload: {
        ...registrationBody("bravo"),
        envelopeVersion: 2,
        envelopeContext: "registration_context_1234"
      }
    });
    expect(alphaRegistration.statusCode).toBe(201);
    expect(bravoRegistration.statusCode).toBe(201);
    const alphaCookie = cookieHeader(alphaRegistration.headers["set-cookie"]);
    const bravoCookie = cookieHeader(bravoRegistration.headers["set-cookie"]);
    const objectId = "00000000-0000-4000-8000-000000000123";
    const write = (cookie: string, ciphertext: string) => browserInject(app, {
      method: "PUT",
      url: `/api/objects/${objectId}`,
      headers: { cookie, origin: config.appOrigin },
      payload: {
        objectType: "note",
        ciphertext,
        nonce: "z".repeat(24),
        encryptionVersion: 1,
        baseRevision: 0,
        idempotencyKey: newOperationId(),
        deleted: false
      }
    });
    expect((await write(alphaCookie, "A".repeat(32))).statusCode).toBe(200);
    expect((await write(bravoCookie, "B".repeat(32))).statusCode).toBe(200);

    const alphaPull = await browserInject(app, { method: "GET", url: "/api/sync?since=0", headers: { cookie: alphaCookie } });
    const bravoPull = await browserInject(app, { method: "GET", url: "/api/sync?since=0", headers: { cookie: bravoCookie } });
    expect(alphaPull.json().changes).toEqual([expect.objectContaining({ objectId, ciphertext: "A".repeat(32) })]);
    expect(bravoPull.json().changes).toEqual([expect.objectContaining({ objectId, ciphertext: "B".repeat(32) })]);

    await app.close();
    db.close();
  });

  it("binds idempotency keys, validates attachment chunks, and detects a restored cursor", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mint-notes-integrity-test-"));
    temporaryDirectories.push(directory);
    const db = openDatabase(directory);
    const config = {
      ...loadServerConfig({ NODE_ENV: "development" }),
      dataDirectory: directory,
      allowRegistration: true,
      appOrigin: "https://notes.example.test"
    };
    const app = await createApp({ config, db, maintenance: false });
    const registration = await browserInject(app, {
      method: "POST",
      url: "/api/auth/register",
      headers: { origin: config.appOrigin },
      payload: registrationBody("integrity")
    });
    const cookie = cookieHeader(registration.headers["set-cookie"]);
    const idempotencyKey = newOperationId();
    const objectId = crypto.randomUUID();
    const objectPayload = {
      objectType: "note",
      ciphertext: "a".repeat(32),
      nonce: "n".repeat(24),
      encryptionVersion: 1,
      baseRevision: 0,
      idempotencyKey,
      deleted: false
    };
    const objectHeaders = { cookie, origin: config.appOrigin };
    expect((await browserInject(app, { method: "PUT", url: `/api/objects/${objectId}`, headers: objectHeaders, payload: objectPayload })).statusCode).toBe(200);
    expect((await browserInject(app, {
      method: "PUT",
      url: `/api/objects/${objectId}`,
      headers: objectHeaders,
      payload: { ...objectPayload, ciphertext: "b".repeat(32) }
    })).statusCode).toBe(409);

    const attachmentId = crypto.randomUUID();
    const chunkHeaders = {
      ...objectHeaders,
      "content-type": "application/octet-stream",
      "x-webmd-nonce": "c".repeat(24),
      "x-webmd-total-chunks": "1",
      "x-webmd-owner-note": objectId,
      "x-webmd-encryption-version": "1",
      "x-webmd-idempotency-key": newOperationId()
    };
    expect((await browserInject(app, {
      method: "PUT",
      url: `/api/attachments/${attachmentId}/chunks/1`,
      headers: chunkHeaders,
      payload: Buffer.from("ciphertext")
    })).statusCode).toBe(400);
    expect((await browserInject(app, {
      method: "PUT",
      url: `/api/attachments/${attachmentId}/chunks/0`,
      headers: chunkHeaders,
      payload: Buffer.from("ciphertext")
    })).statusCode).toBe(200);
    expect((await browserInject(app, {
      method: "PUT",
      url: `/api/attachments/${attachmentId}/chunks/0`,
      headers: chunkHeaders,
      payload: Buffer.from("different")
    })).statusCode).toBe(409);

    expect((await browserInject(app, {
      method: "PUT",
      url: `/api/objects/${attachmentId}`,
      headers: objectHeaders,
      payload: { ...objectPayload, objectType: "attachment", ownerNoteId: objectId, idempotencyKey: newOperationId() }
    })).statusCode).toBe(200);
    const historyId = crypto.randomUUID();
    const historyIdempotencyKey = newOperationId();
    const historyPayload = {
      capturedAt: "2026-08-01T00:00:00.000Z",
      captureKind: "manual",
      ciphertext: "h".repeat(32),
      nonce: "m".repeat(24),
      encryptionVersion: 1,
      metadataCiphertext: "d".repeat(32),
      metadataNonce: "e".repeat(24),
      metadataEncryptionVersion: 1,
      protected: true,
      attachmentIds: [crypto.randomUUID()],
      idempotencyKey: historyIdempotencyKey
    };
    expect((await browserInject(app, {
      method: "POST",
      url: `/api/notes/${objectId}/history/${historyId}`,
      headers: objectHeaders,
      payload: historyPayload
    })).statusCode).toBe(409);
    expect((await browserInject(app, {
      method: "POST",
      url: `/api/notes/${objectId}/history/${historyId}`,
      headers: objectHeaders,
      payload: { ...historyPayload, attachmentIds: [attachmentId] }
    })).statusCode).toBe(201);
    expect((await browserInject(app, {
      method: "POST",
      url: `/api/notes/${objectId}/history/${historyId}`,
      headers: objectHeaders,
      payload: { ...historyPayload, attachmentIds: [attachmentId], ciphertext: "x".repeat(32) }
    })).statusCode).toBe(409);

    const reset = await browserInject(app, { method: "GET", url: "/api/sync?since=999999", headers: { cookie } });
    expect(reset.json()).toMatchObject({ reset: true, hasMore: false });
    await app.close();
    db.close();
  });

  it("applies the storage quota to current state and permits non-growing replacement", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mint-notes-quota-test-"));
    temporaryDirectories.push(directory);
    const db = openDatabase(directory);
    const config = {
      ...loadServerConfig({ NODE_ENV: "development" }),
      dataDirectory: directory,
      allowRegistration: true,
      appOrigin: "https://notes.example.test",
      userStorageQuotaBytes: 100
    };
    const app = await createApp({ config, db, maintenance: false });
    const registration = await browserInject(app, { method: "POST", url: "/api/auth/register", headers: { origin: config.appOrigin }, payload: registrationBody("quota") });
    const headers = { cookie: cookieHeader(registration.headers["set-cookie"]), origin: config.appOrigin };
    const objectId = crypto.randomUUID();
    const payload = (baseRevision: number) => ({
      objectType: "note", ciphertext: "q".repeat(32), nonce: "n".repeat(24), encryptionVersion: 1,
      baseRevision, idempotencyKey: newOperationId(), deleted: false
    });
    expect((await browserInject(app, { method: "PUT", url: `/api/objects/${objectId}`, headers, payload: payload(0) })).statusCode).toBe(200);
    expect((await browserInject(app, { method: "PUT", url: `/api/objects/${objectId}`, headers, payload: payload(1) })).statusCode).toBe(200);
    expect((await browserInject(app, { method: "PUT", url: `/api/objects/${objectId}`, headers, payload: { ...payload(2), ciphertext: "q".repeat(90) } })).statusCode).toBe(413);
    await app.close();
    db.close();
  });

  it("changes a legacy username atomically and preserves password and recovery credentials", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mint-notes-username-test-"));
    temporaryDirectories.push(directory);
    const db = openDatabase(directory);
    const config = {
      ...loadServerConfig({ NODE_ENV: "development" }),
      dataDirectory: directory,
      allowRegistration: true,
      appOrigin: "https://notes.example.test"
    };
    const app = await createApp({ config, db, maintenance: false });
    const alpha = registrationBody("alpha");
    const bravo = registrationBody("bravo");
    const alphaRegistration = await browserInject(app, {
      method: "POST",
      url: "/api/auth/register",
      headers: { origin: config.appOrigin },
      payload: alpha
    });
    await browserInject(app, {
      method: "POST",
      url: "/api/auth/register",
      headers: { origin: config.appOrigin },
      payload: bravo
    });
    const alphaCookie = cookieHeader(alphaRegistration.headers["set-cookie"]);
    const otherDeviceLogin = await browserInject(app, {
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: config.appOrigin, "user-agent": "Mint Notes other device" },
      payload: { username: "alpha", authSecret: alpha.authSecret, rememberDevice: true }
    });
    const otherDeviceCookie = cookieHeader(otherDeviceLogin.headers["set-cookie"]);
    const issueUsernameTicket = async (cookie: string, authSecret = alpha.authSecret) => {
      const response = await browserInject(app, {
        method: "POST",
        url: "/api/account/reauth/password",
        headers: { cookie, origin: config.appOrigin },
        payload: { purpose: "username.change", authSecret }
      });
      return response;
    };
    const changePayload = {
      username: "renamed-alpha",
      envelopeVersion: 2,
      envelopeContext: "abcdefghijklmnopqrstuv",
      wrappedVaultKey: "x".repeat(32),
      wrappedVaultNonce: "y".repeat(24)
    };

    const conflictTicket = (await issueUsernameTicket(alphaCookie)).json<{ ticket: string }>().ticket;
    expect((await browserInject(app, {
      method: "PATCH",
      url: "/api/account/username",
      headers: { cookie: alphaCookie, origin: config.appOrigin },
      payload: { ...changePayload, username: "bravo", ticket: conflictTicket }
    })).statusCode).toBe(409);
    expect((await issueUsernameTicket(alphaCookie, "incorrect-password-secret-value")).statusCode).toBe(401);

    const changeTicket = (await issueUsernameTicket(alphaCookie)).json<{ ticket: string }>().ticket;
    const changed = await browserInject(app, {
      method: "PATCH",
      url: "/api/account/username",
      headers: { cookie: alphaCookie, origin: config.appOrigin },
      payload: { ...changePayload, ticket: changeTicket }
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().user.username).toBe("renamed-alpha");
    expect((await browserInject(app, { method: "GET", url: "/api/auth/me", headers: { cookie: otherDeviceCookie } })).statusCode).toBe(401);
    const badContextTicket = (await issueUsernameTicket(alphaCookie)).json<{ ticket: string }>().ticket;
    expect((await browserInject(app, {
      method: "PATCH",
      url: "/api/account/username",
      headers: { cookie: alphaCookie, origin: config.appOrigin },
      payload: { ...changePayload, username: "another-alpha", envelopeContext: "different_context_12345", ticket: badContextTicket }
    })).statusCode).toBe(400);
    expect((await browserInject(app, { method: "GET", url: "/api/auth/parameters/alpha" })).statusCode).toBe(404);
    const parameters = await browserInject(app, { method: "GET", url: "/api/auth/parameters/renamed-alpha" });
    expect(parameters.statusCode).toBe(200);
    expect(parameters.json()).toMatchObject({
      envelopeBinding: { version: 2, context: changePayload.envelopeContext }
    });
    expect(parameters.json()).not.toHaveProperty("recoveryWrappedVaultKey");
    expect((await browserInject(app, {
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: config.appOrigin },
      payload: { username: "alpha", authSecret: alpha.authSecret, rememberDevice: false }
    })).statusCode).toBe(401);
    const renamedLogin = await browserInject(app, {
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: config.appOrigin },
      payload: { username: "renamed-alpha", authSecret: alpha.authSecret, rememberDevice: false }
    });
    expect(renamedLogin.statusCode).toBe(200);
    expect(renamedLogin.json()).toMatchObject({
      user: { username: "renamed-alpha" },
      wrappedVaultKey: changePayload.wrappedVaultKey
    });

    await app.close();
    db.close();
  });

  it("keeps an enabled recovery key valid across a username change", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mint-notes-username-recovery-test-"));
    temporaryDirectories.push(directory);
    const db = openDatabase(directory);
    const config = {
      ...loadServerConfig({ NODE_ENV: "development" }),
      dataDirectory: directory,
      allowRegistration: true,
      appOrigin: "https://notes.example.test"
    };
    const app = await createApp({ config, db, maintenance: false });
    const account = registrationBody("delta");
    const registration = await browserInject(app, {
      method: "POST",
      url: "/api/auth/register",
      headers: { origin: config.appOrigin },
      payload: account
    });
    const cookie = cookieHeader(registration.headers["set-cookie"]);
    const recoverySecret = "delta-long-lived-recovery-secret-0001";
    const setRecoveryTicket = (await browserInject(app, {
      method: "POST",
      url: "/api/account/reauth/password",
      headers: { cookie, origin: config.appOrigin },
      payload: { purpose: "recovery-key.set", authSecret: account.authSecret }
    })).json<{ ticket: string }>().ticket;
    expect((await browserInject(app, {
      method: "POST",
      url: "/api/account/recovery-key",
      headers: { cookie, origin: config.appOrigin },
      payload: {
        ticket: setRecoveryTicket,
        recoveryAuthSecret: recoverySecret,
        wrappedVaultKey: "l".repeat(32),
        wrappedVaultNonce: "m".repeat(24)
      }
    })).statusCode).toBe(200);

    const renameTicket = (await browserInject(app, {
      method: "POST",
      url: "/api/account/reauth/password",
      headers: { cookie, origin: config.appOrigin },
      payload: { purpose: "username.change", authSecret: account.authSecret }
    })).json<{ ticket: string }>().ticket;
    const changed = await browserInject(app, {
      method: "PATCH",
      url: "/api/account/username",
      headers: { cookie, origin: config.appOrigin },
      payload: {
        username: "renamed-delta",
        ticket: renameTicket,
        envelopeVersion: 2,
        envelopeContext: "replacement_context_1234",
        wrappedVaultKey: "j".repeat(32),
        wrappedVaultNonce: "k".repeat(24)
      }
    });
    expect(changed.statusCode).toBe(200);

    const verified = await browserInject(app, {
      method: "POST",
      url: "/api/auth/recovery/verify",
      headers: { origin: config.appOrigin },
      payload: { username: "renamed-delta", recoveryAuthSecret: recoverySecret }
    });
    expect(verified.statusCode).toBe(200);
    const recoveryCookie = cookieHeader(verified.headers["set-cookie"]);
    const recovered = await browserInject(app, {
      method: "POST",
      url: "/api/auth/recovery/complete",
      headers: { cookie: recoveryCookie, origin: config.appOrigin },
      payload: {
        ticket: verified.json<{ ticket: string }>().ticket,
        newAuthSecret: "delta-new-authentication-secret-0001",
        newKdfSalt: "s".repeat(24),
        newKdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 67_108_864, version: 1 },
        newWrappedVaultKey: "n".repeat(32),
        newWrappedVaultNonce: "o".repeat(24),
        totpMode: "disable"
      }
    });
    expect(recovered.statusCode).toBe(200);

    await app.close();
    db.close();
  });
});
