import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { deleteLocalUserData, diagnosticGenerationKey, diagnosticRecordPrefix, localDb } from "../../storage/database";
import { createDiagnosticStorage } from "../../storage/diagnostics";
import type { DiagnosticIncident } from "./events";
import { DiagnosticLog } from "./log";

const writers: DiagnosticLog[] = [];
const accounts = new Set<string>();
afterEach(async () => {
  for (const log of writers.splice(0)) log.dispose();
  for (const account of accounts) await deleteLocalUserData(account);
  accounts.clear();
  vi.restoreAllMocks();
});

function fixture(account = crypto.randomUUID()) {
  accounts.add(account);
  const sealed = new Map<string, string>();
  const codec = {
    sealDiagnostic: vi.fn(async (_user: string, _id: string, plaintext: string): Promise<{ ciphertext: string; nonce: string }> => {
      const ciphertext = crypto.randomUUID();
      sealed.set(ciphertext, plaintext);
      return { ciphertext, nonce: "test-nonce" };
    }),
    openDiagnostic: vi.fn(async (_user: string, _id: string, ciphertext: string, _nonce: string) => sealed.get(ciphertext)!)
  };
  const storage = createDiagnosticStorage(account, codec);
  return { account, codec, storage };
}

const networkFailure = { phase: "sync-upload", reason: "NETWORK_TIMEOUT" } as const;

function start(storage: ReturnType<typeof createDiagnosticStorage>) {
  const log = new DiagnosticLog(storage);
  writers.push(log);
  return log;
}

function rows(account: string) {
  return localDb.meta.where("key").startsWith(diagnosticRecordPrefix(account)).toArray();
}

it("saves only an eligible failure, retains scoped context and records recovery", async () => {
  const { account, codec, storage } = fixture();
  const log = start(storage);
  log.observe("other note", { phase: "save-read", outcome: "ok", count: 457 });
  log.observe("sync-upload", { phase: "sync-upload", outcome: "pending", count: 2, reason: "BATCH_CONFLICT" });
  log.fail("sync-upload", networkFailure, 3);
  log.fail("sync-upload", networkFailure, 3, new DOMException("cancelled", "AbortError"));
  log.fail("sync-upload", networkFailure, 3);
  log.recover("sync-upload", { phase: "sync-upload" });
  expect((await log.list()).records).toEqual([]);
  expect(await rows(account)).toEqual([]);
  for (let i = 0; i < 3; i++) log.fail("sync-upload", networkFailure, 3);
  const [{ id }] = (await log.list()).records;
  log.recover("sync-upload", { phase: "sync-upload", localSave: "complete" });
  await vi.waitFor(async () => {
    const generation = (await localDb.meta.get(diagnosticGenerationKey(account)))?.value;
    expect(generation).toBeDefined();
    expect(await storage.list(generation!, () => true)).toEqual([expect.objectContaining({ recoveredAt: expect.any(Number) })]);
  });
  expect(codec.sealDiagnostic).toHaveBeenCalled();
  const output = JSON.stringify(await rows(account));
  expect(output).not.toContain("NETWORK_TIMEOUT");
  log.dispose();
  const reopened = start(createDiagnosticStorage(account, codec));
  const records = (await reopened.list()).records;
  expect(records).toEqual([expect.objectContaining({
    id, failures: 3, recoveredAt: expect.any(Number),
    context: expect.arrayContaining([expect.objectContaining({ outcome: "ok", localSave: "complete" })])
  })]);
  expect(JSON.stringify(records)).not.toContain("457");
});

it("strips arbitrary fields before recording and falls back to memory on a storage failure", async () => {
  const { storage, codec, account } = fixture();
  codec.sealDiagnostic.mockRejectedValueOnce(new Error("private worker diagnostics"));
  const log = start(storage);
  const input = {
    phase: "save-encrypt", reason: "ENCRYPTION_FAILED",
    privateData: { nested: "test-token" }
  } as const;
  log.fail("note-secret-id", input);
  await vi.waitFor(async () => expect(await log.list()).toMatchObject({
    unavailable: true, records: [expect.objectContaining({ failure: expect.objectContaining({ reason: "ENCRYPTION_FAILED" }) })]
  }));
  expect(await rows(account)).toEqual([]);
  expect(JSON.stringify(await log.list())).not.toMatch(/note-secret-id|test-token|private worker diagnostics|privateData/);
});

it("rejects pending writes from a different tab after clearing and logout", async () => {
  const { account, storage, codec } = fixture();
  const other = fixture();
  const generation = (await storage.initialize(() => true))!;
  const otherGeneration = (await other.storage.initialize(() => true))!;
  const at = Date.now();
  const incident: DiagnosticIncident = {
    id: crypto.randomUUID(), version: "development", failures: 1, firstAt: at, lastAt: at,
    failure: { at, outcome: "failed", phase: "save-write", reason: "LOCAL_STORAGE" }, context: []
  };
  const sealed = Promise.withResolvers<{ ciphertext: string; nonce: string }>();
  codec.sealDiagnostic.mockReturnValueOnce(sealed.promise);
  const pending = storage.write(incident, generation, () => true);
  const next = (await createDiagnosticStorage(account, codec).clear(generation))!;
  sealed.resolve({ ciphertext: "late-record", nonce: "late-nonce" });
  await pending;
  expect(await rows(account)).toEqual([]);

  await storage.write(incident, next, () => true);
  await other.storage.write(incident, otherGeneration, () => true);
  expect(await rows(account)).toHaveLength(1);
  await deleteLocalUserData(account);
  await storage.write(incident, next, () => true);
  expect(await rows(account)).toEqual([]);
  expect(await localDb.meta.get(diagnosticGenerationKey(account))).toBeUndefined();
  expect(await rows(other.account)).toHaveLength(1);
});

it("flags records it cannot decrypt and allows clearing them", async () => {
  const { account, storage, codec } = fixture();
  const log = start(storage);
  log.fail("app", { phase: "app", reason: "UNEXPECTED_ERROR" });
  await vi.waitFor(async () => expect(await rows(account)).toHaveLength(1));
  log.dispose();
  codec.openDiagnostic.mockRejectedValue(new Error("Key unavailable"));
  const reopened = start(createDiagnosticStorage(account, codec));
  expect(await reopened.list()).toEqual({ records: [], unavailable: true });
  expect(await reopened.clear()).toBe(true);
  expect(await reopened.list()).toEqual({ records: [], unavailable: false });
});

it("enforces age, count, and encrypted size limits at rest", async () => {
  const { account, storage } = fixture();
  const prefix = diagnosticRecordPrefix(account);
  const now = Date.now();
  const entry = (id: string, lastAt: number, size = 8) => ({
    key: prefix + id, value: JSON.stringify({ id, lastAt, ciphertext: "x".repeat(size), nonce: "stamp" })
  });
  await storage.initialize(() => true);
  await localDb.meta.bulkPut([
    ...Array.from({ length: 102 }, (_, i) => entry(String(i), now - i)),
    entry("old", now - 8 * 86_400_000)
  ]);
  await storage.initialize(() => true);
  expect(await rows(account)).toHaveLength(100);
  await localDb.meta.bulkPut([
    entry("new-large", now + 2, 700_000), entry("older-large", now + 1, 700_000)
  ]);
  await storage.initialize(() => true);
  const retained = await rows(account);
  expect(retained.map((row) => row.key)).toEqual([prefix + "new-large"]);
  expect(retained[0].value.length).toBeLessThan(1024 * 1024);
});
