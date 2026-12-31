import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test("opens, exports, reloads and clears an encrypted diagnostic record", async ({ page, context }, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => localStorage.setItem("webmd-notes-language", "en"));
  await page.goto("/");
  await page.getByRole("button", { name: "Register", exact: true }).click();
  await page.getByLabel("Username", { exact: true }).fill(`diagnostics-${info.project.name}`);
  await page.getByLabel("Display name", { exact: true }).fill("Diagnostic fixture account");
  await page.getByLabel("Master password", { exact: true }).fill("Diagnostic fixture passphrase 2026");
  await page.getByLabel("Confirm master password", { exact: true }).fill("Diagnostic fixture passphrase 2026");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Recovery key saved", exact: true }).click();
  await expect(page.locator(".app-shell")).toBeVisible();

  const requestId = "24681357-0000-4000-8000-000000000000";
  const route = "**/api/objects/batch";
  await page.route(route, async (request) => {
    await request.fulfill({ status: 413, headers: { "X-Request-ID": requestId },
      json: { code: "CONTENT_QUOTA_EXCEEDED", error: "Diagnostic fixture private response text" } });
  });
  await page.locator('button[aria-label="New note"]').click();
  const rename = page.locator(".tree-rename-input");
  if (await rename.isVisible()) await rename.press("Escape");
  await page.locator(".title-input").fill("Diagnostic fixture note title");
  await page.locator(".title-input").press("Tab");
  await expect(page.locator(".status-error")).toBeVisible();
  await page.getByRole("button", { name: "Sync and note details", exact: true }).click();
  await page.getByRole("button", { name: "View diagnostic details", exact: true }).click();

  const tab = page.getByRole("tab", { name: "Diagnostic logs", exact: true });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  const row = page.locator(".diagnostics-record", { hasText: "Server storage quota reached" });
  await expect(row).toHaveAttribute("open", "");
  await expect(row).toContainText(requestId);
  await expect(row).toContainText("Saved");

  await row.getByRole("button", { name: "Copy diagnostics" }).click();
  await expect(page.getByText("Diagnostics copied.", { exact: true })).toBeVisible();
  const assertReport = (text) => {
    const report = JSON.parse(text);
    expect(report).toMatchObject({ schemaVersion: 1, records: [{
      failure: { phase: "sync-upload", reason: "CONTENT_QUOTA_EXCEEDED", localSave: "complete",
        request: { id: requestId, status: 413, route: "objects-batch" } }
    }] });
    expect(text).not.toMatch(/fixture|session|cookie|ciphertext/i);
    return report.records[0].id;
  };
  const recordId = assertReport(await page.evaluate(() => navigator.clipboard.readText()));
  await row.getByRole("button", { name: "Export this record", exact: true }).click();
  await expect(page.getByText("This export includes the selected records (1).", { exact: false })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.locator(".diagnostics-preview").getByRole("button", { name: "Download", exact: true }).click();
  expect(assertReport(await readFile(await (await download).path(), "utf8"))).toBe(recordId);

  const encryptedRecord = () => page.evaluate(async (id) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("webmd-notes-v2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction("meta").objectStore("meta").getAll();
        request.onsuccess = () => resolve(request.result.find((item) => item.key.startsWith("diagnostics:") && item.key.endsWith(id))?.value ?? null);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }, recordId);
  await expect.poll(encryptedRecord).not.toBeNull();
  expect(await encryptedRecord()).not.toContain(requestId);

  await page.unroute(route);
  await page.reload();
  await expect(page.locator(".app-shell")).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await tab.click();
  await expect(row).toBeVisible();
  await row.locator("summary").click();
  await expect(row).toContainText(requestId);
  await page.getByRole("button", { name: "Clear logs", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Clear logs", exact: true }).click();
  await expect(page.getByText("No recent errors.", { exact: true })).toBeVisible();
  await expect.poll(encryptedRecord).toBeNull();
});
