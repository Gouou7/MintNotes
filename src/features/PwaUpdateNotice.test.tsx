import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { PwaUpdateNotice } from "./PwaUpdateNotice";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("announces a waiting update without moving focus and only runs it from the refresh button", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const update = vi.fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("Update unavailable"))
    .mockResolvedValueOnce(undefined);
  const render = (available: boolean) => act(async () => root.render(<I18nProvider>
    <textarea />
    <PwaUpdateNotice available={available} onUpdate={update} />
  </I18nProvider>));

  try {
    await render(false);
    expect(container.querySelector("button")).toBeNull();
    const editor = container.querySelector("textarea")!;
    editor.focus();

    await render(true);
    expect(document.activeElement).toBe(editor);
    expect(container.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    const notice = container.querySelector(".pwa-update-notice")!;
    const status = notice.querySelector('[role="status"]');
    const button = notice.querySelector("button")!;
    expect(status?.textContent).toBe("New version available");
    expect(update).not.toHaveBeenCalled();

    await act(async () => button.click());
    expect(status?.textContent).toBe("Could not start the update");
    expect(button.disabled).toBe(false);

    await act(async () => button.click());
    expect(update).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
