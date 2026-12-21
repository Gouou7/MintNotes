import type { FastifyReply, FastifyRequest } from "fastify";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { ServerConfig } from "../config.js";
import type { AppDatabase } from "../database.js";
import { createSessionToken, hashToken, verifyOpaqueSecret } from "../security.js";
import { SyncEventHub } from "../syncEvents.js";
import type { AuthGuard } from "../types.js";

const REMEMBERED_COOKIE_DAYS = 400;
const REMEMBERED_COOKIE_MS = REMEMBERED_COOKIE_DAYS * 24 * 60 * 60 * 1000;
type DeviceGrant = { id: string; secret: string };
type SessionSource = { passkeyId?: string; totpId?: string; endpointId?: string; rememberedGrant?: DeviceGrant };

function deviceName(userAgent: string): string {
  const browser = userAgent.includes("Edg/") ? "Edge"
    : userAgent.includes("OPR/") ? "Opera"
      : userAgent.includes("Chrome/") || userAgent.includes("CriOS/") ? "Chrome"
        : userAgent.includes("Firefox/") || userAgent.includes("FxiOS/") ? "Firefox"
          : userAgent.includes("Safari/") ? "Safari"
            : "Browser";
  const platform = userAgent.includes("iPad") ? "iPad"
    : userAgent.includes("iPhone") ? "iPhone"
      : userAgent.includes("Android") ? "Android"
        : userAgent.includes("Windows") ? "Windows"
          : userAgent.includes("Macintosh") ? "macOS"
            : userAgent.includes("Linux") ? "Linux"
              : "Unknown device";
  return `${browser} · ${platform}`;
}

export function createSessionService(
  db: AppDatabase,
  config: ServerConfig,
  syncEvents: SyncEventHub
) {
  const sessionCookie = config.production ? "__Host-webmd_session" : "webmd_session";
  const endpointCookie = config.production ? "__Host-webmd_endpoint" : "webmd_endpoint";

  const sessionCookieOptions = (expires?: Date) => ({
    path: "/",
    httpOnly: true,
    secure: config.production,
    sameSite: "strict" as const,
    ...(expires ? { expires } : {})
  });

  const endpointSummary = (endpointId: string, remembered: boolean) => ({
    id: endpointId,
    remembered
  });

  function browserHash(request: FastifyRequest, reply?: FastifyReply) {
    const existing = request.cookies[endpointCookie];
    if (existing && existing.length >= 32) return hashToken(existing);
    if (!reply) return undefined;
    const token = createSessionToken();
    reply.setCookie(endpointCookie, token, sessionCookieOptions());
    return hashToken(token);
  }

  function reserveEndpoint(userId: string, hash: string) {
    return (db.prepare("SELECT endpoint_id FROM trusted_endpoints WHERE user_id = ? AND endpoint_hash = ?")
      .get(userId, hash) as { endpoint_id: string } | undefined)?.endpoint_id ?? randomUUID();
  }

  function saveGrant(endpointId: string, grant: DeviceGrant, passkeyId: string | null, totpId: string | null = null) {
    db.prepare(`
      INSERT INTO device_grants(endpoint_id, grant_id, secret_hash, expires_at, passkey_id, totp_id) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint_id) DO UPDATE SET grant_id = excluded.grant_id, secret_hash = excluded.secret_hash,
        expires_at = excluded.expires_at, passkey_id = excluded.passkey_id, totp_id = excluded.totp_id
    `).run(endpointId, grant.id, hashToken(grant.secret), new Date(Date.now() + REMEMBERED_COOKIE_MS).toISOString(), passkeyId, totpId);
  }

  const authenticate: AuthGuard = async (request, reply) => {
    const rawToken = request.cookies[sessionCookie];
    if (!rawToken) {
      await reply.code(401).send({ error: "Authentication required", code: "BROWSER_SESSION_INVALID" });
      return;
    }
    const expected = request.headers["x-webmd-session"];
    if (!expected) {
      await reply.code(426).send({ error: "Client upgrade required", code: "BROWSER_UPGRADE_REQUIRED" });
      return;
    }
    const row = db.prepare(`
      SELECT u.id, u.username, u.display_name, u.role, u.disabled,
        s.session_id, s.endpoint_id, s.remembered, s.created_at AS session_created_at,
        s.last_seen_at, s.expires_at, e.first_seen_at AS endpoint_first_seen_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      JOIN trusted_endpoints e ON e.endpoint_id = s.endpoint_id AND e.user_id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND s.revoked_at IS NULL
        AND e.revoked_at IS NULL
    `).get(hashToken(rawToken), new Date().toISOString()) as
      | {
          id: string;
          username: string;
          display_name: string;
          role: "admin" | "user";
          disabled: number;
          session_id: string;
          endpoint_id: string;
          remembered: number;
          session_created_at: string;
          last_seen_at: string;
          expires_at: string;
          endpoint_first_seen_at: string;
        }
      | undefined;
    if (!row || row.disabled) {
      await reply.code(401).send({ error: "Session is no longer valid", code: "BROWSER_SESSION_INVALID" });
      return;
    }
    if (expected !== row.session_id) {
      await reply.code(409).send({ error: "Browser session changed", code: "BROWSER_SESSION_CHANGED" });
      return;
    }
    request.sessionUser = {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role
    };
    const now = new Date();
    const minuteAgo = new Date(now.getTime() - 60_000).toISOString();
    if (row.last_seen_at < minuteAgo) {
      db.transaction(() => {
        db.prepare(
          "UPDATE sessions SET last_seen_at = ? WHERE session_id = ? AND last_seen_at < ?"
        ).run(now.toISOString(), row.session_id, minuteAgo);
        db.prepare(
          "UPDATE trusted_endpoints SET last_seen_at = ?, ip_address = ? WHERE endpoint_id = ? AND user_id = ?"
        ).run(now.toISOString(), request.ip.slice(0, 100), row.endpoint_id, row.id);
      })();
    }
    request.sessionContext = {
      id: row.session_id,
      endpointId: row.endpoint_id,
      endpointFirstSeenAt: row.endpoint_first_seen_at,
      remembered: Boolean(row.remembered),
      createdAt: row.session_created_at,
      expiresAt: row.expires_at,
      lastSeenAt: row.last_seen_at < minuteAgo ? now.toISOString() : row.last_seen_at
    };
  };

  const requireAdmin: AuthGuard = async (request, reply) => {
    await authenticate(request, reply);
    if (reply.sent) return;
    if (request.sessionUser?.role !== "admin") {
      await reply.code(403).send({ error: "Administrator access required" });
    }
  };

  const setSession = (
    request: FastifyRequest,
    reply: FastifyReply,
    userId: string,
    remembered = false,
    source?: SessionSource
  ) => {
    const rawToken = createSessionToken();
    const now = new Date();
    const expires = new Date(
      now.getTime() + (remembered ? REMEMBERED_COOKIE_MS : config.sessionTtlHours * 60 * 60 * 1000)
    );
    const userAgent = String(request.headers["user-agent"] ?? "").slice(0, 500);
    let rawEndpoint = request.cookies[endpointCookie];
    if (!rawEndpoint || rawEndpoint.length < 32) rawEndpoint = createSessionToken();
    const endpointHash = hashToken(rawEndpoint);
    const ipAddress = request.ip.slice(0, 100);
    const currentEndpoint = db.prepare(
      "SELECT endpoint_id, revoked_at FROM trusted_endpoints WHERE user_id = ? AND endpoint_hash = ?"
    ).get(userId, endpointHash) as { endpoint_id: string; revoked_at: string | null } | undefined;
    const endpointId = currentEndpoint?.endpoint_id ?? source?.endpointId ?? randomUUID();
    if (source?.endpointId && source.endpointId !== endpointId) {
      throw Object.assign(new Error("Browser endpoint changed"), { statusCode: 409 });
    }
    const sessionId = randomUUID();
    const retired = db.transaction(() => {
      if (currentEndpoint) {
        db.prepare(`
          UPDATE trusted_endpoints SET device_name = ?, user_agent = ?, ip_address = ?,
            last_login_at = ?, last_seen_at = ?, login_count = login_count + 1,
            remembered = ?, revoked_at = NULL
          WHERE endpoint_id = ? AND user_id = ?
        `).run(
          deviceName(userAgent),
          userAgent,
          ipAddress,
          now.toISOString(),
          now.toISOString(),
          remembered ? 1 : 0,
          endpointId,
          userId
        );
      } else {
        db.prepare(`
          INSERT INTO trusted_endpoints (
            endpoint_id, user_id, endpoint_hash, device_name, user_agent, ip_address,
            first_seen_at, last_login_at, last_seen_at, remembered
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          endpointId,
          userId,
          endpointHash,
          deviceName(userAgent),
          userAgent,
          ipAddress,
          now.toISOString(),
          now.toISOString(),
          now.toISOString(),
          remembered ? 1 : 0
        );
      }
      if (!remembered || currentEndpoint?.revoked_at) db.prepare("DELETE FROM device_grants WHERE endpoint_id = ?").run(endpointId);
      if (source?.rememberedGrant) saveGrant(endpointId, source.rememberedGrant, source.passkeyId ?? null);
      const retired = db.prepare(`
        UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL AND endpoint_id IN (
          SELECT endpoint_id FROM trusted_endpoints WHERE endpoint_hash = ?
        ) RETURNING session_id
      `).all(now.toISOString(), endpointHash) as Array<{ session_id: string }>;
      db.prepare(`
        INSERT INTO sessions (
          token_hash, session_id, user_id, endpoint_id, remembered, device_name, user_agent,
          ip_address, created_at, last_seen_at, expires_at, passkey_id, totp_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        hashToken(rawToken),
        sessionId,
        userId,
        endpointId,
        remembered ? 1 : 0,
        deviceName(userAgent),
        userAgent,
        ipAddress,
        now.toISOString(),
        now.toISOString(),
        expires.toISOString(),
        source?.passkeyId ?? null,
        source?.totpId ?? null
      );
      return retired;
    }).immediate();
    for (const previous of retired) syncEvents.closeSession(previous.session_id);
    reply.setCookie(endpointCookie, rawEndpoint, {
      path: "/",
      httpOnly: true,
      secure: config.production,
      sameSite: "strict",
      expires: new Date(now.getTime() + REMEMBERED_COOKIE_MS)
    });
    reply.setCookie(sessionCookie, rawToken, sessionCookieOptions(remembered ? expires : undefined));
    return { endpoint: endpointSummary(endpointId, remembered), sessionId };
  };

  function enroll(request: FastifyRequest, grant: { id: string; secret: string; authSecret: string }) {
    const context = request.sessionContext!;
    if (!context.remembered) return false;
    const user = db.prepare(`
      SELECT u.auth_salt, u.auth_hash, t.credential_id, s.totp_id
      FROM users u JOIN sessions s ON s.user_id = u.id
      LEFT JOIN auth_totp t ON t.user_id = u.id
      WHERE u.id = ? AND u.disabled = 0 AND s.session_id = ? AND s.revoked_at IS NULL
    `).get(request.sessionUser!.id, context.id) as {
      auth_salt: string; auth_hash: string; credential_id: string | null; totp_id: string | null;
    } | undefined;
    if (!user || !verifyOpaqueSecret(grant.authSecret, user.auth_salt, user.auth_hash)) return false;
    if (user.credential_id && user.credential_id !== user.totp_id) return false;
    const secretHash = hashToken(grant.secret);
    const current = db.prepare("SELECT grant_id, secret_hash, passkey_id FROM device_grants WHERE endpoint_id = ?")
      .get(context.endpointId) as { grant_id: string; secret_hash: string; passkey_id: string | null } | undefined;
    if (current?.grant_id === grant.id) return current.passkey_id === null && current.secret_hash === secretHash;
    if (db.prepare("SELECT 1 FROM device_grants WHERE grant_id = ?").get(grant.id)) return false;
    saveGrant(context.endpointId, grant, null, user.credential_id);
    return true;
  }

  function resume(request: FastifyRequest, reply: FastifyReply, id: string, secret: string) {
    const browser = request.cookies[endpointCookie];
    if (!browser) return;
    const now = new Date();
    const grant = db.prepare(`
      SELECT g.secret_hash, g.passkey_id, g.totp_id, g.expires_at AS grant_expiry, e.endpoint_id, u.id, u.username,
        u.display_name AS displayName, u.role
      FROM device_grants g JOIN trusted_endpoints e USING (endpoint_id)
      JOIN users u ON u.id = e.user_id
      WHERE g.grant_id = ? AND e.endpoint_hash = ? AND e.revoked_at IS NULL
        AND e.remembered = 1 AND u.disabled = 0 AND g.expires_at > ?
        AND (g.passkey_id IS NULL OR EXISTS (SELECT 1 FROM passkeys p WHERE p.id = g.passkey_id AND p.user_id = u.id))
        AND (g.passkey_id IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM auth_totp t WHERE t.user_id = u.id AND t.credential_id IS NOT g.totp_id
        ))
    `).get(id, hashToken(browser), now.toISOString()) as {
      secret_hash: string; grant_expiry: string; endpoint_id: string; passkey_id: string | null; totp_id: string | null;
      id: string; username: string; displayName: string; role: "admin" | "user";
    } | undefined;
    if (!grant || !timingSafeEqual(Buffer.from(grant.secret_hash), Buffer.from(hashToken(secret)))) return;

    const cookie = request.cookies[sessionCookie];
    const active = cookie ? db.prepare(`
      SELECT session_id, expires_at FROM sessions
      WHERE token_hash = ? AND endpoint_id = ? AND revoked_at IS NULL AND expires_at > ? AND passkey_id IS ?
    `).get(hashToken(cookie), grant.endpoint_id, now.toISOString(), grant.passkey_id) as { session_id: string; expires_at: string } | undefined : undefined;
    const renewalCutoff = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const expires = new Date(now.getTime() + REMEMBERED_COOKIE_MS);
    const session = active ? { sessionId: active.session_id, endpoint: endpointSummary(grant.endpoint_id, true) }
      : setSession(request, reply, grant.id, true, {
        passkeyId: grant.passkey_id ?? undefined,
        totpId: grant.totp_id ?? undefined
      });
    if (active && active.expires_at < renewalCutoff) {
      db.prepare("UPDATE sessions SET expires_at = ? WHERE session_id = ?").run(expires.toISOString(), active.session_id);
      reply.setCookie(sessionCookie, cookie!, sessionCookieOptions(expires));
      reply.setCookie(endpointCookie, browser, sessionCookieOptions(expires));
    }
    if (grant.grant_expiry < renewalCutoff) {
      db.prepare("UPDATE device_grants SET expires_at = ? WHERE grant_id = ?").run(expires.toISOString(), id);
    }
    return { ...session, user: { id: grant.id, username: grant.username, displayName: grant.displayName, role: grant.role } };
  }

  function close(sessionId: string) {
    db.prepare("UPDATE sessions SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL")
      .run(new Date().toISOString(), sessionId);
    syncEvents.closeSession(sessionId);
  }

  function revokeEndpoint(userId: string, endpointId: string) {
    db.prepare(`
      DELETE FROM auth_totp_flows WHERE purpose = 'login'
        AND binding = (SELECT endpoint_hash FROM trusted_endpoints WHERE user_id = ? AND endpoint_id = ?)
    `).run(userId, endpointId);
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare("DELETE FROM device_grants WHERE endpoint_id = ? AND endpoint_id IN (SELECT endpoint_id FROM trusted_endpoints WHERE user_id = ?)").run(endpointId, userId);
      db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND endpoint_id = ? AND revoked_at IS NULL").run(now, userId, endpointId);
      db.prepare("UPDATE trusted_endpoints SET remembered = 0, revoked_at = ? WHERE user_id = ? AND endpoint_id = ?").run(now, userId, endpointId);
    })();
    syncEvents.closeEndpoint(userId, endpointId);
  }

  function revokeBrowserGrant(request: FastifyRequest, target: { endpointId: string; grantId?: string; sessionId?: string }) {
    const { endpointId, grantId, sessionId } = target;
    const browser = request.cookies[endpointCookie];
    if (!browser) return false;
    const endpoint = db.prepare(`
      SELECT e.user_id, g.grant_id FROM trusted_endpoints e
      LEFT JOIN device_grants g USING (endpoint_id)
      WHERE e.endpoint_id = ? AND e.endpoint_hash = ?
    `).get(endpointId, hashToken(browser)) as { user_id: string; grant_id: string | null } | undefined;
    if (!endpoint) return false;
    if (endpoint.grant_id) {
      if (endpoint.grant_id === grantId) revokeEndpoint(endpoint.user_id, endpointId);
      return true;
    }
    // Legacy tasks lack an authorization identity. The upgrade already retired those sessions.
    if (!sessionId || !db.prepare("SELECT 1 FROM sessions WHERE endpoint_id = ? AND session_id = ?").get(endpointId, sessionId)) {
      return true;
    }
    close(sessionId);
    const active = db.prepare("SELECT 1 FROM sessions WHERE endpoint_id = ? AND revoked_at IS NULL AND expires_at > ?")
      .get(endpointId, new Date().toISOString());
    if (!active) revokeEndpoint(endpoint.user_id, endpointId);
    return true;
  }

  return {
    browserHash,
    reserveEndpoint,
    enroll,
    resume,
    close,
    revokeEndpoint,
    revokeBrowserGrant,
    authenticate,
    requireAdmin,
    setSession,
    endpointSummary,
    sessionCookie
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
