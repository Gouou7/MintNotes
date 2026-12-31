import Fastify from "fastify";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { registerWebRoutes, staticCacheControl } from "./web";

describe("web asset caching", () => {
  it("caches content-hashed assets immutably", () => {
    expect(staticCacheControl("/app/dist/assets/index-AbCd1234.js"))
      .toBe("public, max-age=31536000, immutable");
    expect(staticCacheControl("C:\\app\\dist\\assets\\index-AbCd1234.css"))
      .toBe("public, max-age=31536000, immutable");
  });

  it("revalidates the app shell and service worker", () => {
    expect(staticCacheControl("/app/dist/index.html"))
      .toBe("public, max-age=0, must-revalidate");
    expect(staticCacheControl("/app/dist/sw.js"))
      .toBe("public, max-age=0, must-revalidate");
  });
});

describe("PWA manifest", () => {
  it("serves the Windows icon at the same manifest URL and varies the cache by user agent", async () => {
    const webRoot = mkdtempSync(join(tmpdir(), "mint-notes-manifest-"));
    const app = Fastify();
    const manifest = { name: "Mint Notes", start_url: "/", icons: [{ src: "/icon-512.png" }, { src: "/icon-maskable-512.png", purpose: "maskable" }] };
    const windowsManifest = { ...manifest, theme_color: "#eff1f2", icons: [{ src: "/icon-512.png" }] };
    try {
      writeFileSync(join(webRoot, "manifest.webmanifest"), JSON.stringify(manifest));
      writeFileSync(join(webRoot, "manifest-windows.webmanifest"), JSON.stringify(windowsManifest));
      await registerWebRoutes(app, webRoot);

      const windows = await app.inject({
        url: "/manifest.webmanifest",
        headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/144.0.0.0" }
      });
      expect(windows.statusCode).toBe(200);
      expect(windows.headers["content-type"]).toContain("application/manifest+json");
      expect(windows.headers.vary).toBe("User-Agent");
      expect(windows.json()).toEqual(windowsManifest);

      const android = await app.inject({
        url: "/manifest.webmanifest",
        headers: { "user-agent": "Mozilla/5.0 (Linux; Android 16) Chrome/144.0.0.0" }
      });
      expect(android.statusCode).toBe(200);
      expect(android.headers.vary).toBe("User-Agent");
      expect(android.json()).toEqual(manifest);
      expect(android.json()).not.toHaveProperty("theme_color");
    } finally {
      await app.close();
      rmSync(webRoot, { recursive: true, force: true });
    }
  });
});
