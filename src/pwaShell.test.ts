import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const html = readFileSync(resolve("index.html"), "utf8");
const styles = readFileSync(resolve("src/styles.css"), "utf8");

describe("installed PWA shell", () => {
  it("uses sidebar header backgrounds for the initial light and dark window colors", () => {
    const shell = new DOMParser().parseFromString(html, "text/html");
    const light = shell.querySelector('meta[name="theme-color"][media="(prefers-color-scheme: light)"]');
    const dark = shell.querySelector('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]');
    expect(light?.getAttribute("content")).toBe("#eff1f2");
    expect(dark?.getAttribute("content")).toBe("#1e1e1e");
    expect(shell.querySelector('meta[name="color-scheme"]')?.getAttribute("content")).toBe("light dark");
  });

  it("uses the transparent vector logo for browser tabs", () => {
    const document = new DOMParser().parseFromString(html, "text/html");
    const favicon = document.querySelector("#app-favicon");
    expect(favicon?.getAttribute("href")).toBe("/icon.svg?iconVersion=3");
    expect(favicon?.getAttribute("type")).toBe("image/svg+xml");
    expect(favicon?.getAttribute("sizes")).toBe("any");
    expect(document.querySelector('link[rel="icon"][href^="/favicon.ico"]')?.getAttribute("href"))
      .toBe("/favicon.ico?iconVersion=3");
  });

  it("requests a non-translucent iOS status bar while retaining device safe areas", () => {
    const document = new DOMParser().parseFromString(html, "text/html");

    expect(document.querySelector('meta[name="viewport"]')?.getAttribute("content")).toContain("viewport-fit=cover");
    expect(document.querySelector('meta[name="viewport"]')?.getAttribute("content")).toContain("interactive-widget=resizes-content");
    expect(document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute("content")).toBe("yes");
    expect(document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.getAttribute("content")).toBe("default");
    expect(document.querySelector("body > .pwa-status-surface")?.getAttribute("aria-hidden")).toBe("true");
    expect(styles).toMatch(/\.pwa-status-surface\s*\{[^}]*position: fixed;[^}]*height: max\(1px, var\(--safe-area-top\)\);[^}]*background: var\(--chrome-background\);/s);
    expect(styles).toMatch(/@media \(display-mode: standalone\)\s*\{\s*html \{ height: 100dvh; \}/);
  });

  it("keeps primary mobile surfaces inside every device safe area", () => {
    expect(styles).toContain("--safe-area-top: env(safe-area-inset-top, 0px)");
    expect(styles).toMatch(/\.app-shell\s*\{[^}]*height: var\(--workspace-viewport-height, 100%\);/s);
    expect(styles).toMatch(/\.note-toolbar\s*\{[^}]*var\(--safe-area-top\)/s);
    expect(styles).toMatch(/\.side-header\s*\{[^}]*var\(--safe-area-top\)/s);
    expect(styles).toMatch(/\.side-footer\s*\{[^}]*var\(--safe-area-bottom\)/s);
    expect(styles).toMatch(/\.status-bar\s*\{[^}]*var\(--safe-area-bottom\)/s);
    expect(styles).toContain(".workspace-drawer > .outline-pane { padding-bottom: var(--safe-area-bottom); }");
    // The mobile heading and sign-out action share the sidebar header's safe area.
    expect(styles).toMatch(/\.settings-sidebar > \[data-slot="sidebar-header"\]\s*\{[^}]*padding: var\(--safe-area-top\)[^}]*var\(--safe-area-right\)[^}]*var\(--settings-heading-inset\);/);
    expect(styles).toMatch(/\.settings-header > button\s*\{[^}]*var\(--safe-area-top\)[^}]*var\(--safe-area-right\)/s);
    expect(styles).toMatch(/\.auth-shell, \.loading-shell\s*\{[^}]*height: 100%;[^}]*overflow: auto/s);
  });

  it("keeps resize targets transparent and shows the accent on hover or keyboard focus", () => {
    expect(styles).toMatch(/\.pane-resizer\s*\{[^}]*width: 12px;[^}]*background: transparent;/s);
    expect(styles).toMatch(/\.pane-resizer:focus-visible::after\s*\{\s*background: var\(--accent\);/);
    expect(styles).toMatch(/@media \(hover: hover\)\s*\{\s*\.pane-resizer:hover::after\s*\{\s*background: var\(--accent\);/);
  });

  it("keeps responsive sidebar controls available at their intended breakpoints", () => {
    expect(styles).toContain(".side-header > .mobile-outline-close { display: none; }");
    expect(styles).toMatch(/@media \(max-width: 1100px\)[\s\S]*?\.right-pane-collapse \{ display: none; \}/);
    expect(styles).toMatch(/@media \(max-width: 720px\)[\s\S]*?\.tree-pane-collapse \{ display: none; \}/);
    expect(styles).toContain('.mobile-page[data-position="offscreen"]');
  });

  it("anchors Sonner above the bottom bar and the system safe area", () => {
    const notifications = readFileSync(resolve("src/components/Toast.tsx"), "utf8");
    expect(notifications).toContain('position="bottom-center"');
    expect(notifications).toContain('bottom: "calc(40px + var(--safe-area-bottom))"');
  });

  it("keeps the editor pane constrained so the document owns vertical scrolling", () => {
    expect(styles).toMatch(/\.note-pane\s*\{[^}]*height: 100%;[^}]*overflow: hidden;[^}]*display: flex;[^}]*flex-direction: column;/s);
    expect(styles).toMatch(/\.editor-area\s*\{[^}]*flex: 1;[^}]*overflow: auto;/s);
    expect(styles).toMatch(/html, body, #root\s*\{[^}]*overflow: hidden;[^}]*overscroll-behavior: none;/s);
    expect(styles).toMatch(/\.app-shell\s*\{[^}]*position: fixed;[^}]*top: var\(--workspace-viewport-top, 0px\);/s);
    expect(styles).toMatch(/\.note-pane-top\s*\{[^}]*flex: 0 0 auto;/s);
  });
});
