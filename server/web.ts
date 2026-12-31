import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply } from "fastify";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const REVALIDATE = "public, max-age=0, must-revalidate";
const IMMUTABLE = "public, max-age=31536000, immutable";
const MANIFEST = "manifest.webmanifest";
const WINDOWS_MANIFEST = "manifest-windows.webmanifest";

export function staticCacheControl(filePath: string): string {
  return filePath.includes("/assets/") || filePath.includes("\\assets\\")
    ? IMMUTABLE
    : REVALIDATE;
}

function setStaticHeaders(reply: FastifyReply, filePath: string): void {
  reply.header("Cache-Control", staticCacheControl(filePath));
}

export async function registerWebRoutes(app: FastifyInstance, webRoot = resolve("dist")): Promise<void> {
  if (!existsSync(webRoot)) return;
  const hasWindowsManifest = existsSync(resolve(webRoot, WINDOWS_MANIFEST));
  await app.register(fastifyStatic, {
    root: webRoot,
    wildcard: false,
    globIgnore: hasWindowsManifest ? [MANIFEST] : [],
    setHeaders: setStaticHeaders
  });
  if (hasWindowsManifest) {
    app.get(`/${MANIFEST}`, async (request, reply) => {
      // Keep the manifest URL stable for installed apps while serving the platform variant.
      const isWindows = /\bWindows NT\b/i.test(request.headers["user-agent"] ?? "");
      return reply.header("Vary", "User-Agent").sendFile(isWindows ? WINDOWS_MANIFEST : MANIFEST);
    });
  }
  app.get("/*", async (_request, reply) => reply.sendFile("index.html"));
}
