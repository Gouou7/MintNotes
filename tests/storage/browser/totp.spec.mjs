import { test, expect } from "@playwright/test";
import { TOTP } from "otpauth";

const origin = "http://localhost:8791";
const password = "Browser test two-step master passphrase";
const recoveredPassword = "Replacement passphrase from the passkey";

test("uses independent passkey and password sign-ins to recover access to the same vault", async ({ page, context }, info) => {
  const username = `totp-${info.project.name}`;
  const narrow = info.project.name === "narrow";
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal",
      hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true }
  });

  async function settings() {
    const shell = page.locator(".app-shell");
    if (narrow && await shell.getAttribute("data-mobile-route") === "note") {
      await page.getByRole("button", { name: "Back", exact: true }).click();
    }
    await page.locator(".side-footer").getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Account & security", exact: true }).click();
  }

  async function freshBrowserState() {
    await page.goto("about:blank");
    await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    await page.goto(origin);
  }

  try {
    await page.addInitScript(() => localStorage.setItem("webmd-notes-language", "en"));
    await page.goto(origin);
    await page.getByRole("button", { name: "Register", exact: true }).click();
    await page.getByLabel("Username", { exact: true }).fill(username);
    await page.getByLabel("Display name", { exact: true }).fill("Two-step browser fixture");
    await page.getByLabel("Master password", { exact: true }).fill(password);
    await page.getByLabel("Confirm master password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Recovery key saved", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
    if (narrow) {
      await page.getByRole("button", { name: "Skip for now" }).click();
      await expect(page.locator(".app-shell")).toBeVisible();
      await settings();
      await page.getByRole("button", { name: "Set up two-step verification" }).click();
      const dialog = page.getByRole("dialog", { name: "Set up two-step verification" });
      await dialog.getByLabel("Current master password").fill(password);
      await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    } else {
      await page.getByRole("button", { name: "Set up two-step verification" }).click();
    }
    const setupKey = page.getByLabel("Setup key", { exact: true });
    await expect(setupKey).toBeVisible();
    await expect(page.locator("canvas.totp-qr")).toBeVisible();
    const secret = await setupKey.inputValue();
    await page.getByLabel("Verification code", { exact: true }).fill(TOTP.generate({ secret }));
    await page.getByRole("button", { name: "Confirm and enable", exact: true }).click();
    const codeList = page.getByRole("textbox", { name: "Backup codes", exact: true });
    await expect(codeList).toBeVisible();
    const [backupCode] = (await codeList.inputValue()).split("\n");
    await page.getByRole("checkbox", { name: "I saved my backup codes" }).check();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.locator(".app-shell")).toBeVisible();
    if (!narrow) await settings();
    await expect(page.getByText("Enabled for new password sign-ins.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add passkey", exact: true }).click();
    const add = page.getByRole("dialog", { name: "Add passkey", exact: true });
    await add.getByLabel("Passkey name").fill("Two-step test key");
    await add.getByLabel("Master password", { exact: true }).fill(password);
    await add.getByRole("button", { name: "Add passkey", exact: true }).click();
    await expect(page.getByText("Two-step test key", { exact: true })).toBeVisible();

    await freshBrowserState();
    await page.getByLabel("Username", { exact: true }).fill(username);
    await page.getByLabel("Master password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await page.getByRole("button", { name: "Use a backup code" }).click();
    await page.getByLabel("Backup code", { exact: true }).fill(backupCode);
    await page.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(page.locator(".app-shell")).toBeVisible();

    await freshBrowserState();
    await page.getByRole("button", { name: "Log in with a passkey", exact: true }).click();
    await expect(page.locator(".app-shell")).toBeVisible();

    const title = "Note before credential recovery";
    const content = "The original encrypted note survives credential recovery.";
    const newNote = page.getByRole("button", { name: "New note", exact: true }).first();
    if (!await newNote.isVisible()) {
      await page.getByRole("button", { name: narrow ? "Back" : "Open left sidebar", exact: true }).click();
    }
    await newNote.click();
    if (await page.locator(".tree-rename-input").isVisible()) await page.locator(".tree-rename-input").press("Escape");
    await page.locator(".title-input").fill(title);
    await page.locator(".title-input").press("Tab");
    await page.getByRole("button", { name: "Source", exact: true }).click();
    const saved = page.waitForResponse((response) => response.ok()
      && /\/api\/objects(?:\/batch|\/[^/]+)$/.test(new URL(response.url()).pathname)
      && ["POST", "PUT"].includes(response.request().method()));
    await page.locator(".editor-area textarea").fill(content);
    await page.locator(".editor-area textarea").press("Tab");
    await saved;
    await expect(page.locator(".status-synced")).toBeVisible();

    await settings();
    await page.getByRole("button", { name: "Reset password with a passkey", exact: true }).click();
    const recovery = page.getByRole("dialog", { name: "Reset password with a passkey", exact: true });
    await recovery.getByLabel("New master password", { exact: true }).fill(recoveredPassword);
    await recovery.getByLabel("Confirm master password", { exact: true }).fill(recoveredPassword);
    await recovery.getByRole("radio", { name: narrow ? "Turn off two-step verification" : "Bind a new authenticator", exact: true }).check();
    await recovery.getByRole("button", { name: "Verify with passkey", exact: true }).click();
    let newBackupCode;
    if (!narrow) {
      const replacementSecret = await recovery.getByLabel("Setup key", { exact: true }).inputValue();
      expect(replacementSecret).not.toBe(secret);
      await recovery.getByLabel("Verification code", { exact: true }).fill(TOTP.generate({ secret: replacementSecret }));
      await recovery.getByRole("button", { name: "Save password and enable verification", exact: true }).click();
      const replacements = await page.getByRole("textbox", { name: "Backup codes", exact: true }).inputValue();
      [newBackupCode] = replacements.split("\n");
      await page.getByRole("checkbox", { name: "I saved my backup codes" }).check();
      await page.getByRole("button", { name: "Done", exact: true }).click();
    }
    await expect(recovery).toBeHidden();
    await expect(page.getByText("Two-step test key", { exact: true })).toBeVisible();

    await freshBrowserState();
    await page.getByLabel("Username", { exact: true }).fill(username);
    await page.getByLabel("Master password", { exact: true }).fill(recoveredPassword);
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    if (newBackupCode) {
      await page.getByRole("button", { name: "Use a backup code" }).click();
      await page.getByLabel("Backup code", { exact: true }).fill(newBackupCode);
      await page.getByRole("button", { name: "Verify", exact: true }).click();
    }
    await expect(page.locator(".app-shell")).toBeVisible();
    await page.getByRole("button", { name: title, exact: true }).first().click();
    const sourceMode = page.getByRole("button", { name: "Source", exact: true });
    if (await sourceMode.getAttribute("aria-pressed") !== "true") await sourceMode.click();
    await expect(page.locator(".editor-area textarea")).toHaveValue(content);

    await freshBrowserState();
    await page.getByRole("button", { name: "Log in with a passkey", exact: true }).click();
    await expect(page.locator(".app-shell")).toBeVisible();
  } finally {
    await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId }).catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
});
