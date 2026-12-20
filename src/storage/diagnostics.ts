import { liveQuery } from "dexie";
import type { CryptoClient } from "../crypto/client";
import { incidentSchema, type DiagnosticIncident } from "../features/diagnostics/events";
import { diagnosticRecordPrefix, diagnosticGenerationKey, localDb } from "./database";

const MAX_AGE_MS = 7 * 86_400_000;
const MAX_RECORDS = 100;
const MAX_BYTES = 1024 * 1024;

type EncryptedDiagnostic = { id: string; lastAt: number; ciphertext: string; nonce: string };

export function createDiagnosticStorage(userId: string, crypto: Pick<CryptoClient, "sealDiagnostic" | "openDiagnostic">) {
  const prefix = diagnosticRecordPrefix(userId);
  const cache = new Map<string, { ciphertext: string; nonce: string; record: DiagnosticIncident }>();
  const generationKey = diagnosticGenerationKey(userId);
  const records = () => localDb.meta.where("key").startsWith(prefix);
  const readGeneration = async () => (await localDb.meta.get(generationKey))?.value ?? null;

  const prune = async () => {
    const cutoff = Date.now() - MAX_AGE_MS;
    const entries = await records().toArray();
    const valid: { key: string; size: number; record: EncryptedDiagnostic }[] = [];
    const remove: string[] = [];
    for (const { key, value } of entries) {
      try {
        const record = JSON.parse(value) as EncryptedDiagnostic;
        if (key !== prefix + record.id || !Number.isSafeInteger(record.lastAt) || record.lastAt < cutoff
          || typeof record.ciphertext !== "string" || typeof record.nonce !== "string") {
          remove.push(key);
        } else valid.push({ key, size: value.length, record });
      } catch { remove.push(key); }
    }
    valid.sort((a, b) => b.record.lastAt - a.record.lastAt || a.key.localeCompare(b.key));
    let bytes = 0;
    let count = 0;
    const retained: EncryptedDiagnostic[] = [];
    let limitReached = false;
    for (const entry of valid) {
      if (limitReached || entry.size + bytes > MAX_BYTES || count >= MAX_RECORDS) {
        limitReached = true;
        remove.push(entry.key);
      } else {
        bytes += entry.size;
        count += 1;
        retained.push(entry.record);
      }
    }
    if (remove.length) await localDb.meta.bulkDelete(remove);
    return retained;
  };

  return {
    initialize: (isCurrent: () => boolean) => localDb.transaction("rw", localDb.meta, async () => {
      const current = await readGeneration();
      if (!isCurrent()) return null;
      await prune();
      if (!isCurrent()) return null;
      if (current) return current;
      const next = globalThis.crypto.randomUUID();
      await localDb.meta.put({ key: generationKey, value: next });
      return next;
    }),
    watchGeneration: (onChange: (generation: string | null) => void) =>
      liveQuery(readGeneration).subscribe({ next: onChange, error: () => undefined }),
    async write(incident: DiagnosticIncident, generation: string, isCurrent: () => boolean) {
      const checked = incidentSchema.parse(incident);
      const sealed = await crypto.sealDiagnostic(userId, checked.id, JSON.stringify(checked));
      if (!isCurrent()) return;
      await localDb.transaction("rw", localDb.meta, async () => {
        if (await readGeneration() !== generation || !isCurrent()) return;
        const record: EncryptedDiagnostic = { ...sealed, id: checked.id, lastAt: checked.lastAt };
        await localDb.meta.put({ key: prefix + checked.id, value: JSON.stringify(record) });
        await prune();
      });
    },
    async list(generation: string, isCurrent: () => boolean, onUnreadable?: () => void) {
      const stored = await localDb.transaction("rw", localDb.meta, async () => (
        await readGeneration() === generation && isCurrent() ? prune() : []
      ));
      const result: DiagnosticIncident[] = [];
      const retained = new Set(stored.map((record) => record.id));
      for (const id of cache.keys()) if (!retained.has(id)) cache.delete(id);
      for (const record of stored) {
        if (!isCurrent()) break;
        const known = cache.get(record.id);
        if (known && known.ciphertext === record.ciphertext && known.nonce === record.nonce && known.record.lastAt === record.lastAt) {
          result.push(known.record);
          continue;
        }
        try {
          const raw = await crypto.openDiagnostic(userId, record.id, record.ciphertext, record.nonce);
          const parsed = incidentSchema.safeParse(JSON.parse(raw));
          if (isCurrent()) {
            if (parsed.success && parsed.data.id === record.id && parsed.data.lastAt === record.lastAt) {
              cache.set(record.id, { ciphertext: record.ciphertext, nonce: record.nonce, record: parsed.data });
              result.push(parsed.data);
            } else onUnreadable?.();
          }
        } catch {
          // One unreadable record should not prevent other records from being shown.
          if (isCurrent()) onUnreadable?.();
        }
      }
      return await readGeneration() === generation && isCurrent() ? result : [];
    },
    dropCache: () => { cache.clear(); },
    clear: (generation: string) => localDb.transaction("rw", localDb.meta, async () => {
      const current = await readGeneration();
      if (current !== generation) return current;
      const next = globalThis.crypto.randomUUID();
      await records().delete();
      await localDb.meta.put({ key: generationKey, value: next });
      return next;
    })
  };
}

export type DiagnosticStorage = ReturnType<typeof createDiagnosticStorage>;
