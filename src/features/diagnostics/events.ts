import { z } from "zod";
import { APP_VERSION } from "../../version";

export const diagnosticPhases = [
  "save-read", "save-encrypt", "save-write", "sync-prepare", "sync-upload", "sync-pull",
  "sync-integrity", "body-load", "body-verify", "attachment-load", "workspace-load", "workspace-verify",
  "auth", "app"
] as const;

export const diagnosticReasons = [
  "LOCAL_STORAGE", "DATABASE_UPGRADE_BLOCKED", "OUT_OF_SPACE", "ENCRYPTION_FAILED", "INTEGRITY_FAILED", "NETWORK_ERROR",
  "NETWORK_TIMEOUT", "REQUEST_FAILED", "SYNC_FAILED", "UNEXPECTED_ERROR", "BATCH_CONFLICT", "RECONCILE", "CONFLICT_RECOVERY_FAILED",
  "BODY_PENDING", "REMOTE_DEFERRED", "POLLING_FALLBACK",
  "CONTENT_QUOTA_EXCEEDED", "HISTORY_QUOTA_EXCEEDED", "METADATA_QUOTA_EXCEEDED",
  "BROWSER_SESSION_INVALID", "BROWSER_SESSION_CHANGED", "DEVICE_REAUTH_REQUIRED",
  "BROWSER_UPGRADE_REQUIRED", "PROTOCOL_UPGRADE_REQUIRED", "CLIENT_UPGRADE_REQUIRED",
  "SERVER_UPGRADE_REQUIRED", "APPLICATION_VERSION_INVALID", "SYNC_RECONCILE_REQUIRED",
  "BODY_BLOCK_MISSING", "OPERATION_EXPIRED", "ATTACHMENT_OWNERSHIP_CONFLICT", "OWNERSHIP_INCOMPLETE"
] as const;

const requestRoutes = [
  "auth-config", "auth-parameters", "auth-login", "auth-register", "auth-activate", "auth-recovery",
  "session", "sync-status", "sync-pull", "sync-snapshot", "sync-stream", "objects",
  "objects-batch", "body-blocks", "attachments", "history", "api"
] as const;

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const version = z.string().regex(/^(development|\d{1,9}\.\d{1,9}\.\d{1,9})$/);
export const requestDiagnosticSchema = z.object({
  id: uuid.optional(),
  route: z.enum(requestRoutes),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
  status: z.number().int().min(100).max(599),
  durationMs: integer
});

const eventSchema = z.object({
  at: integer,
  phase: z.enum(diagnosticPhases),
  outcome: z.enum(["ok", "failed", "pending"]),
  reason: z.enum(diagnosticReasons).optional(),
  count: integer.optional(),
  request: requestDiagnosticSchema.optional(),
  localSave: z.enum(["complete", "incomplete"]).optional()
});

export const incidentSchema = z.object({
  id: uuid,
  version,
  firstAt: integer,
  lastAt: integer,
  failures: integer,
  recoveredAt: integer.optional(),
  failure: eventSchema,
  context: z.array(eventSchema).max(20)
});

export type DiagnosticPhase = typeof diagnosticPhases[number];
export type DiagnosticReason = typeof diagnosticReasons[number];
export type DiagnosticEvent = z.infer<typeof eventSchema>;
export type RequestDiagnostic = z.infer<typeof requestDiagnosticSchema>;
export type DiagnosticIncident = z.infer<typeof incidentSchema>;

export function diagnosticEvent(input: Omit<DiagnosticEvent, "at">): DiagnosticEvent | undefined {
  const result = eventSchema.safeParse({ ...input, at: Date.now() });
  return result.success ? result.data : undefined;
}

export function diagnosticReason(code: unknown): DiagnosticReason | undefined {
  return diagnosticReasons.find((reason) => reason === code);
}

export const diagnosticVersion = version.safeParse(APP_VERSION).data ?? "development";

export function requestDiagnostic(path: string, method: string | undefined, response: Response, duration: number) {
  const pathname = path.split("?")[0];
  // A closed set of labels keeps every path parameter out of diagnostic output.
  const routes: [RegExp, RequestDiagnostic["route"]][] = [
    [/^\/api\/auth\/config$/, "auth-config"], [/^\/api\/auth\/parameters\//, "auth-parameters"],
    [/^\/api\/auth\/login$/, "auth-login"], [/^\/api\/auth\/register$/, "auth-register"],
    [/^\/api\/auth\/activate$/, "auth-activate"], [/^\/api\/auth\/recover/, "auth-recovery"],
    [/^\/api\/auth\/(me|session)(\/|$)/, "session"], [/^\/api\/sync\/status$/, "sync-status"],
    [/^\/api\/sync$/, "sync-pull"], [/^\/api\/sync\/snapshot$/, "sync-snapshot"],
    [/^\/api\/sync\/events$/, "sync-stream"], [/^\/api\/objects\/batch$/, "objects-batch"],
    [/\/body-blocks(\/|$)/, "body-blocks"], [/^\/api\/objects(\/|$)/, "objects"],
    [/^\/api\/attachments(\/|$)/, "attachments"], [/\/history(\/|$)/, "history"]
  ];
  const result = requestDiagnosticSchema.safeParse({
    id: uuid.safeParse(response.headers.get("X-Request-ID")).data,
    route: routes.find(([pattern]) => pattern.test(pathname))?.[1] ?? "api",
    method: ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method ?? "GET") ? method ?? "GET" : undefined,
    status: response.status,
    durationMs: Math.round(duration)
  });
  return result.data;
}

export function isDiagnosticCancellation(error: unknown) {
  return error instanceof Error && error.name === "AbortError";
}

export function diagnosticFailureThreshold(failure: { reason: DiagnosticReason; request?: RequestDiagnostic }) {
  if (failure.reason === "NETWORK_TIMEOUT" || failure.reason === "NETWORK_ERROR" || failure.reason === "SYNC_FAILED") return 3;
  const status = failure.request?.status;
  return failure.reason === "REQUEST_FAILED" && (status === 429 || (status !== undefined && status >= 500)) ? 3 : 1;
}
