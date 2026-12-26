import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { chooseSelect } from "../components/select.testSupport";
import { testCryptoClient } from "./session/workspaceServices.testSupport";
import { I18nProvider } from "../i18n";
import { AuthScreen } from "./AuthScreen";


const cryptoClient = testCryptoClient();

vi.mock("../api", async (original) => ({ ...await original<typeof import("../api")>(), api: vi.fn() }));
vi.mock("../crypto/client", () => ({
  cryptoClient: {
    lock: vi.fn(),
    prepareLogin: vi.fn(),
    unlockVault: vi.fn(),
    createRegistration: vi.fn(),
    deriveRecoveryAuthSecret: vi.fn(),
    unlockAccountRecovery: vi.fn(),
    rewrapPassword: vi.fn()
  }
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

async function renderAuth(
  config: { allowRegistration: boolean; bootstrapAllowed: boolean } | Error,
  options: Pick<ComponentProps<typeof AuthScreen>, "offlineUnavailable" | "onBack"> = {}
) {
  localStorage.setItem("webmd-notes-language", "zh-CN");
  if (config instanceof Error) vi.mocked(api).mockRejectedValueOnce(config);
  else vi.mocked(api).mockResolvedValueOnce(config);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => { root.render(<I18nProvider><AuthScreen onUnlocked={vi.fn()} getWorker={() => cryptoClient} runAuthentication={(task) => task()} {...options} /></I18nProvider>); });
  await act(async () => { await Promise.resolve(); });
  return container;
}

function button(container: HTMLElement, label: string) {
  const match = [...container.querySelectorAll("button")].find((entry) => entry.textContent === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

async function click(target: HTMLButtonElement) {
  await act(async () => { target.click(); });
  await act(async () => { await Promise.resolve(); });
}

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.clearAllMocks();
});

describe("AuthScreen account entry points", () => {
  it("shows the simplified login page", async () => {
    const container = await renderAuth({ allowRegistration: true, bootstrapAllowed: false });
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/icon.svg");
    expect(container.querySelector("h1")?.textContent).toBe("Mint Notes");
    expect(container.textContent).not.toContain("笔记在浏览器中解密");
    expect(button(container, "登录")).toBeTruthy();
    expect(button(container, "注册")).toBeTruthy();
    expect(button(container, "恢复账户")).toBeTruthy();
    expect(container.textContent).not.toContain("忘记密码");
    expect(container.textContent).not.toContain("返回");
  });

  it("places the back button above the login card", async () => {
    const onBack = vi.fn();
    const container = await renderAuth({ allowRegistration: true, bootstrapAllowed: false }, { onBack });
    const back = button(container, "返回");

    expect(back.nextElementSibling).toBe(container.querySelector(".auth-card"));
    expect(back.type).toBe("button");
    expect(back.querySelector("svg")).toBeTruthy();
    await click(back);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("returns from account recovery to login before leaving the screen", async () => {
    const onBack = vi.fn();
    const container = await renderAuth({ allowRegistration: true, bootstrapAllowed: false }, { onBack });
    await click(button(container, "恢复账户"));

    const back = button(container, "返回");
    expect(container.querySelectorAll(".auth-entry > button")).toHaveLength(1);
    expect(back.nextElementSibling).toBe(container.querySelector(".auth-card"));
    await click(back);
    expect(button(container, "登录")).toBeTruthy();
    expect(onBack).not.toHaveBeenCalled();
    await click(button(container, "返回"));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("submits the login form when Enter is pressed in the password field", async () => {
    const container = await renderAuth({ allowRegistration: true, bootstrapAllowed: false });
    const password = container.querySelector("input[type='password']") as HTMLInputElement;
    const submit = button(container, "登录");
    const requestSubmit = vi.spyOn(password.form!, "requestSubmit").mockImplementation(() => undefined);

    await act(async () => password.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));

    expect(password.getAttribute("enterkeyhint")).toBe("done");
    expect(submit.type).toBe("submit");
    expect(requestSubmit).toHaveBeenCalledWith(submit);
  });

  it("shows only a user-facing error when login fails", async () => {
    const container = await renderAuth({ allowRegistration: true, bootstrapAllowed: false });
    await setInputValue(container.querySelector<HTMLInputElement>("form input[autocomplete='username']")!, "test-user");
    await setInputValue(container.querySelector<HTMLInputElement>("input[type='password']")!, "test-password");
    vi.mocked(api).mockRejectedValueOnce(new Error("internal failure"));
    vi.mocked(cryptoClient.lock).mockResolvedValueOnce(undefined);
    await click(button(container, "登录"));
    expect(container.textContent).toContain("操作失败");
    expect(container.textContent).not.toMatch(/诊断|internal failure/);
  });

  it("switches the login interface language immediately", async () => {
    const container = await renderAuth({ allowRegistration: true, bootstrapAllowed: false });
    const language = container.querySelector<HTMLElement>("[role='combobox'][aria-label='界面语言']")!;
    expect(language.querySelector(".lucide-languages")).toBeTruthy();
    await chooseSelect(language, "English");
    expect(language.textContent).toBe("English");
    expect(language.getAttribute("aria-expanded")).toBe("false");
    expect(button(container, "Log in")).toBeTruthy();
    expect(button(container, "Recover account")).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
    expect(localStorage.getItem("webmd-notes-language")).toBe("en");
  });

  it("offers activation-code registration from public registration", async () => {
    const container = await renderAuth({ allowRegistration: true, bootstrapAllowed: false });
    await click(button(container, "注册"));
    expect(container.querySelector("h1")?.textContent).toBe("创建加密账户");
    expect(container.textContent).toContain("显示名称");
    await click(button(container, "使用激活码注册"));
    expect(container.querySelector("h1")?.textContent).toBe("使用激活码注册");
    const activationCode = [...container.querySelectorAll("input")].find((input) => input.labels?.[0]?.textContent === "激活码");
    expect(activationCode).toMatchObject({ type: "text", required: true });
    expect(button(container, "普通注册")).toBeTruthy();
  });

  it("routes closed public registration directly to activation", async () => {
    const container = await renderAuth({ allowRegistration: false, bootstrapAllowed: false });
    await click(button(container, "注册"));
    expect(container.querySelector("h1")?.textContent).toBe("使用激活码注册");
    expect(container.textContent).toContain("公开注册已关闭。请向管理员申请激活码。");
    expect(container.textContent).not.toContain("显示名称");
  });

  it("preserves first-account administrator registration", async () => {
    const container = await renderAuth({ allowRegistration: false, bootstrapAllowed: true });
    await click(button(container, "注册"));
    expect(container.querySelector("h1")?.textContent).toBe("创建加密账户");
    expect(container.textContent).toContain("服务器的首个账户将成为管理员。");
    expect(container.textContent).not.toContain("使用激活码注册");
  });

  it("skips mandatory recovery key on registration and offers optional TOTP onboarding", async () => {
    const container = await renderAuth({ allowRegistration: false, bootstrapAllowed: true, totp: true } as never);
    await click(button(container, "注册"));
    const form = container.querySelector("form")!;
    const textInputs = [...form.querySelectorAll<HTMLInputElement>("input:not([type='password'])")];
    const passwordInputs = [...form.querySelectorAll<HTMLInputElement>("input[type='password']")];
    await setInputValue(textInputs[0]!, "audit-user");
    await setInputValue(textInputs[1]!, "Audit user");
    for (const input of passwordInputs) await setInputValue(input, "AuditPass-2026!");
    vi.mocked(cryptoClient.createRegistration).mockResolvedValueOnce({
      authSecret: "auth",
      kdfSalt: "salt",
      kdfParams: { algorithm: "argon2id", opsLimit: 3, memLimit: 64, version: 1 },
      wrappedVaultKey: "wrapped",
      wrappedVaultNonce: "nonce",
      envelopeBinding: { version: 2, context: "abcdefghijklmnopqrstuv" }
    });
    vi.mocked(api).mockResolvedValueOnce({
      user: { id: "user-id", username: "audit-user", displayName: "Audit user", role: "admin" },
      endpoint: { id: "endpoint-id", remembered: false },
      sessionId: "session-id",
      onboardingTicket: "a".repeat(43)
    });
    vi.mocked(cryptoClient.lock).mockResolvedValue(undefined);

    await click(button(container, "创建账户"));
    await act(async () => { await Promise.resolve(); });

    expect(container.querySelector("h1")?.textContent).toBe("两步验证");
    expect(container.textContent).not.toContain("保存恢复密钥");
    expect(button(container, "设置两步验证")).toBeTruthy();
    expect(button(container, "暂时跳过")).toBeTruthy();
  });

  it("explains recovery-key account recovery", async () => {
    const container = await renderAuth({ allowRegistration: true, bootstrapAllowed: false });
    await click(button(container, "恢复账户"));
    expect(container.querySelector("h1")?.textContent).toBe("恢复账户");
    expect(container.textContent).toContain("输入用户名和账户恢复密钥");
    const recoveryInput = [...container.querySelectorAll("input")].find((input) => input.labels?.[0]?.textContent === "恢复密钥");
    expect(recoveryInput).toMatchObject({ type: "text", required: true });
  });

  it("stays on login and retries a failed registration config request", async () => {
    const container = await renderAuth(new Error("offline"));
    expect(container.querySelector("h1")?.textContent).toBe("Mint Notes");
    expect(container.textContent).toContain("无法加载注册设置。请选择“注册”重试。");
    expect(container.textContent).not.toContain("诊断");
    vi.mocked(api).mockResolvedValueOnce({ allowRegistration: true, bootstrapAllowed: false });
    await click(button(container, "注册"));
    expect(container.querySelector("h1")?.textContent).toBe("创建加密账户");
  });

  it("shows the remembered-device requirement instead of a registration error while offline", async () => {
    vi.mocked(api).mockReset();
    const container = await renderAuth(new Error("unused"), { offlineUnavailable: true });

    expect(container.textContent).toContain("离线使用前，请先在当前版本联网登录并记住此设备。");
    expect(container.textContent).not.toContain("无法加载注册设置");
    expect(api).not.toHaveBeenCalled();
  });
});
