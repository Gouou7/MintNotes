import Database from "better-sqlite3";
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** Shared by the service and offline maintenance; never infer safety from an idle WAL. */
export function acquireStorageLock(directory: string): () => void {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, ".mint-notes.lock");
  // Reserve the legacy path atomically, so an older binary cannot open this
  // directory as its PID file. An existing PID file requires an offline upgrade.
  try {
    mkdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!lstatSync(path).isDirectory()) {
      throw Object.assign(new Error("STORAGE_LOCK_INVALID"), { code: "STORAGE_LOCK_INVALID" });
    }
  }

  // The exclusive transaction on this separate database makes no writes.
  // SQLite keeps the OS lock until the connection closes or the process exits.
  const guard = new Database(join(path, "guard.sqlite"), { timeout: 0 });
  try {
    guard.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    guard.close();
    if ((error as { code?: string }).code === "SQLITE_BUSY") {
      throw Object.assign(new Error("STORAGE_IN_USE_STOP_SERVICE_FIRST"), { code: "STORAGE_IN_USE_STOP_SERVICE_FIRST" });
    }
    throw error;
  }
  return () => guard.close();
}
