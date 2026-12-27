/**
 * Generate screenshots of the widget row from the code, not from a live
 * model server. The terminal frames paint the real widget through pi-tui's
 * terminal painters (`paintNode`); the Tern frames render the real native
 * tree (`describeTree`) with a fractional-width meter, which is how Tern
 * draws a `meter` node.
 *
 * The editor card, context line, and status row are hand-drawn to resemble
 * a real OMP session, with fake prompts. Only the widget row below the
 * editor comes from the code.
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
const BG = "#17121f";
const CARD_BG = "#241d33";
const CARD_BORDER = "#4a3f5e";
const FONT = "SF Mono, Menlo, DejaVu Sans Mono, monospace";
const COLS = 100;
const WIDTH = Math.round(PAD * 2 + COLS * CHAR_W);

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

/** Context-usage line above the editor, as in a real session. */
function contextLine(): string {
	const y = 26;
	const trackW = WIDTH - PAD * 2;
	return [
		`<rect x="${PAD}" y="${y}" width="${trackW}" height="2" fill="#3a3048"/>`,
		`<rect x="${PAD}" y="${y}" width="${Math.round(trackW * 0.2)}" height="2" fill="#c9c9d6"/>`,
		textElement(WIDTH / 2 - 14, y - 8, "20%", theme.hex("muted")),
	].join("\n");
}

/** Editor card with a fake prompt and the model/status row (Tern). */
function editorCard(prompt: string, statusRate: string | undefined): string {
	const top = 40;
	const height = 88;
	const innerX = PAD + 18;
	const promptBaseline = top + 38;
	const statusBaseline = top + height - 18;
	const pillText = "Muse Glimmer 1.5 Meta INT4";
	const pillW = pillText.length * CHAR_W + 44;
	const parts: string[] = [
		`<rect x="${PAD}" y="${top}" width="${WIDTH - PAD * 2}" height="${height}" rx="12" fill="${CARD_BG}" stroke="${CARD_BORDER}"/>`,
		textElement(innerX, promptBaseline, prompt, theme.hex("text")),
		`<rect x="${innerX}" y="${statusBaseline - 17}" width="${pillW}" height="26" rx="13" fill="#2e2542" stroke="${CARD_BORDER}"/>`,
		`<circle cx="${innerX + 16}" cy="${statusBaseline - 4}" r="5" fill="none" stroke="${theme.hex("accent")}" stroke-width="2"/>`,
		textElement(innerX + 28, statusBaseline, pillText, theme.hex("text")),
		textElement(innerX + pillW - 16, statusBaseline, "▾", theme.hex("muted")),
	];
	let x = innerX + pillW + 24;
	const muted = theme.hex("muted");
	if (statusRate !== undefined) {
		parts.push(textElement(x, statusBaseline, statusRate, muted));
		x += statusRate.length * CHAR_W + 24;
	}
	parts.push(textElement(x, statusBaseline, "⎇ main *1", muted));
	x += "⎇ main *1".length * CHAR_W + 24;
	parts.push(textElement(x, statusBaseline, "2.5%/1M", muted));
	const costX = WIDTH - PAD - 18 - "$0.00".length * CHAR_W - 64;
	parts.push(textElement(costX, statusBaseline, "$0.00", muted));
	parts.push(`<circle cx="${WIDTH - PAD - 18 - 18}" cy="${statusBaseline - 4}" r="16" fill="#3a3048"/><text x="${WIDTH - PAD - 18 - 23}" y="${statusBaseline}" fill="${theme.hex("text")}" font-family="${FONT}" font-size="${FONT_SIZE}">↩</text>`);
	return parts.join("\n");
}

/** Breadcrumb status line and bare prompt line (plain terminal). */
function terminalEditor(prompt: string): string {
	const top = 40;
	const statusBaseline = top + 20;
	const promptBaseline = top + 48;
	const lavender = "#c4b5fd";
	const blue = "#7dd3fc";
	const amber = "#fbbf24";
	const muted = theme.hex("muted");
	const parts: string[] = [];
	let x = PAD;
	const segment = (text: string, fill: string, separator = true) => {
		parts.push(textElement(x, statusBaseline, text, fill));
		x += text.length * CHAR_W + 10;
		if (separator) {
			parts.push(textElement(x, statusBaseline, "▶", muted));
			x += CHAR_W + 10;
		}
	};
	segment("⌁", muted);
	segment("✎", "#4ade80");
	segment("◉ Muse Glimmer 1.5 Meta INT4", lavender);
	segment("▸ ~/Work/dotfiles", blue);
	segment(`⎇ main *1`, amber, false);
	const meterX = x + 16;
	const meterW = 120;
	parts.push(`<rect x="${meterX.toFixed(1)}" y="${(statusBaseline - 8).toFixed(1)}" width="${meterW}" height="2" fill="#4a3f5e"/>`);
	parts.push(textElement(WIDTH - PAD - 18 - "▦ 2.5%/1M".length * CHAR_W, statusBaseline, "▦ 2.5%/1M", muted));
	parts.push(`<path d="M ${PAD} ${statusBaseline + 12} L ${PAD + 6} ${statusBaseline + 12} L ${PAD + 6} ${promptBaseline - 2}" fill="none" stroke="#4ade80" stroke-width="2"/>`);
	parts.push(textElement(PAD + 18, promptBaseline, prompt, theme.hex("text")));
	parts.push(textElement(PAD + 18 + prompt.length * CHAR_W + 1, promptBaseline, "▏", "#c084fc"));
	return parts.join("\n");
}

function terminalWidgetRow(node: JSXNode, baseline: number): string {
	const block = paintNode(env, node as unknown as UiNode, COLS);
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
	const tree = describeTree(node as unknown as UiNode, env, COLS) as TreeNode;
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
				const tspans = (props.spans as { t: string; s?: string }[])
					.map((span) => `<tspan fill="${toneColor(span.s)}">${escapeXml(span.t)}</tspan>`)
					.join("");
				out.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${FONT}" font-size="${FONT_SIZE}" xml:space="preserve">${tspans}</text>`);
				x += (props.spans as { t: string }[]).reduce((total, span) => total + span.t.length, 0) * CHAR_W;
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

const fixtures: { name: string; prompt: string; statusRate?: string; node: JSXNode }[] = [
	{ name: "prefill", prompt: "Explain how the prefill path works in oMLX, including the 2048-token chunks.", statusRate: "524 tok/s", node: liveRow(prefillSnapshot, 12000, () => COLS) },
	{ name: "loading", prompt: "Fix the flaky test in test/index.test.ts and re-run the suite.", node: liveRow(undefined, 12400, () => COLS, true, 62) },
	{ name: "decoding", prompt: "Draft a summary of this quarter's local model evaluation.", statusRate: "54 tok/s", node: decodingRow(12000, { generatedTokens: 527, tokensPerSecond: 54.4 }) },
	{ name: "done", prompt: "Refactor the widget rendering to share the span helper.", statusRate: "451 tok/s", node: doneRow({ ttftMs: 68000, processed: 30658, rate: 450.85, cacheRead: 0 }) },
];

const outDir = join(import.meta.dir, "..", "screenshots");
mkdirSync(outDir, { recursive: true });

for (const fixture of fixtures) {
	for (const host of ["terminal", "tern"] as const) {
		const widgetBaseline = host === "tern" ? 40 + 88 + 34 : 40 + 48 + 34;
		const widget = host === "terminal" ? terminalWidgetRow(fixture.node, widgetBaseline) : ternWidgetRow(fixture.node, widgetBaseline);
		const height = widgetBaseline + 24;
		const svg = [
			`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}">`,
			`<rect width="100%" height="100%" rx="8" fill="${BG}"/>`,
			...(host === "tern" ? [contextLine()] : []),
			host === "tern" ? editorCard(fixture.prompt, fixture.statusRate) : terminalEditor(fixture.prompt),
			widget,
			`</svg>`,
		].join("\n");
		const base = join(outDir, `${host}-${fixture.name}`);
		writeFileSync(`${base}.svg`, svg);
		const result = spawnSync("rsvg-convert", ["-w", String(WIDTH), `${base}.svg`, "-o", `${base}.png`], { encoding: "utf8" });
		if (result.status !== 0 || !existsSync(`${base}.png`)) {
			throw new Error(`rsvg-convert failed for ${base}.png (install librsvg: brew install librsvg): ${result.stderr ?? ""}`);
		}
		console.log(`wrote ${base}.png`);
	}
}
