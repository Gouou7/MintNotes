import { describe, expect, it, vi } from "vitest";
import { createPwaUpdatePrompt, UPDATE_PROMPT_COOLDOWN_MS, waitForPwaUpdateSurface } from "./pwaUpdate";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); }
  };
}

describe("PWA update prompting", () => {
  it("prompts only once for duplicate lifecycle callbacks", async () => {
    const showUpdate = vi.fn();
    let releaseFingerprint!: (value: string) => void;
    const fingerprint = vi.fn(() => new Promise<string>((resolve) => {
      releaseFingerprint = resolve;
    }));
    const prompt = createPwaUpdatePrompt({
      showUpdate,
      fingerprint,
      storage: memoryStorage()
    });

    const first = prompt();
    const duplicate = prompt();
    releaseFingerprint("build-a");
    await Promise.all([first, duplicate]);
    await prompt();

    expect(fingerprint).toHaveBeenCalledTimes(1);
    expect(showUpdate).toHaveBeenCalledTimes(1);
  });

  it("suppresses the same deployed version during the cooldown", async () => {
    const showUpdate = vi.fn();
    const storage = memoryStorage();
    const now = vi.fn(() => 1_000);
    const options = {
      showUpdate,
      fingerprint: vi.fn(async () => "build-a"),
      storage,
      now
    };

    await createPwaUpdatePrompt(options)();
    now.mockReturnValue(1_000 + UPDATE_PROMPT_COOLDOWN_MS - 1);
    await createPwaUpdatePrompt(options)();

    expect(showUpdate).toHaveBeenCalledTimes(1);
  });

  it("prompts immediately when the deployed version changes", async () => {
    const showUpdate = vi.fn();
    const storage = memoryStorage();

    await createPwaUpdatePrompt({
      showUpdate,
      fingerprint: vi.fn(async () => "build-a"),
      storage,
      now: () => 1_000
    })();
    await createPwaUpdatePrompt({
      showUpdate,
      fingerprint: vi.fn(async () => "build-b"),
      storage,
      now: () => 1_001
    })();

    expect(showUpdate).toHaveBeenCalledTimes(2);
  });

  it("waits for an open Base UI dialog to close and skips mounted hidden sheets", async () => {
    const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    const controller = new AbortController();
    const showUpdate = vi.fn();
    const waitForSurface = vi.fn(() => waitForPwaUpdateSurface(controller.signal));
    const prompt = createPwaUpdatePrompt({
      showUpdate, waitForSurface,
      fingerprint: async () => "build-a", storage: memoryStorage()
    });
    try {
      const pending = prompt();
      await prompt();
      expect(waitForSurface).toHaveBeenCalledTimes(1);
      expect(showUpdate).not.toHaveBeenCalled();
      dialog.hidden = true;
      await pending;
      expect(showUpdate).toHaveBeenCalledTimes(1);
    } finally {
      controller.abort();
      dialog.remove();
      visibility.mockRestore();
    }
  });
});
