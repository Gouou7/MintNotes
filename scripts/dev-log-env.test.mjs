// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const loader = fileURLToPath(new URL("./dev-log-env.mjs", import.meta.url));

let cwd;
beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), "mint-notes-dev-log-test-")); });
afterEach(() => { rmSync(cwd, { recursive: true, force: true }); });

function environment({ level, format, totpKey } = {}) {
  const env = { ...process.env };
  delete env.LOG_LEVEL;
  delete env.LOG_FORMAT;
  delete env.TOTP_ENCRYPTION_KEY;
  delete env.TRUST_PROXY;
  if (level !== undefined) env.LOG_LEVEL = level;
  if (format !== undefined) env.LOG_FORMAT = format;
  if (totpKey !== undefined) env.TOTP_ENCRYPTION_KEY = totpKey;
  const result = execFileSync(process.execPath, [
    "--import", loader, "--eval", "console.log(JSON.stringify({ level: process.env.LOG_LEVEL, format: process.env.LOG_FORMAT, totpKey: process.env.TOTP_ENCRYPTION_KEY, proxy: process.env.TRUST_PROXY }))"
  ], { cwd, env, encoding: "utf8" });
  return JSON.parse(result);
}

it("loads the development log settings before startup and leaves Compose settings in the file", () => {
  writeFileSync(join(cwd, ".env"), "# Optional local config\nLOG_LEVEL='warn'\nLOG_FORMAT=json\nTRUST_PROXY=true\n");
  expect(environment()).toEqual({ level: "warn", format: "json" });
});

it("prefers the process environment and permits a missing file", () => {
  expect(environment()).toEqual({});
  writeFileSync(join(cwd, ".env"), "LOG_LEVEL=warn\nLOG_FORMAT=pretty\n");
  expect(environment({ level: "debug" })).toEqual({ level: "debug", format: "pretty" });
  expect(environment({ format: "json" })).toEqual({ level: "warn", format: "json" });
});

it("loads the local TOTP key unless the server already has an explicit value", () => {
  const localKey = "aa".repeat(32);
  const explicitKey = "bb".repeat(32);
  writeFileSync(join(cwd, ".env"), `TOTP_ENCRYPTION_KEY=${localKey}\n`);
  expect(environment()).toEqual({ totpKey: localKey });
  expect(environment({ totpKey: explicitKey })).toEqual({ totpKey: explicitKey });
});
