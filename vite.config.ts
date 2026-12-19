import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { VitePWA, type ManifestOptions } from "vite-plugin-pwa";
import { configDefaults, defineConfig } from "vitest/config";

const appVersion = process.env.APP_VERSION?.trim() || "development";

function installIcons(design: "icon" | "icon-circle" | "icon-maskable", purpose: "any" | "maskable") {
  return [192, 512, 1024].map((size) => ({
    src: `/icons/v3/${design}-${size}.png`,
    sizes: `${size}x${size}`,
    type: "image/png",
    purpose
  }));
}

const manifest = {
  name: "Mint Notes",
  short_name: "Mint Notes",
  description: "Local-first encrypted Markdown notes",
  // Explicitly suppress the plugin's green default so Android can use its system navigation bar.
  theme_color: undefined,
  background_color: "#eff1f2",
  display: "standalone",
  start_url: "/",
  scope: "/",
  lang: "en",
  icons: [...installIcons("icon", "any"), ...installIcons("icon-maskable", "maskable")]
} satisfies Partial<ManifestOptions>;

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: {
    __APP_VERSION__: JSON.stringify(appVersion)
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "prompt",
      includeAssets: ["icon.svg", "favicon.ico", "apple-touch-icon.png"],
      manifest,
      workbox: {
        navigateFallback: "/index.html",
        runtimeCaching: [],
        ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^iconVersion$/],
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"]
      }
    }),
    {
      name: "mint-notes:windows-manifest",
      apply: "build",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "manifest-windows.webmanifest",
          source: JSON.stringify({ ...manifest, theme_color: "#eff1f2", icons: installIcons("icon-circle", "any") })
        });
      }
    }
  ],
  server: {
    host: "127.0.0.1",
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8787",
        changeOrigin: false
      }
    }
  },
  test: {
    environment: "happy-dom",
    setupFiles: ["./tests/vitest.setup.ts"],
    maxWorkers: 1,
    exclude: [...configDefaults.exclude, "server-dist/**", "src/editor/typora-web/**", "src/editor/patches/**", ".generated/**", "tests/editor/browser/**", "tests/storage/browser/**"]
  }
});
