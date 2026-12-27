/** @jsxImportSource @oh-my-pi/pi-tui */

import type { JSXNode } from "@oh-my-pi/pi-tui";
import type { TspSpan } from "@oh-my-pi/pi-wire";

import {
	formatClockDuration,
	layoutDecodingRow,
	layoutDoneRow,
	liveStatsText,
	type DoneRowInput,
	type PrefillSnapshot,
	type RowSegment,
} from "./core.ts";

/** Segment tones map to the same style names the theme paints with. */
function segmentsToSpans(segments: readonly RowSegment[]): TspSpan[] {
	return segments.map((segment) => ({ t: segment.text, s: segment.tone === "text" ? undefined : segment.tone }));
}

function spanRow(segments: readonly RowSegment[]): JSXNode {
	return <row key="row" align="center"><text key="text" spans={segmentsToSpans(segments)} /></row>;
}

/**
 * Live prefill row: a native `meter` beside the stats. Tern draws the meter
 * as a bar; plain terminals paint the same node as 16 whole-cell blocks.
 */
export function liveRow(snapshot: PrefillSnapshot | undefined, elapsedMs: number, columns: () => number, loading = false, loadingPercent?: number): JSXNode {
	if (snapshot === undefined) {
		if (loading && loadingPercent !== undefined) {
			return (
				<row key="row" gap="sm" align="center">
					<text key="label" spans={[{ t: "● loading", s: "accent" }]} />
					<meter key="meter" value={loadingPercent / 100} style="bar" size="md" tone="accent" label={`~${loadingPercent}%`} />
					<text key="elapsed" text={formatClockDuration(elapsedMs)} />
				</row>
			);
		}
		return spanRow([
			{ text: "● ", tone: "accent" },
			{ text: loading ? "loading " : "prefill ", tone: "muted" },
			{ text: formatClockDuration(elapsedMs), tone: "text" },
		]);
	}
	return (
		<row key="row" gap="sm" align="center">
			<text key="label" spans={[{ t: "● prefill", s: "accent" }]} />
			<meter key="meter" value={snapshot.percent / 100} style="bar" size="md" tone="accent" label={`${snapshot.percent}%`} />
			<text key="stats" text={() => liveStatsText(snapshot, columns())} />
		</row>
	);
}

export function decodingRow(ttftMs: number, decode?: { generatedTokens: number; tokensPerSecond: number }): JSXNode {
	return spanRow(layoutDecodingRow(ttftMs, decode));
}

export function doneRow(input: DoneRowInput): JSXNode {
	return spanRow(layoutDoneRow(input));
}
