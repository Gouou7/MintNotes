import type { AppDatabase } from "../database.js";
import { revokeApplicationConnections } from "../applications/service.js";

/** Caller commits the credential change before closing the returned sessions' event streams. */
export function revokePasswordDevices(db: AppDatabase, userId: string, keepSessionId: string, keepGrantEndpoint?: string) {
  const removed = db.prepare(`
    DELETE FROM device_grants WHERE passkey_id IS NULL AND endpoint_id IN (
      SELECT endpoint_id FROM trusted_endpoints WHERE user_id = ? AND endpoint_id IS NOT ?
    ) RETURNING endpoint_id
  `).all(userId, keepGrantEndpoint ?? null) as Array<{ endpoint_id: string }>;
  const forget = db.prepare("UPDATE trusted_endpoints SET remembered = 0 WHERE endpoint_id = ?");
  for (const grant of removed) forget.run(grant.endpoint_id);
  return db.prepare(`
    UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND session_id <> ?
      AND passkey_id IS NULL AND revoked_at IS NULL RETURNING session_id
  `).all(new Date().toISOString(), userId, keepSessionId) as Array<{ session_id: string }>;
}

/** Called inside the credential mutation transaction. */
export function revokeUserCredentials(db: AppDatabase, userId: string, keep?: { tokenHash: string; endpointId: string }): void {
  const now = new Date().toISOString();
  db.prepare("DELETE FROM auth_totp_flows WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM account_reauth_tickets WHERE user_id = ?").run(userId);
  if (keep) {
    db.prepare("DELETE FROM device_grants WHERE endpoint_id IN (SELECT endpoint_id FROM trusted_endpoints WHERE user_id = ? AND endpoint_id <> ?)").run(userId, keep.endpointId);
    db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL").run(now, userId, keep.tokenHash);
    db.prepare("UPDATE trusted_endpoints SET remembered = 0, revoked_at = ? WHERE user_id = ? AND endpoint_id <> ? AND revoked_at IS NULL").run(now, userId, keep.endpointId);
  } else {
    db.prepare("DELETE FROM account_recovery_flows WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM passkey_flows WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM device_grants WHERE endpoint_id IN (SELECT endpoint_id FROM trusted_endpoints WHERE user_id = ?)").run(userId);
    db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(now, userId);
    db.prepare("UPDATE trusted_endpoints SET remembered = 0, revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(now, userId);
  }
  revokeApplicationConnections(db, userId, now);
}
