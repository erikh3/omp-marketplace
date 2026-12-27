/** @jsxImportSource @oh-my-pi/pi-tui */

import { describe, expect, test } from "bun:test";
import type { UiNode } from "@oh-my-pi/pi-tui";
import type { TspMeterProps, TspSpan } from "@oh-my-pi/pi-wire";

import type { PrefillSnapshot } from "../src/core.ts";
import { decodingRow, doneRow, liveRow } from "../src/widget.tsx";

function asNode(node: unknown): UiNode {
	if (typeof node !== "object" || node === null || !("kind" in node) || !("props" in node)) {
		throw new Error("expected a UiNode");
	}
	return node as UiNode;
}

function childText(node: UiNode): string {
	const props = node.props() as { text?: string; spans?: readonly TspSpan[] };
	if (props.spans !== undefined) return props.spans.map((span) => span.t).join("");
	return props.text ?? "";
}

const snapshot: PrefillSnapshot = { requestId: "live", processed: 24576, total: 31200, speed: 524, eta: 13, elapsedSeconds: 12, percent: 79 };

describe("liveRow", () => {
	test("draws a meter at the server percent beside the stats", () => {
		const row = asNode(liveRow(snapshot, 12000, () => 120));
		expect(row.kind).toBe("row");
		const meter = row.children().find((child) => child.kind === "meter");
		expect(meter).toBeDefined();
		const props = meter!.props() as TspMeterProps;
		expect(props.value).toBeCloseTo(0.79, 5);
		expect(props.style).toBe("bar");
		expect(props.label).toBe("79%");
		const stats = row.children().find((child) => child.kind === "text" && childText(child).includes("/ 31.2k tok"));
		expect(childText(stats!)).toBe("24.6k / 31.2k tok · 12s · 524 tok/s · 13s left");
	});
	test("shows estimated loading progress with elapsed time", () => {
		const row = asNode(liveRow(undefined, 12500, () => 120, true, 41));
		const meter = row.children().find((child) => child.kind === "meter");
		expect((meter?.props() as TspMeterProps).value).toBeCloseTo(0.41);
		expect((meter?.props() as TspMeterProps).label).toBe("~41%");
		expect(childText(row.children().find((child) => child.kind === "text" && childText(child) === "12s")!)).toBe("12s");
	});
	test("shows loading elapsed time without an estimate", () => {
		const row = asNode(liveRow(undefined, 12500, () => 120, true));
		expect(row.children().some((child) => child.kind === "meter")).toBe(false);
		expect(childText(row.children()[0]!)).toBe("● loading 12s");
	});

	test("falls back to an elapsed-only text row without a snapshot", () => {
		const row = asNode(liveRow(undefined, 850, () => 80));
		expect(row.children().some((child) => child.kind === "meter")).toBe(false);
		expect(childText(row.children()[0]!)).toBe("● prefill 850ms");
	});
});

describe("decodingRow and doneRow", () => {
	test("carry the segment text as spans", () => {
		expect(childText(asNode(decodingRow(426)).children()[0]!)).toBe("● first token 426ms · decoding…");
		expect(childText(asNode(decodingRow(971, { generatedTokens: 527, tokensPerSecond: 54.4 })).children()[0]!)).toBe("● first token 971ms · decoding… · 54 tok/s · 527 tok");
		expect(childText(asNode(doneRow({ ttftMs: 68000, processed: 30658, rate: 450.85, cacheRead: 0 })).children()[0]!)).toBe("✓ prefill 30,658 tok in 68.0s · 451 tok/s");
	});
});
