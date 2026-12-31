import { afterEach, expect, it, vi } from "vitest";
import { apiFailureDiagnostic, apiResponseDiagnostic, createApiClient } from "./api";
const { downloadAttachmentChunk } = createApiClient();
afterEach(() => vi.unstubAllGlobals());
it("forwards cancellation to an in-flight attachment download", async () => {
  let received!: AbortSignal;
  vi.stubGlobal("fetch", vi.fn((_path, options: RequestInit) => {
    received = options.signal as AbortSignal;
    return new Promise<Response>((_resolve, reject) => received.addEventListener("abort", () => reject(received.reason), { once: true }));
  }));
  const controller = new AbortController();
  const download = downloadAttachmentChunk("/api/attachments/example/chunks/0", controller.signal);
  const rejected = expect(download).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await rejected;
  expect(received.aborted).toBe(true);
});


it("discards a late unauthorized response after rebinding", async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  try {
    const invalidated = vi.fn();
    const client = createApiClient({ requireSession: true, onInvalid: invalidated });
    client.bindSession("account-a");
    const request = client.api("/api/auth/me");
    client.bindSession("account-b");
    finish(Response.json({ code: "BROWSER_SESSION_INVALID" }, { status: 401 }));
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(invalidated).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
});

it("keeps only safe response diagnostics for successful and failed requests", async () => {
  const requestId = "00000000-0000-4000-8000-000000000001";
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ results: [] }, { headers: { "X-Request-ID": requestId } }))
    .mockResolvedValueOnce(Response.json({ error: "sensitive message", code: "CONTENT_QUOTA_EXCEEDED" }, {
      status: 413, headers: { "X-Request-ID": "sensitive header" }
    })));
  const client = createApiClient();
  const response = await client.api("/api/objects/batch?credential=private", { method: "POST" });
  expect(apiResponseDiagnostic(response)).toMatchObject({ id: requestId, method: "POST", route: "objects-batch", status: 200 });
  const diagnostic = await client.api("/api/objects/note-secret?credential=private", { method: "PUT" })
    .catch((error: unknown) => apiFailureDiagnostic(error, "SYNC_FAILED"));
  expect(diagnostic).toMatchObject({ reason: "CONTENT_QUOTA_EXCEEDED", request: { route: "objects", status: 413 } });
  expect(JSON.stringify(diagnostic)).not.toMatch(/private|sensitive|note-secret/);
});
