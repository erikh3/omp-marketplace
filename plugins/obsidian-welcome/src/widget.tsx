/** @jsxImportSource @oh-my-pi/pi-tui */

import type { JSXNode } from "@oh-my-pi/pi-tui";
import { VERSION } from "@oh-my-pi/pi-utils";
import type { TspSpan } from "@oh-my-pi/pi-wire";

export interface DailyDay {
  label: string;
  exists: boolean;
  isToday: boolean;
  date: string;
}

export interface RecentEdit {
  editedAgo: string;
  name: string;
  relativePath: string;
}

export interface VaultInfo {
  dailyStatus: DailyDay[];
  recentEdits: RecentEdit[];
  today: string;
}

export interface Vault {
  location: string;
  name: string;
  path: string;
}

export interface WelcomeTreeInput {
  /** Pre-rendered gradient logo rows (ANSI); the TUI canvas paints them centered. */
  logo: readonly string[];
  /** Blob id of the animated real-logo SVG shine frames, registered for native (Tern) hosts. */
  logoBlobId?: string;
  model: string;
  provider: string;
  detectedVault: Vault;
  vault: VaultInfo;
}

function obsidianUrl(vaultName: string, file: string): string {
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(file)}&paneType=tab`;
}

function dailyMarker(day: DailyDay, vaultName: string): TspSpan {
  return day.exists
    ? { t: " ▣  ", s: "success", href: obsidianUrl(vaultName, `Daily/${day.date}`) }
    : { t: " ☐  ", s: "dim" };
}

function logoCanvas(logo: readonly string[]): JSXNode {
  return (
    <canvas
      key="logo"
      aria="Obsidian logo"
      paint={(width: number) =>
        logo.map((line) => {
          const plainLength = line.replace(/\x1b\[[0-9;]*m/g, "").length;
          const left = Math.max(0, Math.floor((width - plainLength) / 2));
          return `${" ".repeat(left)}${line}${" ".repeat(Math.max(0, width - plainLength - left))}`;
        })
      }
    />
  );
}

function vaultHead(detectedVault: Vault): TspSpan[] {
  const head: TspSpan[] = [
    { t: "Vault ", s: "accent strong" },
    { t: detectedVault.name },
  ];
  if (detectedVault.location) head.push({ t: ` · ${detectedVault.location}`, s: "muted" });
  return head;
}

const TIPS: readonly [string, string][] = [
  ["#", "for prompt actions"],
  ["/", "for commands"],
  ["!", "to run bash"],
  ["$", "to run python"],
];

function tipCell(key: string, text: string, id: string): JSXNode {
  return (
    <row key={id} gap="sm" align="center" min={{ w: "24ch" }}>
      <kbd key="key" keys={[key]} />
      <text key="text" text={text} />
    </row>
  );
}

/** Full width: stacked tip rows. Compact: a two-column grid so descriptions stay visible. */
function tipsSection(compact: boolean): JSXNode {
  if (!compact) {
    return (
      <col key="tip-rows" gap="xs">
        {TIPS.map(([key, text], index) => tipCell(key, text, `tip-${index}`))}
      </col>
    );
  }
  const rows: JSXNode[] = [];
  for (let i = 0; i < TIPS.length; i += 2) {
    rows.push(
      <row key={`tip-row-${i / 2}`} gap="md" align="start">
        {TIPS.slice(i, i + 2).map(([key, text], j) => tipCell(key, text, `tip-${i + j}`))}
      </row>,
    );
  }
  return <col key="tip-rows" gap="xs">{rows}</col>;
}

function recentEdits(vault: VaultInfo, vaultName: string, linkTone: "path" | "link", showAge = true): JSXNode[] {
  return vault.recentEdits.map((note, index) => (
    <row key={`edit-${index}`} gap="sm" align="center">
      <text key="bullet" spans={[{ t: "•", s: "muted" }]} />
      <text
        key="note"
        spans={[
          { t: note.name, s: linkTone, href: obsidianUrl(vaultName, note.relativePath) },
          ...(showAge ? [{ t: ` · ${note.editedAgo}`, s: "muted" as const }] : []),
        ]}
      />
    </row>
  ));
}

function editsSection(vault: VaultInfo, detectedVault: Vault, linkTone: "path" | "link", showAge = true): JSXNode | null {
  if (vault.recentEdits.length === 0) return null;
  return (
    <col key="edits" gap="none">
      <text key="edits-head" spans={[{ t: "Recent edits", s: "accent strong" }]} />
      {recentEdits(vault, detectedVault.name, linkTone, showAge)}
    </col>
  );
}

/** Tern recent edits: three columns, two rows, full widget width; the last cell stays empty for five edits. */
function editsGrid(vault: VaultInfo, detectedVault: Vault, showAge: boolean): JSXNode | null {
  if (vault.recentEdits.length === 0) return null;
  // Pin every cell to the widest entry's width (capped) so columns line up
  // even when names differ in length; min alone is only a floor.
  const widest = Math.max(...vault.recentEdits.map((note) => 1 + 2 + note.name.length + (showAge ? ` · ${note.editedAgo}`.length : 0)));
  const cellW = `${Math.min(30, Math.max(24, widest))}ch` as `${number}ch`;
  const cellSize = { min: { w: cellW }, max: { w: cellW } };
  const rows: JSXNode[] = [];
  for (let i = 0; i < vault.recentEdits.length; i += 3) {
    const triple = vault.recentEdits.slice(i, i + 3);
    rows.push(
      <row key={`edit-row-${i / 3}`} gap="md" align="start">
        {triple.map((note, j) => (
          <row key={`edit-${i + j}`} gap="sm" align="center" {...cellSize}>
            <text key="bullet" spans={[{ t: "•", s: "muted" }]} />
            <text
              key="note"
              spans={[
                { t: note.name, s: "link", href: obsidianUrl(detectedVault.name, note.relativePath) },
                ...(showAge ? [{ t: ` · ${note.editedAgo}`, s: "muted" as const }] : []),
              ]}
            />
          </row>
        ))}
        {Array.from({ length: 3 - triple.length }, (_, pad) => (
          <row key={`edit-empty-${pad}`} {...cellSize}>
            <text key="blank" text=" " />
          </row>
        ))}
      </row>,
    );
  }
  return (
    <col key="edits" gap="xs">
      <text key="edits-head" spans={[{ t: "Recent edits", s: "accent strong" }]} />
      {rows}
    </col>
  );
}

/** Plain-terminal dailies: weekday labels over their markers, today split off with its date. */
function dailiesLabelsOverMarkers(vault: VaultInfo, vaultName: string): JSXNode {
  const previous = vault.dailyStatus.filter((day) => !day.isToday);
  const today = vault.dailyStatus.find((day) => day.isToday);
  const labelSpans: TspSpan[] = previous.map((day) => ({ t: `${day.label} `, s: "muted" }));
  const markerSpans: TspSpan[] = previous.map((day) => dailyMarker(day, vaultName));
  if (today) {
    labelSpans.push({ t: "│ ", s: "muted" }, { t: `${today.label} `, s: "accent strong" }, { t: "(today)", s: "muted" });
    markerSpans.push({ t: "│ ", s: "muted" }, dailyMarker(today, vaultName), { t: ` ${vault.today}`, s: "muted" });
  }
  return (
    <col key="dailies" gap="none">
      <text key="labels" spans={labelSpans} />
      <text key="markers" spans={markerSpans} />
    </col>
  );
}

/** Tern dailies: one column per day, label over marker, today carrying its date below. */
function dailiesDayColumns(vault: VaultInfo, vaultName: string): JSXNode {
  return (
    <row key="dailies" gap="sm" align="start">
      {vault.dailyStatus.map((day) => (
        <col key={day.date} gap="xs" align="center">
          <text key="label" spans={[{ t: day.label, s: day.isToday ? "accent strong" : "muted" }]} />
          <text key="marker" spans={[dailyMarker(day, vaultName)]} />
          {day.isToday ? <text key="date" spans={[{ t: vault.today, s: "muted" }]} /> : null}
        </col>
      ))}
    </row>
  );
}

/**
 * Plain TUI version: a bordered card, dense grid, labels-over-markers dailies.
 * Tuned for the terminal painter, which turns spacing steps into blank rows.
 */
export function tuiWelcomeTree(input: WelcomeTreeInput): JSXNode {
  const { logo, model, provider, detectedVault, vault } = input;
  return (
    <card
      key="welcome"
      head={[
        { t: "omp", s: "accent strong" },
        { t: ` v${VERSION}` },
      ]}
    >
      <row key="body" gap="lg" align="start">
        <col key="brand" basis={28} gap="sm" align="center">
          <text key="greeting" spans={[{ t: "Welcome back!", s: "strong" }]} />
          {logoCanvas(logo)}
          <text
            key="model"
            spans={[
              { t: model, s: "accent" },
              { t: ` ${provider}`, s: "muted" },
            ]}
          />
        </col>
        <col key="details" grow={1} gap="none">
          <col key="tips" gap="none">
            <text key="tips-head" spans={[{ t: "Tips", s: "strong" }]} />
            <col key="tip-rows" gap="xs">{TIPS.map(([key, text], index) => tipCell(key, text, `tip-${index}`))}</col>
          </col>
          <rule key="separator" />
          <col key="vault" gap="none">
            <text key="vault-head" spans={vaultHead(detectedVault)} />
            <col key="vault-rows" gap="sm">
              <row key="dailies-row" gap="sm" align="start">
                <text key="dailies-label" spans={[{ t: "Dailies", s: "strong" }]} />
                {dailiesLabelsOverMarkers(vault, detectedVault.name)}
              </row>
              {editsSection(vault, detectedVault, "path")}
            </col>
          </col>
        </col>
      </row>
    </card>
  );
}

/**
 * Tern version: borderless panel with the real Obsidian logo as an animated
 * image blob (no ASCII), section heads as plain text rows, and per-day
 * dailies columns. Sections, badges and canvas have unreliable native
 * layout here, so only row/col/text/kbd/rule/image are used.
 */
export interface TernLayoutTier {
  /** Logo edge in pixels. */
  logo: number;
  brand: "28ch" | "24ch" | "22ch" | "20ch";
  /** Drop tip descriptions and edit ages to fit narrow panes. */
  compact: boolean;
  /** Hide the provider line. */
  hideProvider: boolean;
}

/** Layout scale by viewport width, like a webpage breakpoint. */
export function ternLayoutTier(columns: number): TernLayoutTier {
  if (columns >= 110) return { logo: 144, brand: "28ch", compact: false, hideProvider: false };
  if (columns >= 85) return { logo: 112, brand: "24ch", compact: false, hideProvider: false };
  if (columns >= 65) return { logo: 88, brand: "22ch", compact: true, hideProvider: false };
  return { logo: 64, brand: "20ch", compact: true, hideProvider: true };
}

export function ternWelcomeTree(input: WelcomeTreeInput, columns: () => number = () => 999): JSXNode {
  const { model, provider, detectedVault, vault } = input;
  const tier = ternLayoutTier(columns());
  return (
    <col key="welcome" gap="sm">
      <row key="top" gap="lg" align="start">
        <col key="brand" min={{ w: tier.brand }} gap="sm" align="center">
          <text key="greeting" spans={[{ t: "Welcome back!", s: "accent strong" }]} />
          {input.logoBlobId ? <image key={input.logoBlobId} blob={input.logoBlobId} alt="Obsidian" w={tier.logo} h={tier.logo} /> : null}
          <text key="model" spans={[{ t: model, s: "accent strong" }]} />
          {tier.hideProvider ? null : <text key="provider" spans={[{ t: provider, s: "muted" }]} />}
        </col>
        <col key="details" grow={1} gap="sm">
          <text key="tips-head" spans={[{ t: "Tips", s: "accent strong" }]} />
          {tipsSection(tier.compact)}
          <rule key="separator" />
          <text key="vault-head" spans={vaultHead(detectedVault)} />
          <row key="dailies-row" gap="sm" align="start">
            <text key="dailies-label" spans={[{ t: "Dailies", s: "strong" }]} />
            {dailiesDayColumns(vault, detectedVault.name)}
          </row>
        </col>
      </row>
      {editsGrid(vault, detectedVault, !tier.compact)}
      <text key="spacer" text=" " />
    </col>
  );
}
