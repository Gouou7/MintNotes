# System Design

[Back to README](../README.en.md) · [Deployment Guide](deployment.en.md) · [Editor Architecture](editor-architecture.en.md) · [Application Connections](application-connections.en.md) | [简体中文](system-design.md)

This document captures the adopted system architecture, data flows, security boundaries, and mandatory design constraints for Mint Notes. Editor interactions and acceptance rules live in [Editor Architecture](editor-architecture.en.md), operational procedures in [Deployment Guide](deployment.en.md), and version history in [Changelog](../CHANGELOG.md).

> [!IMPORTANT]
> Routine features and bug fixes must conform to these constraints; modifying or adding design constraints requires prior approval and trade-off evaluation. Every constraint here is verifiable via code, tests, or configuration.

## Table of Contents

- [Overall Architecture and Security Boundaries](#overall-architecture-and-security-boundaries)
- [Glossary](#glossary)
- [Account, Device, and Key Management](#account-device-and-key-management)
- [Workspace and UI](#workspace-and-ui)
- [Editor Integration and Local Persistence](#editor-integration-and-local-persistence)
- [Sync and Conflicts](#sync-and-conflicts)
- [History and Data Purge](#history-and-data-purge)
- [Attachments and Data Migration](#attachments-and-data-migration)
- [Runtime Security and Maintenance](#runtime-security-and-maintenance)

---

## Overall Architecture and Security Boundaries

```text
Browser / PWA
  React + Markdown Editor + Crypto Worker
  Encrypted IndexedDB + Durable Outbox
             │ HTTPS Ciphertext
             ▼
Single Fastify Server
  Static assets, account, sync, history, attachment APIs
             │
             ▼
SQLite /data (WAL) + Online Backups
```

Mint Notes uses a single-process Fastify server paired with local SQLite—no Redis, object storage, standalone search service, or background worker required:

- **Client responsibilities**: Plaintext, keys, local search index, catalog, and editor state.
- **Server responsibilities**: Authentication, user-isolated opaque ciphertext objects, revisions, change sequences, history snapshots, and attachment chunks.
- **Module boundaries**:
  - Composition and lifecycle live in `src/App.tsx`, `src/features/vault/VaultApp.tsx`, `src/features/vault/VaultWorkspace.tsx`, `server/index.ts`, `server/app.ts`, and `server/routes.ts`.
  - View components access data exclusively via hooks/controllers (`useWorkspaceControllers`, `useAccountCredentials`, `useAuthFlow`) and never call Dexie, the crypto Worker, or sync APIs directly.
  - Server routes are split by domain across auth, account, endpoints, application connections, sync, attachments, history, and admin.

### Data and Trust Boundaries

**End-to-end encrypted contents** (encrypted by browsers and authorized application clients):

- Note titles, Markdown bodies, tags, folder names and tree structure, protection flags;
- History labels and bodies, user avatars;
- Attachment names, MIME types, per-attachment keys, and binary contents;
- Outlines, search indexes, workspace state, and editor state remain local-only.

**Server-visible metadata** (not hidden by E2EE):

- **Accounts and sessions**: Account identity and role, random user/session/endpoint IDs, browser summary, IP, activity timestamps, storage quotas, and retention settings.
- **Objects and sync**: Random object/history/attachment IDs, ciphertext sizes, revisions, sync timestamps, random body-block IDs with note ownership and reuse links, note-to-attachment UUID ownership bindings, history timestamps/types/protection flags, and retained-history-to-attachment links.
- **Application connections**: Connection name, random connection ID, access level, creation/use/expiry/revocation timestamps, auth secret hash, and wrapped vault key envelope.

**Threat model**:

- **Defends against**: Database or backup leaks, operators inspecting storage directly, ciphertext tampering or cross-object rebinding, cross-account ID guessing, transient network outages, concurrent overwrites, and accidental deletion.
- **Cannot defend against**: A server serving tampered frontend code, malicious browser extensions, malware on an unlocked device, or physical access attacks.

---

## Glossary

| Term | Meaning |
| --- | --- |
| **Lock** | Closes the active vault session and clears in-memory keys and plaintext while retaining local ciphertext and queued syncs |
| **Protected note** | Prevents accidental editing or trashing of a note (`locked` flag); guards against mistakes only, not password isolation |
| **Read-only** | Device-local editing toggle independent of **Show source**; does not alter a note's protection flag |
| **Retained version** | Marks a history snapshot as exempt from automatic rotation and individual deletion until un-marked (`protected` flag) |
| **Local save** | Encrypted and committed atomically to IndexedDB objects and outbox without waiting for the network |
| **Pending sync** | Saved locally, awaiting server confirmation |
| **Conflict copy** | On concurrent edit, preserves the server version and saves local edits (plus attachments) as a new-UUID note |

---

## Account, Device, and Key Management

### Sign-In, Sessions, and Tenant Isolation

- **Account auth**: The server verifies client-derived auth secrets or WebAuthn signatures against passkey public keys. It never receives master passwords, WebAuthn PRF outputs, raw recovery keys, or decryption keys.
- **Passkeys**: Adding or revoking requires re-authentication in an online-verified session (master password + TOTP/backup code if enabled, or any bound passkey; the brief post-signup onboarding screen may add the first passkey directly). Each credential wraps the vault key with a key derived from its WebAuthn PRF output. The server validates one-time challenges, expected origin, RP ID, and user verification. Sessions issue via short-lived one-time tickets after client unwrapping succeeds.
- **Two-step verification (TOTP)**: Optional alongside master password. After verifying the derived auth secret, the server issues a short-lived challenge bound to the browser and credential; sessions and envelopes are delivered only after the second step passes. Enabling TOTP accepts password or passkey verification; replacing, disabling, or regenerating backup codes requires password + TOTP/backup code (preserving immediate rebind grace after backup-code login) or a passkey. Passkeys bypass TOTP directly after WebAuthn verification.
- **TOTP secrets and backup codes**: A dedicated server deployment key protects TOTP secrets with AES-GCM (AAD bound to user and credential), decrypting briefly during auth. QR codes and setup keys appear only during enrollment; backup codes appear only at generation and are stored hashed. Challenges, time steps, and backup codes consume transactionally.
- **Equal-privilege login paths and unified re-auth**: Passkeys and password (+ optional TOTP) are co-equal login paths—either can re-authenticate changes to the other. Changing master password, managing TOTP, managing passkeys, managing recovery keys, managing local PIN, disabling local lock, and renaming usernames share one short-lived one-time re-auth ticket mechanism. Resetting the master password via passkey unwraps the vault key in the Worker and re-wraps it with the new password (optionally keeping, rebinding, or disabling TOTP), retaining passkeys and their device grants while revoking old password sessions and recovery grants.
- **Optional account recovery key**: Disabled by default; never forced or prompted during signup or credential edits. Users opt in under **Settings → Account & Security** after re-auth; the raw key is generated client-side, displayed once, and activates only after the user confirms saving it. Its envelope AAD binds the immutable user ID, so password changes, username edits, passkey/TOTP changes, or even recovery itself do not rotate it. Rotating atomically invalidates the old key only after the new key is confirmed; revoking deletes the server record immediately.
- **Account recovery flow**: Sign-in exposes only **Recover account**. Submitting username + recovery key verifies the derived recovery secret, fetches a one-time ticket and envelope, unwraps the vault key locally, then sets a new master password and either binds a new TOTP authenticator (verifying its first code) or disables TOTP in one atomic transaction. All old passkeys, TOTP/backup codes, sessions, remembered-device grants, and application connections are revoked while notes and the recovery key itself remain intact. Anyone holding an active recovery key can bypass TOTP completely—store it offline.
- **Separate cookies and validation**: Session and endpoint use separate random cookies (forced `Secure`, `HttpOnly`, `SameSite=Strict` in production), hashed in SQLite. Endpoint IDs alone cannot authenticate. Browser requests must carry the expected session ID, verified against the cookie by the central auth guard; only auth issuance/renewal code writes cookies.
- **Device recovery grants**: Independent of active sessions. Enabling **Remember this device** registers a random grant tied to a verified login (stored hashed with expiry and origin). Enabling or rebinding TOTP revokes other password-origin sessions and grants. Restoring an online session requires both a matching endpoint cookie and recovery grant; stale revocations never overwrite newer grants.
- **Mandatory tenant isolation**: Every object, revision, change, history, and attachment query reads `user_id` exclusively from the authenticated session or application credential—never from URLs, query params, or request bodies. Missing and cross-user objects return indistinguishable `404`.
- **Revocation propagation**: Revoking a passkey revokes sessions and device grants it issued. Account recovery or disablement revokes all passkeys, sessions, grants, and application connections. Routine password changes revoke other endpoints and application connections while keeping passkeys and recovery keys. Offline devices notice remote revocations on their next online check.

### Application Connections and Delegated Access

Protocol and client details live in [Application Connections](application-connections.en.md). Core constraints:

- **One-time issuance**: Created from an unlocked, online-verified client under **Settings → Application Connections** with custom name, read-only/read-write access, optional fixed expiry, and idle timeout (7 / 30 / 90 days / unlimited). Keys generate in the browser Worker and display once; retries reuse the original connection ID and envelope.
- **Key separation and plaintext boundary**: Application keys derive separate auth and wrapping keys; the server stores only the auth hash and wrapped envelope. Application connections grant full vault decryption without master password or recovery key.
  - The OpenClaw plugin retrieves the key via SecretRef and decrypts inside a Worker; its SQLite stores ciphertext, cursors, auth metadata, encrypted outbox, and receipts only.
  - Whether SecretRef storage is encrypted depends on the provider; plaintext returned to hosts and external models falls outside Mint's E2EE boundary.
- **Route and permission boundary**: Native apps call only declared `/api/apps/v3` routes using Bearer auth (the only routes allowed to omit Origin; if present, Origin is still checked). App credentials cannot manage accounts, devices, grants, quotas, history settings/deletes, or permanent purges. Read-only is enforced server-side on mutating methods (batch body-block reads use a dedicated `POST` route). Only successful business requests refresh `last_used_at`; status checks do not.
- **Bidirectional version negotiation and circuit break**: Server declares `MAJOR.MINOR` and minimum client version; clients declare their version and supported server range on every request. Both sides validate independently and fail with `426` and key destruction on mismatch—never falling back to offline cache, swallowing into `pending`, wiping local caches, or permanently rejecting keys.
- **Revocation, expiry, and offline limits**: Revocation/expiry blocks subsequent online calls without deleting copies already taken or notifying offline clients instantly. Offline reads require prior online verification for the same endpoint, connection, and account, using the last server timestamp as a local clock floor. Offline writes are prohibited; in-flight encrypted writes stay queued for idempotent retry.
- **Revocation cascade**: Supports individual or bulk revoke. Password changes, account recovery, and account disablement revoke all app connections; ordinary lock, sign-out, and recovery key rotation do not. Inactive connections cannot be renewed or upgraded in place.
- **Adapter policy and attachments**: Plugins edit only non-deleted, unlocked notes (protected notes are read-only). Because protection lives inside ciphertext, this relies on trusted adapters. Edits must preserve existing attachment references; conflict copies use fresh attachment UUIDs and keys uploaded as **chunks → manifest → note**.

### Content Encryption and Key Management

- **Key derivation and hierarchy**: Master password runs through versioned Argon2id to derive a root key, then HMAC-SHA-256 splits auth and wrapping keys. The random vault key is wrapped separately by the master password wrapping key, optional recovery key (AAD bound to user ID), and each passkey (PRF-derived key). Every attachment has its own random key. Master passwords, recovery keys, device keys, and vault keys never leave the client in plaintext.
- **Credential updates**: Changing master password or username does not affect an enabled recovery key. Replacing a recovery key swaps atomically only after user confirmation. Username changes reuse unified re-auth (upgrading legacy `envelope_version = 1` password envelopes to `v2` opportunistically).
- **Symmetric encryption and AAD**: Objects, history payloads/metadata, and attachment chunks use Web Crypto AES-256-GCM with fresh 96-bit random nonces. AAD binds at least user, object identity, type/domain, version, and revision (plus chunk index/count for attachments). Reuse the existing Worker and Web Crypto—never roll custom primitives or reuse nonces.

### Local Lock and Offline Access

- **Remembered devices**: Store a non-exportable AES-GCM `CryptoKey`, encrypted local credentials, and last-verified user/endpoint snapshot in IndexedDB. Offline snapshots only unlock local routes; sync, SSE, remote attachments, account, and admin requests stay blocked until `/api/auth/me` re-verifies the endpoint.
- **Local lock toggle and defaults**: Disabled when no local passkey or PIN exists; enabled by default (lock on launch) when either exists. Manually disabling local lock after re-auth also disables idle lock and hides manual lock, staying off even if new passkeys are added later; setting a new PIN on the device re-enables it automatically. When enabled, IndexedDB must not retain a directly unlockable envelope.
- **Any-passkey unlock**: Online sign-ins, passkey changes, and background checks sync matching passkey envelopes locally so any available passkey can unlock offline via WebAuthn PRF. Online checks prune revoked credentials; if the passkey used for the current unlock was remotely revoked, lock immediately and require re-auth.
- **Optional local PIN and idle lock**: Add, change, or remove a local PIN via password (+ TOTP/backup code if enabled) or passkey. Persistent PIN envelopes are double-encrypted with a PIN-derived key; tab-refresh envelopes stay in `sessionStorage`. Five consecutive PIN failures wipe local trust and request endpoint revocation (short PINs remain vulnerable to offline guessing if browser storage is copied). Idle lock defaults to off and is configurable only while local lock is enabled.
- **Single-account runtime and safe switching**: One account runs at a time per browser storage profile. Switching or locking waits for local saves, cancels requests and the crypto Worker, and clears memory plaintext and Blob URLs (retaining ciphertext and outbox). Cross-tab switches wait for other tabs to close cleanly, aborting on save failure or timeout. Sign-out deletes target-account local data and device trust after confirmation. Unremembered accounts stay unlocked only in the originating tab.

---

## Workspace and UI

### Note Organization and Local Preferences

- **Device-local preferences**: Layout, theme, language, font size, sort order, **Show source**, and **Read-only** are per-browser preferences and do not sync across devices. Source and read-only toggles are independent, apply across all open notes on the device, and never reset on create, duplicate, or switch. See [Editor Architecture · Display Modes and Read-Only State](editor-architecture.en.md#display-modes-and-read-only-state).
- **Sibling naming and deduplication** (notes and folders share one namespace; folders cannot move into themselves or descendants):
  - **Comparison**: Trim whitespace, apply Unicode NFC normalization and locale-independent lowercasing; preserve original display casing without merging full-width or Simplified/Traditional variants.
  - **Creation conflicts**: Auto-append numbers on create, import, or duplicate; reject collisions on manual rename, move, or trash restore; reserve names within pending batches.
  - **Existing and offline conflicts**: Sort by stable object ID, keep the first name, reserve all existing names, number the rest via the normal save queue, and notify the user. Offline collisions auto-resolve after sync, alerting and retrying on failure.
- **Protected notes (`locked`)**: Viewable, movable, duplicable, and exportable, but editing and trashing are blocked (auto-renaming for sibling deduplication may adjust the title while keeping body and lock state). Syncs with ciphertext; forcing read-only does not overwrite the user's read-only preference; duplicates start unprotected.
- **Tree selection and derived data**: Opening a note updates the active tree item and range anchor (preserving multi-select batches). Outlines, word counts, search results, and tree sorting may update lazily without blocking typing, local saves, or note switching; never leave stale outline or word count from the previous note.

### Layout, Scrolling, and Focus

- **Narrow-screen navigation**: At ≤ 720 CSS px, cold launch opens the note list highlighting the last open note. Notes, Settings, and Trash slide in from the right. WikiLinks navigate back in visit order restoring scroll position. Back button, in-app right swipe, and system back peel one layer at a time (closing the right sidebar first when open). Browser history stores only temporary markers; note identity and scroll positions stay in workspace memory. Only the active page participates in focus navigation.
- **Borderless tonal workspace**: Outer sidebar, header, and footer share one base surface without structural dividers; the editor sits as an inset rounded card between bars with transparent resize hotspots (accent indicator on hover/focus). History preview bar sits as a rounded banner between header and canvas. Bar heights re-measure only on container resize while preserving desktop/mobile heights, safe areas, and vertical padding.
- **Unified scroll container**: Rendered and source views share the workspace scroll container; the source `textarea` auto-grows with no inner scrollbar. Caret auto-scroll, outline jumps, and footnote jumps account for scroll padding and occluding bars. Layout/material changes never alter body, selection, or undo history; the editor core queries scroll geometry only through an optional typed callback.
- **Unified scrollbars**: Workspace body, tree, outline, history, and Settings nav/body share `ScrollArea`. Overflowing pointer/trackpad environments use matching slim rounded scrollbars shown on hover, scroll, or focus (always visible in forced-colors mode). Touch-primary devices without hover use native scrollbars. Settings nav scrolls vertically on desktop and horizontally on narrow screens.
- **iOS PWA adaptation**: Home Screen apps use an opaque system status bar with workspace and header anchored to the visible viewport; the footer tracks visible area when the soft keyboard opens. Edge-blur elimination must be verified on physical iOS hardware.
- **Android PWA system bars**: The manifest omits a fixed theme color so Android/Chrome chooses native gesture bar styling. The page updates the top bar theme color dynamically and lays out bottom controls inside safe areas when edge-to-edge is active.

### Materials and Accessibility

- **Tonal layering and overlays**: Overlays use opaque surfaces and shared shadows. Sidebars and modal dialogs dim backgrounds with backdrops. Menus, toasts, and update prompts separate via solid backgrounds and shadows. Tokens live in `src/styles.css`.
- **Modals**: Settings, help, quick switcher, and other dialogs share 18 px corners, theme-matched shadows, and fade/scale transitions honoring reduced-motion preferences.
- **Text contrast**: Normal text (including small/secondary labels) achieves at least `4.5:1` contrast against composited backgrounds in light/dark themes (per [WCAG Contrast Minimum](https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum)); accent and primary-button text follow approved design colors. Never use blur to compensate for insufficient contrast.
- **Touch and gestures**: Vertical scroll inside notes; swipe right from center to go back, swipe left to open the right sidebar. Selection, long-press, IME composition, and horizontal sub-scrollers take precedence. Pages and the right sidebar track the finger and allow interrupting settle animations. On narrow iOS screens with an in-app back stack, the app claims left-edge 30 CSS px back swipes while preserving control taps (home left edge and right screen edge stay native). System back cancels pending in-app gestures and verifies history markers before committing.
- **Verification**: Cover light/dark themes, desktop/tablet/mobile viewports, all 4 view × read-only states, history preview, varied note lengths, plus iPhone Safari/PWA initial load, soft keyboard, orientation, safe areas, layered back navigation, and gesture interruption. Report any unverified physical-device checks explicitly.

### Settings Layout and Lists

- Settings sidebar groups into Preferences & Permissions, Notes & Data, and System. Local security and signed-in devices live under **Account & Security**; third-party grants under **Application Connections**; admin settings require an online-verified administrator. **History & Trash** owns retention policy, and sidebar/Settings share the same Trash view.
- Desktop Settings share the outer frame background across sidebar and title bar (showing only page title and close button). The scroll area starts below the title bar with a rounded top-left corner and flush right/bottom edges. Narrow screens use horizontal Settings nav with independent body scrolling and safe areas.
- Forms use one setting per row inside grouped rounded cards, text-only section titles, trailing-aligned controls (wrapping gracefully on narrow screens). Devices, application connections, users, and Trash share row styles separated by subtle hairlines, tinted buttons (red foreground for destructive actions), and bare auxiliary buttons (close, font reset). Active nav items keep neutral icon colors.

### UI Text Selection

- App chrome disables text selection globally while keeping clicks, drags, focus, and keyboard navigation intact.
- Inputs, note bodies, Markdown source, read-only and history previews preserve native selection and copy. Activation codes, keys, and import error details explicitly enable manual selection.

### In-App Copy

- Use direct, concise sentences stating one idea each across labels, hints, statuses, notifications, errors, and confirmations; omit redundant framing.
- Keep a neutral, professional, friendly tone. Short labels omit trailing punctuation; full explanations use periods as needed.
- Distinguish **loading** vs. **recovering**, **local save** vs. **server sync**, **waiting to sync** vs. **syncing**; never guess failure causes or promise unconfirmed outcomes.
- On errors, state known facts: whether data is saved locally, whether retries happen automatically, and the next action—without leaking internal errors. Retain clear warnings for plaintext exports, unsynced data loss, and permanent deletion.
- Keep meanings, data states, and recommended actions aligned across English, Simplified Chinese, and Traditional Chinese using natural phrasing and punctuation for each locale.

---

## Editor Integration and Local Persistence

### Editor Integration Boundary

- Based on a pinned unmodified upstream Typora-web snapshot, semantic feature patches, and the Mint controller.
- Rendered view uses the upstream ProseMirror model and Markdown serializer; source view displays and edits full Markdown directly; read-only rendering and outlines reuse upstream parsing and feature registration. Equivalent formatting normalization after real edits is permitted, but text, link targets, attachment references, and product extensions must never be lost.
- Loading, toggling view/read-only, and async rendering never trigger saves. Change callbacks carry document identity into the workspace save queue; selection offsets serve navigation only, while async attachment insertion relies on document identity and position bookmarks.
- Read-only enforcement covers both rendered and source views; protected notes and history previews forbid edits. Attachment Blob URLs are temporary display handles and must never enter Markdown. See [Editor Architecture](editor-architecture.en.md).

### Local Write Path and Failure Handling

```text
Edit → Memory → Browser Encrypt → Atomic IndexedDB Commit (object + outbox) → Background Conditional Upload
```

- **Serialization and atomicity**: Local persistence serializes per `(user, object)`; distinct objects run concurrently. Typing and local saves never wait for the network; uploads trigger only after ciphertext and retry entries commit. Reloads, note switches, page hide, and ordinary lock flush pending saves immediately.
- **Clear state semantics**: UI must distinguish **local save** from **remote sync**. Offline or upload failures must never appear as local save failures; local encryption or IndexedDB errors must display a persistent prominent warning and never appear saved.
- **Local storage layout**: IndexedDB `webmd-notes-v2` stores encrypted objects, body blocks, encrypted recovery drafts, attachment chunks, history, revisions, sync cursors, outbox, device preferences, and optional device grants. Plaintext docs, search indexes, decrypted history, Blob URLs, and unlocked keys stay in memory only (except non-exportable device keys under [Local Lock and Offline Access](#local-lock-and-offline-access)). Compatibility naming rules are under [Database and Compatibility](#database-and-compatibility).

---

## Sync and Conflicts

### Chunked Note Bodies

- **Triggers and compatibility**: Full Markdown remains the single logical body. New long notes and real body edits to existing long notes may convert to **encrypted manifest + immutable body blocks**; simply opening, renaming, or switching views does not convert. Existing chunked notes remain chunked; small notes and existing history snapshots keep the legacy format.
- **Encryption and authentication**: Bodies JSON-encode to UTF-8 bytes, chunk, and encrypt individually with AES-GCM. Manifests (encryption version `2`) authenticate ordered chunk descriptors, length, overall digest, and note revision; each block authenticates user, owning note, random block ID, dedicated domain, and fixed block revision. Inline objects remain encryption version `1` with original AAD. Digests stay inside encrypted manifests; blocks reuse only within the same note (copies/conflicts re-encrypt with new identities).
- **Commit and read verification**: Persist blocks, manifest, and outbox atomically locally, then upload **blocks → manifest (with `baseRevision`)**. The server checks existence and ownership inside the write transaction; opaque outer reference sets must match the decrypted manifest. Clients may advance catalog cursors after authenticating catalog pages, but must fetch and verify every block (identity, auth, order, length, digest, structure) before committing full body text and enabling editing. Missing or invalid blocks never overwrite intact content or falsely mark deletions.
- **Reclamation boundary**: v1 does not auto-reclaim unreferenced body blocks; all blocks count toward quota. Active bodies, pending ops, and recovery dependencies are never evicted; permanent purge operates per whole note after checking pending recoveries.

### Note Catalog and Body Sync

- **On-demand catalog sync**: Browsers sync the encrypted catalog page by page. Chunked notes derive catalog entries from their authenticated manifest; inline notes use an encrypted summary bound to account, object, revision, and ciphertext digest (submitted atomically with the body or backfilled by an unlocked browser; fetched inline if missing). Disabling catalog sync on the server triggers full mirror reconciliation on the next online sync.
- **Body sync policy**: The currently open note always syncs first. Policy is per-device/account, defaulting to **Only when needed**, with options for **Recent notes** (by updated time, default 20, range 1–200) or **All notes** when idle. Catalog and body availability track separately; editing unlocks only after body verification. Existing cached bodies work offline; attachments and history bodies still fetch on demand. Full-text search covers all titles and cached bodies by default, with an explicit action to download and search the entire vault.

### Revisions, Reconciliation, and Conflict Recovery

- **Server watermarks and retention**: Objects address by random ID; the server holds current ciphertext and monotonic revisions updated conditionally via `baseRevision`. Change notifications coalesce by object and category. User sync head, floor, and `epoch` persist separately rather than being inferred from remaining notifications. Tombstones and op receipts persist for 90 days; object creation reserves purge metadata budget so normal writes cannot starve deletion.
- **v3 full reconciliation**: Clients inspect sync status before read/write and verify `epoch` on every page. Sync `lease` lasts 90 days. When `epoch` changes, the cursor falls below `floor`, or `lease` expires, run full reconciliation:
  1. Record starting watermark `H`, paginate current object snapshot, then catch up changes after `H` (no cross-request read transaction).
  2. Browsers authenticate and persist atomically per page (staging remote snapshots/changes across epochs); app clients stage in ciphertext tables, then atomically swap the mirror, prune unseen objects, and advance the global cursor.
  3. Before replacement, preserve any intact local version missing or differing on the server along with available dependencies. Interruption, lock, or decrypt failure retains pending data and the original cursor.
- **Idempotency and expiry**: Operation IDs use `v2.<timestampMs>.<UUID>`; retries reuse the exact ID and ciphertext. Ops older than 90 days cannot replay or re-submit under a new ID: browsers restore them as new-UUID copies; app clients retain them returning `OPERATION_EXPIRED` pending explicit recovery. Older protocol clients get `426` without wiping cache or keys. Backup restores rotate `epoch`, forcing older-timeline local edits to save as recovery copies even when revision numbers match.
- **Concurrent conflicts**: Keep the server version and copy local edits + available attachments into an independent conflict copy (no automatic text merge):
  - Persist encrypted draft, attachment dependencies, and copy ID before copying; retries and restarts reuse the same identity.
  - Never replace the original note or drop its proposal until the local copy and dependencies persist completely; keep the source recovery record until copy and dependencies confirm on the server.
  - Never mistake transient read errors for missing attachments; report genuinely unavailable attachments while keeping Markdown references.
  - Settings exposes manual retry and draft export; unfinished recoveries count as pending items. Device clocks never arbitrate conflicts; purged object IDs are never reused. Cursor advances only after full page authentication and validation; SSE and Service Worker improve timeliness only, not correctness.

---

## History and Data Purge

### Trash

- Notes are the atomic unit of delete, restore, and permanent purge. Protected notes cannot be trashed. Trashing moves history and attachments along with the note (retained history flags do not block trashing).
- The server records the first trash timestamp; repeat syncs do not extend retention. Default purge window is 30 days (configurable to keep indefinitely; migrated legacy items receive at least 30 days' grace).
- Restoring brings back all history and attachments. Automatic history rotation pauses while trashed, and retention age excludes time spent in Trash. Restores reject sibling name collisions until resolved.

### History Snapshots and Budgets

- **Automatic history**: On by default every 10 minutes for edit sessions and idle checkpoints; keeps all snapshots for 24 hours, thins hourly then daily, expiring after 90 days by default. Application pre-edit snapshots count as automatic history (legacy types are not rewritten to preserve AAD and avoid deleting old manual snapshots).
- **Manual snapshots and retained versions**: Manual snapshots default to **Retained version** (exempt from auto-rotation even if later un-marked). **Clear history** removes only non-retained snapshots and reports removed/kept counts; retained versions must be un-marked before individual deletion. (Note: retention flags cannot resist DB deletion, account deletion, backup restore, or malicious admins.)
- **History budget and safe restore**: Users configure their history budget (default 256 MiB, or uncapped subject to total quota). Over budget, oldest un-retained automatic snapshots prune first—never manual, retained, or trashed history. When nothing can prune, new automatic snapshots pause while body saves continue unaffected. Pending local history stops adding at budget without dropping queued items. Overwriting a note from history first persists a safety checkpoint; restoring as a copy generates fresh attachment UUIDs and keys.

### Permanent Purge

- Permitted only with explicit online confirmation when the note and all its attachments/history are synced; confirmation binds the current sync `epoch` (epoch changes require re-confirmation). Unrelated failed queues do not block purging the target.
- Server cascades deletion of all history (including retained versions), attachments, and chunks in one transaction and emits a purge notification; clients clear associated caches.
- Because the server cannot inspect encrypted protection flags, trusted clients enforce protected-note guards. Uncommitted target data must never be discarded—free space or raise quota first.

### Storage Quotas and Cache Eviction

- **Total quota accounting**: Admins set total quota per user (inherit default 2 GiB, custom integer MiB, or unlimited). Usage sums current ciphertext objects, attachment chunks, all history, and avatar (including metadata and nonces); Trash is shown as a subset without double counting. Sessions, receipts, SQLite overhead, logs, and backups do not count toward user quota. Checks run inside write transactions on net growth.
- **Over-quota behavior**: Lowering quota never deletes data automatically. Over-quota accounts only block net increases; non-growing replacements, tombstones, and cleanup still succeed. Body/attachment writes never trigger history eviction for total quota; if a combined history rotation + write still exceeds quota, both roll back and queued data remains safe. Physical DB/WAL/SHM/backup sizes display separately; shrinking files requires explicit offline compaction.
- **Prompts and browser estimates**: Storage settings show server breakdown, local ciphertext estimate, pending sync count, unsaved local count, offline body coverage, and last full sync time. Alerts fire at 80% notice, 95% warning, and 100% block (deduplicated per tier for 24 hours). Sign-out displays pending counts with an export link without blocking on network. Browser storage estimates cover the entire origin, not a single user; persistent storage is opt-in and never substitutes for backups.
- **Local cache caps**: Synced attachment cache caps at 128 MiB and history body cache at 64 MiB (LRU); history catalogs stay cached with bodies fetched on demand. Active, unsynced, and recovery items are never evicted. Clear-history barriers block stale fetches from resurrecting cleared entries. Offline UI distinguishes cached vs. downloadable history.
- **Quota APIs (browser sessions only; excluded from app credentials)**:
  - `GET /api/account/storage`: Returns `totalBytes`, breakdown (`noteBytes`, `attachmentBytes`, `historyBytes`, `profileBytes`), Trash subset `trashBytes`, effective quota, and updated timestamp.
  - `PATCH /api/account/note-history-settings`: Accepts positive integer MiB `quotaBytes` or `null` for the current user's history budget.
  - `PATCH /api/admin/users/:userId/storage-quota` (admin): Accepts `{ mode: "inherit" | "limited" | "unlimited", bytes: number | null }` (`bytes` only for `limited`). Activation invites accept the same `storageQuota` shape; admins cannot alter user history budgets.
  - `GET /api/admin/storage` (admin): Read-only database status and size summary (no purge or compact actions).

---

## Attachments and Data Migration

### Attachment Storage, Sync, and Reads

- **Ownership and isolation**: Server persists note-UUID-to-attachment-UUID bindings, immutable across users and notes. Legacy ownership backfills after browser unlock; cascade purge and GC stay disabled until calibrated. Each attachment belongs to one note with a random UUID, independent key, and ~1 MiB chunks; duplicating, conflict-copying, or restoring as a copy generates new UUIDs and keys.
- **Persist before referencing**: Commit encrypted chunks, manifest, and outbox atomically before inserting the Markdown reference. Uploads run **chunks → manifest → owning note**. Downloads verify chunk identity, order, GCM tag, plaintext size, and digest before creating temporary Blob URLs.
- **Format and size limits**: Client checks magic signatures for raster images and rejects SVG. Built-in client cap is 25 MiB (server cap in [Deployment Guide · Production Configuration](deployment.en.md#production-configuration)).
- **Safe garbage collection**: Notes and new snapshots keep only live references. Unlocked clients submit GC candidates only after checking active body, all retained history, and pending graphs. The server verifies note revision, history version, and ownership version, waits a 90-day grace period, and re-verifies before physical deletion; any change cancels the candidate.

### External Image Display

- `https://` external images in rendered view (including read-only) load directly in the browser. CSP permits HTTPS for images only; scripts, fonts, and APIs remain self-only.
- Requests send `no-referrer`; reconnect retries only real image previews, never probing links inside code blocks or Front Matter. Load success or failure never alters Markdown, triggers saves, or enters undo history.
- **Privacy and offline boundary**: External images bypass the Mint Notes server, never convert to encrypted attachments, and are not cached by the Service Worker. Target hosts observe visitor IP, timestamp, and URL—use encrypted attachments for sensitive or offline-required images.

### Import/Export and Plaintext Boundary

- **Import validation and safety**: Runs wholly in-browser, supporting Markdown, plain text, and ZIP (up to 4,000 files per batch). ZIP imports preserve nested and empty folders; paths containing absolute roots, drive letters, NUL bytes, or `..` segments are rejected before normalization. Duplicate files rename with numbers; duplicate folder entries merge within one ZIP only (separate ZIPs never auto-merge).
- **Preflight and commit**: Read and validate the entire batch before writing; malformed archives abort before touching storage. Relative images resolve strictly within their source ZIP with magic-byte and size checks; missing, ambiguous, unsupported, or oversized images retain original links with warnings (remote images are never fetched). Duplicate references inside one note share one attachment; separate notes receive distinct identities and keys. Reference rewrites operate on exact source ranges without breaking code blocks, Front Matter, line endings, or ordinary links.
- **Per-note atomicity and cancellation**: Each note and its valid attachments encrypt and commit atomically before queueing sync. Whole batches are not all-or-nothing; on error, halt remaining items, preserve committed notes, and report renames, warnings, failures, and pending items. Locking or signing out cancels import/export immediately, waits for the active transaction, and discards stale results.
- **Portable export**: Single notes without attachments export as `.md`; notes with attachments or folders export as ZIP (`_attachments/` with rewritten relative paths). All export paths plan and deduplicate upfront (illegal chars, Unicode, casing, extensions, reserved names) to prevent silent overwrites or folder merging. Incomplete attachments abort export rather than producing partial archives.
- **Plaintext risk**: Exported files leave E2EE protection—store them on trusted devices or encrypt separately.

---

## Runtime Security and Maintenance

### Web Runtime and Content Security

- Production enforces HTTPS and a strict CSP. With `APP_ORIGIN` empty (default), mutating requests validate same-origin dynamically from protocol and Host (including port), rejecting missing Origin or non-HTTPS writes; explicit `APP_ORIGIN` enforces exact HTTPS origin match. Write protection pairs `SameSite=Strict` cookies with Origin checks. See [Deployment Guide · Reverse Proxy and Logging](deployment.en.md#reverse-proxy-and-logging).
- Raw HTML, executable embeds, runtime CDN scripts, remote fonts, and JavaScript `unsafe-eval` are disabled; KaTeX and Mermaid run from local bundles. Re-review CSP and trust boundaries before adding any analytics, external origins, raw HTML, or embeds.

### Database and Compatibility

- SQLite (schema `v10`, WAL mode) persists accounts, credentials, recovery keys, 2FA/recovery flows, sessions, endpoints, quotas, retention policies, current ciphertext objects, history, op receipts, sync watermarks, notifications, tombstones, and attachment chunks. Although bodies are ciphertext, the database still holds sensitive metadata and offline-guessable material requiring protection.
- Legacy `webmd-*` storage names, cookies, HTTP headers, AAD, attachment URLs, and export identifiers are compatibility protocol contracts: never rename them for branding without a full data-preserving migration. See [Deployment Guide · Restore and Upgrade](deployment.en.md#restore-and-upgrade).

### Logging and Operational Responsibilities

- **Server log output**: Logs go to stdout for host collection and rotation; the server never collects browser logs or writes logs to SQLite. Logs forbid raw URLs/queries, IPs, usernames, full IDs, headers, cookies, bodies, auth/recovery secrets, activation codes, ciphertexts, nonces, keys, and attachment bytes. Stack traces retain relative app paths only, omitting raw exception messages and absolute local paths. See [Deployment Guide · Structured Logging](deployment.en.md#structured-logging).
- **Local diagnostics**: Clients buffer recent redacted events in memory and persist only error-related records encrypted per account in IndexedDB (max 100 entries or 1 MiB per account; pruned after 7 days on unlock or viewing). Locking clears memory; signing out deletes that account's logs. Diagnostic write failures keep memory buffers without interrupting note saves or sync. User-triggered exports produce redacted plaintext.
- **Operations and cleanup**: Operators secure frontend artifacts, hosts, reverse proxies, `.env`, logs, databases, and backups. Use `server/backup.ts` (`pnpm backup`) for online backups—never copy a live database. Rehearse recovery-key, DB-backup, and plaintext-export recovery periodically. Revoked/expired sessions purge after 30 days, inactive app connections after 90 days, and revocation tasks after matching endpoint acknowledgment. See [Deployment Guide · Backups](deployment.en.md#backups).
