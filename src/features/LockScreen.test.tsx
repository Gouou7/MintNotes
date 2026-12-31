import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as passkey from "../crypto/passkey";
import { I18nProvider } from "../i18n";
import type { User } from "../types";
import { LockScreen } from "./LockScreen";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];

const user: User = { id: "user-id", username: "user", displayName: "User", role: "user" };
function button(container: HTMLElement, label: string) {
  const result = [...container.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === label);
  if (!result) throw new Error(`Missing button ${label}`);
  return result;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("LockScreen keyboard submission", () => {
  it.each([true, false])("keeps an incorrect PIN locked and permits retry (online: %s)", async (serverSessionVerified) => {
    localStorage.setItem("webmd-notes-language", "zh-CN");
    const onPin = vi.fn().mockResolvedValueOnce("invalid").mockResolvedValueOnce("ok");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<I18nProvider><LockScreen user={user} browserOnline={serverSessionVerified} onPin={onPin} onPasswordLogin={vi.fn()} onLogout={vi.fn()} /></I18nProvider>));

    const enterPin = async (value: string) => {
      const input = container.querySelector("input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    };

    await enterPin("wrong");
    expect(onPin).toHaveBeenLastCalledWith("wrong");
    expect(container.querySelector(".error")?.textContent).toBe("PIN 不正确");
    expect(container.querySelector(".lock-status")?.textContent).toContain("笔记已锁定");
    expect(button(container, "使用 PIN 解锁").disabled).toBe(false);

    await enterPin("246810");
    expect(onPin).toHaveBeenLastCalledWith("246810");
    expect(container.querySelector(".error")).toBeNull();
  });

  it("submits the PIN with Enter and opens the password sign-in entry", async () => {
    const onPasswordLogin = vi.fn();
    localStorage.setItem("webmd-notes-language", "zh-CN");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<I18nProvider><LockScreen user={user} browserOnline onPin={vi.fn()} onPasswordLogin={onPasswordLogin} onLogout={vi.fn()} /></I18nProvider>));

    expect(container.querySelector(".lock-card h1")?.textContent).toBe(user.displayName);
    expect(container.querySelector(".lock-card h1")?.getAttribute("title")).toBe(user.displayName);
    expect(container.querySelector(".lock-status")?.textContent).toContain("笔记已锁定");
    expect(container.querySelector(".lock-status svg")).not.toBeNull();
    expect(container.textContent).not.toContain("保险箱已锁定");
    expect(container.textContent).not.toContain(`@${user.username}`);
    expect(container.querySelector(".lock-card img:not(.brand-mark)")).toBeNull();
    expect(container.querySelector(".auth-subtitle")).toBeNull();
    expect(container.textContent).not.toContain("当前设备仍保持登录");
    const pin = container.querySelector("input[type='password']") as HTMLInputElement;
    const pinSubmit = button(container, "使用 PIN 解锁");
    const pinRequestSubmit = vi.spyOn(pin.form!, "requestSubmit").mockImplementation(() => undefined);
    await act(async () => pin.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(pin.getAttribute("enterkeyhint")).toBe("done");
    expect(pinRequestSubmit).toHaveBeenCalledWith(pinSubmit);

    await act(async () => button(container, "改用主密码").click());
    expect(onPasswordLogin).toHaveBeenCalledOnce();
  });

  it("requires confirmation before deleting local data on logout", async () => {
    localStorage.setItem("webmd-notes-language", "zh-CN");
    const onLogout = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<I18nProvider><LockScreen user={user} browserOnline onPin={vi.fn()} onPasswordLogin={vi.fn()} onLogout={onLogout} /></I18nProvider>));

    await act(async () => button(container, "退出登录").click());
    expect(onLogout).not.toHaveBeenCalled();
    expect(document.querySelector(".logout-confirm")?.textContent).toContain("未同步的数据将无法恢复");
    await act(async () => button(document.querySelector<HTMLElement>(".logout-confirm")!, "退出登录").click());
    expect(onLogout).toHaveBeenCalledOnce();
  });

  it("requires the local PIN and hides master-password fallback in offline mode", async () => {
    localStorage.setItem("webmd-notes-language", "zh-CN");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<I18nProvider><LockScreen user={user} browserOnline={false} onPin={vi.fn()} onPasswordLogin={vi.fn()} onLogout={vi.fn()} /></I18nProvider>));

    expect(container.textContent).toContain("联网后可使用主密码解锁。");
    expect(button(container, "使用 PIN 解锁")).toBeTruthy();
    expect(container.textContent).not.toContain("改用主密码");
  });
});

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("LockScreen automatic passkey trigger", () => {
  it("auto-triggers passkey once on cold start when a platform authenticator is available", async () => {
    localStorage.setItem("webmd-notes-language", "zh-CN");
    setVisibility("visible");
    vi.spyOn(passkey, "hasPlatformAuthenticator").mockResolvedValue(true);
    const onPasskey = vi.fn().mockResolvedValue("ok");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => root.render(
      <I18nProvider>
        <LockScreen user={user} browserOnline onPin={vi.fn()} onPasskey={onPasskey} autoPasskeyOnMount onPasswordLogin={vi.fn()} onLogout={vi.fn()} />
      </I18nProvider>
    ));
    await act(async () => { await vi.waitFor(() => expect(onPasskey).toHaveBeenCalledTimes(1)); });
    expect(onPasskey.mock.calls[0]?.[0]).toBeInstanceOf(AbortSignal);
  });

  it("skips automatic passkey when no platform authenticator is available, while keeping manual unlock working", async () => {
    localStorage.setItem("webmd-notes-language", "zh-CN");
    setVisibility("visible");
    vi.spyOn(passkey, "hasPlatformAuthenticator").mockResolvedValue(false);
    const onPasskey = vi.fn().mockResolvedValue("ok");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => root.render(
      <I18nProvider>
        <LockScreen user={user} browserOnline onPin={vi.fn()} onPasskey={onPasskey} autoPasskeyOnMount onPasswordLogin={vi.fn()} onLogout={vi.fn()} />
      </I18nProvider>
    ));
    await act(async () => { await Promise.resolve(); });
    expect(onPasskey).not.toHaveBeenCalled();

    await act(async () => button(container, "使用通行密钥解锁").click());
    expect(onPasskey).toHaveBeenCalledTimes(1);
  });

  it("does not auto-trigger immediately after manual/idle lock, but triggers once when returning to foreground", async () => {
    localStorage.setItem("webmd-notes-language", "zh-CN");
    setVisibility("visible");
    vi.spyOn(passkey, "hasPlatformAuthenticator").mockResolvedValue(true);
    const onPasskey = vi.fn().mockResolvedValue("ok");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => root.render(
      <I18nProvider>
        <LockScreen user={user} browserOnline onPin={vi.fn()} onPasskey={onPasskey} autoPasskeyOnMount={false} onPasswordLogin={vi.fn()} onLogout={vi.fn()} />
      </I18nProvider>
    ));
    await act(async () => { await Promise.resolve(); });
    expect(onPasskey).not.toHaveBeenCalled();

    await act(async () => setVisibility("hidden"));
    await act(async () => setVisibility("visible"));
    await act(async () => { await vi.waitFor(() => expect(onPasskey).toHaveBeenCalledTimes(1)); });
  });

  it("suppresses immediate re-prompting after user dismissal and re-arms after being hidden long enough", async () => {
    vi.useFakeTimers();
    localStorage.setItem("webmd-notes-language", "zh-CN");
    setVisibility("visible");
    vi.spyOn(passkey, "hasPlatformAuthenticator").mockResolvedValue(true);
    const onPasskey = vi.fn()
      .mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"))
      .mockResolvedValueOnce("ok");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => root.render(
      <I18nProvider>
        <LockScreen user={user} browserOnline onPin={vi.fn()} onPasskey={onPasskey} autoPasskeyOnMount onPasswordLogin={vi.fn()} onLogout={vi.fn()} />
      </I18nProvider>
    ));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(onPasskey).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".error")).toBeNull();

    // Brief hide (< 3s) should not re-trigger after dismissal
    await act(async () => setVisibility("hidden"));
    vi.advanceTimersByTime(1_000);
    await act(async () => setVisibility("visible"));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(onPasskey).toHaveBeenCalledTimes(1);

    // Genuine background stay (>= 3s) re-arms automatic prompt
    await act(async () => setVisibility("hidden"));
    vi.advanceTimersByTime(3_500);
    await act(async () => setVisibility("visible"));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(onPasskey).toHaveBeenCalledTimes(2);
  });

  it("aborts an in-flight passkey prompt when hidden and re-triggers on return", async () => {
    localStorage.setItem("webmd-notes-language", "zh-CN");
    setVisibility("visible");
    vi.spyOn(passkey, "hasPlatformAuthenticator").mockResolvedValue(true);
    let firstSignal: AbortSignal | undefined;
    const onPasskey = vi.fn((signal?: AbortSignal) => {
      if (!firstSignal) {
        firstSignal = signal;
        return new Promise<"ok">((_, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        });
      }
      return Promise.resolve("ok" as const);
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => root.render(
      <I18nProvider>
        <LockScreen user={user} browserOnline onPin={vi.fn()} onPasskey={onPasskey} autoPasskeyOnMount onPasswordLogin={vi.fn()} onLogout={vi.fn()} />
      </I18nProvider>
    ));
    await act(async () => { await vi.waitFor(() => expect(onPasskey).toHaveBeenCalledTimes(1)); });
    expect(firstSignal?.aborted).toBe(false);

    await act(async () => setVisibility("hidden"));
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => { await Promise.resolve(); });

    await act(async () => setVisibility("visible"));
    await act(async () => { await vi.waitFor(() => expect(onPasskey).toHaveBeenCalledTimes(2)); });
  });

  it("does not auto-trigger while typing a PIN or confirming logout", async () => {
    localStorage.setItem("webmd-notes-language", "zh-CN");
    setVisibility("visible");
    vi.spyOn(passkey, "hasPlatformAuthenticator").mockResolvedValue(true);
    const onPasskey = vi.fn().mockResolvedValue("ok");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => root.render(
      <I18nProvider>
        <LockScreen user={user} browserOnline onPin={vi.fn()} onPasskey={onPasskey} autoPasskeyOnMount={false} onPasswordLogin={vi.fn()} onLogout={vi.fn()} />
      </I18nProvider>
    ));

    const input = container.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "12");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => setVisibility("hidden"));
    await act(async () => setVisibility("visible"));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(onPasskey).not.toHaveBeenCalled();

    // Clear PIN, open logout confirmation dialog
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button(container, "退出登录").click());
    await act(async () => setVisibility("hidden"));
    await act(async () => setVisibility("visible"));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(onPasskey).not.toHaveBeenCalled();
  });
});
