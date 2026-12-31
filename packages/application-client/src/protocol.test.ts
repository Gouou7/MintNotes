// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  assertSupportedServerVersion,
  checkVersionAgainstRange,
  parseApplicationVersion,
  parseApplicationVersionRange
} from "./protocol";

describe("application connection version negotiation primitives", () => {
  it("parses valid MAJOR.MINOR versions and rejects malformed strings or leading zeroes", () => {
    expect(parseApplicationVersion("3.1")).toEqual({ major: 3, minor: 1 });
    expect(parseApplicationVersion("0.0")).toEqual({ major: 0, minor: 0 });
    expect(parseApplicationVersion("03.1")).toBeNull();
    expect(parseApplicationVersion("3.01")).toBeNull();
    expect(parseApplicationVersion("3")).toBeNull();
    expect(parseApplicationVersion("3.1.0")).toBeNull();
    expect(parseApplicationVersion("")).toBeNull();
  });

  it("parses version ranges and rejects inverted or malformed bounds", () => {
    expect(parseApplicationVersionRange("3.1-3.*")).toEqual({
      min: { major: 3, minor: 1 },
      maxMajor: 3,
      maxMinor: null
    });
    expect(parseApplicationVersionRange("3.1-3.4")).toEqual({
      min: { major: 3, minor: 1 },
      maxMajor: 3,
      maxMinor: 4
    });
    expect(parseApplicationVersionRange("3.4-3.1")).toBeNull();
    expect(parseApplicationVersionRange("4.0-3.*")).toBeNull();
    expect(parseApplicationVersionRange("3.01-3.*")).toBeNull();
  });

  it("evaluates version compatibility accurately against wildcard and exact ranges", () => {
    const wildcard = parseApplicationVersionRange("3.1-3.*")!;
    expect(checkVersionAgainstRange({ major: 3, minor: 0 }, wildcard)).toBe("below_min");
    expect(checkVersionAgainstRange({ major: 3, minor: 1 }, wildcard)).toBe("compatible");
    expect(checkVersionAgainstRange({ major: 3, minor: 99 }, wildcard)).toBe("compatible");
    expect(checkVersionAgainstRange({ major: 4, minor: 0 }, wildcard)).toBe("above_max");

    const pinned = parseApplicationVersionRange("3.1-3.2")!;
    expect(checkVersionAgainstRange({ major: 3, minor: 2 }, pinned)).toBe("compatible");
    expect(checkVersionAgainstRange({ major: 3, minor: 3 }, pinned)).toBe("above_max");

    expect(assertSupportedServerVersion("3.1", "3.1-3.*")).toBe("3.1");
    expect(() => assertSupportedServerVersion(null, "3.1-3.*")).toThrow(/Server does not declare/);
    expect(() => assertSupportedServerVersion("3.0", "3.1-3.*")).toThrow(/server upgrade required/i);
    expect(() => assertSupportedServerVersion("4.0", "3.1-3.*")).toThrow(/client upgrade required/i);
  });
});
