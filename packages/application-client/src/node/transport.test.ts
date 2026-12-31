// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationTransport } from "./transport";
afterEach(() => vi.unstubAllGlobals());
it("does not expose an arbitrary server error code or response message", async () => {
  const secret = "SECRETVALUEABCDEFGHIJKLMNPQRSTUVWX";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: secret, error: secret }), { status: 401 })));
  const transport = new ApplicationTransport("https://notes.example.test", secret, new AbortController().signal);
  await expect(transport.json("/connection")).rejects.toMatchObject({ code: "HTTP_401", status: 401, message: "The notes request was rejected" });
  transport.dispose();
});

it("sends client version headers and rejects missing or incompatible server application versions", async () => {
  let sentHeaders: Record<string, string> = {};
  vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
    sentHeaders = Object.fromEntries(new Headers(init?.headers).entries());
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }));
  const transport = new ApplicationTransport("https://notes.example.test", "conn.secret", new AbortController().signal);
  await expect(transport.json("/connection")).rejects.toMatchObject({ code: "SERVER_UPGRADE_REQUIRED", status: 426 });
  expect(sentHeaders["x-webmd-protocol"]).toBe("3");
  expect(sentHeaders["x-webmd-app-client-version"]).toBe("3.1");
  expect(sentHeaders["x-webmd-app-supported-server"]).toBe("3.1-3.*");

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "x-webmd-app-server-version": "3.0" }
  })));
  await expect(transport.json("/connection")).rejects.toMatchObject({ code: "SERVER_UPGRADE_REQUIRED", status: 426 });

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "x-webmd-app-server-version": "4.0" }
  })));
  await expect(transport.json("/connection")).rejects.toMatchObject({ code: "CLIENT_UPGRADE_REQUIRED", status: 426 });

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "x-webmd-app-server-version": "3.2" }
  })));
  await expect(transport.json("/connection")).resolves.toEqual({ ok: true });
  transport.dispose();
});
