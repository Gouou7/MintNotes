import { test, expect } from "@playwright/test";

const origin = "http://localhost:8791";
const password = "Passkey browser test master passphrase";
const pin = "198476";

test("remembers a passkey login, unlocks offline with either method and honors revocation", async ({ page, context, browser }, info) => {
  const narrow = info.project.name === "narrow";
  const username = `passkey-${info.project.name}`;
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal",
      hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true
    }
  });
  async function sidebarAction(target, name) {
    const shell = target.locator(".app-shell");
    if (narrow && await shell.getAttribute("data-mobile-route") === "note") {
      await target.getByRole("button", { name: "Back", exact: true }).click();
    }
    await target.locator(".side-footer").getByRole("button", { name, exact: true }).click();
  }
  const settings = async (target = page) => {
    await sidebarAction(target, "Settings");
    await target.getByRole("tab", { name: "Account & security", exact: true }).click();
  };
  const lock = async () => {
    await sidebarAction(page, "Lock");
    await expect(page.getByText("Notes locked", { exact: true })).toBeVisible();
  };
  const verifyShell = () => expect(page.locator(".app-shell")).toBeVisible();

  try {
    await page.addInitScript(() => localStorage.setItem("webmd-notes-language", "en"));
    await page.goto(origin);
    await page.getByRole("button", { name: "Register", exact: true }).click();
    await page.getByLabel("Username", { exact: true }).fill(username);
    await page.getByLabel("Display name", { exact: true }).fill("Passkey user");
    await page.getByLabel("Master password", { exact: true }).fill(password);
    await page.getByLabel("Confirm master password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Recovery key saved", exact: true }).click();
    await verifyShell();

    await settings();
    await page.getByRole("button", { name: "Add passkey", exact: true }).click();
    const add = page.getByRole("dialog", { name: "Add passkey", exact: true });
    await add.getByLabel("Passkey name").fill("Virtual key");
    await add.getByLabel("Master password", { exact: true }).fill(password);
    await add.getByRole("button", { name: "Add passkey", exact: true }).click();
    await expect(page.getByText("Virtual key", { exact: true })).toBeVisible();

    // Clear this disposable site's browser data; the virtual authenticator is independent of the site.
    await page.goto("about:blank");
    await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    await page.goto(origin);
    await page.getByRole("checkbox", { name: "Remember this device" }).check();
    const assertion = page.waitForRequest((request) => request.url().endsWith("/api/auth/passkey/verify"));
    await page.getByRole("button", { name: "Log in with a passkey" }).click();
    expect((await assertion).postDataJSON().credential.clientExtensionResults).toEqual({});
    await verifyShell();

    await settings();
    await page.getByRole("button", { name: "Use to unlock this device" }).click();
    const enable = page.getByRole("dialog", { name: "Use to unlock this device", exact: true });
    await enable.getByLabel("Master password", { exact: true }).fill(password);
    await enable.getByRole("button", { name: "Use to unlock this device", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stop using for local unlock" })).toBeVisible();

    await page.getByRole("button", { name: "Set PIN", exact: true }).click();
    const pinDialog = page.getByRole("dialog", { name: "Set PIN", exact: true });
    await pinDialog.getByLabel("Master password", { exact: true }).fill(password);
    await pinDialog.getByLabel("New PIN", { exact: true }).fill(pin);
    await pinDialog.getByRole("button", { name: "Set PIN", exact: true }).click();
    await expect(pinDialog).toBeHidden();
    await page.getByRole("button", { name: narrow ? "Back" : "Close settings", exact: true }).click();

    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await context.setOffline(true);
    await lock();
    await page.reload();
    await page.getByRole("button", { name: "Unlock with a passkey" }).click();
    await verifyShell();
    await lock();
    await page.getByLabel("Device PIN", { exact: true }).fill(pin);
    await page.getByRole("button", { name: "Unlock with PIN" }).click();
    await verifyShell();

    await lock();
    const other = await browser.newContext({ viewport: page.viewportSize() });
    try {
      const admin = await other.newPage();
      await admin.addInitScript(() => localStorage.setItem("webmd-notes-language", "en"));
      await admin.goto(origin);
      await admin.getByLabel("Username", { exact: true }).fill(username);
      await admin.getByLabel("Master password", { exact: true }).fill(password);
      await admin.getByRole("button", { name: "Log in", exact: true }).click();
      await expect(admin.locator(".app-shell")).toBeVisible();
      await settings(admin);
      await admin.getByRole("button", { name: "Revoke passkey", exact: true }).click();
      await admin.getByRole("dialog", { name: "Revoke passkey", exact: true })
        .getByRole("button", { name: "Revoke passkey", exact: true }).click();
      await expect(admin.getByText("Virtual key", { exact: true })).toHaveCount(0);
    } finally {
      await other.close();
    }
    await context.setOffline(false);
    await page.getByLabel("Device PIN", { exact: true }).fill(pin);
    await page.getByRole("button", { name: "Unlock with PIN" }).click();
    await expect(page.getByRole("button", { name: "Log in", exact: true })).toBeVisible();
  } finally {
    await context.setOffline(false).catch(() => undefined);
    await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId }).catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
});
