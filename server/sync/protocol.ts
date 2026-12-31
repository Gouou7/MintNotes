import { createHmac, timingSafeEqual } from "node:crypto";
import {
  APPLICATION_HEADER_CLIENT_VERSION,
  APPLICATION_HEADER_PROTOCOL,
  APPLICATION_HEADER_SUPPORTED_SERVER,
  MIN_CLIENT_APPLICATION_VERSION,
  SERVER_APPLICATION_VERSION,
  checkVersionAgainstRange,
  compareApplicationVersions,
  parseApplicationVersion,
  parseApplicationVersionRange
} from "@mint-notes/application-client";
import type { FastifyInstance } from "fastify";
import type { AppDatabase } from "../database.js";
import { SYNC_LIFETIME_MS, syncState } from "./lifecycle.js";

export function issueSyncLease(db: AppDatabase, userId: string): string {
  const state = syncState(db, userId);
  const row = db.prepare("SELECT lease_secret FROM sync_state WHERE user_id = ?").get(userId) as { lease_secret: string };
  const data = Buffer.from(JSON.stringify([state.epoch, Date.now()])).toString("base64url");
  return `${data}.${createHmac("sha256", row.lease_secret).update(userId).update(data).digest("base64url")}`;
}
export function validSyncLease(db: AppDatabase, userId: string, lease: unknown): boolean {
  if (typeof lease !== "string" || lease.length > 500) return false;
  try {
    const [data, signature] = lease.split(".");
    const [epoch, issued] = JSON.parse(Buffer.from(data, "base64url").toString());
    const row = db.prepare("SELECT epoch, lease_secret FROM sync_state WHERE user_id = ?").get(userId) as { epoch: string; lease_secret: string } | undefined;
    if (!row || row.epoch !== epoch || !Number.isSafeInteger(issued) || issued > Date.now() + 300_000 || issued <= Date.now() - SYNC_LIFETIME_MS) return false;
    const expected = createHmac("sha256", row.lease_secret).update(userId).update(data).digest();
    const actual = Buffer.from(signature, "base64url");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}
export function validSyncMutation(db: AppDatabase, userId: string, headers: Record<string, unknown>): boolean {
  return headers["x-webmd-sync-epoch"] === syncState(db, userId).epoch
    && validSyncLease(db, userId, headers["x-webmd-sync-lease"]);
}
export function validateApplicationProtocol(
  path: string,
  headers: Record<string, unknown>,
  options: { serverVersion?: string; minClientVersion?: string } = {}
): { status: 400 | 404 | 426; body: Record<string, unknown> } | null {
  if (!(path === "/api/apps" || path.startsWith("/api/apps/"))) return null;
  const serverVersionStr = options.serverVersion ?? SERVER_APPLICATION_VERSION;
  const minClientVersionStr = options.minClientVersion ?? MIN_CLIENT_APPLICATION_VERSION;
  const serverVersion = parseApplicationVersion(serverVersionStr)!;
  const minClientVersion = parseApplicationVersion(minClientVersionStr)!;
  const versionPayload = {
    protocolVersion: serverVersion.major,
    serverApplicationVersion: serverVersionStr,
    minClientApplicationVersion: minClientVersionStr
  };

  const routeMatch = /^\/api\/apps\/v(\d{1,4})(?:\/|$)/.exec(path);
  if (!routeMatch) {
    return {
      status: 404,
      body: { error: "Unknown application API version path", code: "APPLICATION_ROUTE_NOT_FOUND", ...versionPayload }
    };
  }

  const rawClientVersion = headers[APPLICATION_HEADER_CLIENT_VERSION];
  const rawSupportedRange = headers[APPLICATION_HEADER_SUPPORTED_SERVER];
  const hasHandshakeHeaders = rawClientVersion !== undefined || rawSupportedRange !== undefined;

  const requestedMajor = Number(routeMatch[1]);
  if (requestedMajor < serverVersion.major) {
    return {
      status: 426,
      body: {
        error: "Application client upgrade required",
        code: hasHandshakeHeaders ? "CLIENT_UPGRADE_REQUIRED" : "PROTOCOL_UPGRADE_REQUIRED",
        ...versionPayload
      }
    };
  }
  if (requestedMajor > serverVersion.major) {
    return {
      status: 426,
      body: { error: "Mint Notes server upgrade required", code: "SERVER_UPGRADE_REQUIRED", ...versionPayload }
    };
  }

  if (headers[APPLICATION_HEADER_PROTOCOL] !== String(serverVersion.major) || !hasHandshakeHeaders) {
    return {
      status: 426,
      body: { error: "Application client upgrade required", code: "PROTOCOL_UPGRADE_REQUIRED", ...versionPayload }
    };
  }

  const clientVersion = parseApplicationVersion(rawClientVersion);
  const supportedRange = parseApplicationVersionRange(rawSupportedRange);
  if (!clientVersion || !supportedRange) {
    return {
      status: 400,
      body: { error: "Invalid application version headers", code: "APPLICATION_VERSION_INVALID", ...versionPayload }
    };
  }

  const rangeCheck = checkVersionAgainstRange(serverVersion, supportedRange);
  if (rangeCheck === "below_min") {
    return {
      status: 426,
      body: { error: "Mint Notes server upgrade required", code: "SERVER_UPGRADE_REQUIRED", ...versionPayload }
    };
  }
  if (rangeCheck === "above_max" || compareApplicationVersions(clientVersion, minClientVersion) < 0) {
    return {
      status: 426,
      body: { error: "Application client upgrade required", code: "CLIENT_UPGRADE_REQUIRED", ...versionPayload }
    };
  }

  return null;
}

export function registerProtocolGate(app: FastifyInstance) {
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0];
    if (path === "/api/apps" || path.startsWith("/api/apps/")) {
      reply.header("X-WebMD-App-Server-Version", SERVER_APPLICATION_VERSION);
      const rejection = validateApplicationProtocol(path, request.headers);
      if (rejection) return reply.code(rejection.status).send(rejection.body);
      return;
    }
    if (/^\/api\/(?:sync(?:\/|$)|objects(?:\/|$)|attachments(?:\/|$)|notes\/)/.test(path)
      && request.headers["x-webmd-protocol"] !== "3"
      && !(path === "/api/sync/events" && new URL(request.url, "http://localhost").searchParams.get("protocol") === "3")) {
      return reply.code(426).send({ error: "Client upgrade required", code: "PROTOCOL_UPGRADE_REQUIRED", protocolVersion: 3 });
    }
  });
}
