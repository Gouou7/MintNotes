export const APPLICATION_PROTOCOL_VERSION = 3 as const;
export const APPLICATION_API_PREFIX = "/api/apps/v3";
export const SERVER_APPLICATION_VERSION = "3.1" as const;
export const MIN_CLIENT_APPLICATION_VERSION = "3.1" as const;
export const CLIENT_APPLICATION_VERSION = "3.1" as const;
export const SUPPORTED_SERVER_VERSION_RANGE = "3.1-3.*" as const;

export const APPLICATION_HEADER_PROTOCOL = "x-webmd-protocol" as const;
export const APPLICATION_HEADER_CLIENT_VERSION = "x-webmd-app-client-version" as const;
export const APPLICATION_HEADER_SUPPORTED_SERVER = "x-webmd-app-supported-server" as const;
export const APPLICATION_HEADER_SERVER_VERSION = "x-webmd-app-server-version" as const;

export type ApplicationAccess = "read" | "read-write";

export interface VaultEnvelope {
  version: 1;
  ciphertext: string;
  nonce: string;
}

export interface ApplicationPolicy {
  name: string;
  idleTimeoutDays: 7 | 30 | 90 | null;
  expiresAt: string | null;
}

export interface ApplicationConnection extends ApplicationPolicy {
  connectionId: string;
  access: ApplicationAccess;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  validUntil: string | null;
  status: "active" | "expired" | "revoked";
}

export interface ApplicationCredential {
  applicationKey: string;
  connectionId: string;
  authSecret: string;
  vaultEnvelope: VaultEnvelope;
}

export interface CreateApplicationConnectionRequest extends ApplicationPolicy {
  connectionId: string;
  access: ApplicationAccess;
  authSecret: string;
  vaultEnvelope: VaultEnvelope;
}

export interface ApplicationConnectionBootstrap {
  protocolVersion: 3;
  applicationVersion: string;
  minClientApplicationVersion?: string;
  objectSchemaVersion: 2;
  encryptionVersion: 1;
  objectSchemaVersions?: number[];
  encryptionVersions?: number[];
  bodyChunkingEnabled?: boolean;
  userId: string;
  connection: ApplicationConnection;
  vaultEnvelope: VaultEnvelope;
  historyEnabled: boolean;
  historyQuotaBytes?: number | null;
  quotaBytes?: number | null;
  serverTime: string;
}

export class ApplicationError extends Error {
  constructor(public code: string, message: string, public status = 0) {
    super(message);
    this.name = "ApplicationError";
  }
}

export function effectiveApplicationExpiry(policy: {
  createdAt: string;
  lastUsedAt: string | null;
  idleTimeoutDays: number | null;
  expiresAt: string | null;
}): string | null {
  const deadlines = [
    policy.expiresAt ? Date.parse(policy.expiresAt) : Infinity,
    policy.idleTimeoutDays === null ? Infinity
      : Date.parse(policy.lastUsedAt ?? policy.createdAt) + policy.idleTimeoutDays * 86_400_000
  ];
  const deadline = Math.min(...deadlines);
  return Number.isFinite(deadline) ? new Date(deadline).toISOString() : null;
}

export function assertApplicationActive(connection: ApplicationConnection, now = Date.now()): void {
  if (connection.revokedAt || connection.status === "revoked") {
    throw new ApplicationError("APPLICATION_REVOKED", "Application connection was revoked", 401);
  }
  if (connection.status === "expired" || (connection.validUntil && Date.parse(connection.validUntil) <= now)) {
    throw new ApplicationError("APPLICATION_EXPIRED", "Application connection expired", 401);
  }
}

export interface ParsedApplicationVersion {
  major: number;
  minor: number;
}

export interface ParsedApplicationVersionRange {
  min: ParsedApplicationVersion;
  maxMajor: number;
  maxMinor: number | null;
}

const VERSION_PATTERN = /^(\d{1,4})\.(\d{1,4})$/;
const RANGE_PATTERN = /^(\d{1,4})\.(\d{1,4})-(\d{1,4})\.(\d{1,4}|\*)$/;

function hasLeadingZero(digits: string): boolean {
  return digits.length > 1 && digits.startsWith("0");
}

export function parseApplicationVersion(raw: unknown): ParsedApplicationVersion | null {
  if (typeof raw !== "string") return null;
  const match = VERSION_PATTERN.exec(raw.trim());
  if (!match || hasLeadingZero(match[1]) || hasLeadingZero(match[2])) return null;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

export function compareApplicationVersions(a: ParsedApplicationVersion, b: ParsedApplicationVersion): number {
  return a.major !== b.major ? a.major - b.major : a.minor - b.minor;
}

export function parseApplicationVersionRange(raw: unknown): ParsedApplicationVersionRange | null {
  if (typeof raw !== "string") return null;
  const match = RANGE_PATTERN.exec(raw.trim());
  if (!match) return null;
  if (hasLeadingZero(match[1]) || hasLeadingZero(match[2]) || hasLeadingZero(match[3])
    || (match[4] !== "*" && hasLeadingZero(match[4]))) {
    return null;
  }
  const min = { major: Number(match[1]), minor: Number(match[2]) };
  const maxMajor = Number(match[3]);
  const maxMinor = match[4] === "*" ? null : Number(match[4]);
  if (maxMajor < min.major || (maxMajor === min.major && maxMinor !== null && maxMinor < min.minor)) {
    return null;
  }
  return { min, maxMajor, maxMinor };
}

export function checkVersionAgainstRange(
  version: ParsedApplicationVersion,
  range: ParsedApplicationVersionRange
): "compatible" | "below_min" | "above_max" {
  if (compareApplicationVersions(version, range.min) < 0) return "below_min";
  if (version.major > range.maxMajor) return "above_max";
  if (version.major === range.maxMajor && range.maxMinor !== null && version.minor > range.maxMinor) return "above_max";
  return "compatible";
}

export function applicationRequestHeaders(
  clientVersion: string = CLIENT_APPLICATION_VERSION,
  supportedServerRange: string = SUPPORTED_SERVER_VERSION_RANGE
): Record<string, string> {
  return {
    "X-WebMD-Protocol": String(APPLICATION_PROTOCOL_VERSION),
    "X-WebMD-App-Client-Version": clientVersion,
    "X-WebMD-App-Supported-Server": supportedServerRange
  };
}

export const VERSION_MISMATCH_ERROR_CODES = new Set([
  "CLIENT_UPGRADE_REQUIRED",
  "SERVER_UPGRADE_REQUIRED",
  "PROTOCOL_UPGRADE_REQUIRED",
  "PROTOCOL_UNSUPPORTED",
  "APPLICATION_VERSION_INVALID"
]);

export function isVersionMismatchError(error: unknown): error is ApplicationError {
  return error instanceof ApplicationError && VERSION_MISMATCH_ERROR_CODES.has(error.code);
}

export function assertSupportedServerVersion(
  rawServerVersion: unknown,
  supportedRange: string = SUPPORTED_SERVER_VERSION_RANGE
): string {
  const range = parseApplicationVersionRange(supportedRange);
  if (!range) throw new ApplicationError("APPLICATION_VERSION_INVALID", "Invalid supported server version range");
  const serverVersion = parseApplicationVersion(rawServerVersion);
  if (!serverVersion) {
    throw new ApplicationError("SERVER_UPGRADE_REQUIRED", "Server does not declare a compatible application connection version", 426);
  }
  const outcome = checkVersionAgainstRange(serverVersion, range);
  if (outcome === "below_min") {
    throw new ApplicationError("SERVER_UPGRADE_REQUIRED", "Mint Notes server upgrade required for this application client", 426);
  }
  if (outcome === "above_max") {
    throw new ApplicationError("CLIENT_UPGRADE_REQUIRED", "Application client upgrade required for this Mint Notes server", 426);
  }
  return `${serverVersion.major}.${serverVersion.minor}`;
}
