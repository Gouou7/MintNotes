import { expect, test } from "@playwright/test";

test.use({
  deviceScaleFactor: 2,
  launchOptions: async ({ browserName, launchOptions }, use) => use(browserName === "chromium" ? { ...launchOptions, args: [...(launchOptions.args ?? []), "--force-device-scale-factor=2"] } : launchOptions),
});

test("active note toolbar buttons use the accent color without a backplate", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/workspace.html");
  const toolbar = page.locator(".note-toolbar");
  const reading = toolbar.getByRole("button", { name: "Read-only", exact: true });
  const source = toolbar.getByRole("button", { name: "Source", exact: true });
  await reading.click();
  await source.click();
  await expect(reading).toHaveAttribute("aria-pressed", "true");
  await expect(reading).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(source).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  await toolbar.getByRole("button", { name: "Protect note", exact: true }).click();
  await expect(reading).toBeDisabled();
  const active = toolbar.locator('button[aria-pressed="true"]');
  await expect(active).toHaveCount(3);
  for (const [theme, accent] of [["dark", "rgb(97, 210, 153)"], ["light", "rgb(34, 156, 106)"]] as const) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const button of await active.all()) {
      await expect(button).toHaveCSS("color", accent);
      await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
  }
});

test("keeps the workspace footer at the viewport bottom when narrowing a loaded window", async ({ page }) => {
  await page.setViewportSize({ width: 1445, height: 780 });
  await page.goto("/workspace.html");
  const statusBar = page.locator(".status-bar");
  await expect(statusBar).toBeVisible();
  await expect(statusBar).toHaveCSS("height", "24px");
  await expect(page.locator(".note-toolbar")).toHaveCSS("height", "44px");

  await page.setViewportSize({ width: 834, height: 980 });
  await expect(page.locator('.workspace-drawer[data-side="right"]')).toBeAttached();
  for (const footer of [statusBar, page.locator(".side-footer")]) {
    await expect.poll(() => footer.evaluate(element => element.getBoundingClientRect().bottom)).toBe(980);
  }
});

test("aligns sidebar insets and resize targets without blocking scrollbars", async ({ page }) => {
  await page.setViewportSize({ width: 1445, height: 600 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/workspace.html?history");
  await page.addStyleTag({ content: `
    .tree-scroll-content { min-height: 800px; }
    .editor-scroll-content { min-width: 1400px !important; min-height: 800px; }
  ` });
  const editor = page.locator(".editor-area");
  const leftSidebar = page.locator(".tree-pane"), rightSidebar = page.locator(".outline-pane");
  for (const [sidebar, contents] of [[leftSidebar, ".search-box, .pinned-section"], [rightSidebar, ".history-panel-actions > button, .history-day"]] as const) {
    const pane = (await sidebar.boundingBox())!;
    for (const content of await sidebar.locator(contents).all()) {
      const box = (await content.boundingBox())!;
      expect(box.x - pane.x).toBeCloseTo(14);
      expect(pane.x + pane.width - box.x - box.width).toBeCloseTo(14);
    }
  }
  for (const selector of [".tree-pane .side-header", ".side-footer", ".right-panel-header"]) {
    const chrome = page.locator(selector);
    await expect(chrome).toHaveCSS("padding-left", "14px");
    await expect(chrome).toHaveCSS("padding-right", "14px");
  }

  const left = page.getByRole("separator", { name: "Resize left panel" });
  const right = page.getByRole("separator", { name: "Resize right panel" });
  for (const [side, sidebar, grip, delta] of [["left", leftSidebar, left, 24], ["right", rightSidebar, right, -24]] as const) {
    const viewport = (await editor.boundingBox())!, pane = (await sidebar.boundingBox())!, target = (await grip.boundingBox())!;
    const edge = side === "left" ? viewport.x : viewport.x + viewport.width;
    expect(side === "left" ? pane.x + pane.width : pane.x).toBeCloseTo(edge);
    expect(target.x).toBeCloseTo(edge);
    expect(target.width).toBe(12);
    const lineOffset = await grip.evaluate(element => {
      const line = getComputedStyle(element, "::after");
      return parseFloat(line.left) + new DOMMatrixReadOnly(line.transform).m41 + parseFloat(line.width) / 2;
    });
    expect(target.x + lineOffset).toBeCloseTo(edge);

    const x = target.x + target.width / 2, y = target.y + target.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y);
    await page.mouse.up();
    await expect(sidebar).toHaveCSS("width", "321px");
  }

  for (const [pane, viewport, direction] of [[".tree-scroll", ".tree-scroll-viewport", "vertical"], [".note-pane", ".editor-area", "vertical"], [".note-pane", ".editor-area", "horizontal"]] as const) {
    await page.locator(viewport).hover();
    const scrollbar = page.locator(`${pane} > [data-slot="scroll-area-scrollbar"][data-orientation="${direction}"]`);
    await expect(scrollbar).toHaveCSS("pointer-events", "auto");
    expect(await scrollbar.evaluate(element => {
      const { left, top, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(left + 5, top + height / 2));
    })).toBe(true);
  }

  await page.setViewportSize({ width: 834, height: 600 });
  await expect(left).toBeVisible();
  await expect(right).toBeHidden();
  await page.setViewportSize({ width: 600, height: 600 });
  await expect(left).toBeHidden();
});

for (const [name, width, height] of [["desktop", 1445, 956], ["tablet", 834, 1112], ["mobile", 320, 844]] as const) {
  test(`${name} workspace matches theme tokens and keeps pane and mode controls usable`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/workspace.html");
    if (name === "mobile") await page.getByRole("button", { name: "Note one", exact: true }).click();
    const source = page.getByRole("button", { name: "Source", exact: true }), reading = page.getByRole("button", { name: "Read-only", exact: true });
    const hairline = /^(0\.5|1)px$/;
    for (const theme of ["dark", "light"]) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await expect(page.locator(".note-toolbar")).toHaveCSS("height", "44px");
      if (name === "mobile") await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(page.locator(".tree-pane")).toHaveCSS("background-color", theme === "dark" ? "rgb(30, 30, 30)" : "rgb(232, 233, 233)");
      await expect(page.locator(".side-header").first()).toHaveCSS("border-bottom-color", theme === "dark" ? "rgb(51, 51, 51)" : "rgb(226, 226, 226)");
      await expect(page.locator(".side-header").first()).toHaveCSS("border-bottom-width", hairline);
      if (name === "mobile") await page.getByRole("button", { name: "Note one", exact: true }).click();
      await expect(page.locator(".note-toolbar")).toHaveCSS("border-bottom-width", hairline);
      await expect(page.locator(".status-bar")).toHaveCSS("border-top-width", hairline);
      const codeOutline = await page.locator(".ProseMirror pre").evaluate(element => getComputedStyle(element, "::after").backgroundColor);
      expect(codeOutline).toBe(theme === "dark" ? "rgb(51, 51, 51)" : "rgb(226, 226, 226)");
      await source.click();
      await expect(source).toHaveAttribute("aria-pressed", "true");
      await expect(source).toHaveCSS("color", theme === "dark" ? "rgb(97, 210, 153)" : "rgb(97, 210, 160)");
      await expect(source).toHaveCSS("border-width", "0px");
      expect(await page.evaluate(() => ["--accent", "--accent-text"].map(name => getComputedStyle(document.documentElement).getPropertyValue(name).trim()))).toEqual(theme === "dark" ? ["#61d299", "#61d299"] : ["#61d2a0", "#61d2a0"]);
      await page.mouse.move(width - 10, height - 10);
      await expect(source).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(page.locator("textarea.typora-web-source:not([hidden])")).toBeVisible();
      await source.click();
      await expect(source).toHaveAttribute("aria-pressed", "false");
      await reading.click();
      await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
      await reading.click();
      await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
      await reading.click(); await source.click();
      const textarea = page.locator("textarea.typora-web-source:not([hidden])");
      await expect(reading).toHaveAttribute("aria-pressed", "true"); await expect(source).toHaveAttribute("aria-pressed", "true");
      await expect(textarea).toHaveJSProperty("readOnly", true);
      const original = await textarea.inputValue();
      await textarea.focus(); await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.insertText("BLOCKED");
      await expect(textarea).toHaveValue(original);
      await source.click(); await reading.click();
      await page.getByRole("button", { name: "Protect note", exact: true }).click();
      await expect(reading).toBeDisabled(); await expect(reading).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("button", { name: "Unprotect note", exact: true })).toHaveAttribute("aria-pressed", "true");
      await source.click(); await expect(source).toBeEnabled(); await expect(textarea).toHaveJSProperty("readOnly", true);
      await textarea.focus(); await expect(textarea).toBeFocused();
      await page.keyboard.press("ControlOrMeta+/"); await expect(source).toHaveAttribute("aria-pressed", "false");
      await source.click(); await expect(source).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "Unprotect note", exact: true }).click();
      await expect(reading).toBeEnabled(); await expect(reading).toHaveAttribute("aria-pressed", "false");
      await expect(textarea).toHaveJSProperty("readOnly", false); await source.click();
      await page.locator(".ProseMirror strong").filter({ hasText: "bold" }).click();
      await expect(page.locator(".ProseMirror .syntax-hint").first()).toHaveCSS("color", "rgb(177, 177, 177)");
      await expect(page.locator(".ProseMirror hr")).toHaveCSS("height", "1px");
      await expect(page.locator(".ProseMirror hr")).toHaveCSS("background-color", theme === "dark" ? "rgb(51, 51, 51)" : "rgb(226, 226, 226)");
      expect(await page.evaluate(() => window.mintWorkspaceFixture.saves())).toBe(0);

      await expect(page.locator(".note-toolbar button svg").first()).toHaveCSS("width", "16px");
      const toolbarStroke = page.locator(".note-toolbar button svg > *").first();
      await expect(toolbarStroke).toHaveCSS("stroke-width", "1.5px");
      await expect(toolbarStroke).toHaveCSS("vector-effect", "non-scaling-stroke");
      const buttons = page.locator(".note-toolbar button:visible");
      for (const button of await buttons.all()) {
        const bounds = (await button.boundingBox())!;
        expect(bounds.width).toBeCloseTo(bounds.height, 2);
        expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      }
      if (name === "mobile") {
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await expect(page.locator(".tree-pane")).toBeVisible();
      }
      await expect(page.locator(".search-box")).toBeVisible();
      await expect(page.locator(".tree-pane .side-header button:visible")).toHaveCount(name === "mobile" ? 0 : 1);
      await expect.poll(() => page.locator(".brand-small").evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
      const row = page.locator('.tree-row[data-object-id="locked"]');
      const lockIcon = row.locator(".tree-note-lock > svg");
      await expect(lockIcon).toHaveClass(/lucide-file-lock(?:\s|$)/);
      await expect(row.locator(".tree-more")).toHaveCount(0);
      await row.hover();
      await expect(lockIcon).toHaveCSS("opacity", "1");
      const searchBounds = (await page.locator(".search-box").boundingBox())!, pinnedBounds = (await page.locator(".pinned-section").boundingBox())!;
      expect(searchBounds.y + searchBounds.height).toBeLessThan(pinnedBounds.y);
      const pinnedLabel = (await page.locator(".pinned-section .tree-section-label").boundingBox())!;
      const firstPinnedRow = (await page.locator(".pinned-section .tree-row").first().boundingBox())!;
      expect(firstPinnedRow.y - pinnedLabel.y - pinnedLabel.height).toBeGreaterThanOrEqual(8);
      const newNote = page.getByRole("button", { name: "New note", exact: true });
      await expect(newNote.locator("svg")).toHaveCSS("width", "16px");
      await expect(newNote).toHaveCSS("width", "32px");
      await expect(newNote).toHaveCSS("height", "32px");
      await expect(newNote).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await newNote.hover();
      await expect(newNote).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await page.mouse.down();
      await expect(newNote).toHaveCSS("translate", "0px 1px");
      await page.mouse.up();
      await page.mouse.move(width - 10, height - 10);
      await expect(newNote).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      for (const label of ["Save", "Cancel", "Delete"]) {
        const action = page.getByRole("button", { name: label, exact: true });
        await expect(action).toHaveCSS("height", name === "mobile" ? "36px" : "32px");
        await expect(action).toHaveCSS("border-radius", "9px");
        await expect(action.locator("svg")).toHaveAttribute("data-icon", "inline-start");
        await expect(action.locator("svg")).toHaveCSS("width", "16px");
        await expect(action.locator("svg > *").first()).toHaveCSS("stroke-width", "1.5px");
        await expect(action.locator("svg > *").first()).toHaveCSS("vector-effect", "non-scaling-stroke");
      }
      await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCSS("background-color", theme === "dark" ? "rgb(97, 210, 153)" : "rgb(97, 210, 160)");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.screenshot({ path: testInfo.outputPath(`workspace-${theme}.png`) });
      if (name === "mobile") await page.getByRole("button", { name: "Note one", exact: true }).click();
    }
    if (name === "desktop") {
      await page.getByRole("button", { name: "Collapse directory" }).click();
      await page.getByRole("button", { name: "Open left sidebar" }).click();
      await expect(page.locator(".search-box")).toBeVisible();
      await page.getByRole("button", { name: "Collapse right sidebar" }).click();
    }
    await page.getByRole("button", { name: "Open right sidebar" }).click();
    await expect(page.locator(".right-panel-header")).toBeVisible();
    await expect(page.locator(".right-panel-header > button:visible")).toHaveCount(1);
    if (name === "desktop") {
      for (const [side, pane, direction] of [["left", ".tree-pane", 1], ["right", ".outline-pane", -1]] as const) {
        const sidebar = page.locator(pane);
        await expect(sidebar).toHaveCSS("width", "297px");
        const grip = (await page.getByRole("separator", { name: `Resize ${side} panel` }).boundingBox())!;
        const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + direction * 24, y);
        await page.mouse.up();
        await expect(sidebar).toHaveCSS("width", "321px");
      }
    }
    const header = page.locator(".right-panel-header");
    const tabList = header.getByRole("tablist");
    const close = header.getByRole("button");
    await expect(tabList.getByRole("tab")).toHaveText(["Outline", "History"]);
    await expect(close).toHaveCSS("width", "32px");
    await expect(close).toHaveCSS("height", "32px");
    const headerBox = (await header.boundingBox())!, tabListBox = (await tabList.boundingBox())!;
    expect(Math.abs(tabListBox.x + tabListBox.width / 2 - headerBox.x - headerBox.width / 2)).toBeLessThanOrEqual(1);
    const outline = tabList.getByRole("tab", { name: "Outline", exact: true }), history = tabList.getByRole("tab", { name: "History", exact: true });
    for (const theme of ["dark", "light"]) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      for (const [active, inactive] of [[outline, history], [history, outline]]) {
        await active.click();
        await page.mouse.move(width - 10, height - 10);
        await active.blur();
        await expect(active).toHaveAttribute("aria-selected", "true");
        await expect(inactive).not.toHaveAttribute("aria-selected", "true");
      }
      await expect(page.locator(".outline-empty")).toHaveText("No history");
    }
    if (name !== "desktop") await page.getByRole("button", { name: "Close right sidebar" }).click();
  });
}

for (const width of [1445, 834, 390]) {
  test(`tree sort uses an accessible listbox at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/workspace.html");
    const sort = page.getByRole("combobox", { name: "Sort order" });
    await sort.click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole("option")).toHaveText(["A–Z", "Created", "Last modified", "Manual"]);
    await listbox.getByRole("option", { name: "Manual" }).click();
    await expect(listbox).toBeHidden();
    await expect(sort).toBeFocused();
    await sort.press("ArrowDown");
    await expect(listbox.getByRole("option", { name: "Manual" })).toHaveAttribute("aria-selected", "true");
    await sort.press("Escape");
    await expect(listbox).toBeHidden();
  });
}

test("tree menus support keyboard navigation and preserve the folder drop payload", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1445, height: 956 });
  await page.goto("/workspace.html");
  const note = page.getByRole("button", { name: "Note one", exact: true });
  await note.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const menuShadow = await menu.evaluate(element => getComputedStyle(element).boxShadow);
  expect(menuShadow).not.toBe("none");
  const trash = menu.getByRole("menuitem", { name: "Move to Trash", exact: true });
  await expect(trash).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(await trash.evaluate(element => {
    const color = getComputedStyle(element).color;
    return color === getComputedStyle(element.querySelector("svg")!).color;
  })).toBe(true);
  await menu.press("Home");
  await expect(menu.getByRole("menuitem", { name: "Rename", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Protect note", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await note.press("Shift+F10");
  await expect(menu).toHaveCSS("box-shadow", menuShadow);
  await menu.press("Home");
  await expect(menu.getByRole("menuitem", { name: "Rename", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(note).toBeFocused();
  await expect(menu).toBeHidden();

  if (browserName === "webkit") {
    // This Windows WebKit runtime loses custom MIME types during a native drag.
    // Carry the actual dragstart payload through the same row handlers explicitly.
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    const row = page.locator('.document-tree [data-object-id="note"]');
    const folder = page.locator('.document-tree [data-object-id="folder-one"]');
    const bounds = (await folder.boundingBox())!;
    const event = { dataTransfer: transfer, clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 };
    try {
      await row.dispatchEvent("dragstart", { dataTransfer: transfer });
      await folder.dispatchEvent("dragover", event);
      await folder.dispatchEvent("drop", event);
      await row.dispatchEvent("dragend", { dataTransfer: transfer });
    } finally {
      await transfer.dispose();
    }
  } else {
    await note.dragTo(page.getByRole("button", { name: "Folder one", exact: true }));
  }
  await expect.poll(() => page.evaluate(() => window.mintWorkspaceFixture.lastMove())).toEqual({ ids: ["note"], parentId: "folder-one", beforeId: undefined });
});

test("tree long press becomes a touch drag on the mobile home page", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "Uses Chromium native touch input");
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.goto("/workspace.html");
    const tree = page.locator(".document-tree");
    const source = (await tree.locator('[data-object-id="note"]').boundingBox())!;
    const folder = tree.locator('[data-object-id="folder-one"]');
    const destination = (await folder.boundingBox())!;
    const x = source.x + 24;
    const y = source.y + source.height / 2;
    const endY = destination.y + destination.height / 2;
    const session = await context.newCDPSession(page);
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await expect(page.getByRole("menu", { name: "Open menu for Note one" })).toBeVisible();
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - 18 }] });
    await expect(page.locator(".tree-touch-preview")).toHaveCount(0);
    await expect(page.getByRole("menu", { name: "Open menu for Note one" })).toBeVisible();
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: endY }] });
    await expect(folder).toHaveAttribute("data-drop-position", "inside");
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => page.evaluate(() => window.mintWorkspaceFixture.lastMove())).toEqual({
      ids: ["note"], parentId: "folder-one", beforeId: null
    });
    await expect(page.locator(".tree-touch-preview")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("a tap outside a long-press menu also activates the tapped row", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "Uses Chromium native touch input");
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.goto("/workspace.html");
    const source = (await page.getByRole("button", { name: "Note one", exact: true }).boundingBox())!;
    const session = await context.newCDPSession(page);
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: source.x + 24, y: source.y + source.height / 2 }] });
    const menu = page.getByRole("menu", { name: "Open menu for Note one" });
    await expect(menu).toBeVisible();
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(menu).toBeVisible();

    const folder = page.locator('[data-object-id="folder-two"]');
    await folder.evaluate(element => element.addEventListener("click", () => {
      element.setAttribute("data-menu-open-at-click", String(Boolean(document.querySelector(".row-context-menu[data-open]"))));
    }, { once: true }));
    const target = (await folder.getByRole("button", { name: "Folder two", exact: true }).boundingBox())!;
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: target.x + 24, y: target.y + target.height / 2 }] });
    await expect(menu).not.toHaveAttribute("data-open");
    await expect(folder).toHaveAttribute("aria-expanded", "true");
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(folder).toHaveAttribute("data-menu-open-at-click", "false");
    await expect(folder).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeHidden();
  } finally {
    await context.close();
  }
});

for (const width of [1445, 834, 390]) test(`folders and right sidebar tabs animate in both directions at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 956 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/workspace.html?history");
  await page.evaluate(() => {
    document.addEventListener("transitionrun", event => {
      const element = event.target;
      if (!(element instanceof HTMLElement)) return;
      if (element.matches(".tree-children") && event.propertyName === "height") {
        document.body.setAttribute(`data-branch-${element.hasAttribute("inert") ? "close" : "open"}`, "animated");
      }
      if (element.matches(".right-panel-content") && event.propertyName === "translate") {
        document.body.setAttribute(`data-panel-${element.dataset.panel}-${element.hasAttribute("inert") ? "exit" : "enter"}`, "animated");
      }
      if (element.matches(".right-panel-tab-indicator") && event.propertyName === "translate") {
        document.body.setAttribute("data-tab-indicator", "animated");
      }
    });
  });

  const body = page.locator("body");
  const folder = page.getByRole("button", { name: "Folder two", exact: true });
  const branch = page.locator('[data-object-id="folder-two"] + .tree-children');
  await folder.click();
  await expect(body).toHaveAttribute("data-branch-close", "animated");
  await expect(branch).toHaveCount(0);
  await folder.click();
  await expect(body).toHaveAttribute("data-branch-open", "animated");
  await expect(branch.getByRole("button", { name: "Nested note", exact: true })).toBeVisible();

  if (width <= 720) await page.getByRole("button", { name: "Note one", exact: true }).click();
  if (width <= 1100) await page.getByRole("button", { name: "Open right sidebar", exact: true }).click();
  const tabs = page.getByRole("tablist", { name: "Right panel" });
  await tabs.getByRole("tab", { name: "Outline", exact: true }).click();
  await expect(body).toHaveAttribute("data-panel-history-exit", "animated");
  await expect(body).toHaveAttribute("data-panel-outline-enter", "animated");
  await expect(body).toHaveAttribute("data-tab-indicator", "animated");
  await expect(page.getByRole("tabpanel", { name: "Outline" })).toBeVisible();
  await expect(page.locator('[data-panel="history"]')).toHaveCount(0);
  await tabs.getByRole("tab", { name: "History", exact: true }).click();
  await expect(body).toHaveAttribute("data-panel-outline-exit", "animated");
  await expect(body).toHaveAttribute("data-panel-history-enter", "animated");
  await expect(page.getByRole("tabpanel", { name: "History" })).toBeVisible();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(branch).toHaveCSS("transition-duration", "0s");
  await expect(page.getByRole("tabpanel", { name: "History" })).toHaveCSS("transition-duration", "0s");
  await expect(tabs.locator(".right-panel-tab-indicator")).toHaveCSS("transition-duration", "0s, 0s");
});

test("tree insertion feedback stays centered and accepts a drop between nested siblings", async ({ page }) => {
  await page.setViewportSize({ width: 1445, height: 956 });
  await page.goto("/workspace.html");
  const tree = page.locator(".document-tree");
  const upper = (await tree.locator('[data-object-id="child-one"]').boundingBox())!;
  const lower = (await tree.locator('[data-object-id="child-two"]').boundingBox())!;
  const x = upper.x + upper.width / 2;
  const upperEdge = upper.y + upper.height;
  const gap = (upperEdge + lower.y) / 2;
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  const dragAt = (type: "dragenter" | "dragover" | "drop", y: number) => page.evaluate(({ type, x, y, dataTransfer }) => {
    return document.elementFromPoint(x, y)?.dispatchEvent(new DragEvent(type, {
      bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer
    }));
  }, { type, x, y, dataTransfer: transfer });
  try {
    await tree.locator('[data-object-id="note"]').dispatchEvent("dragstart", { dataTransfer: transfer });
    expect(await dragAt("dragover", gap)).toBe(true);
    await expect(tree.locator("[data-drop-position]")).toHaveCount(0);
    const folder = tree.locator('[data-object-id="folder-two"]');
    const folderBox = (await folder.boundingBox())!;
    expect(await dragAt("dragover", folderBox.y + 1)).toBe(false);
    await expect(folder).toHaveAttribute("data-drop-position", "inside");
    const folderHighlight = await folder.evaluate(element => getComputedStyle(element).boxShadow.match(/rgba?\([^)]+\)/)?.[0] ?? "");
    expect(folderHighlight).not.toBe("");

    await page.getByRole("combobox", { name: "Sort order" }).click();
    await page.getByRole("option", { name: "Manual" }).click();
    for (const y of [upperEdge - 1, gap, lower.y + 1]) {
      expect(await dragAt("dragenter", y)).toBe(false);
      expect(await dragAt("dragover", y)).toBe(false);
      const target = tree.locator("[data-drop-position]");
      await expect(target).toHaveCount(1);
      await expect(target).toHaveAttribute("data-drop-position", /^(before|after)$/);
      const marker = await target.evaluate(element => {
        const row = element.getBoundingClientRect();
        const line = getComputedStyle(element, "::before");
        const height = parseFloat(line.height);
        const top = element.getAttribute("data-drop-position") === "before"
          ? row.top + parseFloat(line.top)
          : row.bottom - parseFloat(line.bottom) - height;
        return { center: top + new DOMMatrixReadOnly(line.transform).m42 + height / 2, background: line.backgroundImage };
      });
      expect(marker.center).toBeCloseTo(gap, 1);
      expect(marker.background).toContain("radial-gradient");
      expect(marker.background).toContain(folderHighlight);
    }
    await dragAt("drop", gap);
    await expect.poll(() => page.evaluate(() => window.mintWorkspaceFixture.lastMove())).toEqual({
      ids: ["note"], parentId: "folder-two", beforeId: "child-two"
    });
    await expect(tree.locator("[data-drop-position]")).toHaveCount(0);
  } finally {
    await transfer.dispose();
  }
});

test("touch scrolling uses the native thumb and keeps the editor mounted", async ({ browser, browserName }) => {
  test.skip(browserName === "firefox", "Firefox does not support mobile touch emulation");
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.goto("/workspace.html");
    const treeViewport = page.locator(".tree-scroll-viewport");
    await expect.poll(() => treeViewport.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(1);
    await page.getByRole("button", { name: "Note one", exact: true }).tap();
    const viewport = page.locator(".editor-area");
    await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(1);
    await page.addStyleTag({ content: ".editor-scroll-content { min-height: 1600px; }" });
    await expect.poll(() => viewport.evaluate(element => element.scrollHeight)).toBe(1600);
    const scrollbar = page.locator('.note-pane > [data-slot="scroll-area-scrollbar"][data-orientation="vertical"]');
    await expect(scrollbar).toHaveCSS("display", "none");
    await expect(viewport).toHaveCSS("scrollbar-width", "auto");
    await expect(page.locator(".pane-toggle")).toHaveCSS("min-width", "36px");

    const content = await viewport.locator(".live-editor-document").elementHandle();
    const overflowTop = "--scroll-area-overflow-y-start";
    const initialOverflow = await viewport.evaluate((element, name) => element.style.getPropertyValue(name), overflowTop);
    await viewport.evaluate(element => { element.scrollTop = 300; });
    await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(300);
    await page.locator(".pane-toggle").tap();
    await expect(page.locator(".tree-main").first()).toHaveCSS("height", "40px");
    const brand = page.locator(".brand-small");
    await expect(brand).toHaveAttribute("draggable", "false");
    await expect.poll(() => brand.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Note one", exact: true }).tap();
    await expect(page.locator(".app-shell")).toHaveAttribute("data-mobile-route", "note");
    expect(await content?.evaluate(element => element.isConnected)).toBe(true);
    expect(await viewport.evaluate((element, name) => element.style.getPropertyValue(name), overflowTop)).toBe(initialOverflow);
    await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(300);

    await page.setViewportSize({ width: 834, height: 1112 });
    await expect(page.locator(".tree-pane")).toBeVisible();
    await expect(viewport).toHaveCSS("scrollbar-width", "auto");
    expect(await content?.evaluate(element => element.isConnected)).toBe(true);
  } finally {
    await context.close();
  }
});

test("mobile swipes follow the finger and return one layer at a time", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/workspace.html");
  const shell = page.locator(".app-shell");
  await expect(shell).toHaveAttribute("data-mobile-route", "home");
  await expect(page.locator(".note-pane")).toHaveAttribute("inert", "");
  await page.getByRole("button", { name: "Note one", exact: true }).click();

  const touch = (type: string, x: number, target = ".note-pane .editor-area") => page.locator(target).evaluate((element, data) => {
    const point = { identifier: 1, clientX: data.x, clientY: 200 };
    const event = new Event(data.type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "touches", { value: data.type === "touchend" || data.type === "touchcancel" ? [] : [point] });
    Object.defineProperty(event, "changedTouches", { value: [point] });
    element.dispatchEvent(event);
  }, { type, x });

  await touch("touchstart", 190);
  await touch("touchmove", 264);
  await expect(shell).toHaveAttribute("data-swipe", "back");
  await expect.poll(() => page.locator(".note-pane").evaluate(element =>
    new DOMMatrixReadOnly(getComputedStyle(element).transform).m41)).toBeCloseTo(64);
  await touch("touchcancel", 264);
  await expect(shell).not.toHaveAttribute("data-swipe", "back");
  await expect(shell).toHaveAttribute("data-mobile-route", "note");

  await touch("touchstart", 250);
  await touch("touchmove", 90);
  await expect(shell).toHaveAttribute("data-swipe", "open-outline");
  await touch("touchend", 70);
  const sheet = page.getByRole("dialog", { name: "Right panel", exact: true });
  await expect(sheet).toBeVisible();
  await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCSS("backdrop-filter", "none");
  await page.evaluate(() => history.back());
  await expect(shell).toHaveAttribute("data-mobile-route", "note");
  await expect(sheet).toHaveCount(0);

  await page.getByRole("button", { name: "Open right sidebar", exact: true }).click();
  await expect(sheet).toBeVisible();
  const drawer = '.workspace-drawer[data-side="right"]';
  await touch("touchstart", 170, drawer);
  await touch("touchmove", 310, drawer);
  await touch("touchend", 320, drawer);
  await expect(shell).toHaveAttribute("data-mobile-route", "note");
  await expect(sheet).toHaveCount(0);

  await touch("touchstart", 110);
  await touch("touchmove", 280);
  await touch("touchend", 300);
  await expect(shell).toHaveAttribute("data-mobile-route", "home");
});
