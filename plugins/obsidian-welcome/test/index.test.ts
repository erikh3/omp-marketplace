import { describe, expect, test } from "bun:test";
import { truncate, visibleWidth } from "../src/obsidian-welcome.ts";
import { bindRequestRender, isEmptySession, supportsTrueColor } from "../src/obsidian-welcome.ts";

describe("bindRequestRender", () => {
  test("invokes requestRender with its receiver", () => {
    const ui = {
      calls: 0,
      requestRender() {
        this.calls += 1;
      },
    };
    const bound = bindRequestRender(ui);
    bound();
    bound();
    expect(ui.calls).toBe(2);
  });
});

describe("isEmptySession", () => {
  test("empty branch shows widget", () => {
    expect(isEmptySession([])).toBe(true);
    expect(isEmptySession([{ type: "session_info" }])).toBe(true);
  });
  test("message entry hides widget", () => {
    expect(isEmptySession([{ type: "message" }])).toBe(false);
    expect(isEmptySession([{ type: "session_info" }, { type: "message" }])).toBe(false);
  });
});

describe("supportsTrueColor", () => {
  test("terminal capability wins", () => {
    expect(supportsTrueColor({}, true)).toBe(true);
  });
  test("COLORTERM fallback signals", () => {
    expect(supportsTrueColor({ COLORTERM: "truecolor" }, false)).toBe(true);
    expect(supportsTrueColor({ COLORTERM: "TrueColor" }, false)).toBe(true);
    expect(supportsTrueColor({ COLORTERM: "24bit" }, false)).toBe(true);
    expect(supportsTrueColor({ COLORTERM: "yes" }, false)).toBe(false);
    expect(supportsTrueColor({}, false)).toBe(false);
  });
});

describe("truncate boundary", () => {
  test("does not split emoji surrogate pairs", () => {
    const result = truncate("😀😀😀😀", 5);
    expect(visibleWidth(result)).toBeLessThanOrEqual(5);
    expect(result).not.toContain("\uD83D");
    expect([...result].some((char) => char === "😀")).toBe(true);
  });
  test("keeps combining characters with their base", () => {
    const result = truncate("e\u0301e\u0301e\u0301e\u0301", 3);
    expect(visibleWidth(result)).toBeLessThanOrEqual(3);
    expect(result.startsWith("e\u0301")).toBe(true);
  });
  test("returns short text unchanged", () => {
    expect(truncate("hello", 10)).toBe("hello");
  });
});
