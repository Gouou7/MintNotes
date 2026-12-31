import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, readFile, writeFile, access } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import { migrationBackup } from "../server-dist/backupStorage.js";

function run(args, env, ipc = false) {
  const child = spawn(process.execPath, args, {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe", ...(ipc ? ["ipc"] : [])]
  });
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
  const timeout = setTimeout(() => child.kill("SIGKILL"), 15000);
  const done = once(child, "close").then(([exitCode]) => ({ exitCode, output, errors })).finally(() => clearTimeout(timeout));
  return {
    child, done,
    lines: () => output.split("\n").slice(0, -1).filter(Boolean).map((line) => JSON.parse(line))
  };
}

function serverEnvironment(directory, port, overrides = {}) {
  return {
    NODE_ENV: "development", HOST: "127.0.0.1", PORT: String(port),
    LOG_LEVEL: "info", LOG_FORMAT: "json", APP_VERSION: "0.36.0", APP_ORIGIN: "",
    MINT_NOTES_SMOKE_STORAGE_PATH: directory, ...overrides
  };
}

async function expectFatal(env, phase, code) {
  const server = run(["server-dist/index.js"], env);
  const result = await server.done;
  assert.equal(result.exitCode, 1, result.errors);
  const fatal = server.lines().filter((line) => line.event === "server.fatal");
  assert.equal(fatal.length, 1, result.output);
  assert.equal(fatal[0].phase, phase);
  assert.equal(fatal[0].code, code);
  assert.ok(fatal[0].hint);
  assert.doesNotMatch(result.output, /fixture-secret|errorStack|errorMessage/);
}

async function expectStarted(server) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const started = server.lines().find((line) => line.event === "server.started");
    if (started) return started;
    if (server.child.exitCode !== null || server.child.signalCode !== null) break;
    await delay(50);
  }
  assert.fail("Server did not report a successful startup");
}

export async function smokeServerDiagnostics(port) {
  const root = await mkdtemp(join(tmpdir(), "mint-diagnostics-"));
  const legacy = join(root, "legacy");
  const locked = join(root, "locked");
  const blocked = join(root, "blocked");
  let probeResponse = 200;
  const listener = createServer((_request, response) => {
    if (probeResponse) response.writeHead(probeResponse).end();
  });
  try {
    await mkdir(legacy);
    const fixture = new Database(join(legacy, "notes.sqlite"));
    fixture.pragma("user_version = 5");
    fixture.close();

    const migrated = run(["--input-type=module", "-e", `
      process.once("message", () => { process.emit("SIGTERM"); process.disconnect(); });
      await import("./server-dist/index.js");
    `], serverEnvironment(legacy, port), true);
    try {
      const started = await expectStarted(migrated);
      const records = migrated.lines();
      assert.equal(records[0]?.event, "server.starting");
      assert.deepEqual(records.filter((line) => line.event === "server.startup_step").map((line) => line.phase),
        ["config", "module_load", "storage_lock", "database_open", "migration_backup", "migration_apply", "database_ready", "app_setup", "http_listen"]);
      const dbReady = records.find((line) => line.event === "server.startup_step" && line.phase === "database_ready");
      assert.equal(dbReady?.schemaVersion, 10);
      assert.equal(dbReady?.fromSchema, 5);
      assert.equal(dbReady?.migrated, true);
      assert.equal(started.version, "0.36.0");
      assert.equal(started.port, port);
      assert.match(started.bootId, /^[a-f0-9]{16}$/);
      const response = await fetch(`http://127.0.0.1:${port}/api/auth/config`);
      assert.equal(response.status, 200);
      await response.body?.cancel();
      await access(join(legacy, "backups", "pre-schema10.sqlite.sha256"));
      migrated.child.send("stop");
      assert.equal((await migrated.done).exitCode, 0);
      assert.deepEqual(migrated.lines().slice(-2).map((line) => line.event), ["server.stopping", "server.stopped"]);
      assert.ok(migrated.lines().every((line) => line.bootId === started.bootId));
      const request = migrated.lines().find((line) => line.event === "http.request_completed" && line.route === "/api/auth/config");
      assert.equal(request?.requestId, response.headers.get("x-request-id"));
      assert.equal(request?.level, "info");
      assert.ok(migrated.lines().every((line) => new Date(line.time).toISOString() === line.time && typeof line.level === "string"));
    } finally {
      if (migrated.child.exitCode === null && migrated.child.signalCode === null) migrated.child.kill("SIGKILL");
      await migrated.done;
    }

    const interrupted = run(["server-dist/index.js"], serverEnvironment(legacy, port));
    try {
      await expectStarted(interrupted);
      await expectFatal(serverEnvironment(legacy, port), "storage_lock", "STORAGE_IN_USE_STOP_SERVICE_FIRST");
      const maintenance = await run(["server-dist/storageCli.js", "compact", "--data-dir", legacy, "--apply"], { LOG_FORMAT: "json" }).done;
      assert.equal(maintenance.exitCode, 1);
      assert.match(maintenance.errors, /STORAGE_IN_USE_STOP_SERVICE_FIRST/);
      assert.equal(interrupted.child.kill("SIGKILL"), true);
      assert.notEqual((await interrupted.done).exitCode, 0);
      await access(join(legacy, ".mint-notes.lock", "guard.sqlite"));
    } finally {
      if (interrupted.child.exitCode === null && interrupted.child.signalCode === null) interrupted.child.kill("SIGKILL");
      await interrupted.done;
    }

    // Reopen the same data directory without touching the lock left by SIGKILL.
    const readable = run(["--input-type=module", "-e", `
      process.once("message", () => { process.emit("SIGTERM"); process.disconnect(); });
      await import("./server-dist/index.js");
    `], serverEnvironment(legacy, port, { LOG_FORMAT: "pretty", FORCE_COLOR: "0" }), true);
    try {
      let response;
      for (let attempt = 0; attempt < 100 && !response; attempt++) {
        if (readable.child.exitCode !== null) break;
        response = await fetch(`http://127.0.0.1:${port}/api/auth/config`, { signal: AbortSignal.timeout(500) }).catch(() => undefined);
        if (!response) await delay(50);
      }
      assert.equal(response?.status, 200);
      await response.body?.cancel();
      readable.child.send("stop");
      const result = await readable.done;
      assert.equal(result.exitCode, 0, result.errors);
      assert.match(result.output, /INFO \[server\] server process starting/);
      assert.match(result.output, new RegExp(`INFO \\[http\\] #${response.headers.get("x-request-id")} API request completed`));
      assert.match(result.output, /INFO \[server\] server stopped/);
      assert.ok(result.output.trim().split("\n").every((line) => /^\d{4}-\d{2}-\d{2}T\S+ INFO /.test(line)), result.output);
    } finally {
      if (readable.child.exitCode === null && readable.child.signalCode === null) readable.child.kill("SIGKILL");
      await readable.done;
    }

    for (const version of [6, 7]) {
      const target = join(root, `restore-${version}`);
      const source = join(root, `source-${version}.sqlite`);
      await mkdir(target);
      const original = new Database(join(legacy, "notes.sqlite"));
      try {
        original.pragma(`user_version = ${version}`);
        migrationBackup(original, source);
      } finally { original.close(); }
      const restored = await run(["server-dist/storageCli.js", "restore", "--data-dir", target, "--source", source, "--apply"], {}).done;
      assert.equal(restored.exitCode, 0, restored.errors);
      assert.equal(JSON.parse(restored.output).epochRotated, true);
      const verified = new Database(join(target, "notes.sqlite"), { readonly: true });
      try { assert.equal(verified.pragma("user_version", { simple: true }), version); }
      finally { verified.close(); }
    }

    await expectFatal(serverEnvironment(root, port, { LOG_LEVEL: "fixture-secret" }), "config", "CONFIG_INVALID");
    const invalidFormat = await run(["server-dist/index.js"], serverEnvironment(root, port, {
      LOG_FORMAT: "private-fixture-format", LOG_LEVEL: "warn", FORCE_COLOR: "0"
    })).done;
    assert.equal(invalidFormat.exitCode, 1);
    assert.match(invalidFormat.output, /FATAL \[server\].*event=server.fatal.*causeCode=INVALID_LOG_FORMAT/);
    assert.doesNotMatch(invalidFormat.output, /private-fixture-format/);
    await mkdir(locked);
    const oldPidLock = join(locked, ".mint-notes.lock");
    await writeFile(oldPidLock, "1");
    await expectFatal(serverEnvironment(locked, port, { LOG_LEVEL: "silent" }), "storage_lock", "STORAGE_LOCK_INVALID");
    assert.equal(await readFile(oldPidLock, "utf8"), "1");

    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const probePort = listener.address().port;
    await expectFatal(serverEnvironment(blocked, probePort), "http_listen", "EADDRINUSE");

    const probe = () => run(["server-dist/healthcheck.js"], { PORT: String(probePort), LOG_FORMAT: "json" }).done;
    const healthy = await probe();
    assert.equal(healthy.exitCode, 0);
    assert.equal(healthy.output, "");
    probeResponse = 503;
    const rejected = await probe();
    assert.equal(rejected.exitCode, 1);
    const failure = JSON.parse(rejected.output);
    assert.equal(failure.event, "healthcheck.failed");
    assert.equal(failure.code, "HTTP_ERROR");
    assert.equal(failure.status, 503);
    assert.equal(failure.level, "error");
    assert.equal(new Date(failure.time).toISOString(), failure.time);
    probeResponse = 0;
    const timedOut = await probe();
    assert.equal(timedOut.exitCode, 1);
    assert.equal(JSON.parse(timedOut.output).code, "TIMEOUT");
    listener.closeAllConnections();
    await new Promise((resolve) => listener.close(resolve));
    const refused = await probe();
    assert.equal(refused.exitCode, 1);
    assert.equal(JSON.parse(refused.output).code, "CONNECTION_REFUSED");
    for (const LOG_FORMAT of ["json", "pretty"]) {
      const failed = await run(["server-dist/storageCli.js", "private-fixture-argument"], { LOG_FORMAT, FORCE_COLOR: "0" }).done;
      assert.equal(failed.exitCode, 1);
      assert.equal(failed.output, "");
      assert.doesNotMatch(failed.errors, /private-fixture-argument/);
      if (LOG_FORMAT === "json") assert.equal(JSON.parse(failed.errors).event, "maintenance.command_failed");
      else assert.match(failed.errors, /ERROR \[maintenance\] maintenance command failed/);
    }
    console.log("Server startup and health diagnostics passed.");
  } finally {
    if (listener.listening) {
      listener.closeAllConnections();
      await new Promise((resolve) => listener.close(resolve));
    }
    await rm(root, { recursive: true, force: true });
  }
}
