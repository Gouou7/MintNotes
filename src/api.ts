import { diagnosticReason, requestDiagnostic, type DiagnosticReason, type RequestDiagnostic } from "./features/diagnostics/events";

const responseDiagnostics = new WeakMap<object, RequestDiagnostic>();
const networkFailures = new WeakMap<object, DiagnosticReason>();

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public data: Record<string, unknown> = {},
    readonly diagnostic?: RequestDiagnostic
  ) {
    super(message);
  }
}

export function apiResponseDiagnostic(value: unknown) {
  return value && typeof value === "object" ? responseDiagnostics.get(value) : undefined;
}

export function apiFailureDiagnostic(error: unknown, fallback: DiagnosticReason) {
  if (error instanceof ApiError) {
    return { reason: diagnosticReason(error.data.code) ?? "REQUEST_FAILED", request: error.diagnostic } as const;
  }
  const network = error && typeof error === "object" ? networkFailures.get(error) : undefined;
  const outOfSpace = error instanceof Error && error.name === "QuotaExceededError";
  return { reason: network ?? (outOfSpace ? "OUT_OF_SPACE" : fallback) } as const;
}

export function createApiClient(options: { signal?: AbortSignal; requireSession?: boolean; onInvalid?: (error: ApiError) => void } = {}) {
  let sessionId: string | undefined;
  let syncLease = "";
  let binding = new AbortController();
  async function request(path: string, init: RequestInit = {}, timeout?: number) {
    const expected = sessionId;
    if (options.requireSession && !expected) throw new DOMException("No verified session", "InvalidStateError");
    const signals = [options.signal, binding.signal, init.signal, timeout ? AbortSignal.timeout(timeout) : undefined].filter((signal): signal is AbortSignal => !!signal);
    const headers = new Headers(init.headers);
    headers.set("X-WebMD-Protocol", "3");
    headers.set("X-WebMD-Browser", "1");
    if (expected) headers.set("X-WebMD-Session", expected);
    if (syncLease) headers.set("X-WebMD-Sync-Lease", syncLease);
    const started = performance.now();
    const response = await fetch(path, {
      ...init, credentials: "same-origin", cache: "no-store", headers,
      signal: signals.length ? AbortSignal.any(signals) : undefined
    }).catch((error: unknown) => {
      if (error && typeof error === "object" && !(error instanceof Error && error.name === "AbortError")) {
        networkFailures.set(error, error instanceof Error && error.name === "TimeoutError" ? "NETWORK_TIMEOUT" : "NETWORK_ERROR");
      }
      throw error;
    });
    const assertCurrent = () => {
      options.signal?.throwIfAborted();
      if (expected !== sessionId) throw new DOMException("Inactive session", "AbortError");
    };
    assertCurrent();
    const diagnostic = requestDiagnostic(path, init.method, response, performance.now() - started);
    if (!response.ok) {
      const data = await response.json().catch(() => ({})) as Record<string, unknown>;
      const error = new ApiError(String(data.error ?? `Request failed (${response.status})`), response.status, data, diagnostic);
      if (expected && expected === sessionId && !options.signal?.aborted
        && (data.code === "BROWSER_SESSION_CHANGED" || data.code === "BROWSER_SESSION_INVALID")) options.onInvalid?.(error);
      if (response.status === 413) storageRefresh();
      throw error;
    }
    return { response, assertCurrent, diagnostic };
  }

  return {
    bindSession(id: string | undefined) {
      if (id === sessionId) return;
      binding.abort();
      binding = new AbortController();
      syncLease = "";
      sessionId = id;
    },
    setSyncLease(value: string) { syncLease = value; },
    async api<T>(path: string, init: RequestInit = {}): Promise<T> {
      const headers = new Headers(init.headers);
      if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
      const { response, assertCurrent, diagnostic } = await request(path, { ...init, headers }, 20_000);
      const data = await response.json().catch(() => ({})) as T;
      assertCurrent();
      if (data && typeof data === "object" && diagnostic) responseDiagnostics.set(data, diagnostic);
      if (init.method && init.method !== "GET" && /objects|attachments|history|avatar|storage-quota/.test(path)) storageRefresh();
      return data;
    },
    async uploadAttachmentChunk(path: string, ciphertext: ArrayBuffer, headers: Record<string, string>) {
      await request(path, { method: "PUT", headers: { "Content-Type": "application/octet-stream", ...headers }, body: ciphertext }, 30_000);
      storageRefresh();
    },
    async downloadAttachmentChunk(path: string, signal?: AbortSignal) {
      const { response, assertCurrent } = await request(path, { signal }, 30_000);
      const ciphertext = await response.arrayBuffer();
      assertCurrent();
      return {
        ciphertext, nonce: response.headers.get("X-WebMD-Nonce") ?? "",
        totalChunks: Number(response.headers.get("X-WebMD-Total-Chunks") ?? 0),
        encryptionVersion: Number(response.headers.get("X-WebMD-Encryption-Version") ?? 1)
      };
    },
    async stream(path: string, signal: AbortSignal) {
      return (await request(path, { signal, headers: { Accept: "text/event-stream" } })).response;
    }
  };
}

function storageRefresh() {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("webmd:storage-refresh"));
}

export type ApiClient = ReturnType<typeof createApiClient>;
export const api = createApiClient().api;
