import { afterEach, describe, expect, it } from "vitest";
import {
  detectBrowserLocale,
  getLanguagePreference,
  resolveLocale,
  translateError,
  translateMessage,
  UserFacingError,
  type Translate
} from "./index";

afterEach(() => localStorage.clear());

describe("i18n language resolution", () => {
  it("matches supported browser language families", () => {
    expect(detectBrowserLocale(["zh-Hans-SG"])).toBe("zh-CN");
    expect(detectBrowserLocale(["zh-Hant-HK"])).toBe("zh-TW");
    expect(detectBrowserLocale(["en-GB"])).toBe("en");
  });

  it("checks the browser language list and falls back to English", () => {
    expect(detectBrowserLocale(["fr-FR", "zh-TW"])).toBe("zh-TW");
    expect(detectBrowserLocale(["fr-FR", "de-DE"])).toBe("en");
  });

  it("uses system mode by default and accepts an explicit locale", () => {
    expect(getLanguagePreference()).toBe("system");
    expect(resolveLocale("system", ["zh-CN"])).toBe("zh-CN");
    expect(resolveLocale("en", ["zh-CN"])).toBe("en");
  });

  it("translates placeholders in all supported locales", () => {
    expect(translateMessage("en", "app.selectedCount", { count: 3 })).toBe("3 items selected");
    expect(translateMessage("zh-CN", "app.selectedCount", { count: 3 })).toBe("已选择 3 个项目");
    expect(translateMessage("zh-TW", "app.selectedCount", { count: 3 })).toBe("已選擇 3 個項目");
  });

  it("translates note-lock controls and protected-trash feedback", () => {
    expect(translateMessage("en", "app.unlockNote")).toBe("Unprotect note");
    expect(translateMessage("zh-CN", "app.noteLockedBadge")).toBe("已保护笔记");
    expect(translateMessage("zh-TW", "notice.lockedTrashBlocked", { title: "計畫" })).toContain("計畫");
  });

  it("localizes errors and uses the operation fallback for unknown details", () => {
    const t: Translate = (key, values) => translateMessage("zh-CN", key, values);
    expect(translateError(new UserFacingError("notice.noteLockedEdit", { title: "计划" }), t, "notice.attachmentSaveFailed"))
      .toBe("取消保护“计划”后可编辑");
    expect(translateError(new Error("Invalid credentials"), t, "auth.operationFailed")).toBe("用户名或密码不正确");
    expect(translateError(new Error("Unexpected IndexedDB response"), t, "notice.itemRestoreFailed", { title: "计划" }))
      .toBe("无法恢复“计划”");
  });
});
