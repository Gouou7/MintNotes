import { expect, test } from "@playwright/test";

const activeToast = "[data-sonner-toast]:not([data-removed=true], :has([data-toast-cleared]))";

test("all notification icons are centered in their badges", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/workspace.html");
  await expect(page.getByRole("button", { name: "Source", exact: true })).toBeVisible();

  const notice = page.locator(activeToast);
  const icon = notice.locator("[data-icon] svg");
  for (const [width, height, theme] of [[1445, 956, "dark"], [320, 568, "light"]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const tone of ["info", "warning", "critical"] as const) {
      await page.evaluate(value => window.mintWorkspaceFixture.notify(
        "A notification message that can wrap on a narrow screen.",
        value,
        value === "critical" ? { label: "Review", run: () => {} } : undefined
      ), tone);
      await expect(icon).toBeVisible();
      const offset = await icon.evaluate(element => {
        const glyph = element.getBoundingClientRect();
        const badge = element.closest("[data-icon]")!.getBoundingClientRect();
        return {
          x: glyph.x + glyph.width / 2 - badge.x - badge.width / 2,
          y: glyph.y + glyph.height / 2 - badge.y - badge.height / 2
        };
      });
      expect(offset.x, `${theme} ${tone} horizontal offset`).toBeCloseTo(0, 0);
      expect(offset.y, `${theme} ${tone} vertical offset`).toBeCloseTo(0, 0);
      await notice.getByRole("button", { name: "Close", exact: true }).click();
      await expect(notice).toHaveCount(0);
    }
  }
});

for (const [name, width, height] of [["desktop", 1445, 956], ["mobile", 320, 568]] as const) {
  test(`${name} notifications enter at the bottom center within safe areas`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/workspace.html");
    if (name === "mobile") await page.getByRole("button", { name: "Note one", exact: true }).click();
    await expect(page.getByRole("button", { name: "Source", exact: true })).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--safe-area-bottom", "24px");
      document.documentElement.style.setProperty("--safe-area-right", "20px");
      window.mintWorkspaceFixture.notify("A longer warning that should wrap within the notification.", "warning");
    });
    const stack = page.locator("[data-sonner-toaster]");
    const notice = page.locator(activeToast);
    await expect(stack).toHaveAttribute("data-x-position", "center");
    await expect(stack).toHaveAttribute("data-y-position", "bottom");
    await expect(notice).toHaveAttribute("data-mounted", "true");
    await expect(notice).toHaveCSS("border-radius", "14px");
    const box = (await notice.boundingBox())!;
    expect(height - box.y - box.height).toBeCloseTo(64, 0);
    expect(box.x + box.width / 2).toBeCloseTo(width / 2, 0);
    expect(box.x).toBeGreaterThanOrEqual(20);
    expect(box.x + box.width).toBeLessThanOrEqual(width - 20);
    for (const [theme, color] of [["light", "rgb(92, 62, 0)"], ["dark", "rgb(249, 235, 184)"]] as const) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await expect(notice).toHaveCSS("color", color);
      await expect(notice).toHaveCSS("backdrop-filter", "none");
    }
    await page.emulateMedia({ forcedColors: "active" });
    await expect(notice).toHaveCSS("backdrop-filter", "none");
    await expect(notice.locator("[data-close-button]")).toHaveCount(0);
    const close = notice.getByRole("button", { name: "Close", exact: true });
    const closeBox = (await close.boundingBox())!;
    expect(closeBox.x).toBeGreaterThanOrEqual(box.x);
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(box.x + box.width);
    await close.click();
    await expect(notice).toHaveCount(0);
    if (name === "desktop") {
      await page.mouse.move(0, 0);
      await page.evaluate(() => {
        window.mintWorkspaceFixture.notify("First notification", "critical");
        window.mintWorkspaceFixture.notify("Second notification", "critical");
      });
      await expect(notice).toHaveCount(2);
      await expect(notice.first()).toHaveAttribute("data-expanded", "false");
      await notice.first().hover();
      await expect(notice.last()).toHaveAttribute("data-expanded", "true");
      await page.mouse.move(0, 0);
      await expect(notice.first()).toHaveAttribute("data-expanded", "false");
    }
  });
}

test("notification actions fit narrow screens and remain clickable while settings is open", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/workspace.html");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("region", { name: "Settings" })).toBeVisible();
  await page.evaluate(() => window.mintWorkspaceFixture.notify("An action is available.", "critical", {
    label: "A long action label that wraps inside the notification",
    run: () => { document.body.dataset.actionRun = "true"; }
  }));
  const notice = page.locator(activeToast);
  const action = notice.getByRole("button", { name: "A long action label that wraps inside the notification" });
  await expect(action).toBeVisible();
  const box = (await notice.boundingBox())!, actionBox = (await action.boundingBox())!;
  const message = (await notice.getByText("An action is available.").boundingBox())!;
  const close = (await notice.getByRole("button", { name: "Close", exact: true }).boundingBox())!;
  expect(close.x + close.width).toBeLessThan(actionBox.x);
  expect(actionBox.y).toBeGreaterThan(message.y + message.height);
  expect(actionBox.x).toBeGreaterThanOrEqual(box.x);
  expect(actionBox.x + actionBox.width).toBeLessThanOrEqual(box.x + box.width);
  await action.click();
  await expect(page.locator("body")).toHaveAttribute("data-action-run", "true");
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Settings" })).toBeVisible();
});
