import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { nativeRendering } from "@oh-my-pi/pi-tui/host";
import { registerBlob } from "@oh-my-pi/pi-tui/native/blobs";
import { existsSync, readFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join, parse, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Vault, VaultInfo } from "./widget.tsx";
import { ternWelcomeTree, tuiWelcomeTree } from "./widget.tsx";

const WIDGET_KEY = "obsidian-welcome";
const INTRO_MS = 3000;
const INTRO_TICK_MS = 33;
const REVEAL_FRACTION = 0.45;
const SHINE_HALF_WIDTH = 0.18;
const REVEAL_EDGE = 0.08;
const IDLE_TICK_MS = 120;
const IDLE_PERIOD_MS = 4500;
const IDLE_SHINE_STRENGTH = 0.5;

export function visibleWidth(text: string): number {
  return Bun.stringWidth(text, { countAnsiEscapeCodes: false, ambiguousIsNarrow: true });
}

/** Truncate by grapheme cluster so emoji and combining sequences are not split. */
export function truncate(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;
  const limit = Math.max(0, width - 1);
  let output = "";
  let used = 0;
  const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
  for (const segment of segmenter.segment(text)) {
    const cluster = segment.segment;
    const escape = cluster.match(/^\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/)?.[0];
    if (escape) {
      output += escape;
      continue;
    }
    const cells = visibleWidth(cluster);
    if (used + cells > limit) break;
    output += cluster;
    used += cells;
  }
  return `${output}…\x1b[0m`;
}

/** Truecolor detection: the bundled OMP 19.8.4 pi-tui module does not export TERMINAL, so COLORTERM is the fallback signal. */
export function supportsTrueColor(env: NodeJS.ProcessEnv = process.env, terminalTrueColor = false): boolean {
  if (terminalTrueColor) return true;
  const colorTerm = env.COLORTERM?.toLowerCase();
  return colorTerm === "truecolor" || colorTerm === "24bit";
}

/** Widget shows only when session branch has no message entries. */
export function isEmptySession(branch: readonly { type: string }[]): boolean {
  return !branch.some((entry) => entry.type === "message");
}

const OBSIDIAN_LOGO = [
  "       ▗▄▟██",
  "     ▄█████▛ █▄",
  "    ▐█████▛ ▟███",
  "    ▐████▛ ▟████▌",
  "   ▗ ▜███▎▐█████▌",
  "  ▗█▙ ▜██▎▐██████",
  " ▗███▙ ▜█▙ ▜█████▙",
  "▗█████▙ ▄▄▄▄▃▔▀███▙",
  "▝██████ ██████▄ ▜█▘",
  " ▀████▛ ███████▙ ▘",
  "   ▀█▛ ▟████████▌",
  "      ▝▀▀▀▀████▀",
];

const GRADIENT_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [83, 50, 145],
  [126, 84, 220],
  [167, 139, 250],
  [205, 187, 255],
];
const GRADIENT_RAMP_256 = [54, 91, 98, 135, 141, 183];

export function findVaultFromDirectory(startDirectory: string): Vault | undefined {
  let directory = resolve(startDirectory);
  const root = parse(directory).root;

  while (true) {
    if (existsSync(join(directory, ".obsidian"))) {
      return { location: relative(directory, startDirectory), name: basename(directory), path: directory };
    }
    if (directory === root) return undefined;
    directory = dirname(directory);
  }
}

function formatTimeAgo(modifiedAt: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - modifiedAt) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 9) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 24) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

/** One logo animation state: reveal front (0..1 along the diagonal), shine position and strength. */
export interface LogoFrame {
  reveal: number;
  shinePos: number;
  shineStrength: number;
}

const SETTLED_FRAME: LogoFrame = { reveal: 1, shinePos: 0, shineStrength: 0 };

/** Intro frame for progress in [0, 1]: diagonal reveal, then two shine sweeps that fade out. */
export function introLogoFrame(progress: number): LogoFrame {
  const clamped = Math.min(Math.max(progress, 0), 1);
  const reveal = Math.min(clamped / REVEAL_FRACTION, 1);
  const shinePos = ((clamped * 2.2) % 1.2) - 0.1;
  const shineStrength = clamped >= 0.9 ? 0.85 * ((1 - clamped) / 0.1) : 0.85;
  return { reveal, shinePos, shineStrength };
}

/** Idle frame for Tern: no reveal, a slow shine loop. */
export function idleLogoFrame(elapsedMs: number): LogoFrame {
  return {
    reveal: 1,
    shinePos: ((elapsedMs / IDLE_PERIOD_MS) % 1.2) - 0.1,
    shineStrength: IDLE_SHINE_STRENGTH,
  };
}

// Quadrant masks (TL=8, TR=4, BL=2, BR=1) for the block glyphs in OBSIDIAN_LOGO.
const GLYPH_MASKS: Readonly<Record<string, number>> = {
  " ": 0b0000,
  "▀": 0b1100,
  "▔": 0b1100,
  "▃": 0b0011,
  "▄": 0b0011,
  "█": 0b1111,
  "▌": 0b0101,
  "▟": 0b0101,
  "▎": 0b1010,
  "▐": 0b1010,
  "▙": 0b1010,
  "▗": 0b0010,
  "▘": 0b1000,
  "▛": 0b1101,
  "▜": 0b1110,
  "▝": 0b1110,
};

const LOGO_COLUMNS = Math.max(...OBSIDIAN_LOGO.map((line) => line.length));
const LOGO_PIXEL_ROWS = OBSIDIAN_LOGO.length * 2;
// Diagonal light axis: top-right is lightest (t=1), bottom-left deepest (t=0).
const DIAGONAL_SPAN = (LOGO_COLUMNS - 1) * 0.62 + (LOGO_PIXEL_ROWS - 1) * 0.38;

function pixelFilled(pixelRow: number, column: number): boolean {
  const glyph = OBSIDIAN_LOGO[Math.floor(pixelRow / 2)]?.[column] ?? " ";
  const mask = GLYPH_MASKS[glyph] ?? 0;
  return pixelRow % 2 === 0 ? (mask & 0b1100) !== 0 : (mask & 0b0011) !== 0;
}

function gradientColor(t: number, shine: LogoFrame, dim: boolean): [number, number, number] {
  const segment = t * (GRADIENT_STOPS.length - 1);
  const index = Math.min(GRADIENT_STOPS.length - 2, Math.floor(segment));
  const fraction = segment - index;
  const start = GRADIENT_STOPS[index];
  const end = GRADIENT_STOPS[index + 1];
  let red = start[0] + (end[0] - start[0]) * fraction;
  let green = start[1] + (end[1] - start[1]) * fraction;
  let blue = start[2] + (end[2] - start[2]) * fraction;
  if (!dim && shine.shineStrength > 0) {
    const intensity = Math.max(0, 1 - Math.abs(t - shine.shinePos) / SHINE_HALF_WIDTH) * shine.shineStrength;
    red += (255 - red) * intensity;
    green += (255 - green) * intensity;
    blue += (255 - blue) * intensity;
  }
  if (dim) {
    red *= 0.45;
    green *= 0.45;
    blue *= 0.45;
  }
  return [Math.round(red), Math.round(green), Math.round(blue)];
}

function colorEscape(t: number, shine: LogoFrame, background: boolean, dim: boolean): string {
  if (supportsTrueColor()) {
    const [red, green, blue] = gradientColor(t, shine, dim);
    return `\x1b[${background ? 48 : 38};2;${red};${green};${blue}m`;
  }
  let index = Math.min(GRADIENT_RAMP_256.length - 1, Math.round(t * (GRADIENT_RAMP_256.length - 1)));
  if (!dim && shine.shineStrength > 0) {
    const intensity = Math.max(0, 1 - Math.abs(t - shine.shinePos) / SHINE_HALF_WIDTH) * shine.shineStrength;
    if (intensity > 0.5) index = GRADIENT_RAMP_256.length - 1;
  }
  if (dim) index = Math.max(0, index - 2);
  return `\x1b[${background ? 48 : 38};5;${GRADIENT_RAMP_256[index]}m`;
}

/**
 * Half-block logo rows: each cell paints its top and bottom pixel with separate
 * foreground/background shades, so the gradient runs at pixel resolution (24
 * steps) instead of one shade per glyph row.
 */
export function logoRowsForFrame(frame: LogoFrame): string[] {
  const rows: string[] = [];
  for (let row = 0; row < OBSIDIAN_LOGO.length; row++) {
    let result = "";
    for (let column = 0; column < LOGO_COLUMNS; column++) {
      const topFilled = pixelFilled(row * 2, column);
      const bottomFilled = pixelFilled(row * 2 + 1, column);
      const topT = 1 - ((column * 0.62 + row * 2 * 0.38) / DIAGONAL_SPAN);
      const bottomT = 1 - ((column * 0.62 + (row * 2 + 1) * 0.38) / DIAGONAL_SPAN);
      const topDim = topT < 1 - frame.reveal && topT >= 1 - frame.reveal - REVEAL_EDGE;
      const bottomDim = bottomT < 1 - frame.reveal && bottomT >= 1 - frame.reveal - REVEAL_EDGE;
      const showTop = topFilled && topT >= 1 - frame.reveal - REVEAL_EDGE;
      const showBottom = bottomFilled && bottomT >= 1 - frame.reveal - REVEAL_EDGE;
      if (!showTop && !showBottom) {
        result += " ";
        continue;
      }
      if (showTop && showBottom) {
        result += `${colorEscape(topT, frame, false, topDim)}${colorEscape(bottomT, frame, true, bottomDim)}█\x1b[0m`;
      } else if (showTop) {
        result += `${colorEscape(topT, frame, false, topDim)}▀\x1b[0m`;
      } else {
        result += `${colorEscape(bottomT, frame, false, bottomDim)}▄\x1b[0m`;
      }
    }
    rows.push(result);
  }
  return rows;
}

export function dailyStatus(vaultPath: string, now = new Date()): VaultInfo["dailyStatus"] {
  const days: VaultInfo["dailyStatus"] = [];
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  for (let offset = 6; offset >= 0; offset--) {
    const day = new Date(now);
    day.setDate(now.getDate() - offset);
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    days.push({
      label: weekdays[day.getDay()]!,
      exists: existsSync(join(vaultPath, "Daily", `${date}.md`)),
      isToday: offset === 0,
      date,
    });
  }

  return days;
}

export async function recentEdits(vaultPath: string, limit = 5, now = Date.now()): Promise<VaultInfo["recentEdits"]> {
  const edits: Array<VaultInfo["recentEdits"][number] & { modifiedAt: number }> = [];

  async function scan(directory: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    await Promise.all(entries.map(async (entry) => {
      if (entry.name.startsWith(".")) return;
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (relative(vaultPath, absolutePath) === "Private") return;
        await scan(absolutePath);
        return;
      }
      if (!entry.isFile() || !entry.name.endsWith(".md")) return;

      try {
        const modified = await stat(absolutePath);
        edits.push({
          editedAgo: formatTimeAgo(modified.mtimeMs, now),
          modifiedAt: modified.mtimeMs,
          name: basename(entry.name, ".md"),
          relativePath: relative(vaultPath, absolutePath).slice(0, -3),
        });
      } catch {
        return;
      }
    }));
  }

  await scan(vaultPath);
  return edits
    .sort((left, right) => right.modifiedAt - left.modifiedAt)
    .slice(0, limit)
    .map(({ editedAgo, name, relativePath }) => ({ editedAgo, name, relativePath }));
}

export async function vaultInfo(vaultPath: string, now = new Date()): Promise<VaultInfo> {
  return {
    dailyStatus: dailyStatus(vaultPath, now),
    recentEdits: await recentEdits(vaultPath, 5, now.getTime()),
    today: `${String(now.getDate()).padStart(2, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${now.getFullYear()}`,
  };
}

/** True while the host renders natively (Tern); flips back on fallback to the terminal renderer. */
export function isTernHost(): boolean {
  return nativeRendering();
}

/** Shine sweep frames: 145 positions over 2.4s at 60fps, then the logo holds static. */
const SHINE_FRAMES = 145;
const SHINE_MS = 2400;
const SHINE_TICK_MS = 16;

/** Content addresses of the real-logo SVG shine frames, registered once per process. */
let cachedLogoBlobIds: string[] | undefined;
export function ternLogoBlobIds(): string[] {
  if (cachedLogoBlobIds !== undefined) return cachedLogoBlobIds;
  cachedLogoBlobIds = [];
  try {
    const template = readFileSync(fileURLToPath(new URL("../assets/obsidian-logo.svg", import.meta.url)), "utf8");
    for (let frame = 0; frame < SHINE_FRAMES; frame++) {
      const svg = template.replace("__SHINE_X__", String(Math.round((frame * 720) / (SHINE_FRAMES - 1))));
      cachedLogoBlobIds.push(registerBlob(new TextEncoder().encode(svg), "image/svg+xml"));
    }
  } catch {
    cachedLogoBlobIds = [];
  }
  return cachedLogoBlobIds;
}

let shineStartedAt: number | undefined;

function showWelcome(ctx: ExtensionContext, model: string, provider: string, detectedVault: Vault, vault: VaultInfo, frame: LogoFrame): void {
  let logoBlobId: string | undefined;
  if (isTernHost()) {
    const ids = ternLogoBlobIds();
    if (ids.length > 0) {
      shineStartedAt ??= performance.now();
      const index = Math.min(SHINE_FRAMES - 1, Math.floor(((performance.now() - shineStartedAt) / SHINE_MS) * SHINE_FRAMES));
      logoBlobId = ids[index];
    }
  }
  const input = { logo: logoRowsForFrame(frame), logoBlobId, model, provider, detectedVault, vault };
  ctx.ui.setWidget(
    WIDGET_KEY,
    (ui) => (isTernHost() ? ternWelcomeTree(input, () => ui.size().columns) : tuiWelcomeTree(input)),
    { placement: "aboveEditor" },
  );
}

export default function obsidianWelcome(pi: ExtensionAPI): void {
  let introTimer: NodeJS.Timeout | null = null;
  let idleTimer: NodeJS.Timeout | null = null;
  let shineTimer: NodeJS.Timeout | null = null;

  function stopTimer(timer: NodeJS.Timeout | null): NodeJS.Timeout | null {
    if (timer !== null) clearInterval(timer);
    return null;
  }

  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.hasUI || ctx.mode !== "tui" || !isEmptySession(ctx.sessionManager.getBranch())) return;
    const obsidianVault = findVaultFromDirectory(ctx.cwd);
    if (!obsidianVault) return;

    const model = ctx.model?.name ?? ctx.model?.id ?? "No model";
    const provider = ctx.model?.provider ?? "Unknown";
    const info = await vaultInfo(obsidianVault.path);

    ctx.setTimeout(() => {
      const startedAt = performance.now();
      showWelcome(ctx, model, provider, obsidianVault, info, introLogoFrame(0));
      introTimer = stopTimer(introTimer);
      idleTimer = stopTimer(idleTimer);
      shineTimer = stopTimer(shineTimer);
      const shineStartedAt = performance.now();
      shineTimer = setInterval(() => {
        if (performance.now() - shineStartedAt >= SHINE_MS || !isTernHost()) {
          shineTimer = stopTimer(shineTimer);
          return;
        }
        showWelcome(ctx, model, provider, obsidianVault, info, SETTLED_FRAME);
      }, SHINE_TICK_MS);
      shineTimer.unref?.();
      introTimer = setInterval(() => {
        const progress = (performance.now() - startedAt) / INTRO_MS;
        if (progress >= 1) {
          introTimer = stopTimer(introTimer);
          showWelcome(ctx, model, provider, obsidianVault, info, SETTLED_FRAME);
          if (isTernHost()) {
            const idleStartedAt = performance.now();
            idleTimer = setInterval(() => {
              if (!isTernHost()) {
                idleTimer = stopTimer(idleTimer);
                showWelcome(ctx, model, provider, obsidianVault, info, SETTLED_FRAME);
                return;
              }
              showWelcome(ctx, model, provider, obsidianVault, info, idleLogoFrame(performance.now() - idleStartedAt));
            }, IDLE_TICK_MS);
            idleTimer.unref?.();
          }
          return;
        }
        showWelcome(ctx, model, provider, obsidianVault, info, introLogoFrame(progress));
      }, INTRO_TICK_MS);
      introTimer.unref?.();
    }, 100);
  });

  pi.on("input", async (_event, ctx) => {
    introTimer = stopTimer(introTimer);
    idleTimer = stopTimer(idleTimer);
    shineTimer = stopTimer(shineTimer);
    shineStartedAt = undefined;
    ctx.ui.setWidget(WIDGET_KEY, undefined);
  });
}
