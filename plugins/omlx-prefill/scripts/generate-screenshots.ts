/**
 * Generate screenshots of the widget row from the code, not from a live
 * model server. The terminal frames paint the real widget through pi-tui's
 * terminal painters (`paintNode`); the Tern frames render the real native
 * tree (`describeTree`) with a fractional-width meter, which is how Tern
 * draws a `meter` node. The surrounding chrome (model line, editor line,
 * footer) is illustrative; the widget row itself is painted, not typed.
 *
 * Requires `rsvg-convert` (brew install librsvg) to rasterize SVG to PNG.
 * Run from the plugin directory: `bun run screenshots`
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { corpusEnvironment, describeTree } from "@oh-my-pi/pi-tui/testing/index";
import { cellGrid } from "@oh-my-pi/pi-tui/testing/cells";
import { paintNode } from "@oh-my-pi/pi-tui/term/paint";
import type { JSXNode, UiNode } from "@oh-my-pi/pi-tui";

import type { PrefillSnapshot } from "../src/core.ts";
import { decodingRow, doneRow, liveRow } from "../src/widget.tsx";

const FONT_SIZE = 15;
const CHAR_W = 9.6;
const LINE_H = 20;
const PAD = 16;
const TITLE_H = 28;
const BG = "#111114";
const FONT = "SF Mono, Menlo, DejaVu Sans Mono, monospace";

interface TreeNode {
	k: string;
	p?: Record<string, unknown>;
	c?: TreeNode[];
}

const env = corpusEnvironment("dark");
const theme = env.theme();

function toneColor(tone: unknown): string {
	if (typeof tone === "string") {
		try {
			return theme.hex(tone);
		} catch {
			// Unknown tone keys fall through to the default foreground.
		}
	}
	return theme.hex("text");
}

const ANSI_PALETTE = ["#000000", "#cd0000", "#00cd00", "#cdcd00", "#0000ee", "#cd00cd", "#00cdcd", "#e5e5e5", "#7f7f7f", "#ff0000", "#00ff00", "#ffff00", "#5c5cff", "#ff00ff", "#00ffff", "#ffffff"];

function cellColor(color: string): string | undefined {
	if (color.startsWith("#")) return color;
	if (color.startsWith("p")) {
		const slot = Number(color.slice(1));
		return ANSI_PALETTE[slot];
	}
	if (color.startsWith("x")) {
		const slot = Number(color.slice(1));
		if (slot < 16) return ANSI_PALETTE[slot];
		if (slot < 232) {
			const n = slot - 16;
			const levels = [0, 95, 135, 175, 215, 255];
			const r = levels[Math.floor(n / 36)]!;
			const g = levels[Math.floor((n % 36) / 6)]!;
			const b = levels[n % 6]!;
			return `rgb(${r},${g},${b})`;
		}
		const gray = 8 + (slot - 232) * 10;
		return `rgb(${gray},${gray},${gray})`;
	}
	return undefined;
}

function escapeXml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function textElement(x: number, y: number, text: string, fill: string, bold = false): string {
	return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="${fill}" font-family="${FONT}" font-size="${FONT_SIZE}"${bold ? ' font-weight="bold"' : ""}>${escapeXml(text)}</text>`;
}

function frame(title: string, bodyRows: string[], width: number): string {
	const height = TITLE_H + PAD + bodyRows.length * LINE_H + PAD + 12;
	const parts: string[] = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
		`<rect width="100%" height="100%" rx="8" fill="${BG}"/>`,
		`<rect width="100%" height="${TITLE_H}" rx="8" fill="#1c1c22"/>`,
		`<circle cx="20" cy="${TITLE_H / 2}" r="5" fill="#ff5f57"/><circle cx="40" cy="${TITLE_H / 2}" r="5" fill="#febc38"/><circle cx="60" cy="${TITLE_H / 2}" r="5" fill="#28c840"/>`,
		textElement(76, TITLE_H / 2 + 5, title, theme.hex("muted")),
		...bodyRows,
		`</svg>`,
	];
	return parts.join("\n");
}

function terminalWidgetRow(node: JSXNode, baseline: number): string {
	const block = paintNode(env, node as unknown as UiNode, 100);
	const grids = cellGrid(block.rows);
	const y = baseline;
	const out: string[] = [];
	for (const grid of grids) {
		let x = PAD;
		for (const cell of grid) {
			if (cell.bg !== "") {
				const bg = cellColor(cell.bg);
				if (bg !== undefined) out.push(`<rect x="${x.toFixed(1)}" y="${(y - LINE_H + 2).toFixed(1)}" width="${CHAR_W}" height="${LINE_H - 4}" fill="${bg}"/>`);
			}
			if (cell.ch !== "") {
				out.push(textElement(x, y, cell.ch, cellColor(cell.fg) ?? theme.hex("text"), cell.bold));
			}
			x += CHAR_W;
		}
	}
	return out.join("\n");
}

function ternWidgetRow(node: JSXNode, baseline: number): string {
	const tree = describeTree(node as unknown as UiNode, env, 100) as TreeNode;
	const children = tree.c ?? [];
	const y = baseline;
	let x = PAD;
	const out: string[] = [];
	for (const child of children) {
		const props = child.p ?? {};
		if (child.k === "meter") {
			const value = typeof props.value === "number" ? Math.min(1, Math.max(0, props.value)) : 0;
			const trackW = 16 * CHAR_W;
			const trackY = y - 9;
			out.push(`<rect x="${x.toFixed(1)}" y="${trackY.toFixed(1)}" width="${trackW.toFixed(1)}" height="12" rx="6" fill="${toneColor("dim")}"/>`);
			out.push(`<rect x="${x.toFixed(1)}" y="${trackY.toFixed(1)}" width="${(trackW * value).toFixed(1)}" height="12" rx="6" fill="${toneColor(props.tone)}"/>`);
			x += trackW + 8;
			if (typeof props.label === "string" && props.label.length > 0) {
				out.push(textElement(x, y, props.label, theme.hex("text")));
				x += props.label.length * CHAR_W + 8;
			}
		} else if (child.k === "text") {
			if (Array.isArray(props.spans)) {
				for (const span of props.spans as { t: string; s?: string }[]) {
					out.push(textElement(x, y, span.t, toneColor(span.s)));
					x += span.t.length * CHAR_W;
				}
			} else if (typeof props.text === "string") {
				out.push(textElement(x, y, props.text, toneColor(props.tone)));
				x += props.text.length * CHAR_W;
			}
			x += 8;
		}
	}
	return out.join("\n");
}

const prefillSnapshot: PrefillSnapshot = { requestId: "live", processed: 24576, total: 31200, speed: 524, eta: 13, elapsedSeconds: 12, percent: 79 };

const fixtures: { name: string; model: string; node: JSXNode }[] = [
	{ name: "prefill", model: "omlx/Muse-Glimmer-1.5-30B-INT4-Q4_K", node: liveRow(prefillSnapshot, 12000, () => 100) },
	{ name: "loading", model: "omlx/Muse-Glimmer-1.5-30B-INT4-Q4_K", node: liveRow(undefined, 12400, () => 100, true, 62) },
	{ name: "decoding", model: "omlx/Muse-Glimmer-1.5-30B-INT4-Q4_K", node: decodingRow(12000, { generatedTokens: 527, tokensPerSecond: 54.4 }) },
	{ name: "done", model: "omlx/Muse-Glimmer-1.5-30B-INT4-Q4_K", node: doneRow({ ttftMs: 68000, processed: 30658, rate: 450.85, cacheRead: 0 }) },
];

const outDir = join(import.meta.dir, "..", "screenshots");
mkdirSync(outDir, { recursive: true });

for (const fixture of fixtures) {
	for (const host of ["terminal", "tern"] as const) {
		const baseline = (row: number) => TITLE_H + PAD + (row + 1) * LINE_H - 6;
		const widget = host === "terminal" ? terminalWidgetRow(fixture.node, baseline(2)) : ternWidgetRow(fixture.node, baseline(2));
		const rows = [
			textElement(PAD, baseline(0), fixture.model, theme.hex("dim")),
			textElement(PAD, baseline(1), "> Summarize the prefill path", theme.hex("text")),
			widget,
			textElement(PAD, baseline(3), "belowEditor placement · chrome is illustrative", theme.hex("muted")),
		];
		const svg = frame(`omp · omlx-prefill · ${host}`, rows, Math.round(PAD * 2 + 100 * CHAR_W));
		const base = join(outDir, `${host}-${fixture.name}`);
		writeFileSync(`${base}.svg`, svg);
		const result = spawnSync("rsvg-convert", ["-w", String(Math.round(PAD * 2 + 100 * CHAR_W)), `${base}.svg`, "-o", `${base}.png`], { encoding: "utf8" });
		if (result.status !== 0 || !existsSync(`${base}.png`)) {
			throw new Error(`rsvg-convert failed for ${base}.png (install librsvg: brew install librsvg): ${result.stderr ?? ""}`);
		}
		console.log(`wrote ${base}.png`);
	}
}
