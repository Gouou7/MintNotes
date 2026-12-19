import { expect, test } from "@playwright/test";

test("narrow workspaces restore the source of a wiki link and return one layer at a time", async ({ page }, info) => {
  test.skip(info.project.name !== "narrow", "Exercises the single-pane layout");
  await page.addInitScript(() => localStorage.setItem("webmd-notes-language", "en"));
  await page.goto("/");
  await page.getByRole("button", { name: "Register", exact: true }).click();
  await page.getByLabel("Username", { exact: true }).fill("mobile-navigation");
  await page.getByLabel("Display name", { exact: true }).fill("Mobile test");
  await page.getByLabel("Master password", { exact: true }).fill("Mobile navigation passphrase 2026");
  await page.getByLabel("Confirm master password", { exact: true }).fill("Mobile navigation passphrase 2026");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Recovery key saved", exact: true }).click();

  const workspace = page.locator(".app-shell");
  const route = (name) => expect(workspace).toHaveAttribute("data-mobile-route", name);
  const back = () => page.getByRole("button", { name: "Back", exact: true }).click();
  const openNote = (name) => page.locator(".document-tree").getByRole("button", { name, exact: true }).click();
  const title = page.locator(".title-input");
  const createNote = async (name) => {
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await route("note");
    await title.fill(name);
    await title.press("Tab");
  };
  await route("home");
  await createNote("Destination note");
  await back();
  await route("home");
  await createNote("Source note");
  await page.getByRole("button", { name: "Source", exact: true }).click();
  const paragraph = "A paragraph with enough text to scroll on a phone.\n\n";
  await page.locator(".note-pane textarea.typora-web-source").fill(
    paragraph.repeat(32) + "[[Destination note]]\n\n" + paragraph.repeat(22)
  );
  await page.getByRole("button", { name: "Source", exact: true }).click();
  await page.getByRole("button", { name: "Read-only", exact: true }).click();

  const wiki = page.locator(".note-pane .wiki-link", { hasText: "Destination note" });
  await wiki.scrollIntoViewIfNeeded();
  const editor = page.locator(".note-pane .editor-area");
  const offset = await editor.evaluate((element) => element.scrollTop);
  expect(offset).toBeGreaterThan(0);
  await wiki.click();
  await expect(title).toHaveValue("Destination note");
  const swipe = (type, x, surface = editor) => surface.evaluate((element, eventData) => {
    const point = { identifier: 1, clientX: eventData.x, clientY: 200 };
    const event = new Event(eventData.type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "touches", { value: /end|cancel/.test(event.type) ? [] : [point] });
    Object.defineProperty(event, "changedTouches", { value: [point] });
    element.dispatchEvent(event);
  }, { type, x });
  await swipe("touchstart", 160);
  await swipe("touchmove", 235);
  await expect(workspace).toHaveAttribute("data-swipe", "back");
  await swipe("touchcancel", 235);
  await expect(workspace).not.toHaveAttribute("data-swipe", "back");
  await route("note");
  await swipe("touchstart", 245);
  await swipe("touchmove", 90);
  await expect(workspace).toHaveAttribute("data-swipe", "open-outline");
  await swipe("touchend", 70);
  await route("outline");
  await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCSS("backdrop-filter", "none");
  const drawer = page.locator('.workspace-drawer[data-side="right"]');
  await swipe("touchstart", 165, drawer);
  await swipe("touchmove", 320, drawer);
  await expect(workspace).toHaveAttribute("data-swipe", "close-outline");
  await swipe("touchend", 335, drawer);
  await route("note");
  await page.getByRole("button", { name: "Open right sidebar", exact: true }).click();
  await route("outline");
  await page.evaluate(() => history.back());
  await route("note");
  await expect(title).toHaveValue("Destination note");
  await back();
  await expect(title).toHaveValue("Source note");
  await expect.poll(() => editor.evaluate((element) => element.scrollTop)).toBeCloseTo(offset);
  await back();
  await route("home");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "History & trash", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Open Trash", exact: true }).click();
  await route("trash");
  await expect(page.getByRole("region", { name: "Trash", exact: true })).toBeVisible();
  await page.evaluate(() => history.back());
  await route("settings");
  await expect(page.getByRole("tab", { name: "History & trash", exact: true })).toHaveAttribute("aria-selected", "true");
  await back();
  await route("home");

  for (const width of [834, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(workspace).not.toHaveAttribute("data-mobile-route", /.+/);
    await openNote("Destination note");
    await expect(title).toBeVisible();
    await expect(title).toHaveValue("Destination note");
  }
});
