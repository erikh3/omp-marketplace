import { describe, expect, test } from "bun:test";

import { corpusEnvironment, describeTree } from "@oh-my-pi/pi-tui/testing/index";
import { setNativeRenderingForTest } from "@oh-my-pi/pi-tui/host";
import { blobId, getBlob, registerBlob } from "@oh-my-pi/pi-tui/native/blobs";
import type { UiNode } from "@oh-my-pi/pi-tui";

import { idleLogoFrame, introLogoFrame, isEmptySession, isTernHost, logoRowsForFrame, supportsTrueColor, truncate, visibleWidth } from "../src/obsidian-welcome.ts";
import { ternLayoutTier, ternWelcomeTree, tuiWelcomeTree } from "../src/widget.tsx";
import type { WelcomeTreeInput } from "../src/widget.tsx";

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

describe("logoRowsForFrame", () => {
  test("settled frame has 12 rows of half-blocks", () => {
    const settled = logoRowsForFrame(introLogoFrame(1));
    expect(settled).toHaveLength(12);
    const plain = settled.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
    expect(plain.join("")).toContain("█");
    expect(plain.join("")).toContain("▀");
    expect(plain.join("")).toContain("▄");
    expect(introLogoFrame(2)).toEqual(introLogoFrame(1));
  });
  test("reveal starts near-empty and grows to the settled frame", () => {
    const empty = logoRowsForFrame(introLogoFrame(0)).join("").replace(/\x1b\[[0-9;]*m/g, "");
    const settled = logoRowsForFrame(introLogoFrame(1)).join("").replace(/\x1b\[[0-9;]*m/g, "");
    const visible = (text: string) => [...text].filter((char) => char !== " ").length;
    expect(visible(empty)).toBeLessThan(visible(settled) / 2);
    expect(logoRowsForFrame(introLogoFrame(0.3))).not.toEqual(logoRowsForFrame(introLogoFrame(1)));
  });
  test("idle frame keeps the full logo and moves the shine", () => {
    const first = logoRowsForFrame(idleLogoFrame(0));
    const later = logoRowsForFrame(idleLogoFrame(4500));
    expect(first).toHaveLength(12);
    expect(later).not.toEqual(first);
  });
});

interface TreeNode {
  k: string;
  p?: Record<string, unknown>;
  c?: TreeNode[];
}

function kinds(node: TreeNode, out: string[] = []): string[] {
  out.push(node.k);
  for (const child of node.c ?? []) kinds(child, out);
  return out;
}

function fixture() {
  return {
    logo: logoRowsForFrame(introLogoFrame(1)),
    logoBlobId: "0123456789abcdef",
    model: "Terra 6.1",
    provider: "hai-openai",
    detectedVault: { location: "sub", name: "work", path: "/vault" },
    vault: {
      dailyStatus: [
        { label: "Tue", exists: true, isToday: false, date: "2026-12-22" },
        { label: "Wed", exists: false, isToday: false, date: "2026-12-23" },
        { label: "Thu", exists: true, isToday: false, date: "2026-12-24" },
        { label: "Fri", exists: true, isToday: false, date: "2026-12-25" },
        { label: "Sat", exists: true, isToday: false, date: "2026-12-26" },
        { label: "Sun", exists: false, isToday: false, date: "2026-12-27" },
        { label: "Mon", exists: false, isToday: true, date: "2026-12-28" },
      ],
      recentEdits: [{ editedAgo: "15h ago", name: "Architecture", relativePath: "Architecture" }],
      today: "28-12-2026",
    },
  } satisfies WelcomeTreeInput;
}

function describeTreeOf(tree: ReturnType<typeof tuiWelcomeTree>): { described: TreeNode; found: string[]; json: string } {
  const described = describeTree(tree as unknown as UiNode, corpusEnvironment("dark"), 100) as TreeNode;
  return { described, found: kinds(described), json: JSON.stringify(described) };
}

describe("isTernHost", () => {
  test("follows the native rendering signal", () => {
    setNativeRenderingForTest(false);
    expect(isTernHost()).toBe(false);
    setNativeRenderingForTest(true);
    expect(isTernHost()).toBe(true);
    setNativeRenderingForTest(false);
  });
});

describe("tuiWelcomeTree", () => {
  test("builds a bordered card with labels-over-markers dailies", () => {
    const { described, found, json } = describeTreeOf(tuiWelcomeTree(fixture()));
    expect(described.k).toBe("card");
    // Only the gradient logo is a rows node; everything else is a native node the terminal painter draws.
    expect(found.filter((kind) => kind === "rows")).toHaveLength(1);
    expect(found).toContain("section");
    expect(found).toContain("kbd");
    expect(found).toContain("rule");
    expect(found).not.toContain("badge");
    expect(json).toContain("Welcome back!");
    expect(json).toContain("Terra 6.1");
    expect(json).toContain("hai-openai");
    expect(json).toContain("(today)");
    expect(json).toContain("Architecture");
    expect(json).toContain("obsidian://open?vault=work&file=Architecture");
    expect(json).toContain("obsidian://open?vault=work&file=Daily%2F2026-12-22");
  });
});

describe("ternWelcomeTree", () => {
  test("builds a borderless row with the real logo as an image blob", () => {
    const { described, found, json } = describeTreeOf(ternWelcomeTree(fixture()));
    expect(described.k).toBe("col");
    expect(found).not.toContain("card");
    expect(found).not.toContain("section");
    expect(found).not.toContain("badge");
    expect(found).not.toContain("canvas");
    expect(found).not.toContain("ansi");
    expect(found).not.toContain("rows");
    expect(found.filter((kind) => kind === "image")).toHaveLength(1);
    expect(json).toContain('"blob":"0123456789abcdef"');
    expect(json).toContain('"alt":"Obsidian"');
    expect(found).toContain("kbd");
    expect(found).toContain("rule");
    expect(json).toContain("Welcome back!");
    expect(json).toContain("Terra 6.1");
    expect(json).toContain('"s":"link"');
    expect(json).toContain("28-12-2026");
    expect(json).toContain("obsidian://open?vault=work&file=Daily%2F2026-12-22");
  });

  test("compact panes keep tip descriptions in a grid", () => {
    const { json, found } = describeTreeOf(ternWelcomeTree(fixture(), () => 70));
    expect(found.filter((kind) => kind === "kbd")).toHaveLength(4);
    expect(json).toContain("for prompt actions");
    expect(json).toContain("to run python");
  });
  test("recent edits lay out as a two-column grid", () => {
    const { json } = describeTreeOf(ternWelcomeTree(fiveEditFixture(), () => 160));
    expect(json).toContain("edit-row-0");
    expect(json).toContain("edit-row-1");
    expect(json).toContain("edit-empty");
    for (const name of ["Architecture", "Inbox", "Meeting notes", "Project plan", "Research"]) {
      expect(json).toContain(name);
    }
  });
});

function fiveEditFixture() {
  const base = fixture();
  const names = ["Architecture", "Inbox", "Meeting notes", "Project plan", "Research"];
  return {
    ...base,
    vault: {
      ...base.vault,
      recentEdits: names.map((name, i) => ({ editedAgo: `${i + 1}h ago`, name, relativePath: name })),
    },
  };
}

describe("logo blob registration", () => {
  test("registerBlob returns the content address and round-trips the bytes", () => {
    const bytes = new Uint8Array([0x3c, 0x73, 0x76, 0x67, 0x3e]);
    const id = registerBlob(bytes, "image/svg+xml");
    expect(id).toBe(blobId(bytes));
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(getBlob(id)?.bytes).toEqual(bytes);
    expect(getBlob(id)?.mime).toBe("image/svg+xml");
    expect(registerBlob(bytes, "image/svg+xml")).toBe(id);
  });
});

describe("ternLayoutTier", () => {
  test("wide panes get the full 1.5x logo and all text", () => {
    expect(ternLayoutTier(160)).toEqual({ logo: 144, brand: "28ch", compact: false, hideProvider: false });
    expect(ternLayoutTier(110).logo).toBe(144);
  });
  test("narrow panes scale the logo down and compact text", () => {
    expect(ternLayoutTier(100).logo).toBe(112);
    expect(ternLayoutTier(80)).toEqual({ logo: 88, brand: "22ch", compact: true, hideProvider: false });
    expect(ternLayoutTier(40)).toEqual({ logo: 64, brand: "20ch", compact: true, hideProvider: true });
  });
});
