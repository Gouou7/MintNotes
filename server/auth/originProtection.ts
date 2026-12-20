import type { FastifyInstance } from "fastify";
import type { ServerConfig } from "../config.js";
import { describeOriginRejection, logEvent, type ServerLogEventFields } from "../logging.js";

function originDifference(origin: string, allowed: string): ServerLogEventFields["security.origin_rejected"]["detail"] {
  try {
    const actual = new URL(origin);
    const expected = new URL(allowed);
    if (actual.protocol !== expected.protocol) return "scheme";
    if (actual.hostname !== expected.hostname) return "host";
    if (actual.port !== expected.port) return "port";
    return "other";
  } catch {
    return "invalid_origin";
  }
}

export function registerOriginProtection(
  app: FastifyInstance,
  config: Pick<ServerConfig, "production" | "appOrigin">
): void {
  app.addHook("onRequest", async (request, reply) => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && !request.routeOptions.config.applicationAuth) return;
    const originMode = config.appOrigin ? "configured" : "automatic";
    const origin = request.headers.origin;
    if (!origin) {
      // Only explicitly registered application routes have this flag. They
      // independently authenticate Bearer credentials and never use Cookies.
      if (request.routeOptions.config.applicationAuth) return;
      if (config.production || config.appOrigin) {
        describeOriginRejection(request, "ORIGIN_REQUIRED");
        logEvent(request.log, "warn", "security.origin_rejected", { reason: "missing", originMode });
        return reply.code(403).send({ error: "Origin header required for state change" });
      }
      return;
    }
    // Keep the original Host (including its port). The controlled proxy must
    // preserve it and overwrite forwarded headers before reaching the app.
    const allowed = config.appOrigin ?? `${request.protocol}://${request.headers.host}`;
    const insecureAutomaticOrigin = !config.appOrigin && config.production && request.protocol !== "https";
    if (insecureAutomaticOrigin || origin !== allowed) {
      describeOriginRejection(request, "CROSS_ORIGIN_REJECTED");
      logEvent(request.log, "warn", "security.origin_rejected", {
        reason: "mismatch", originMode, detail: insecureAutomaticOrigin ? "insecure_proxy_scheme" : originDifference(origin, allowed)
      });
      return reply.code(403).send({ error: "Cross-origin state change rejected" });
    }
  });
}
