import { browserInject } from "./auth/browserInject.testSupport.js";
import { operationId as newOperationId } from "@mint-notes/application-client";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./testSupport";
import { loadServerConfig } from "./config";
import { openDatabase } from "./database";
import { createBootLogger, LogReferenceFactory, safeError } from "./logging";
import { createLogOutput } from "./logOutput";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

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

function cookieHeader(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.map((value) => value.split(";", 1)[0]).join("; ");
}

describe("server logging configuration", () => {
  it("validates LOG_LEVEL and defaults it to info", () => {
    expect(loadServerConfig({ NODE_ENV: "production", APP_ORIGIN: "https://notes.example.test" }).logLevel).toBe("info");
    expect(loadServerConfig({ NODE_ENV: "development", LOG_LEVEL: "debug" }).logLevel).toBe("debug");
    expect(() => loadServerConfig({ LOG_LEVEL: "verbose" })).toThrow("Invalid LOG_LEVEL");
  });

  it("emits one sanitized fatal record at the failing step even in silent mode", () => {
    const lines: string[] = [];
    const boot = createBootLogger({ LOG_FORMAT: "json", LOG_LEVEL: "silent" }, { write: (line) => lines.push(line) });
    boot.starting();
    boot.step({ phase: "storage_lock" });
    const error = Object.assign(new Error("private data directory"), { code: "EROFS", name: "private name" });
    boot.fatal("startup", error);
    boot.fatal("shutdown", error);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      event: "server.fatal", bootId: boot.bootId, phase: "storage_lock",
      code: "STORAGE_PERMISSION_DENIED", causeCode: "EROFS", level: "fatal",
      time: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/)
    });
    expect(lines[0]).not.toMatch(/private|errorStack/);
  });

  it("defaults to pretty in both environments and validates LOG_FORMAT", () => {
    expect(loadServerConfig({ NODE_ENV: "development" }).logFormat).toBe("pretty");
    expect(loadServerConfig({ NODE_ENV: "production" }).logFormat).toBe("pretty");
    expect(loadServerConfig({ LOG_FORMAT: "json" }).logFormat).toBe("json");
    expect(() => loadServerConfig({ LOG_FORMAT: "invalid" })).toThrow("Invalid LOG_FORMAT");
  });

  it.each([
    { environment: {}, isTTY: false, color: false },
    { environment: {}, isTTY: true, color: true },
    { environment: { NO_COLOR: "1" }, isTTY: true, color: false },
    { environment: { FORCE_COLOR: "1" }, isTTY: false, color: true },
    { environment: { FORCE_COLOR: "0" }, isTTY: true, color: false },
    { environment: { FORCE_COLOR: "1", NO_COLOR: "1" }, isTTY: true, color: false }
  ])("formats one readable record with color=$color for TTY=$isTTY and $environment", ({ environment, isTTY, color }) => {
    const lines: string[] = [];
    const logged = safeError(new Error("private content"));
    createLogOutput("pretty", { write: (line) => lines.push(line), isTTY }, environment).write({
      level: "error", time: "2026-12-20T00:00:00.000Z", msg: "Request failed", event: "http.request_completed",
      requestId: "fixture-request", statusCode: 500, ...logged
    });
    const plain = lines[0].replace(/\u001b\[[\d;]+m/g, "");
    expect(plain).toMatch(/^2026-12-20T00:00:00.000Z ERROR \[http\] #fixture-request Request failed /);
    expect(plain).toContain("statusCode=500");
    expect(plain).toMatch(/\n    at server\/logging\.test\.ts:\d+:\d+/);
    expect(plain).not.toMatch(/private content|\/Users\//);
    expect(lines[0].includes("\u001b")).toBe(color);
  });

  it("creates stable process-local anonymous references", () => {
    const first = new LogReferenceFactory(Buffer.alloc(32, 1));
    const sameSecret = new LogReferenceFactory(Buffer.alloc(32, 1));
    const nextProcess = new LogReferenceFactory(Buffer.alloc(32, 2));
    const rawId = "00000000-0000-4000-8000-000000000123";
    const reference = first.create("user", rawId);
    expect(reference).toMatch(/^usr_[A-Za-z0-9_-]{12}$/);
    expect(reference).toBe(first.create("user", rawId));
    expect(reference).toBe(sameSecret.create("user", rawId));
    expect(reference).not.toBe(first.create("object", rawId));
    expect(reference).not.toBe(nextProcess.create("user", rawId));
    expect(reference).not.toContain(rawId.slice(0, 8));
  });
});

describe("HTTP and business logs", () => {
  it("logs safe route templates, severities, request IDs, and key events", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mint-notes-logging-test-"));
    temporaryDirectories.push(directory);
    const db = openDatabase(directory);
    const lines: string[] = [];
    const config = {
      ...loadServerConfig({ NODE_ENV: "production", APP_ORIGIN: "https://notes.example.test", LOG_LEVEL: "debug", LOG_FORMAT: "json" }),
      dataDirectory: directory,
      allowRegistration: true,
      appOrigin: "https://notes.example.test",
      userStorageQuotaBytes: 100
    };
    const app = await createApp({
      config,
      db,
      maintenance: false,
      bootId: "test-boot",
      logDestination: { write: (message) => lines.push(message) }
    });
    app.get("/api/test/error", async () => {
      throw new Error("controlled test failure");
    });
    app.get("/static-test", async () => ({ ok: true }));

    const health = await browserInject(app, { method: "GET", url: "/api/health" });
    expect(health.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect((await browserInject(app, { method: "GET", url: "/static-test" })).statusCode).toBe(200);
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ event: "http.request_completed", route: "/api/health", level: "debug" })
    ]);

    const secretQuery = "query-value-must-not-be-logged";
    const account = registrationBody("log-private-user");
    const registration = await browserInject(app, {
      method: "POST",
      url: `/api/auth/register?diagnostic=${secretQuery}`,
      headers: {
        origin: config.appOrigin,
        "x-request-id": "7b4ff2a0-b442-4faa-8c12-a4be88cefda8",
        cookie: "untrusted-cookie-must-not-be-logged"
      },
      payload: account
    });
    expect(registration.statusCode, registration.body).toBe(201);
    expect(registration.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(registration.headers["x-request-id"]).not.toBe("7b4ff2a0-b442-4faa-8c12-a4be88cefda8");
    const userId = registration.json().user.id as string;
    const headers = {
      origin: config.appOrigin,
      cookie: cookieHeader(registration.headers["set-cookie"])
    };
    const mismatched = await browserInject(app, { url: "/api/auth/me", headers: {
      ...headers, "x-webmd-session": "session-binding-must-not-be-logged"
    } });
    const reauth = await browserInject(app, { method: "POST", url: "/api/auth/session/resume", headers, payload: {
      id: "00000000-0000-4000-8000-000000000124", secret: "s".repeat(43)
    } });
    const oldBrowser = await app.inject({ method: "POST", url: "/api/auth/login", headers, payload: {} });
    const wrongOrigin = await browserInject(app, { method: "POST", url: "/api/auth/login", headers: {
      origin: "https://origin-private.example.test"
    }, payload: {} });
    expect(wrongOrigin.statusCode).toBe(403);
    const oldSync = await browserInject(app, { url: "/api/sync/status", headers: {
      ...headers, "x-webmd-protocol": "old-protocol-must-not-be-logged"
    } });
    expect((await browserInject(app, {
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: config.appOrigin },
      payload: {
        username: account.username,
        authSecret: "wrong-login-secret-must-not-be-logged",
        rememberDevice: false
      }
    })).statusCode).toBe(401);
    expect((await browserInject(app, {
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: config.appOrigin },
      payload: {
        username: account.username,
        authSecret: account.authSecret,
        rememberDevice: true
      }
    })).statusCode).toBe(200);

    const objectId = "00000000-0000-4000-8000-000000000123";
    const firstCiphertext = "ciphertext-value-must-not-be-logged-01";
    const writePayload = (baseRevision: number, ciphertext: string) => ({
      objectType: "note",
      ciphertext,
      nonce: "nonce-value-must-not-be-logged",
      encryptionVersion: 1,
      baseRevision,
      idempotencyKey: newOperationId(),
      deleted: false
    });
    const reconcile = await browserInject(app, {
      method: "PUT", url: `/api/objects/${objectId}`,
      headers: { ...headers, "x-webmd-sync-lease": "invalid-lease-must-not-be-logged" },
      payload: writePayload(0, firstCiphertext)
    });
    expect((await browserInject(app, {
      method: "PUT",
      url: `/api/objects/${objectId}`,
      headers,
      payload: writePayload(0, firstCiphertext)
    })).statusCode).toBe(200);
    expect((await browserInject(app, {
      method: "PUT",
      url: `/api/objects/${objectId}`,
      headers,
      payload: writePayload(0, "conflict-ciphertext-must-not-be-logged")
    })).statusCode).toBe(409);
    const batch = await browserInject(app, {
      method: "POST", url: "/api/objects/batch", headers,
      payload: { objects: [{ objectId, ...writePayload(0, "batch-conflict-value-must-not-be-logged") }] }
    });
    expect(batch.statusCode).toBe(200);
    expect((await browserInject(app, {
      method: "PUT",
      url: `/api/objects/${objectId}`,
      headers,
      payload: writePayload(1, "quota-ciphertext-must-not-be-logged".repeat(100))
    })).statusCode).toBe(413);

    expect((await browserInject(app, {
      method: "POST",
      url: "/api/admin/account-setups",
      headers,
      payload: { username: "invited-user", displayName: "Private invite", expiresInHours: 24 }
    })).statusCode).toBe(201);
    const errorResponse = await browserInject(app, { method: "GET", url: "/api/test/error" });
    expect(errorResponse.statusCode).toBe(500);

    const records = lines.flatMap((line) => line.trim() ? [JSON.parse(line)] : []);
    const completionRecords = records.filter((record) => record.event === "http.request_completed");
    expect(completionRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ route: "/api/auth/register", statusCode: 201, level: "info" }),
      expect.objectContaining({ route: "/api/objects/:objectId", statusCode: 409, level: "warn" }),
      expect.objectContaining({ route: "/api/objects/:objectId", statusCode: 413, level: "warn", reasonCode: "CONTENT_QUOTA_EXCEEDED" }),
      expect.objectContaining({ route: "/api/test/error", statusCode: 500, level: "error", errorType: "Error" }),
      expect.objectContaining({ route: "/api/objects/batch", statusCode: 200, level: "warn", outcome: "batch", conflicts: 1 })
    ]));
    expect(records.filter((record) => record.requestId === errorResponse.headers["x-request-id"])).toHaveLength(1);
    expect(records.filter((record) => record.requestId === wrongOrigin.headers["x-request-id"])).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: "security.origin_rejected", detail: "host", originMode: "configured" }),
      expect.objectContaining({ event: "http.request_completed", reasonCode: "CROSS_ORIGIN_REJECTED", statusCode: 403 })
    ]));
    for (const [response, statusCode, reasonCode] of [
      [mismatched, 409, "BROWSER_SESSION_CHANGED"],
      [reauth, 401, "DEVICE_REAUTH_REQUIRED"],
      [oldBrowser, 426, "BROWSER_UPGRADE_REQUIRED"],
      [oldSync, 426, "PROTOCOL_UPGRADE_REQUIRED"],
      [reconcile, 409, "SYNC_RECONCILE_REQUIRED"]
    ] as const) {
      expect(response.statusCode).toBe(statusCode);
      expect(completionRecords.filter((record) => record.requestId === response.headers["x-request-id"]))
        .toEqual([expect.objectContaining({ bootId: "test-boot", statusCode, reasonCode })]);
    }
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: "auth.registered", role: "admin" }),
      expect.objectContaining({ event: "auth.login_failed", reason: "invalid_credentials" }),
      expect.objectContaining({ event: "auth.login_succeeded", remembered: true }),
      expect.objectContaining({ event: "sync.object_conflict", reason: "revision" }),
      expect.objectContaining({ event: "storage.quota_rejected", resource: "objects" }),
      expect.objectContaining({ event: "admin.account_setup_created" })
    ]));
    for (const record of records.filter((entry) => entry.event?.startsWith("http."))) {
      expect(record.requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(record.durationMs === undefined || typeof record.durationMs === "number").toBe(true);
    }

    const output = lines.join("");
    for (const forbidden of [
      secretQuery,
      "origin-private.example.test",
      "7b4ff2a0-b442-4faa-8c12-a4be88cefda8",
      account.username,
      account.displayName,
      account.authSecret,
      account.recoveryAuthSecret,
      "wrong-login-secret-must-not-be-logged",
      account.wrappedVaultKey,
      "untrusted-cookie-must-not-be-logged",
      objectId,
      userId,
      firstCiphertext,
      "nonce-value-must-not-be-logged",
      "Private invite",
      "session-binding-must-not-be-logged",
      "old-protocol-must-not-be-logged",
      "invalid-lease-must-not-be-logged",
      "s".repeat(43),
      "controlled test failure"
    ]) {
      expect(output).not.toContain(forbidden);
    }

    await app.close();
    db.close();
  });
});
