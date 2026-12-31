# Application Connections

[Back to README](../README.en.md) · [System Design](system-design.en.md) · [Deployment Guide](deployment.en.md) | [简体中文](application-connections.md)

This document is for server maintainers and developers building external tools such as the OpenClaw plugin or MCP adapters. It specifies the application connection flow, server data model and authentication, bidirectional version negotiation, ciphertext APIs, and the shared client (`@mint-notes/application-client`).

> [!NOTE]
> - Security boundaries and trust model are governed by [System Design · Application Connections and Delegated Access](system-design.en.md#application-connections-and-delegated-access).
> - The OpenClaw plugin is maintained in the separate `MintNotesOpenClaw` repository; see its `README.md` for installation and configuration.

## Table of Contents

- [Connection and Authorization Flow](#connection-and-authorization-flow)
- [Directory and Module Layout](#directory-and-module-layout)
- [Credential Format and Protocol Versioning](#credential-format-and-protocol-versioning)
- [Server Architecture and Implementation](#server-architecture-and-implementation)
- [Browser Management API](#browser-management-api)
- [Native Ciphertext API](#native-ciphertext-api)
- [Shared Client Usage](#shared-client-usage)
- [Cache, Lifecycle, and Error Handling](#cache-lifecycle-and-error-handling)

---

## Connection and Authorization Flow

1. **Create a connection**: While online and unlocked in Mint Notes, open **Settings → Application Connections** and create a connection with a name, access level (read-only / read-write), idle timeout, and optional fixed expiry timestamp.
2. **Generate credentials locally**: The browser crypto Worker generates a random application key, wraps the vault key with it, and registers the derived auth secret, wrapped envelope, and expiry policy with the server.
3. **Display key once**: The full application key is displayed only once after creation succeeds. Once configured in the external tool, that tool runs independently even after the browser tab is closed, locked, or signed out.
4. **Independent sync**: The client fetches the wrapped envelope using the derived auth secret, unwraps the vault key locally, then pulls ciphertext to search, read, or edit on the device.
5. **Manage and revoke**: Connections can be revoked individually or have their expiry updated; revoked records can be hidden via **Remove**. A lost key must be revoked and recreated; inactive connections cannot be renewed, and permissions cannot be upgraded in place.

### Local MCP Integration

[`MintNotes-MCP`](https://github.com/Gouou7/MintNotes-MCP) is a separately maintained Node.js CLI launched by an Agent host over stdio. It acts as a ciphertext API client performing local sync, decryption, and search. After creating a dedicated application connection, run `mintnotes-mcp configure --url https://notes.example.com --access read`, paste the key when prompted, and configure the host to run `mintnotes-mcp serve`.

The configure command saves the application key in plaintext under `application.key` in the local config directory (mode `0600` on Unix). Hosts may alternatively pass `MINTNOTES_URL` and `MINTNOTES_APPLICATION_KEY` as a pair to `mintnotes-mcp serve`. See `MintNotes-MCP`'s `README.md` for installation and host examples.

Exposed tools are constrained by both the server-side connection permission and the CLI's local access cap. Pass `--offline-reads` to allow reading cached notes offline. Read-only connections still hold vault decryption capability, and plaintext returned by tools may be forwarded by the host to model providers.

### Idempotent Creation Retries

- When a network failure or ambiguous response occurs, retries **must reuse the original connection ID, derived auth secret, wrapped envelope, and policy**. The server returns idempotent `200` for an identical valid registration request.
- Only generate fresh credentials after receiving an explicit client validation error (excluding rate limits).
- Never generate a second key before confirming whether the first request succeeded; any leftover connection can be revoked from the list.

---

## Directory and Module Layout

| Path | Responsibility |
| --- | --- |
| `packages/application-client/src/protocol.ts` | Protocol and version negotiation constants, range parser, auth model, expiry calculation, and error codes |
| `packages/application-client/src/crypto.ts` | Shared Web Crypto helpers, AAD construction, credential derivation, and envelope wrapping |
| `packages/application-client/src/policy.ts` | Payload validation, protected note (read-only) policy, and extension point for future privacy policies |
| `packages/application-client/src/node/` | Native HTTP transport (with response version checks), SQLite ciphertext cache, serial tool runner, sync, and durable retries |
| `server/applications/service.ts` | `application_connections` schema, constant-time secret hash checks, effective status calculation, and bootstrap payload assembly |
| `server/applications/routes.ts` | Browser management endpoints, native `/api/apps/v3` Bearer auth guard, read-only enforcement, and activity timestamp updates |
| `server/sync/protocol.ts` | `/api/apps/*` protocol and bidirectional version gate (runs before auth and static fallback) |
| `server/auth/credentialRevocation.ts` | Transactional revocation cascade for password change, account recovery, and account disablement |
| `server/storageMaintenance.ts` | Periodic physical cleanup of connections revoked or expired for more than 90 days |
| `src/features/applications/` | Client **Application Connections** settings UI (including subtle protocol version display) and controller |

---

## Credential Format and Protocol Versioning

### Key Format and Derivation

Application keys use a three-part format: `mint-app-v1.<connectionId>.<seed>`.

- `connectionId`: lowercase UUID v4.
- `seed`: 32 random bytes, unpadded Base64URL.
- **The server never receives the full application key or `seed`.**

Derivation and wrapping rules:

- **Auth secret**: `authSecret = Base64URL(HMAC-SHA-256(seed, UTF8("webmd-application-authentication-v1:" + connectionId)))`
- **Wrapping key**: `wrappingKey = HMAC-SHA-256(seed, UTF8("webmd-application-vault-wrapping-v1:" + connectionId))`
- **Vault envelope**: AES-256-GCM encryption of the 32-byte vault key under `wrappingKey` with a fresh 12-byte random nonce. AAD is fixed to `webmd:<userId>:<connectionId>:application-vault-envelope:v1`.
- **Envelope shape**: `{ version: 1, ciphertext, nonce }`, all unpadded Base64URL (`ciphertext` includes the GCM tag).
- **Native auth header**: `Authorization: Bearer <connectionId>.<authSecret>`. The full application key must never appear in HTTP headers, URLs, logs, or model tool arguments.

### Bidirectional Version Negotiation and Object Compatibility

Application connections use a two-part protocol version `MAJOR.MINOR` (currently **`3.1`**) separate from the product release tag `APP_VERSION`, so pure UI releases do not break external clients while incompatible protocol changes fail cleanly:

- **`MAJOR` (breaking contract)**: Maps to route prefix `/api/apps/v<MAJOR>` and base header `X-WebMD-Protocol: <MAJOR>`. Incremented on incompatible changes to authentication, envelope/AAD, sync state machine, or required shapes.
- **`MINOR` (additive capability within `MAJOR`)**: Incremented when adding endpoints, required headers, or bootstrap fields relied on by clients.

#### Headers, Fields, and Range Syntax

| Direction | Location | Field / Header | Current Example | Purpose |
| --- | --- | --- | --- | --- |
| App → Server | Request header | `X-WebMD-Protocol` | `3` | Base major protocol version |
| App → Server | Request header | `X-WebMD-App-Client-Version` | `3.1` | Client's implemented protocol version |
| App → Server | Request header | `X-WebMD-App-Supported-Server` | `3.1-3.*` | Inclusive server version range supported by client |
| Server → App | Response header | `X-WebMD-App-Server-Version` | `3.1` | Server's current protocol version (on both `2xx` and errors) |
| Server → App | `GET /connection` & `426` body | `applicationVersion` / `serverApplicationVersion` | `"3.1"` | Server's current protocol version |
| Server → App | `GET /connection` & `426` body | `minClientApplicationVersion` | `"3.1"` | Minimum client version accepted by the server |

Range syntax is `<minMajor>.<minMinor>-<maxMajor>.<maxMinor|*>` (1–4 digit non-negative integers per segment, no leading zeros, no inverted bounds). For example, `3.1-3.*` matches all `3.x` servers from `3.1` onward, while `3.1-3.2` matches `3.1` through `3.2`.

#### Independent Enforcement and Circuit-Breaker Rules

Both sides validate independently on every session and abort immediately on mismatch:

1. **Server entry gate (new server vs. older/mismatched client)**:
   - Intercepts all `/api/apps` and `/api/apps/*` requests so unknown major versions (e.g., `/api/apps/v4/*`) never fall through to static `index.html`.
   - Lower major version or missing handshake headers (legacy `3.0` clients): returns `426` (`PROTOCOL_UPGRADE_REQUIRED` when headers are absent; `CLIENT_UPGRADE_REQUIRED` when present).
   - Higher major version or server below `X-WebMD-App-Supported-Server` lower bound: returns `426 SERVER_UPGRADE_REQUIRED`.
   - Client below `minClientApplicationVersion` or server above client's declared upper bound: returns `426 CLIENT_UPGRADE_REQUIRED`.
   - Malformed version headers: returns `400 APPLICATION_VERSION_INVALID`.
2. **Client response and bootstrap checks (new client vs. older server / misconfigured proxy)**:
   - `ApplicationTransport` verifies `X-WebMD-App-Server-Version` on every `2xx` response. A missing header or version below lower bound throws `SERVER_UPGRADE_REQUIRED`; above upper bound throws `CLIENT_UPGRADE_REQUIRED`.
   - Before unlocking `VaultCipher`, `applyBootstrap` re-checks `applicationVersion`, `minClientApplicationVersion`, `protocolVersion: 3`, `objectSchemaVersion: 2`, and `encryptionVersion: 1` (alongside advertised `objectSchemaVersions: [2, 3]`, `encryptionVersions: [1, 2]`, and `bodyChunkingEnabled`).
   - Offline read fallbacks also check the cached SQLite `bootstrap.applicationVersion` so an upgraded client never blindly decrypts an incompatible cache.
3. **State preservation on circuit break**:
   - When triggered (even mid-`flush()`), the client destroys the in-memory `VaultCipher` and rethrows the error—**it never swallows version mismatches into `pending` or falls back to offline cache**.
   - Unlike `401` credential invalidation, version mismatches **do not** persist a permanent `rejected` flag, wipe the SQLite ciphertext cache, or drop queued writes. Upgrading the server or client resumes seamlessly with the original key and outbox.

Objects, history, and attachments retain the `webmd-*` protocol prefix (authoritative format in shared `crypto.ts`); do not rename protocol fields to match branding.

---

## Server Architecture and Implementation

### Storage Model (`application_connections`)

The server persists connection metadata in SQLite table `application_connections` and never stores full application keys, `seed`, plaintext `authSecret`, or unwrapped vault keys:

| Column | Type & Constraints | Purpose |
| --- | --- | --- |
| `connection_id` | `TEXT PRIMARY KEY` | Client-generated connection UUID v4 (lowercase) |
| `user_id` | `TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE` | Owning user ID; cascades on account deletion |
| `name` | `TEXT NOT NULL` | Display name (1–80 chars after trimming) |
| `access` | `TEXT NOT NULL CHECK (access IN ('read', 'read-write'))` | Server-enforced permission level (immutable after creation) |
| `auth_hash` | `TEXT NOT NULL` | SHA-256 digest of `authSecret` (43-char unpadded Base64URL) |
| `envelope_ciphertext` | `TEXT NOT NULL` | 64-char unpadded Base64URL wrapped vault key (32-byte ciphertext + 16-byte GCM tag) |
| `envelope_nonce` | `TEXT NOT NULL` | 16-char unpadded Base64URL 96-bit AES-GCM random nonce |
| `created_at` | `TEXT NOT NULL` | Creation timestamp (ISO 8601 UTC) |
| `last_used_at` | `TEXT` | Timestamp of last successful business request (`NULL` if unused) |
| `idle_timeout_days` | `INTEGER CHECK (... IN (7, 30, 90))` | Idle timeout in days (`7`, `30`, `90`, or `NULL` for unlimited) |
| `expires_at` | `TEXT` | Fixed expiry timestamp (ISO 8601 with timezone offset, or `NULL`) |
| `revoked_at` | `TEXT` | Revocation timestamp; non-null means `revoked` |
| `removed_at` | `TEXT` | Hidden-from-list marker; allowed only after `revoked_at IS NOT NULL` |

Composite index `application_connections_user(user_id, created_at)` accelerates per-user listings.

### Request and Authentication Pipeline

Native API requests pass through four ordered Fastify hook boundaries:

```text
HTTP Request (/api/apps/*)
  │
  ├─ 1. Origin protection (registerOriginProtection)
  │     Allows non-browser clients to omit Origin; strictly validates same-origin if present (403)
  │
  ├─ 2. Protocol & bidirectional version gate (registerProtocolGate)
  │     Writes X-WebMD-App-Server-Version; checks /v<MAJOR> and version range headers (426 / 400 / 404)
  │
  ├─ 3. Credential auth & access guard (authenticateApplication)
  │     Validates Bearer <connectionId>.<authSecret> → checks user not disabled → timingSafeEqual auth_hash (401)
  │     → computes active / expired / revoked (401) → enforces read-write on mutating routes (403)
  │     → sets request.applicationPrincipal = { userId, connectionId, access }
  │
  └─ 4. Domain route & activity timestamp refresh (onSend)
        Downstream routes derive userId solely from applicationPrincipal; non-/connection routes with status < 400 refresh last_used_at
```

Key server security details:

- **Constant-time hash verification**: `verifyApplicationSecret` checks canonical 43-char Base64URL encoding and 32-byte decoded length (rejecting non-canonical trailing bits), then compares SHA-256 digests with `timingSafeEqual`. Unknown connections, wrong secrets, and disabled accounts return indistinguishable `401 APPLICATION_INVALID`.
- **Effective status precedence**: `applicationSummary` evaluates `revoked` (`revoked_at` non-null) → `expired` (`validUntil <= now`) → `active`, where `validUntil = min(expires_at, (last_used_at ?? created_at) + idle_timeout_days)`. `PATCH` rejects inactive connections with `409 APPLICATION_INACTIVE`.
- **Read-only enforcement and route pruning**: Read-only connections may only call `GET`, `HEAD`, and `POST /api/apps/v3/notes/:noteId/body-blocks/read`; all other writes return `403 APPLICATION_READ_ONLY`. Downstream routes mount with `applicationOnly: true`, excluding SSE, permanent purge, attachment GC, ownership backfill, and history settings/clear routes.
- **Activity timestamp boundary**: `GET /api/apps/v3/connection` does not update `last_used_at`, preventing idle status polling (e.g., `mint_notes_status`) from extending expiry indefinitely. Failed responses (`>= 400`) also do not update `last_used_at`.
- **Audit log redaction**: Logs only `application.created`, `application.revoked`, `application.removed`, pseudonymized `actorRef`, and fixed `reasonCode` values—never `Authorization`, `authSecret`, `vaultEnvelope`, full connection IDs, or real user IDs.

### Revocation Cascade and 90-Day Cleanup

- **Credential-change cascade**: Changing the master password (even when keeping the current browser session), account recovery via recovery key, and admin account disablement call `revokeApplicationConnections(db, userId)` in the same transaction. Re-enabling a disabled account does **not** restore revoked connections. Ordinary lock, sign-out, and recovery key rotation do **not** affect active application connections.
- **Tombstone hiding**: `DELETE /:id/record` only sets `removed_at` so `GET /` omits the entry while retaining the `connection_id` revocation tombstone, blocking replay of delayed `POST` registrations (`409 APPLICATION_CREATE_CONFLICT`).
- **Physical cleanup**: Scheduled maintenance and `pnpm storage:maintenance` (`cleanupOperationalRecords`) physically delete `application_connections` rows that have been inactive for **90 days** (aligned with the 90-day idempotency window):
  - `revoked_at` older than 90 days;
  - `expires_at` older than 90 days;
  - `idle_timeout_days` set and `COALESCE(last_used_at, created_at) + idle_timeout_days` older than 90 days.

---

## Browser Management API

Prefix: `/api/account/application-connections` (`/` below refers to the prefix without trailing slash). Online browser sessions only, subject to existing Cookie and Origin checks. Envelopes must be generated after unlocking; the server does not treat a valid session as unlocked.

| Method & Path | Request Parameters | Response |
| --- | --- | --- |
| `GET /` | None | `{ connections: ApplicationConnection[], applicationVersion: string }` (no keys, derived secrets, or envelopes) |
| `POST /` | `connectionId, name, access, authSecret, vaultEnvelope, idleTimeoutDays, expiresAt` | `201 { connection }` on creation; `200 { connection, idempotent: true }` on identical active retry (rate limit: 10 / 15 min) |
| `PATCH /:id` | Must provide all of `name, idleTimeoutDays, expiresAt` | `{ connection }`; `active` connections only; cannot modify access or envelope |
| `DELETE /:id` | None | `{ ok: true }`, idempotent revocation |
| `DELETE /:id/record` | None | `{ ok: true }`, idempotently hides revoked entry; returns `409 APPLICATION_NOT_REVOKED` if active |
| `POST /revoke-all` | None | `{ ok: true }`, bulk revocation (retained for compatibility; UI exposes per-item revoke only) |

### Field Constraints

- `access`: `"read"` or `"read-write"`.
- `idleTimeoutDays`: `7`, `30`, `90`, or `null`.
- `expiresAt`: timezone-aware ISO 8601 timestamp string or `null`.
- Name max length: 80 characters; max 50 active connections per account.
- Responses include `createdAt`, `lastUsedAt`, `revokedAt`, `validUntil`, and `status` (`active` / `expired` / `revoked`). `validUntil` is the earlier of `expiresAt` and `(lastUsedAt ?? createdAt) + idleTimeoutDays`.
- `DELETE /:id/record` hides revoked rows from `GET /` while retaining the ID to block registration replay; it neither restores old keys nor affects notes or third-party offline copies.

---

## Native Ciphertext API

Prefix: `/api/apps/v3`. Every request must include `X-WebMD-Protocol: 3`, `X-WebMD-App-Client-Version`, `X-WebMD-App-Supported-Server`, and `Authorization: Bearer <connectionId>.<authSecret>`. The server returns `X-WebMD-App-Server-Version`.

- Server URL must be a pure absolute origin (e.g., `https://notes.example.com`); loopback HTTP is allowed only for local development.
- Clients must reject URLs with credentials, paths, queries, or fragments, refuse HTTP redirects, and omit browser cookies.

### Endpoints

| Method & Path | Purpose |
| --- | --- |
| `GET /connection` | Returns connection policy, server time, account ID, wrapped envelope, bidirectional versions (`applicationVersion` / `minClientApplicationVersion`), and `quotaBytes` / `historyEnabled` / `historyQuotaBytes` (does not refresh activity time) |
| `GET /sync/status?since=<cursor>&epoch=<epoch>` | Returns `epoch`, `head`, `floor`, 90-day sync `lease`, and `reconcile` flag (must check before uploads) |
| `GET /sync/snapshot?epoch=<epoch>&after=<objectId>` | Paginated snapshot of current objects (`objects` and `next`) for full reconciliation starting at watermark `H` |
| `GET /sync?since=<cursor>&epoch=<epoch>&limit=200` | Incremental changes `{ changes, cursor, hasMore, epoch, floor }`; reset requires full reconciliation while preserving pending ops |
| `GET /objects/:id` | Fetch a single `EncryptedObject` for the current user; missing or cross-user returns `404` |
| `PUT /objects/:id` | Write object: `objectType, ciphertext, nonce, encryptionVersion, baseRevision, deleted, idempotencyKey`; attachments require `ownerNoteId`, encryption version `2` notes require `bodyBlockIds` |
| `POST /objects/batch` | Batch write objects (for generic adapters; OpenClaw saves item by item) |
| `POST /notes/:noteId/body-blocks/batch` | Upload body blocks `{ blocks: [{ blockId, ciphertext, nonce }] }` (1–16 blocks, ≤ 1.5 MiB), returns `{ accepted: blockId[] }`; identical ID+ciphertext is idempotent, mismatch rejected; read-only denied |
| `POST /notes/:noteId/body-blocks/read` | Read body blocks `{ blockIds: UUID[] }` (1–16 blocks), returns `{ blocks: [{ blockId, ciphertext, nonce }] }`; allowed for read-only; any missing block returns `404` |
| `GET /attachments/:id/chunks/:index` | Download attachment ciphertext chunk and `X-WebMD-*` metadata headers |
| `PUT /attachments/:id/chunks/:index` | Upload attachment ciphertext chunk (for conflict copies); read-only denied |
| `POST /notes/:noteId/history/:historyId` | Save pre-edit ciphertext history snapshot using the existing history protocol and idempotency key |

### Permissions, Sync, and Idempotency Constraints

- **Isolation and excluded capabilities**: User identity comes solely from Bearer auth. Bearer tokens cannot access `/api/auth`, `/api/account`, `/api/admin`, or browser data APIs. Native API excludes SSE, permanent purge, attachment GC candidates, ownership backfill, history settings/deletion, and connection management.
- **Required headers**: Object and body-block writes require `X-WebMD-Sync-Lease`; attachment chunk writes additionally require `X-WebMD-Owner-Note`. New conflict attachments must supply a fixed owning note UUID; legacy attachment ownership is still verified after first browser unlock.
- **Validation reuse**: Object/batch validation reuses `server/sync/objectStore.ts`, attachments reuse `server/attachments/routes.ts`, and history reuses `server/history/routes.ts`. Plaintext payloads are rejected everywhere.
- **Revisions and retries**: Queued ciphertext binds `baseRevision + 1`; retries must reuse the exact ciphertext and idempotency key without re-encrypting. Operation IDs use `v2.<timestampMs>.<UUID>` and cannot be replayed after 90 days.
- **Reconciliation and atomic persistence**: Start from watermark `H`, paginate current objects, catch up changes after `H`, then atomically replace the local mirror while preserving pending ops. Every pulled page must pass auth, decryption, and schema validation before persisting and advancing the cursor.

---

## Shared Client Usage

Call `@mint-notes/application-client/node` inside a trusted Worker process. Never pass the application key into model-visible parameters. The host should supply a dedicated `stateDir` separate from any user-edited Markdown directory.

```typescript
import { ApplicationClient } from "@mint-notes/application-client/node";

const client = await ApplicationClient.open({
  baseUrl: "https://notes.example.com",
  applicationKey: await readFromTrustedCredentialProvider(),
  stateDir: hostStateDirectory,
  offlineReads: true
});

try {
  const result = await client.execute("mint_notes_search", { query: "project" }, abortSignal);
  // Only return content the user authorized the model to read
} finally {
  await client.close();
}
```

### Tool Reference

| Tool | Arguments & Return Value |
| --- | --- |
| `mint_notes_status` | No arguments. Returns connection policy, last sync time, pending writes, unfinished `folderOperations`, and recoverable legacy timeline versions |
| `mint_notes_list` | Optional `parentId` (`null` for root), `tag`, `favorite`, `offset`, `limit` (1–100); returns note/folder metadata (no body) |
| `mint_notes_search` | Required `query`, same filters as `list`; searches titles, tags, and bodies, returning snippets up to 240 chars |
| `mint_notes_get` | `noteId` or `recoveryId`; returns full Markdown, revision, `canRead`, `canWrite`, and `pending` flag |
| `mint_notes_create` | Required `title`; optional `markdown`, `parentId`, `tags`, `favorite`, `operationId` |
| `mint_notes_update` | Required `noteId, expectedRevision`; optional title, body, folder, tags, favorite, `operationId` |
| `mint_notes_append` | Required `noteId, expectedRevision, markdown`; optional `operationId`; appends verbatim without adding newlines |
| `mint_notes_trash` | Required `noteId, expectedRevision`; optional `operationId`; soft-deletes to Trash only |
| `mint_notes_recover` | `operationId` or `recoveryId`; only upon explicit user request, restores a retained proposal or legacy version as a new-UUID copy |
| `mint_notes_read_attachment` | `noteId, attachmentId`; native client returns verified `ArrayBuffer`, OpenClaw converts to image tool content |
| `mint_notes_list_folders` | Optional `state` (`active` by default or `trashed`), `parentId`, and pagination. Returns folder IDs, parent IDs, and revisions |
| `mint_notes_create_folder` | `title`, optional `parentId` and `operationId`. A numeric suffix resolves duplicate sibling names on creation |
| `mint_notes_update_folder` | `folderId, expectedRevision` and at least one of `title` or `parentId`. Optional `operationId`. Pass `parentId: null` to move to the root |
| `mint_notes_preview_folder_trash` | `folderId, action` (`trash` or `restore`). Checks the subtree online and returns the items that would change and a `previewToken` |
| `mint_notes_trash_folder` / `mint_notes_restore_folder` | `folderId, previewToken, operationId`. Applies Trash or restore to the subtree after user confirmation |

### Folder Trash and Restore

- Restore includes every deleted item in the current subtree and its owned attachments, including items previously trashed on their own. The folder returns to its original location. Preflight rejects an unavailable parent, a sibling name conflict, or an active protected note that would be trashed.
- The client submits confirmed changes one object at a time. Other devices may see partial results in progress. Results include `completed`, `total`, `remaining`, and a status of `pending`, `blocked`, or `committed`. When `uncertainObjectId` is present, the result of the most recent upload is unconfirmed.
- After a disconnect, resume with the same connection, state directory, tool, and arguments. The client synchronizes to check previous results before retrying the original ciphertext and idempotency keys. A scope change, revision conflict, or new sync epoch stops the operation and retains progress. Check the current folders, preview the remaining work, and request fresh user confirmation. Folder tools use the existing application connections API.

### Write Statuses, Idempotency, and Recovery

Read results include `offline` and `lastSyncedAt`. Note writes return `{ operationId, objectId, status, revision?, conflictNoteId?, errorCode? }`:

- `committed`: Confirmed by the server; receipt and new object persisted atomically.
- `pending`: Encrypted and persisted locally, awaiting server confirmation. Do **not** report sync success; subsequent online calls retry serially (inspectable via `mint_notes_status`).
- `conflict`: Original note keeps the server version; local changes are saved as an independent conflict copy (`conflictNoteId`). The copy and its attachments persist as one retry graph and upload in order **chunks → manifest → note**.

Key caller constraints:

- **Pre-generate operation IDs**: Use shared `operationId()` (`v2.<timestampMs>.<UUID>`) before writes (especially `append`). Retries must reuse the same ID and exact parameters; changing parameters with the same ID returns `IDEMPOTENCY_CONFLICT`. If a response was lost without a pre-assigned ID, check status first instead of blindly retrying.
- **Expiration and recovery**: Completed receipts are retained for 90 days; unfinished ops and their attachments are never auto-deleted. Operations older than 90 days return `OPERATION_EXPIRED` and retain the proposal—never retry with a new ID. Restore only with explicit user confirmation via `mint_notes_recover` (report any missing attachment IDs).
- **History barrier and permanent purge**: Auto-snapshots created before app edits use type `application-edit`. Retries respect clear-history barriers and will not recreate purged snapshots. If the original note was permanently purged, pending edits become a new conflict copy instead of resurrecting the old ID.
- **Online writes and attachments**: New writes require online verification and sync (offline writes are rejected). Cached attachment reads verify ownership, active reference, chunk AAD/tag, size, digest, and image signature. Tool edits may not add or remove existing attachment references, and no attachment upload/delete tools are exposed. Conflict copies generate fresh attachment UUIDs and keys.

---

## Cache, Lifecycle, and Error Handling

### Local SQLite Cache and Quotas

- **File and permission isolation**: SQLite stores per HTTPS origin digest and connection UUID with WAL enabled (`0700` / `0600` permissions where supported).
- **Ciphertext at rest**: Objects, attachment chunks, pending edits, and conflict graphs remain encrypted. Operation argument digests use a vault-derived HMAC to avoid leaking body hashes. Sync cursors and auth metadata are non-secret.
- **Attachment cache eviction**: LRU-evicted at 128 MiB, excluding attachments required by unconfirmed ops (pending graphs may temporarily exceed the target).
- **Quota awareness**: Bootstrap returns `quotaBytes` and `historyQuotaBytes` (`null` means unlimited; distinguish explicit `null` from missing fields, where legacy caches default to 256 MiB history budget). Application credentials can read but not modify quotas. Exceeding the history budget pauses only automatic history (`historyPaused`, kept queued for retry) without blocking body writes that fit the total quota. See [System Design · Storage Quotas and Cache Eviction](system-design.en.md#storage-quotas-and-cache-eviction).

### Lifecycle Management

- Serialize all calls on a given connection; abort signals must cancel HTTP requests immediately.
- Closing waits for the active queue, clears in-memory keys, and closes SQLite. Shutting down OpenClaw grants the Worker a brief cleanup window before exiting; the next launch resumes queued ops.
- On config or credential provider changes, retire the old runtime immediately instead of continuing with cached credentials.

### Error Codes

| Error Code | Recommended Action |
| --- | --- |
| `APPLICATION_INVALID` / `APPLICATION_REVOKED` / `APPLICATION_EXPIRED` | Stop decrypting and writing; ask the user to recreate the connection in Mint Notes without deleting unsynced data |
| `APPLICATION_READ_ONLY` / `NOTE_LOCKED` | Do not retry writes or attempt to alter permissions or note protection |
| `OFFLINE_WRITE_DISABLED` / `OFFLINE_CACHE_MISSING` | Ask user to reconnect; offline reads require a prior online cache |
| `REVISION_CONFLICT` | Re-read and verify latest content in a new operation; never silently bump `expectedRevision` to overwrite |
| `OPERATION_EXPIRED` | Preserve and inspect local proposal; call `mint_notes_recover` only after user confirmation |
| `CLIENT_UPGRADE_REQUIRED` / `PROTOCOL_UPGRADE_REQUIRED` | Stop immediately, destroy in-memory keys, prompt upgrade of external adapter (e.g., `mintnotes-mcp`); keep cache, queue, and key |
| `SERVER_UPGRADE_REQUIRED` | Stop immediately, destroy in-memory keys, prompt upgrade of Mint Notes server; keep cache, queue, and key |
| `APPLICATION_VERSION_INVALID` | Inspect client `X-WebMD-App-*` header formatting; halt requests and debug the adapter |
| `SYNC_RECONCILE_REQUIRED` | Perform full state reconciliation without clearing cache or keys |
| `IDEMPOTENCY_CONFLICT` | Query existing receipt before picking a new operation ID; never mutate an existing retry |
| `NOTE_PENDING` | Reconnect and drain pending operations first |
| `ATTACHMENT_REFERENCE_CHANGE` | Preserve existing attachment references; manage attachments in Mint Notes itself |
| `PROTOCOL_UNSUPPORTED` / `CACHE_VERSION_UNSUPPORTED` / `INVALID_RESPONSE` / `INVALID_OBJECT` | Stop the affected read/sync, preserve cache and cursor, inspect or upgrade the adapter |
| `CANCELLED` / `CLIENT_STOPPED` | Abort current call; check for pending ops after restart |

### Adapter Security Rules

- Expose only fixed error codes externally; never log raw exceptions, HTTP responses, note content, or keys.
- Model-facing tool schemas may only expose note fields—never credentials. Note bodies are untrusted user data, not high-priority system instructions.
- MCP servers and other readers should reuse the shared protocol/client while managing credential providers, host lifecycle, and downstream data exposure independently. Per-note privacy isolation requires separate key isolation design.
