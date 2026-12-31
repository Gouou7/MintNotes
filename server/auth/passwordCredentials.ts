import { z } from "zod";
import type { AppDatabase } from "../database.js";
import type { hashOpaqueSecret } from "../security.js";

export const passwordKdf = z.object({
  algorithm: z.literal("argon2id"),
  opsLimit: z.number().int().positive(),
  memLimit: z.number().int().positive(),
  version: z.number().int().positive()
});

export const passwordReplacement = z.object({
  newAuthSecret: z.string().min(20).max(1024),
  newKdfSalt: z.string().min(16).max(200),
  newKdfParams: passwordKdf,
  newWrappedVaultKey: z.string().min(16).max(2_000_000),
  newWrappedVaultNonce: z.string().min(16).max(200)
});

export function replacePasswordCredentials(db: AppDatabase, userId: string,
  replacement: z.infer<typeof passwordReplacement>, auth: ReturnType<typeof hashOpaqueSecret>) {
  db.prepare(`
    UPDATE users SET auth_salt = ?, auth_hash = ?, kdf_salt = ?, kdf_params = ?,
      wrapped_vault_key = ?, wrapped_vault_nonce = ? WHERE id = ?
  `).run(auth.salt, auth.hash, replacement.newKdfSalt, JSON.stringify(replacement.newKdfParams),
    replacement.newWrappedVaultKey, replacement.newWrappedVaultNonce, userId);
}
