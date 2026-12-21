import { isIP } from "node:net";
import type { FastifyRequest } from "fastify";
import type { ServerConfig } from "../config.js";

export function passkeyOrigin(config: ServerConfig, request: FastifyRequest) {
  const origin = config.appOrigin ?? `${request.protocol}://${request.headers.host}`;
  if (config.production && !config.appOrigin) return undefined;
  try {
    const url = new URL(origin);
    const rpId = url.hostname;
    if (url.origin !== origin || isIP(rpId) || rpId.startsWith("[")) return undefined;
    if (rpId === "localhost" ? !["http:", "https:"].includes(url.protocol) : url.protocol !== "https:" || !rpId.includes(".")) return undefined;
    return { origin, rpId };
  } catch {
    return undefined;
  }
}
