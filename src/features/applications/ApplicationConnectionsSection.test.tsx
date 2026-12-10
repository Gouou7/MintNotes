import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ApplicationConnection } from "@mint-notes/application-client";
import { api } from "../../api";
import { I18nProvider } from "../../i18n";
import { testCryptoClient } from "../session/workspaceServices.testSupport";
import { ApplicationConnectionsSection } from "./ApplicationConnectionsSection";

const cryptoClient = testCryptoClient();

vi.mock("../../api", () => ({ api: vi.fn() }));
vi.mock("../../crypto/client", () => ({ cryptoClient: { createApplicationCredential: vi.fn() } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.replaceChildren();
  localStorage.clear();
  vi.resetAllMocks();
});

it("names the application access setting and revokes or removes only the selected connection", async () => {
  let rows: ApplicationConnection[] = (["active", "expired", "revoked"] as const).map(status => ({
    connectionId: status, name: `${status} application`, access: "read-write", status,
    createdAt: "2026-10-01T00:00:00Z", lastUsedAt: null, idleTimeoutDays: 30,
    expiresAt: null, validUntil: null, revokedAt: status === "revoked" ? "2026-10-02T00:00:00Z" : null,
  }));
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (init?.method === "DELETE") {
      const id = path.split("/")[4];
      rows = path.endsWith("/record") ? rows.filter(row => row.connectionId !== id)
        : rows.map(row => row.connectionId === id ? { ...row, status: "revoked" } : row);
      return { ok: true } as never;
    }
    return { connections: rows } as never;
  });
  localStorage.setItem("webmd-notes-language", "zh-CN");
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<I18nProvider><ApplicationConnectionsSection userId="user" online onNotify={vi.fn()} /></I18nProvider>));
  const button = (scope: Element, label: string) => [...scope.querySelectorAll("button")].find(node => node.textContent === label)!;
  expect(container.querySelector(".settings-item-title")?.textContent).toBe("应用授权");
  expect(button(container.querySelector(".settings-item")!, "添加连接")).toBeTruthy();
  expect(button(container, "刷新")).toBeUndefined();
  expect(button(container, "撤销所有连接")).toBeUndefined();
  const entries = () => [...container.querySelectorAll(".session-row")];
  expect(entries().map(row => [...row.querySelectorAll("button")].map(node => node.textContent)))
    .toEqual([["编辑", "撤销"], ["撤销"], ["移除记录"]]);
  await act(async () => button(entries()[0], "撤销").click());
  expect(vi.mocked(api).mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  await act(async () => button(document.querySelector("[role=alertdialog]")!, "撤销").click());
  expect(api).toHaveBeenCalledWith("/api/account/application-connections/active", expect.objectContaining({ method: "DELETE" }));
  expect(button(entries()[0], "移除记录")).toBeTruthy();
  await act(async () => button(entries()[2], "移除记录").click());
  expect(api).toHaveBeenCalledWith("/api/account/application-connections/revoked/record", expect.objectContaining({ method: "DELETE" }));
  expect(entries().map(row => row.querySelector("strong")?.textContent)).toHaveLength(2);
  expect(container.textContent).not.toContain("revoked application");
});

it("defaults new connection names to MintNotes MCP and shows an MCP setup command without embedding the key", async () => {
  vi.mocked(cryptoClient.createApplicationCredential).mockResolvedValue({
    applicationKey: "mint-app-v1.00000000-0000-4000-8000-000000000001.secretseed",
    connectionId: "00000000-0000-4000-8000-000000000001",
    authSecret: "auth-secret",
    vaultEnvelope: { version: 1, ciphertext: "wrapped", nonce: "nonce" }
  });
  vi.mocked(api).mockImplementation(async (_path, init) => {
    if (init?.method === "POST") {
      return {
        connection: {
          connectionId: "00000000-0000-4000-8000-000000000001",
          name: "MintNotes MCP",
          access: "read-write",
          status: "active",
          createdAt: "2026-10-01T00:00:00Z",
          lastUsedAt: null,
          idleTimeoutDays: 30,
          expiresAt: null,
          validUntil: null,
          revokedAt: null
        }
      } as never;
    }
    return { connections: [] } as never;
  });
  localStorage.setItem("webmd-notes-language", "zh-CN");
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<I18nProvider><ApplicationConnectionsSection userId="user" online onNotify={vi.fn()} /></I18nProvider>));
  const button = (scope: Element, label: string) => [...scope.querySelectorAll("button")].find(node => node.textContent === label)!;
  await act(async () => button(container, "添加连接").click());
  const nameInput = container.querySelector<HTMLInputElement>("form input[required]")!;
  expect(nameInput.value).toBe("MintNotes MCP");
  expect(nameInput.value).not.toContain("OpenClaw");
  await act(async () => {
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  const card = container.querySelector(".application-key-card")!;
  const inputs = [...card.querySelectorAll<HTMLInputElement>("input")];
  expect(inputs).toHaveLength(3);
  expect(inputs[1].value).toBe("mint-app-v1.00000000-0000-4000-8000-000000000001.secretseed");
  expect(inputs[2].value).toBe(`mintnotes-mcp configure --url ${window.location.origin} --access read-write`);
  expect(inputs[2].value).not.toContain("secretseed");
  expect(container.querySelector(".application-protocol-meta")?.textContent).toBe("连接协议 v3.1");
});

vi.mock("../session/workspaceServices", async () => {
  const { testWorkspaceServices } = await import("../session/workspaceServices.testSupport");
  return { useWorkspaceServices: testWorkspaceServices };
});
