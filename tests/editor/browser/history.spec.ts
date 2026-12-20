import { expect, test } from "@playwright/test";

for (const [name, width, height] of [["desktop", 1445, 956], ["tablet", 834, 1112], ["mobile", 320, 844]] as const) {
  test(`${name} snapshot panel follows the design and preserves inline rename layout`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/workspace.html?history&language=zh-CN");
    if (width <= 720) await page.getByRole("button", { name: "Note one", exact: true }).click();
    if (width <= 1100) await page.locator(".right-pane-toggle").click();
    await expect(page.locator(".outline-pane")).toBeVisible();
    const panel = page.locator(".history-panel"), row = panel.locator(".history-row").first();
    const title = row.locator("strong"), details = row.locator("small"), shield = row.locator(".history-protection > svg");
    const actions = row.locator(".history-actions");

    for (const theme of ["dark", "light"] as const) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await page.mouse.move(width / 2, height - 50);
      await expect(panel.getByRole("button", { name: "保存历史版本", exact: true })).toHaveCSS("height", "36px");
      await expect(panel.getByRole("button", { name: "清空历史", exact: true })).toHaveCSS("height", "36px");
      await expect(panel.locator(".history-panel-actions button").first()).toHaveCSS("border-radius", "10px");
      await expect(panel.locator(".history-day h3")).toHaveText("2000-01-01");
      await expect(details).toHaveText("00:00 · 自动保存 · 需联网下载");
      await expect(title).toHaveCSS("font-size", "14px");
      await expect(title).toHaveCSS("font-weight", "400");
      await expect(row).toHaveCSS("height", "44px");
      await expect(shield).toHaveCSS("opacity", "1");
      await expect(actions).toHaveCount(0);

      const titleBox = (await title.boundingBox())!, detailsBox = (await details.boundingBox())!;
      const unprotectedTitle = (await panel.locator(".history-row").nth(1).locator("strong").boundingBox())!;
      expect(titleBox.x).toBeCloseTo(unprotectedTitle.x, 1);
      expect(detailsBox.y - titleBox.y - titleBox.height).toBeGreaterThanOrEqual(4);
      await panel.locator(".history-row").nth(1).hover();
      await panel.screenshot({ path: testInfo.outputPath(`snapshot-${theme}.png`) });

      await row.hover();
      await expect(shield).toHaveCSS("opacity", "1");
      await row.click({ button: "right" });
      const menu = page.locator(".history-context-menu");
      await expect(menu).toBeVisible();
      const menuBox = (await menu.boundingBox())!;
      expect(menuBox.x).toBeGreaterThanOrEqual(0);
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width);
      await menu.getByRole("menuitem", { name: "重命名", exact: true }).click();
      const input = row.locator(".history-rename-input");
      await expect(input).toBeFocused();
      await expect(input).toHaveCSS("font-size", "14px");
      await expect(input).toHaveCSS("font-weight", "400");
      const inputBox = (await input.boundingBox())!;
      expect(inputBox.x).toBeCloseTo(titleBox.x, 1);
      expect(inputBox.y).toBeCloseTo(titleBox.y, 1);
      expect(inputBox.height).toBeCloseTo(titleBox.height, 1);
      expect(await details.boundingBox()).toEqual(detailsBox);
      for (const adjustment of [0, 10]) {
        await page.locator(".app-shell").evaluate((element, value) => (element as HTMLElement).style.setProperty("--font-adjust", `${value}px`), adjustment);
        const bounds = await row.evaluate(element => {
          const input = element.querySelector(".history-rename-input")!;
          const style = getComputedStyle(input);
          const focusExtent = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
          const renamed = input.getBoundingClientRect();
          const metadata = element.querySelector("small")!.getBoundingClientRect();
          const rowBox = element.getBoundingClientRect();
          return { inputTop: renamed.top - focusExtent, inputBottom: renamed.bottom + focusExtent,
            detailsTop: metadata.top, detailsBottom: metadata.bottom, rowTop: rowBox.top, rowBottom: rowBox.bottom };
        });
        expect(bounds.inputTop).toBeGreaterThanOrEqual(bounds.rowTop);
        expect(bounds.inputBottom).toBeLessThan(bounds.detailsTop);
        expect(bounds.detailsBottom).toBeLessThanOrEqual(bounds.rowBottom);
      }
      await page.locator(".app-shell").evaluate(element => (element as HTMLElement).style.setProperty("--font-adjust", "0px"));
      await panel.screenshot({ path: testInfo.outputPath(`snapshot-rename-${theme}.png`) });
      await input.press("Escape");
      await expect(title).toHaveText("笔记历史一标题");
      await page.mouse.move(width / 2, height - 50);
      const select = row.locator(".history-select");
      await select.press("Shift+F10");
      await expect(menu).toBeVisible();
      await page.keyboard.press("Home");
      await expect(menu.getByRole("menuitem", { name: "重命名", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(select).toBeFocused();
      await expect(shield).toHaveCSS("opacity", "1");
    }
  });
}

test("long press opens snapshot actions in a narrow drawer", async ({ browser, browserName }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: browserName !== "firefox", reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.goto("/workspace.html?history&language=zh-CN");
    await page.getByRole("button", { name: "Note one", exact: true }).tap();
    await page.locator(".right-pane-toggle").tap();
    const row = page.locator(".history-row").first();
    await expect(row.locator(".history-actions")).toHaveCount(0);
    await expect(row.locator(".history-protection > svg")).toHaveCSS("opacity", "1");
    const menu = page.locator(".history-context-menu");
    const session = browserName === "chromium" ? await context.newCDPSession(page) : null;
    const longPress = async () => {
      const bounds = (await row.boundingBox())!;
      const x = bounds.x + 20, y = bounds.y + 20;
      const touch = { pointerId: 1, pointerType: "touch", isPrimary: true, clientX: x, clientY: y };
      if (session) await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      else await row.dispatchEvent("pointerdown", touch);
      await expect(menu).toBeVisible();
      if (session) await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      else await row.dispatchEvent("pointerup", touch);
    };
    await longPress();
    await expect(row).not.toHaveClass(/\bactive\b/);
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "取消保留", exact: true }).tap();
    await expect(row.locator(".history-protection")).toHaveCount(0);
    await expect(menu).toBeHidden();
    await longPress();
    await page.getByRole("button", { name: "保存历史版本", exact: true }).tap();
    await expect(menu).toBeHidden();
    await expect(page.locator(".history-row")).toHaveCount(4);
  } finally {
    await context.close();
  }
});
