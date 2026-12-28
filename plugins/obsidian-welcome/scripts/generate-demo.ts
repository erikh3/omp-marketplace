import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { mkdir, rm, stat, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { UiNode } from "@oh-my-pi/pi-tui/node";
import { corpusEnvironment, describeTree } from "@oh-my-pi/pi-tui/testing/index";
import { registerBlob } from "@oh-my-pi/pi-tui/native/blobs";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { loadThemeJsonSync } from "@oh-my-pi/pi-tui/theme/loader";
import { createTheme } from "@oh-my-pi/pi-tui/theme/theme";

import { findVaultFromDirectory, introLogoFrame, vaultInfo } from "../src/obsidian-welcome.ts";
import { ternWelcomeTree, tuiWelcomeTree, type WelcomeTreeInput } from "../src/widget.tsx";

const PLUGIN_ROOT = dirname(import.meta.dir);
const VAULT_PATH = join(PLUGIN_ROOT, "demo-vault");
const FRAME_DIRECTORY = join(PLUGIN_ROOT, ".demo-frames");
const DEMO_NOW = new Date("2026-09-08T21:00:00Z");
const FRAME_COUNT = 46;
const FRAME_DELAY = 7;
const TERMINAL_WIDTH = 112;
const FONT_SIZE = 18;
const CELL_WIDTH = 10.84;
const LINE_HEIGHT = 24;
const PADDING = 18;

const NOTE_AGES_MINUTES: Record<string, number> = {
  "Daily/2026-09-07.md": 1,
  "Daily/2026-09-04.md": 5760,
  "Architecture.md": 3,
  "Project plan.md": 18,
  "Meeting notes.md": 47,
  "Research.md": 135,
  "Inbox.md": 360,
};

const ANSI_COLORS: Record<string, string> = {
  "38;2;128;128;128": "#808080",
  "38;2;167;139;250": "#a78bfa",
  "38;2;8;185;78": "#08b94e",
  "38;2;0;191;188": "#00bfbc",
};

interface Span {
  bold: boolean;
  color: string;
  text: string;
}

interface TreeNode {
  k: string;
  p?: Record<string, unknown>;
  c?: TreeNode[];
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function ansiSpans(line: string): Span[] {
  const plain = line.replaceAll(/\x1b\]8;;.*?\x1b\\/g, "");
  const spans: Span[] = [];
  let color = "#d8d8df";
  let bold = false;
  let offset = 0;

  for (const match of plain.matchAll(/\x1b\[([0-9;]*)m/g)) {
    const index = match.index ?? 0;
    if (index > offset) spans.push({ bold, color, text: plain.slice(offset, index) });
    const code = match[1];
    if (code === "0" || code === "39") color = "#d8d8df";
    else if (code === "1") bold = true;
    else if (code === "22") bold = false;
    else if (code.startsWith("38;2;")) color = ANSI_COLORS[code] ?? `rgb(${code.slice(5).replaceAll(";", ",")})`;
    else if (code.startsWith("38;5;")) color = "#a78bfa";
    offset = index + match[0].length;
  }
  if (offset < plain.length) spans.push({ bold, color, text: plain.slice(offset) });
  return spans;
}

function visibleLength(line: string): number {
  return line.replaceAll(/\x1b\]8;;.*?\x1b\\/g, "").replaceAll(/\x1b\[[0-9;]*m/g, "").length;
}

function renderSvg(lines: readonly string[]): string {
  const width = Math.ceil(Math.max(...lines.map(visibleLength)) * CELL_WIDTH + PADDING * 2);
  const height = lines.length * LINE_HEIGHT + PADDING * 2;
  const text = lines.map((line, row) => {
    const spans = ansiSpans(line)
      .map((span) => `<tspan fill="${span.color}"${span.bold ? ' font-weight="700"' : ""}>${escapeXml(span.text)}</tspan>`)
      .join("");
    return `<text x="${PADDING}" y="${PADDING + (row + 1) * LINE_HEIGHT}" xml:space="preserve">${spans}</text>`;
  }).join("\n");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<rect width="100%" height="100%" rx="10" fill="#1f2333"/>
<g font-family="Menlo, Monaco, monospace" font-size="${FONT_SIZE}px">${text}</g>
</svg>\n`;
}

/**
 * TUI demo environment with the live terminal's accent. The built-in dark
 * theme paints `accent` (heads, note names via `path`) yellow; the live
 * dark-tokyo-night theme paints it purple, and the demo GIF must match.
 */
function liveThemeEnvironment() {
  const json = loadThemeJsonSync("dark");
  const theme = createTheme({
    ...json,
    vars: { ...json.vars, accent: "#b69bf1" },
    colors: { ...json.colors, mdLink: "#b69bf1" },
  } as Parameters<typeof createTheme>[0]);
  return staticEnvironment(theme, { now: DEMO_NOW.getTime() });
}

/* Tern frames: lay out the described native tree on a monospace grid. */

const H_GAP: Record<string, number> = { none: 0, xs: 1, sm: 2, md: 3, lg: 4 };
const V_GAP: Record<string, number> = { none: 0, xs: 0, sm: 1, md: 1, lg: 1 };

function gapOf(node: TreeNode, table: Record<string, number>): number {
  const value = node.p?.gap;
  return typeof value === "string" ? table[value] ?? 0 : 0;
}

function extentCells(value: unknown): number | undefined {
  const w = (value as { w?: string } | undefined)?.w;
  const match = typeof w === "string" ? /^(\d+)ch$/.exec(w) : null;
  return match ? Number(match[1]) : undefined;
}

function effectiveWidth(node: TreeNode): number {
  const intrinsic = measure(node).w;
  const min = extentCells(node.p?.min);
  const max = extentCells(node.p?.max);
  return Math.min(max ?? Infinity, Math.max(min ?? 0, intrinsic));
}

interface SpanProp {
  t: string;
  s?: string;
}

function contentWidth(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) return content.reduce<number>((total, span) => total + String((span as SpanProp).t ?? "").length, 0);
  return 0;
}

function trimmedRowsLines(node: TreeNode): string[] {
  const lines = Array.isArray(node.p?.lines) ? (node.p.lines as string[]) : [];
  const visible = (line: string) => line.replaceAll(/\x1b\[[0-9;]*m/g, "");
  const indents = lines
    .map((line) => {
      const plain = visible(line);
      return plain.length > plain.trimStart().length ? plain.length - plain.trimStart().length : 0;
    })
    .filter((_, index) => visibleLength(lines[index]!) > 0);
  const minIndent = indents.length > 0 ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(minIndent).replace(/ +$/, ""));
}
function measure(node: TreeNode): { w: number; h: number } {
  switch (node.k) {
    case "text":
      return { w: contentWidth(node.p?.text ?? node.p?.spans), h: 1 };
    case "kbd": {
      const keys = Array.isArray(node.p?.keys) ? (node.p.keys as string[]) : [];
      return { w: keys.join("+").length + 2, h: 1 };
    }
    case "badge":
      return { w: String(node.p?.text ?? "").length + 2, h: 1 };
    case "image":
      return { w: Math.round((Number(node.p?.w ?? 96)) / CELL_WIDTH), h: Math.round((Number(node.p?.h ?? 96)) / LINE_HEIGHT) };
    case "ansi": {
      const lines = node.k === "ansi"
        ? String(node.p?.text ?? "").split("\n")
        : trimmedRowsLines(node);
      return { w: Math.max(1, ...lines.map(visibleLength)), h: Math.max(1, lines.length) };
    }
    case "rule":
      return { w: 0, h: 1 };
    case "section": {
      const headW = contentWidth(node.p?.head);
      const childW = Math.max(0, ...(node.c ?? []).map((child) => measure(child).w));
      const childH = Math.max(0, ...(node.c ?? []).map((child) => measure(child).h));
      return { w: Math.max(headW, childW + 2), h: 1 + childH };
    }
    case "col": {
      const children = node.c ?? [];
      const widths = children.filter((child) => child.k !== "rule").map((child) => measure(child).w);
      const heights = children.map((child) => measure(child).h);
      return {
        w: Math.max(1, ...widths),
        h: heights.reduce((sum, value) => sum + value, 0) + gapOf(node, V_GAP) * Math.max(0, children.length - 1),
      };
    }
    case "row": {
      const children = node.c ?? [];
      const widths = children.map((child) => effectiveWidth(child));
      const heights = children.map((child) => measure(child).h);
      return {
        w: widths.reduce((sum, value) => sum + value, 0) + gapOf(node, H_GAP) * Math.max(0, children.length - 1),
        h: Math.max(1, ...heights),
      };
    }
    default:
      return { w: 1, h: 1 };
  }
}

/** Colors sampled from the live Tern theme, not the corpus test palette. */
const TERN_COLORS: Record<string, string> = {
  accent: "#b18cff",
  text: "#e9e9f4",
  muted: "#8b8ba3",
  success: "#35d99a",
  link: "#35d99a",
  path: "#2dd4bf",
  warning: "#f5c26b",
  error: "#f26d6d",
};

function toneColor(token: string | undefined): string {
  const name = token === "dim" ? "muted" : token;
  return (name && TERN_COLORS[name]) || TERN_COLORS.text!;
}

const logoPngCache = new Map<number, string | null>();
/** Rasterize the logo with the shine band at `shineX` for embedding in demo frames. */
function logoPng(shineX: number): string | null {
  const key = Math.round(shineX);
  const cached = logoPngCache.get(key);
  if (cached !== undefined) return cached;
  const rsvg = Bun.which("rsvg-convert");
  if (!rsvg) {
    logoPngCache.set(key, null);
    return null;
  }
  const svg = readFileSync(join(PLUGIN_ROOT, "assets", "obsidian-logo.svg"), "utf8").replace(/^\uFEFF/, "").replace("__SHINE_X__", String(key));
  const pngPath = join(PLUGIN_ROOT, ".demo-frames", `logo-${key}.png`);
  mkdirSync(dirname(pngPath), { recursive: true });
  const result = spawnSync(rsvg, ["-w", "144", "-h", "144", "-o", pngPath, "-"], { input: Buffer.from(svg, "utf8") });
  let value: string | null = null;
  if (result.status === 0) {
    try {
      value = readFileSync(pngPath).toString("base64");
    } catch {
      value = null;
    }
  }
  logoPngCache.set(key, value);
  return value;
}

function textSvg(x: number, baseline: number, content: unknown): string {
  if (typeof content === "string") {
    return `<text x="${x.toFixed(1)}" y="${baseline.toFixed(1)}" fill="${TERN_COLORS.text}" xml:space="preserve">${escapeXml(content)}</text>`;
  }
  if (!Array.isArray(content)) return "";
  const tspans = (content as SpanProp[]).map((span) => {
    const tokens = (span.s ?? "").split(/\s+/).filter(Boolean);
    const color = toneColor(tokens.find((token) => !["strong", "em"].includes(token)));
    const bold = tokens.includes("strong");
    return `<tspan fill="${color}"${bold ? ' font-weight="700"' : ""}>${escapeXml(span.t)}</tspan>`;
  }).join("");
  return `<text x="${x.toFixed(1)}" y="${baseline.toFixed(1)}" xml:space="preserve">${tspans}</text>`;
}

function drawNode(node: TreeNode, x: number, y: number, availW: number, out: string[], shineX: number): void {
  const baseline = y * LINE_HEIGHT + LINE_HEIGHT - 6;
  const px = (cells: number) => PADDING + cells * CELL_WIDTH;
  switch (node.k) {
    case "text":
      out.push(textSvg(px(x), baseline, node.p?.text ?? node.p?.spans));
      return;
    case "kbd": {
      const keys = Array.isArray(node.p?.keys) ? (node.p.keys as string[]) : [];
      const label = keys.join("+");
      const w = (label.length + 2) * CELL_WIDTH;
      out.push(`<rect x="${px(x).toFixed(1)}" y="${(baseline - 16).toFixed(1)}" width="${w.toFixed(1)}" height="22" rx="6" fill="#26263a" stroke="#3a3a52"/>`);
      out.push(`<text x="${(px(x) + w / 2).toFixed(1)}" y="${baseline.toFixed(1)}" text-anchor="middle" fill="${TERN_COLORS.text}">${escapeXml(label)}</text>`);
      return;
    }
    case "badge": {
      const label = String(node.p?.text ?? "");
      const w = (label.length + 2) * CELL_WIDTH;
      out.push(`<rect x="${px(x).toFixed(1)}" y="${(baseline - 16).toFixed(1)}" width="${w.toFixed(1)}" height="22" rx="11" fill="#2e2542" stroke="#4a3f5e"/>`);
      out.push(textSvg(px(x + 1), baseline, label));
      return;
    }
    case "rule":
      out.push(`<line x1="${px(x).toFixed(1)}" y1="${(baseline - 6).toFixed(1)}" x2="${px(x + availW).toFixed(1)}" y2="${(baseline - 6).toFixed(1)}" stroke="${TERN_COLORS.muted}" stroke-width="1"/>`);
      return;
    case "image": {
      const w = Number(node.p?.w ?? 96);
      const h = Number(node.p?.h ?? 96);
      const top = y * LINE_HEIGHT + 2;
      const png = logoPng(shineX);
      if (png) {
        out.push(`<image href="data:image/png;base64,${png}" x="${px(x).toFixed(1)}" y="${top.toFixed(1)}" width="${w}" height="${h}"/>`);
      } else {
        out.push(`<rect x="${px(x).toFixed(1)}" y="${top.toFixed(1)}" width="${w}" height="${h}" rx="12" fill="${TERN_COLORS.accent}" opacity="0.85"/>`);
        out.push(`<text x="${(px(x) + w / 2).toFixed(1)}" y="${(top + h / 2 + 6).toFixed(1)}" text-anchor="middle" fill="#ffffff">${escapeXml(String(node.p?.alt ?? "image"))}</text>`);
      }
      return;
    }
    case "ansi": {
      const lines = node.k === "ansi"
        ? String(node.p?.text ?? "").split("\n")
        : trimmedRowsLines(node);
      for (const [rowIndex, line] of lines.entries()) {
        const spans = ansiSpans(line)
          .map((span) => `<tspan fill="${span.color}"${span.bold ? ' font-weight="700"' : ""}>${escapeXml(span.text)}</tspan>`)
          .join("");
        out.push(`<text x="${px(x).toFixed(1)}" y="${(baseline + rowIndex * LINE_HEIGHT).toFixed(1)}" xml:space="preserve">${spans}</text>`);
      }
      return;
    }
    case "section": {
      out.push(textSvg(px(x), baseline, node.p?.head));
      let childY = y + 1;
      for (const child of node.c ?? []) {
        drawNode(child, x + 2, childY, availW - 2, out, shineX);
        childY += measure(child).h + gapOf(node, V_GAP);
      }
      return;
    }
    case "col": {
      const colW = measure(node).w;
      let childY = y;
      for (const child of node.c ?? []) {
        const childW = child.k === "rule" ? colW : measure(child).w;
        const childX = node.p?.align === "center" ? x + (colW - childW) / 2 : x;
        drawNode(child, childX, childY, childW, out, shineX);
        childY += measure(child).h + gapOf(node, V_GAP);
      }
      return;
    }
    case "row": {
      let childX = x;
      for (const child of node.c ?? []) {
        const childW = child.k === "rule" ? availW : effectiveWidth(child);
        drawNode(child, childX, y, childW, out, shineX);
        childX += childW + gapOf(node, H_GAP);
      }
      return;
    }
    default:
      return;
  }
}

function renderTernTreeSvg(tree: TreeNode, shineX: number): string {
  const env = corpusEnvironment("dark");
  const size = measure(tree);
  // Fixed width across frames: intro frames trim the logo narrower, and
  // varying PNG dimensions make the GIF encoder drop frames.
  const width = Math.ceil(PADDING * 2 + TERMINAL_WIDTH * CELL_WIDTH);
  const height = Math.ceil(PADDING * 2 + size.h * LINE_HEIGHT);
  const parts: string[] = [];
  drawNode(tree, 0, 0, TERMINAL_WIDTH, parts, shineX);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<rect width="100%" height="100%" rx="10" fill="#17121f"/>
<g font-family="Menlo, Monaco, monospace" font-size="${FONT_SIZE}px">${parts.join("\n")}</g>
</svg>\n`;
}

async function setFixtureTimes(): Promise<void> {
  for (const [file, minutes] of Object.entries(NOTE_AGES_MINUTES)) {
    const modified = new Date(DEMO_NOW.getTime() - minutes * 60_000);
    await utimes(join(VAULT_PATH, file), modified, modified);
  }
}

async function fixtureInput(logo: readonly string[]): Promise<WelcomeTreeInput> {
  const detectedVault = findVaultFromDirectory(VAULT_PATH);
  if (!detectedVault) throw new Error(`${VAULT_PATH} is not inside an Obsidian vault`);
  const logoBlobId = registerBlob(
    new TextEncoder().encode(readFileSync(join(PLUGIN_ROOT, "assets", "obsidian-logo.svg"), "utf8").replace("__SHINE_X__", "360")),
    "image/svg+xml",
  );
  return {
    logo,
    logoBlobId,
    model: "Claude Sonnet 5",
    provider: "Anthropic",
    detectedVault,
    vault: await vaultInfo(detectedVault.path, DEMO_NOW),
  };
}

async function renderTuiSvg(logo: readonly string[]): Promise<string> {
  const tree = tuiWelcomeTree(await fixtureInput(logo));
  return renderSvg(paintNode(liveThemeEnvironment(), tree as unknown as UiNode, TERMINAL_WIDTH).rows);
}

async function renderTernSvg(logo: readonly string[], shineX: number): Promise<string> {
  const tree = ternWelcomeTree(await fixtureInput(logo));
  return renderTernTreeSvg(describeTree(tree as unknown as UiNode, corpusEnvironment("dark"), TERMINAL_WIDTH) as TreeNode, shineX);
}

async function run(command: string, args: string[]): Promise<void> {
  const process = Bun.spawn([command, ...args], { stderr: "inherit", stdout: "inherit" });
  const code = await process.exited;
  if (code !== 0) throw new Error(`${command} exited with code ${code}`);
}

async function assembleGif(frameDirectory: string, framePaths: string[], outputPath: string): Promise<void> {
  const magick = Bun.which("magick");
  if (magick) {
    await run(magick, ["-delay", String(FRAME_DELAY), "-loop", "0", ...framePaths, "-layers", "Optimize", outputPath]);
    return;
  }
  const rsvg = Bun.which("rsvg-convert");
  const ffmpeg = Bun.which("ffmpeg");
  if (!rsvg || !ffmpeg) {
    throw new Error("Install ImageMagick (brew install imagemagick) or rsvg-convert + ffmpeg (brew install librsvg ffmpeg).");
  }
  for (const [index, svgPath] of framePaths.entries()) {
    const pngPath = join(frameDirectory, `${String(index).padStart(3, "0")}.png`);
    const result = spawnSync(rsvg, [svgPath, "-o", pngPath], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`rsvg-convert failed for ${svgPath}: ${result.stderr ?? ""}`);
    const pngStat = await stat(pngPath).catch(() => undefined);
    if (pngStat === undefined || pngStat.size === 0) throw new Error(`rsvg-convert produced no PNG for ${svgPath} (status ${result.status}, stderr ${result.stderr ?? ""})`);
  }
  await run(ffmpeg, [
    "-y",
    "-start_number",
    "0",
    "-framerate",
    `${100 / FRAME_DELAY}`,
    "-i",
    join(frameDirectory, "%03d.png"),
    "-filter_complex",
    "[0:v] palettegen=stats_mode=diff [p]; [0:v][p] paletteuse",
    "-loop",
    "0",
    outputPath,
  ]);
}

async function generateHost(host: "tui" | "tern"): Promise<void> {
  const frameDirectory = join(FRAME_DIRECTORY, host);
  await mkdir(frameDirectory, { recursive: true });
  const framePaths: string[] = [];
  const frameCount = host === "tern" ? FRAME_COUNT * 2 : FRAME_COUNT;
  for (let index = 0; index < frameCount; index++) {
    const progress = Math.min(index / (FRAME_COUNT - 6), 1);
    const logo = host === "tern" && index >= FRAME_COUNT ? introLogoFrame(1) : introLogoFrame(progress);
    // Tern shine: one 2.4s sweep at the demo frame rate, then hold static.
    const shineX = host === "tern" ? Math.min(720, (index * FRAME_DELAY * 10 / 2400) * 720) : 360;
    const svg = host === "tui" ? await renderTuiSvg(logo) : await renderTernSvg(logo, shineX);
    const svgPath = join(frameDirectory, `${String(index).padStart(3, "0")}.svg`);
    await Bun.write(svgPath, svg);
    framePaths.push(svgPath);
  }
  await assembleGif(frameDirectory, framePaths, join(PLUGIN_ROOT, "assets", `welcome-${host}.gif`));
  console.log(`Generated ${join(PLUGIN_ROOT, "assets", `welcome-${host}.gif`)}`);
}

async function generate(): Promise<void> {
  await setFixtureTimes();
  await rm(FRAME_DIRECTORY, { recursive: true, force: true });
  try {
    await generateHost("tui");
    await generateHost("tern");
  } finally {
    await rm(FRAME_DIRECTORY, { recursive: true, force: true });
  }
}

await generate();
