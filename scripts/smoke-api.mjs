import { operationId } from "../packages/application-client/dist/index.js";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { smokeServerDiagnostics } from "./smoke-server-diagnostics.mjs";

const nativeFetch = globalThis.fetch;
const leases = new Map();
const sessions = new Map();
let attachmentOwner = "";
async function request(url, init = {}) {
  const headers = new Headers(init.headers);
  headers.set("X-WebMD-Protocol", "3");
  headers.set("X-WebMD-Browser", "1");
  const cookie = headers.get("Cookie");
  const context = cookie && sessions.get(cookie.match(/webmd_session=([^;]+)/)?.[1]);
  if (context) headers.set("X-WebMD-Session", context);
  if (cookie && ["PUT", "POST", "DELETE"].includes(init.method) && /\/api\/(?:objects|attachments|notes)\/|\/api\/account\/note-history/.test(String(url))) {
    if (!leases.has(cookie)) {
      const status = await nativeFetch(`${baseUrl}/api/sync/status`, { headers: { Cookie: cookie, "X-WebMD-Protocol": "3", "X-WebMD-Session": context } });
      if (status.ok) leases.set(cookie, await status.json());
    }
    const sync = leases.get(cookie);
    if (sync) {
      headers.set("X-WebMD-Sync-Lease", sync.lease);
      headers.set("X-WebMD-Sync-Epoch", sync.epoch);
    }
  }
  const response = await nativeFetch(url, { ...init, headers });
  const issued = responseCookies(response).webmd_session;
  if (issued && response.ok) {
    const { sessionId } = await response.clone().json();
    if (sessionId) sessions.set(issued, sessionId);
  }
  return response;
}

const dataDirectory = await mkdtemp(join(tmpdir(), "mint-notes-smoke-"));
const port = 8790;
const baseUrl = `http://127.0.0.1:${port}`;
const useIpc = process.platform === "win32";
const serverArgs = useIpc ? ["--input-type=module", "-e", `
  process.once("message", () => { process.emit("SIGTERM"); process.disconnect(); });
  await import("./server-dist/index.js");
`] : ["server-dist/index.js"];
const server = spawn(process.execPath, serverArgs, {
  cwd: process.cwd(),
  env: {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    MINT_NOTES_SMOKE_STORAGE_PATH: dataDirectory,
    ALLOW_REGISTRATION: "true",
    NODE_ENV: "development"
  },
  stdio: ["ignore", "ignore", "pipe", ...(useIpc ? ["ipc"] : [])]
});

let serverError = "";
server.stderr.on("data", (chunk) => { serverError += chunk.toString(); });
const serverClosed = once(server, "close");

async function stopServer() {
  if (server.exitCode !== null || server.signalCode !== null) return serverClosed;
  const timeout = setTimeout(() => server.kill("SIGKILL"), 5000);
  try {
    if (useIpc) server.send("stop");
    else server.kill("SIGTERM");
    return await serverClosed;
  } finally {
    clearTimeout(timeout);
  }
}

async function waitUntilReady() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await request(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // The child process is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Server did not become ready. ${serverError}`);
}

function responseCookies(response) {
  const values = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [response.headers.get("set-cookie")].filter(Boolean);
  return Object.fromEntries(values.map((value) => value.split(";", 1)[0].split(/=(.*)/s).slice(0, 2)));
}

function cookieHeader(cookies) {
  return Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join("; ");
}

async function register(username, authSecret, userAgent = "Mint Notes smoke browser") {
  const response = await request(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": userAgent },
    body: JSON.stringify({
      username,
      displayName: username,
      authSecret,
      kdfSalt: "s".repeat(24),
      kdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 67108864, version: 1 },
      wrappedVaultKey: "v".repeat(32),
      wrappedVaultNonce: "n".repeat(24)
    })
  });
  if (!response.ok) throw new Error(`Registration failed: ${await response.text()}`);
  const cookies = responseCookies(response);
  const cookie = cookieHeader(cookies);
  if (!cookie.includes("webmd_session=") || !cookie.includes("webmd_endpoint=")) throw new Error("Registration did not create endpoint and session cookies");
  return { cookie, cookies, body: await response.json() };
}

async function login(username, authSecret, userAgent, existingCookies = {}, rememberDevice = false) {
  const response = await request(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": userAgent, ...(Object.keys(existingCookies).length ? { Cookie: cookieHeader(existingCookies) } : {}) },
    body: JSON.stringify({ username, authSecret, rememberDevice })
  });
  if (!response.ok) throw new Error(`Login failed: ${await response.text()}`);
  const cookies = { ...existingCookies, ...responseCookies(response) };
  const cookie = cookieHeader(cookies);
  if (!cookie.includes("webmd_session=")) throw new Error("Login did not create a session cookie");
  return { cookie, cookies, body: await response.json(), setCookies: response.headers.getSetCookie() };
}

async function putObject(account, objectId, ciphertext, objectType = "note", deleted = false, baseRevision = 0) {
  const response = await request(`${baseUrl}/api/objects/${objectId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: account.cookie },
    body: JSON.stringify({
      objectType,
      ...(objectType === "attachment" ? { ownerNoteId: attachmentOwner } : {}),
      ciphertext,
      nonce: "z".repeat(24),
      encryptionVersion: 1,
      baseRevision,
      idempotencyKey: operationId(),
      deleted
    })
  });
  if (!response.ok) throw new Error(`Object write failed: ${await response.text()}`);
}

async function pull(account) {
  const response = await request(`${baseUrl}/api/sync?since=0`, { headers: { Cookie: account.cookie } });
  if (!response.ok) throw new Error(`Sync failed: ${await response.text()}`);
  return response.json();
}

async function openSyncEvents(account, since, clientId) {
  const controller = new AbortController();
  const response = await request(`${baseUrl}/api/sync/events?since=${since}&clientId=${clientId}`, {
    headers: { Cookie: account.cookie },
    signal: controller.signal
  });
  if (!response.ok || !response.body) throw new Error(`SSE connection failed: ${await response.text()}`);
  return { controller, reader: response.body.getReader() };
}

async function waitForChangedEvent(stream, timeoutMs = 2_000) {
  const decoder = new TextDecoder();
  let buffer = "";
  const read = async () => {
    while (true) {
      const next = await stream.reader.read();
      if (next.done) return null;
      buffer += decoder.decode(next.value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const event of events) {
        if (!event.includes("event: changed")) continue;
        const data = event.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
        return data ? JSON.parse(data) : null;
      }
    }
  };
  try {
    return await Promise.race([
      read(),
      new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs))
    ]);
  } finally {
    stream.controller.abort();
  }
}

async function putChunk(account, attachmentId, marker) {
  const response = await request(`${baseUrl}/api/attachments/${attachmentId}/chunks/0`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/octet-stream",
      Cookie: account.cookie,
      "X-WebMD-Nonce": "n".repeat(24),
      "X-WebMD-Total-Chunks": "1",
      "X-WebMD-Owner-Note": attachmentOwner,
      "X-WebMD-Encryption-Version": "1",
      "X-WebMD-Idempotency-Key": operationId()
    },
    body: new TextEncoder().encode(marker)
  });
  if (!response.ok) throw new Error(`Attachment write failed: ${await response.text()}`);
}

async function getChunk(account, attachmentId) {
  const response = await request(`${baseUrl}/api/attachments/${attachmentId}/chunks/0`, { headers: { Cookie: account.cookie } });
  if (!response.ok) throw new Error(`Attachment read failed: ${await response.text()}`);
  return response.text();
}

try {
  await waitUntilReady();
  let alpha = await register("alpha", "alpha-client-derived-secret-000001", "Mozilla/5.0 (Macintosh) Safari/605.1.15");
  const alphaPhone = await login("alpha", "alpha-client-derived-secret-000001", "Mozilla/5.0 (iPhone) CriOS/125.0");
  const bravo = await register("bravo", "bravo-client-derived-secret-000002");
  const firstEndpointId = alpha.body.endpoint.id;
  alpha = await login("alpha", "alpha-client-derived-secret-000001", "Mozilla/5.0 (Macintosh) Safari/605.1.15", alpha.cookies, true);
  const initialEndpointsResponse = await request(`${baseUrl}/api/account/endpoints`, { headers: { Cookie: alpha.cookie } });
  const initialEndpoints = await initialEndpointsResponse.json();
  const otherEndpoint = initialEndpoints.endpoints.find((endpoint) => !endpoint.current && endpoint.active);
  const currentEndpoint = initialEndpoints.endpoints.find((endpoint) => endpoint.current);
  const earlyRevokeResponse = await request(`${baseUrl}/api/account/endpoints/${otherEndpoint.id}`, { method: "DELETE", headers: { Cookie: alpha.cookie } });
  const smokeDb = new Database(join(dataDirectory, "notes.sqlite"));
  smokeDb.prepare("UPDATE trusted_endpoints SET first_seen_at = ? WHERE endpoint_id = ?").run(
    new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(), currentEndpoint.id
  );
  smokeDb.close();
  const crossUserRevokeResponse = await request(`${baseUrl}/api/account/endpoints/${bravo.body.endpoint.id}`, {
    method: "DELETE",
    headers: { Cookie: alpha.cookie }
  });
  const revokeResponse = await request(`${baseUrl}/api/account/endpoints/${otherEndpoint.id}`, { method: "DELETE", headers: { Cookie: alpha.cookie } });
  const revokedDeviceResponse = await request(`${baseUrl}/api/auth/me`, { headers: { Cookie: alphaPhone.cookie } });
  const objectId = crypto.randomUUID();
  attachmentOwner = objectId;
  await putObject(alpha, objectId, "A".repeat(32));
  await putObject(bravo, objectId, "B".repeat(32));
  const attachmentId = crypto.randomUUID();
  await putChunk(alpha, attachmentId, "alpha-encrypted-chunk");
  await putChunk(bravo, attachmentId, "bravo-encrypted-chunk");
  await putObject(alpha, attachmentId, "alpha-encrypted-attachment-manifest", "attachment");
  const [syncA, syncB] = await Promise.all([pull(alpha), pull(bravo)]);
  const syncedObjectA = syncA.changes.find((change) => change.objectId === objectId);
  const syncedObjectB = syncB.changes.find((change) => change.objectId === objectId);
  const [chunkA, chunkB] = await Promise.all([getChunk(alpha, attachmentId), getChunk(bravo, attachmentId)]);
  const historyId = crypto.randomUUID();
  const historyCapturedAt = new Date(Date.now() - 60_000).toISOString();
  const historyEnvelope = {
    capturedAt: historyCapturedAt,
    captureKind: "manual",
    ciphertext: "history-ciphertext-".repeat(16),
    nonce: "h".repeat(24),
    encryptionVersion: 1,
    idempotencyKey: operationId()
  };
  const historyWrite = await request(`${baseUrl}/api/notes/${objectId}/history/${historyId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify(historyEnvelope)
  });
  const [historyListResponse, crossUserHistoryList, crossUserHistoryRead] = await Promise.all([
    request(`${baseUrl}/api/notes/${objectId}/history`, { headers: { Cookie: alpha.cookie } }),
    request(`${baseUrl}/api/notes/${objectId}/history`, { headers: { Cookie: bravo.cookie } }),
    request(`${baseUrl}/api/notes/${objectId}/history/${historyId}`, { headers: { Cookie: bravo.cookie } })
  ]);
  const historyList = await historyListResponse.json();
  const bravoHistoryList = await crossUserHistoryList.json();
  const historyRead = await request(`${baseUrl}/api/notes/${objectId}/history/${historyId}`, { headers: { Cookie: alpha.cookie } });
  const protectedHistoryId = crypto.randomUUID();
  const protectedEnvelope = {
    ...historyEnvelope,
    metadataCiphertext: "encrypted-history-metadata-".repeat(4),
    metadataNonce: "m".repeat(24),
    metadataEncryptionVersion: 1,
    protected: true,
    attachmentIds: [attachmentId],
    idempotencyKey: operationId()
  };
  const protectedHistoryWrite = await request(`${baseUrl}/api/notes/${objectId}/history/${protectedHistoryId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify(protectedEnvelope)
  });
  const protectedHistoryRename = await request(`${baseUrl}/api/notes/${objectId}/history/${protectedHistoryId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({
      metadataCiphertext: "renamed-encrypted-history-metadata-".repeat(4),
      metadataNonce: "n".repeat(24),
      metadataEncryptionVersion: 1
    })
  });
  const protectedHistoryRenameResult = await protectedHistoryRename.json();
  const protectedHistoryListResult = await request(`${baseUrl}/api/notes/${objectId}/history`, {
    headers: { Cookie: alpha.cookie }
  }).then((response) => response.json());
  const protectedHistoryReadResult = await request(`${baseUrl}/api/notes/${objectId}/history/${protectedHistoryId}`, {
    headers: { Cookie: alpha.cookie }
  }).then((response) => response.json());
  const crossUserProtectedHistoryUpdate = await request(`${baseUrl}/api/notes/${objectId}/history/${protectedHistoryId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: bravo.cookie },
    body: JSON.stringify({ protected: false })
  });
  const protectedHistoryDelete = await request(`${baseUrl}/api/notes/${objectId}/history/${protectedHistoryId}`, {
    method: "DELETE",
    headers: { Cookie: alpha.cookie }
  });
  const historyClear = await request(`${baseUrl}/api/notes/${objectId}/history`, {
    method: "DELETE",
    headers: { Cookie: alpha.cookie }
  });
  const historyClearResult = await historyClear.json();
  const protectedHistoryAfterClear = await request(`${baseUrl}/api/notes/${objectId}/history/${protectedHistoryId}`, { headers: { Cookie: alpha.cookie } });
  const clearedHistoryReplay = await request(`${baseUrl}/api/notes/${objectId}/history/${crypto.randomUUID()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ ...historyEnvelope, idempotencyKey: operationId() })
  });
  const historySettingsUpdate = await request(`${baseUrl}/api/account/note-history-settings`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ enabled: true, intervalMinutes: 30, retentionDays: 180 })
  });
  const historySettings = await historySettingsUpdate.json();
  const sourceClientId = crypto.randomUUID();
  const receiverClientId = crypto.randomUUID();
  const eventCursor = (await pull(alpha)).cursor;
  const sourceEvents = await openSyncEvents(alpha, eventCursor, sourceClientId);
  const receiverEvents = await openSyncEvents(alpha, eventCursor, receiverClientId);
  const bravoEvents = await openSyncEvents(bravo, syncB.cursor, crypto.randomUUID());
  const firstBatchObjectId = crypto.randomUUID();
  const secondBatchObjectId = crypto.randomUUID();
  const batchObjects = [firstBatchObjectId, secondBatchObjectId].map((batchObjectId, index) => ({
    objectId: batchObjectId,
    objectType: "note",
    ciphertext: String(index + 1).repeat(32),
    nonce: "b".repeat(24),
    encryptionVersion: 1,
    baseRevision: 0,
    idempotencyKey: operationId(),
    deleted: false
  }));
  const batchResponse = await request(`${baseUrl}/api/objects/batch`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: alpha.cookie,
      "X-WebMD-Sync-Client": sourceClientId
    },
    body: JSON.stringify({ objects: batchObjects })
  });
  const batchResult = await batchResponse.json();
  const receiverEvent = await waitForChangedEvent(receiverEvents);
  const [sourceEvent, crossUserEvent] = await Promise.all([
    waitForChangedEvent(sourceEvents, 400),
    waitForChangedEvent(bravoEvents, 400)
  ]);
  await putObject(alpha, attachmentId, "alpha-encrypted-attachment-manifest", "attachment", true, 1);
  const protectedAttachmentPurge = await request(`${baseUrl}/api/objects/purge`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ objects: [{ objectId: attachmentId, baseRevision: 2 }] })
  });
  const unprotectAttachmentHistory = await request(`${baseUrl}/api/notes/${objectId}/history/${protectedHistoryId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ protected: false })
  });
  const attachmentPurgeAfterUnprotect = await request(`${baseUrl}/api/objects/purge`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ objects: [{ objectId: attachmentId, baseRevision: 2 }] })
  });
  const attachmentChunkAfterPurge = await request(`${baseUrl}/api/attachments/${attachmentId}/chunks/0`, { headers: { Cookie: alpha.cookie } });
  const idempotentBatchResponse = await request(`${baseUrl}/api/objects/batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ objects: batchObjects })
  });
  const idempotentBatch = await idempotentBatchResponse.json();
  const conflictBatchResponse = await request(`${baseUrl}/api/objects/batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({
      objects: [{ ...batchObjects[0], idempotencyKey: operationId(), ciphertext: "c".repeat(32) }]
    })
  });
  const conflictBatch = await conflictBatchResponse.json();
  for (const [baseRevision, marker] of [[1, "d"], [2, "e"]]) {
    const response = await request(`${baseUrl}/api/objects/${firstBatchObjectId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
      body: JSON.stringify({
        objectType: "note",
        ciphertext: marker.repeat(32),
        nonce: "b".repeat(24),
        encryptionVersion: 1,
        baseRevision,
        idempotencyKey: operationId(),
        deleted: false
      })
    });
    if (!response.ok) throw new Error(`Repeated object update failed: ${await response.text()}`);
  }
  const compactResponse = await request(`${baseUrl}/api/sync?since=${syncA.cursor}&limit=500&compact=1`, {
    headers: { Cookie: alpha.cookie }
  });
  const compactSync = await compactResponse.json();
  const setupResponse = await request(`${baseUrl}/api/admin/account-setups`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ username: "charlie", displayName: "Charlie", expiresInHours: 72 })
  });
  const setup = await setupResponse.json();
  const activationResponse = await request(`${baseUrl}/api/auth/activate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "charlie",
      displayName: "ignored",
      activationCode: setup.activationCode,
      authSecret: "charlie-client-derived-secret-000003",
      kdfSalt: "s".repeat(24),
      kdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 67108864, version: 1 },
      wrappedVaultKey: "v".repeat(32),
      wrappedVaultNonce: "n".repeat(24)
    })
  });
  const activatedCharlie = activationResponse.ok ? await activationResponse.json() : null;
  const charlie = { cookie: cookieHeader(responseCookies(activationResponse)), body: activatedCharlie };
  const avatarEnvelope = { ciphertext: "avatar-ciphertext-".repeat(24), nonce: "a".repeat(24), encryptionVersion: 1 };
  const avatarUpdate = await request(`${baseUrl}/api/account/avatar`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify(avatarEnvelope)
  });
  const [alphaAvatarResponse, bravoAvatarResponse] = await Promise.all([
    request(`${baseUrl}/api/account/avatar`, { headers: { Cookie: alpha.cookie } }),
    request(`${baseUrl}/api/account/avatar`, { headers: { Cookie: bravo.cookie } })
  ]);
  const [alphaAvatar, bravoAvatar] = await Promise.all([alphaAvatarResponse.json(), bravoAvatarResponse.json()]);
  const reauthForRecovery = await request(`${baseUrl}/api/account/reauth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ purpose: "recovery-key.set", authSecret: "alpha-client-derived-secret-000001" })
  });
  const recoveryTicket = reauthForRecovery.ok ? (await reauthForRecovery.json()).ticket : "";
  const recoveryKeyReset = await request(`${baseUrl}/api/account/recovery-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({
      ticket: recoveryTicket,
      recoveryAuthSecret: "alpha-rotated-recovery-secret-0001",
      wrappedVaultKey: "R".repeat(32),
      wrappedVaultNonce: "N".repeat(24)
    })
  });
  const wrongRecoveryKeyReset = await request(`${baseUrl}/api/account/reauth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({
      purpose: "recovery-key.set",
      authSecret: "wrong-alpha-client-secret-0000001"
    })
  });
  const charlieObjectId = crypto.randomUUID();
  if (activationResponse.ok) await putObject(charlie, charlieObjectId, "C".repeat(32));
  const adminUsersBeforeDelete = await request(`${baseUrl}/api/admin/users`, { headers: { Cookie: alpha.cookie } });
  const managedBeforeDelete = await adminUsersBeforeDelete.json();
  const charlieUser = managedBeforeDelete.users.find((entry) => entry.username === "charlie");
  const wrongDeletePassword = await request(`${baseUrl}/api/admin/users/${charlieUser.id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ currentAuthSecret: "wrong-alpha-client-secret-0000001", confirmationUsername: "charlie" })
  });
  const selfDelete = await request(`${baseUrl}/api/admin/users/${alpha.body.user.id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ currentAuthSecret: "alpha-client-derived-secret-000001", confirmationUsername: "alpha" })
  });
  const deleteCharlie = await request(`${baseUrl}/api/admin/users/${charlieUser.id}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ currentAuthSecret: "alpha-client-derived-secret-000001", confirmationUsername: "charlie" })
  });
  const purgeId = crypto.randomUUID();
  const tombstoneResponse = await request(`${baseUrl}/api/objects/${purgeId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ objectType: "note", ciphertext: "T".repeat(32), nonce: "z".repeat(24), encryptionVersion: 1, baseRevision: 0, idempotencyKey: operationId(), deleted: true })
  });
  const purgeHistoryId = crypto.randomUUID();
  const purgeHistoryResponse = await request(`${baseUrl}/api/notes/${purgeId}/history/${purgeHistoryId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({
      ...historyEnvelope,
      capturedAt: new Date().toISOString(),
      metadataCiphertext: "purge-protected-metadata-".repeat(4),
      metadataNonce: "p".repeat(24),
      metadataEncryptionVersion: 1,
      protected: true,
      attachmentIds: [],
      idempotencyKey: operationId()
    })
  });
  const protectedPurgeResponse = await request(`${baseUrl}/api/objects/purge`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ objects: [{ objectId: purgeId, baseRevision: 1 }] })
  });
  const purgeHistoryUnprotect = await request(`${baseUrl}/api/notes/${purgeId}/history/${purgeHistoryId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ protected: false })
  });
  const purgeResponse = await request(`${baseUrl}/api/objects/purge`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ objects: [{ objectId: purgeId, baseRevision: 1 }] })
  });
  const afterPurge = await pull(alpha);
  const retentionUpdate = await request(`${baseUrl}/api/account/trash-retention`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({ days: null })
  });
  const retentionResponse = await request(`${baseUrl}/api/account/trash-retention`, { headers: { Cookie: alpha.cookie } });
  const retention = await retentionResponse.json();
  const passwordTicketResponse = await request(`${baseUrl}/api/account/reauth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({
      purpose: "password.change",
      authSecret: "alpha-client-derived-secret-000001"
    })
  });
  const passwordTicket = (await passwordTicketResponse.json()).ticket;
  const passwordChange = await request(`${baseUrl}/api/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({
      ticket: passwordTicket,
      newAuthSecret: "alpha-client-derived-secret-000099",
      newKdfSalt: "t".repeat(24),
      newKdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 67108864, version: 1 },
      newWrappedVaultKey: "x".repeat(32),
      newWrappedVaultNonce: "y".repeat(24)
    })
  });
  const usernameTicketResponse = await request(`${baseUrl}/api/account/reauth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({
      purpose: "username.change",
      authSecret: "alpha-client-derived-secret-000099"
    })
  });
  const usernameTicket = (await usernameTicketResponse.json()).ticket;
  const usernameChange = await request(`${baseUrl}/api/account/username`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: alpha.cookie },
    body: JSON.stringify({
      username: "alpha-renamed",
      ticket: usernameTicket,
      envelopeVersion: 2,
      envelopeContext: "smoke_context_1234567890",
      wrappedVaultKey: "U".repeat(32),
      wrappedVaultNonce: "V".repeat(24)
    })
  });
  const renamedLogin = await login("alpha-renamed", "alpha-client-derived-secret-000099", "Mint Notes renamed smoke browser");
  const recoveryVerifyWrong = await request(`${baseUrl}/api/auth/recovery/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alpha-renamed", recoveryAuthSecret: "wrong-recovery-secret-00000000001" })
  });
  const recoveryVerify = await request(`${baseUrl}/api/auth/recovery/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alpha-renamed", recoveryAuthSecret: "alpha-rotated-recovery-secret-0001" })
  });
  const recoveryVerifyCookies = cookieHeader(responseCookies(recoveryVerify));
  const recoveryFlowTicket = recoveryVerify.ok ? (await recoveryVerify.json()).ticket : "";
  const recoveryAfterUsernameChange = await request(`${baseUrl}/api/auth/recovery/complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: recoveryVerifyCookies },
    body: JSON.stringify({
      ticket: recoveryFlowTicket,
      newAuthSecret: "alpha-recovered-client-secret-0001",
      newKdfSalt: "u".repeat(24),
      newKdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 67108864, version: 1 },
      newWrappedVaultKey: "Y".repeat(32),
      newWrappedVaultNonce: "Z".repeat(24),
      totpMode: "disable"
    })
  });
  const oldRecoveryAfterUsernameChange = recoveryVerifyWrong;
  const result = {
    health: true,
    alphaRole: alpha.body.user.role,
    bravoRole: bravo.body.user.role,
    sameOpaqueObjectId: syncedObjectA?.objectId === syncedObjectB?.objectId,
    isolated: syncA.changes.length === 2
      && syncB.changes.length === 1
      && syncedObjectA?.ciphertext !== syncedObjectB?.ciphertext,
    attachmentIsolated: chunkA === "alpha-encrypted-chunk" && chunkB === "bravo-encrypted-chunk",
    passwordChanged: passwordChange.ok,
    usernameChanged: usernameChange.ok
      && renamedLogin.body.user.username === "alpha-renamed"
      && renamedLogin.body.wrappedVaultKey === "U".repeat(32)
      && oldRecoveryAfterUsernameChange.status === 401
      && recoveryAfterUsernameChange.ok,
    activationWorked: setupResponse.ok && activationResponse.ok,
    encryptedAvatarIsolated: avatarUpdate.ok && alphaAvatarResponse.ok && bravoAvatarResponse.ok && alphaAvatar.avatar?.ciphertext === avatarEnvelope.ciphertext && bravoAvatar.avatar === null,
    recoveryKeyResetProtected: recoveryKeyReset.ok && wrongRecoveryKeyReset.status === 401,
    userDeletionProtected: wrongDeletePassword.status === 401 && selfDelete.status === 400 && deleteCharlie.ok,
    purgePropagated: tombstoneResponse.ok && purgeResponse.ok && afterPurge.changes.some((change) => change.objectId === purgeId && change.purged),
    trashRetentionUpdated: retentionUpdate.ok && retentionResponse.ok && retention.days === null,
    noteHistoryWorked: historyWrite.ok
      && historyListResponse.ok
      && historyList.items.length === 1
      && historyRead.ok
      && crossUserHistoryList.ok
      && bravoHistoryList.items.length === 0
      && crossUserHistoryRead.status === 404,
    noteHistoryClearBarrierWorked: historyClear.ok && clearedHistoryReplay.status === 409,
    protectedHistoryWorked: protectedHistoryWrite.ok
      && protectedHistoryRenameResult.protected === true
      && crossUserProtectedHistoryUpdate.status === 404
      && protectedHistoryDelete.status === 409
      && historyClearResult.preserved === 1
      && protectedHistoryAfterClear.ok
      && !protectedHistoryListResult.items.some((item) => "name" in item)
      && !("name" in protectedHistoryReadResult),
    protectedAttachmentRetentionWorked: protectedAttachmentPurge.status === 409
      && unprotectAttachmentHistory.ok
      && attachmentPurgeAfterUnprotect.status === 409
      && attachmentChunkAfterPurge.ok,
    protectedHistoryPurgedWithNote: protectedPurgeResponse.ok && purgeHistoryUnprotect.status === 404,
    noteHistorySettingsWorked: historySettingsUpdate.ok
      && historySettings.intervalMinutes === 30
      && historySettings.retentionDays === 180
      && historySettings.quotaBytes === 256 * 1024 * 1024,
    endpointIdentityStable: initialEndpointsResponse.ok && initialEndpoints.endpoints.length === 2 && firstEndpointId === alpha.body.endpoint.id && currentEndpoint.loginCount === 2,
    endpointHistoryTracked: otherEndpoint.deviceName === "Chrome · iPhone" && currentEndpoint.remembered,
    rememberedCookiePersistent: alpha.setCookies.some((value) => value.startsWith("webmd_session=") && /Expires=/i.test(value)),
    earlySessionRevokeRejected: earlyRevokeResponse.status === 403,
    endpointRevocationIsolated: crossUserRevokeResponse.status === 404,
    matureSessionRevokeWorked: revokeResponse.ok && revokedDeviceResponse.status === 401,
    batchSyncWorked: batchResponse.ok
      && batchResult.results.every((entry) => entry.status === "accepted")
      && idempotentBatchResponse.ok
      && idempotentBatch.results.every((entry) => entry.status === "idempotent")
      && conflictBatchResponse.ok
      && conflictBatch.results[0]?.status === "conflict",
    sseReceiverNotified: receiverEvent?.cursor > eventCursor,
    sseSourceSuppressed: sourceEvent === null,
    sseCrossUserIsolated: crossUserEvent === null,
    compactPullWorked: compactResponse.ok
      && compactSync.changes.filter((change) => change.objectId === firstBatchObjectId).length === 1
      && compactSync.changes.find((change) => change.objectId === firstBatchObjectId)?.revision === 3
  };
  const verificationDb = new Database(join(dataDirectory, "notes.sqlite"), { readonly: true });
  const deletedUserRows = verificationDb.prepare("SELECT COUNT(*) AS count FROM users WHERE id = ?").get(charlieUser.id).count;
  const deletedObjectRows = verificationDb.prepare("SELECT COUNT(*) AS count FROM objects WHERE user_id = ?").get(charlieUser.id).count;
  const bravoRows = verificationDb.prepare("SELECT COUNT(*) AS count FROM users WHERE id = ?").get(bravo.body.user.id).count;
  const purgedHistoryRows = verificationDb.prepare("SELECT COUNT(*) AS count FROM note_history WHERE user_id = ? AND note_id = ?").get(alpha.body.user.id, purgeId).count;
  verificationDb.close();
  result.userDeletionCascaded = deletedUserRows === 0 && deletedObjectRows === 0 && bravoRows === 1;
  result.noteHistoryPurgedWithNote = purgeHistoryResponse.ok && purgedHistoryRows === 0;
  if (!result.isolated || !result.attachmentIsolated || !result.passwordChanged || !result.usernameChanged || !result.activationWorked || !result.encryptedAvatarIsolated || !result.recoveryKeyResetProtected || !result.userDeletionProtected || !result.userDeletionCascaded || !result.purgePropagated || !result.trashRetentionUpdated || !result.noteHistoryWorked || !result.noteHistoryClearBarrierWorked || !result.protectedHistoryWorked || !result.protectedAttachmentRetentionWorked || !result.protectedHistoryPurgedWithNote || !result.noteHistorySettingsWorked || !result.noteHistoryPurgedWithNote || !result.endpointIdentityStable || !result.endpointHistoryTracked || !result.rememberedCookiePersistent || !result.earlySessionRevokeRejected || !result.endpointRevocationIsolated || !result.matureSessionRevokeWorked || !result.batchSyncWorked || !result.sseReceiverNotified || !result.sseSourceSuppressed || !result.sseCrossUserIsolated || !result.compactPullWorked || result.alphaRole !== "admin" || result.bravoRole !== "user") {
    throw new Error(`Smoke assertions failed: ${JSON.stringify(result)}`);
  }
  const stream = await openSyncEvents(bravo, (await pull(bravo)).cursor, crypto.randomUUID());
  try {
    assert.equal((await stream.reader.read()).done, false);
    const [exitCode, signal] = await stopServer();
    assert.equal(signal, null, "An open synchronization stream prevented graceful shutdown");
    assert.equal(exitCode, 0, serverError);
    result.sseClosedOnShutdown = true;
  } finally {
    stream.controller.abort();
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  try { await stopServer(); }
  finally { await rm(dataDirectory, { recursive: true, force: true }); }
}

await smokeServerDiagnostics(port);
