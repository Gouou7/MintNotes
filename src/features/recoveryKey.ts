const PENDING_ROTATE_KEY = "webmd-post-login-recovery-rotate-v1";

export function downloadRecoveryKey(username: string, code: string) {
  const url = URL.createObjectURL(new Blob([
    `Mint Notes recovery key for @${username}\n\n${code}\n\nStore this file in a secure location.\n`
  ], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `mint-notes-recovery-key-${username}.txt`;
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  window.setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(url);
  }, 0);
}

export function setPendingRecoveryRotate(username: string): void {
  try {
    sessionStorage.setItem(PENDING_ROTATE_KEY, JSON.stringify({
      username: username.trim().toLowerCase(),
      createdAt: Date.now()
    }));
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export function consumePendingRecoveryRotate(username: string): boolean {
  try {
    const raw = sessionStorage.getItem(PENDING_ROTATE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { username?: unknown; createdAt?: unknown };
    const matches = typeof parsed.username === "string"
      && parsed.username === username.trim().toLowerCase()
      && typeof parsed.createdAt === "number"
      && Date.now() - parsed.createdAt <= 30 * 60_000;
    if (matches || (typeof parsed.createdAt === "number" && Date.now() - parsed.createdAt > 30 * 60_000)) {
      sessionStorage.removeItem(PENDING_ROTATE_KEY);
    }
    return matches;
  } catch {
    sessionStorage.removeItem(PENDING_ROTATE_KEY);
    return false;
  }
}
