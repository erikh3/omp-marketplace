export interface ModelIdentity {
	id: string;
	provider: string;
}

export interface UsageBuckets {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

export function isTrackedModel(model: ModelIdentity | undefined): model is ModelIdentity {
	return model?.provider === "omlx" || model?.provider === "splash";
}

export function modelKey(model: ModelIdentity): string {
	return `${model.provider}/${model.id}`;
}

/** Prompt tokens the server had to process this turn. Cached prefix tokens are reused, not reprocessed. */
export function processedTokens(usage: UsageBuckets): number {
	return usage.input + usage.cacheWrite;
}

export function computePrefillRate(processed: number, ttftMs: number): number | undefined {
	if (!Number.isFinite(processed) || !Number.isFinite(ttftMs) || processed <= 0 || ttftMs <= 0) return undefined;
	return processed / (ttftMs / 1000);
}

export function formatDuration(ms: number): string {
	if (Math.round(ms) < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

/** Dashboard clock format for prefill elapsed and ETA: whole seconds, `3m 32s` once past a minute. */
export function formatClockDuration(ms: number): string {
	if (Math.round(Math.max(0, ms)) < 1000) return `${Math.round(Math.max(0, ms))}ms`;
	if (ms < 1000) return "1s";
	const totalSeconds = Math.floor(ms / 1000);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
}

export function formatTokens(n: number): string {
	return Math.round(n).toLocaleString("en-US");
}

export function formatShortTokens(n: number): string {
	if (Math.abs(n) < 1000) return formatTokens(n);
	const scaled = n / 1000;
	return `${scaled.toFixed(1).replace(/\.0$/, "")}k`;
}

export function formatRate(tps: number): string {
	return `${formatTokens(Math.round(tps))} tok/s`;
}


/** One entry of `prefilling` from `GET /admin/api/activity` for a single model. */
export interface PrefillSnapshot {
	requestId: string;
	processed: number;
	total: number;
	speed: number;
	eta: number | undefined;
	elapsedSeconds: number;
	percent: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export interface LoadingSnapshot {
	elapsedSeconds: number;
	percent?: number;
}

export function parseLoadingSnapshot(payload: unknown, modelId: string): LoadingSnapshot | undefined {
	if (!isRecord(payload) || !isRecord(payload.active_models) || !Array.isArray(payload.active_models.models)) return undefined;
	for (const model of payload.active_models.models) {
		if (!isRecord(model) || model.id !== modelId || model.is_loading !== true) continue;
		const elapsedSeconds = finiteNumber(model.loading_elapsed_seconds);
		const estimatedSeconds = finiteNumber(model.loading_estimated_seconds);
		const hasElapsed = elapsedSeconds !== undefined && elapsedSeconds >= 0;
		const snapshot: LoadingSnapshot = { elapsedSeconds: hasElapsed ? elapsedSeconds : 0 };
		if (hasElapsed && estimatedSeconds !== undefined && estimatedSeconds > 0) {
			snapshot.percent = Math.max(0, Math.min(99, Math.floor((elapsedSeconds / estimatedSeconds) * 100)));
		}
		return snapshot;
	}
	return undefined;
}

export function parseSplashLoading(payload: unknown): boolean {
	return isRecord(payload) && isRecord(payload.weights) && payload.weights.restoring === true;
}

/**
 * Extract prefill progress for one model from an `/admin/api/activity` payload.
 * The server reports progress in 2048-token chunks; the first poll for a
 * request can be `processed: 0, total: 0`, which carries no percentage yet.
 */
export function parsePrefillSnapshots(payload: unknown, modelId: string): PrefillSnapshot[] {
	if (!isRecord(payload) || !isRecord(payload.active_models)) return [];
	const models = payload.active_models.models;
	if (!Array.isArray(models)) return [];
	for (const model of models) {
		if (!isRecord(model) || model.id !== modelId || !Array.isArray(model.prefilling)) continue;
		const snapshots: PrefillSnapshot[] = [];
		for (const entry of model.prefilling) {
			if (!isRecord(entry) || typeof entry.request_id !== "string" || entry.request_id.length === 0) continue;
			const total = finiteNumber(entry.total);
			const processedRaw = finiteNumber(entry.processed);
			if (total === undefined || processedRaw === undefined || total <= 0 || processedRaw < 0) continue;
			const processed = Math.min(processedRaw, total);
			const etaRaw = finiteNumber(entry.eta);
			snapshots.push({
				requestId: entry.request_id,
				processed,
				total,
				speed: Math.max(0, finiteNumber(entry.speed) ?? 0),
				eta: etaRaw !== undefined && etaRaw >= 0 ? etaRaw : undefined,
				elapsedSeconds: Math.max(0, finiteNumber(entry.elapsed) ?? 0),
				percent: Math.min(100, Math.round((processed / total) * 100)),
			});
		}
		return snapshots;
	}
	return [];
}

/**
 * A request for this turn cannot have run longer than the turn itself, since
 * `turn_start` fires before the provider request is dispatched. Drop entries
 * older than `maxElapsedSeconds` (plus caller slack for clock skew) so a
 * concurrent session's request on the same model is never selected.
 */
function ageBounded<T extends { elapsedSeconds: number }>(entries: readonly T[], maxElapsedSeconds: number | undefined): readonly T[] {
	return maxElapsedSeconds === undefined ? entries : entries.filter((entry) => entry.elapsedSeconds <= maxElapsedSeconds);
}

/**
 * Pick this turn's prefill entry. Stick to a tracked request once seen.
 * Before tracking, prefer the largest server-side elapsed time: the main
 * turn starts before any subagent it spawns, so the earliest request wins.
 */
export function selectPrefillSnapshot(
	entries: readonly PrefillSnapshot[],
	trackedRequestId: string | undefined,
	maxElapsedSeconds?: number,
): PrefillSnapshot | undefined {
	const candidates = ageBounded(entries, maxElapsedSeconds);
	if (trackedRequestId !== undefined) {
		// Once locked, stick strictly: a missing tracked request means its
		// phase just ended, not that another session's request took over.
		return candidates.find((entry) => entry.requestId === trackedRequestId);
	}
	return candidates.reduce<PrefillSnapshot | undefined>(
		(best, entry) => (best === undefined || entry.elapsedSeconds > best.elapsedSeconds ? entry : best),
		undefined,
	);
}

/** One entry of `generating` from `GET /admin/api/activity` for a single model. */
export interface GeneratingSnapshot {
	requestId: string;
	generatedTokens: number;
	tokensPerSecond: number;
	elapsedSeconds: number;
}

/** Extract decode progress for one model from an `/admin/api/activity` payload. */
export function parseGeneratingSnapshots(payload: unknown, modelId: string): GeneratingSnapshot[] {
	if (!isRecord(payload) || !isRecord(payload.active_models)) return [];
	const models = payload.active_models.models;
	if (!Array.isArray(models)) return [];
	for (const model of models) {
		if (!isRecord(model) || model.id !== modelId || !Array.isArray(model.generating)) continue;
		const snapshots: GeneratingSnapshot[] = [];
		for (const entry of model.generating) {
			if (!isRecord(entry) || typeof entry.request_id !== "string" || entry.request_id.length === 0) continue;
			const generatedTokens = finiteNumber(entry.generated_tokens);
			const tokensPerSecond = finiteNumber(entry.tokens_per_second);
			const elapsedSeconds = finiteNumber(entry.elapsed_seconds);
			if (generatedTokens === undefined || generatedTokens < 0) continue;
			if (tokensPerSecond === undefined || tokensPerSecond < 0) continue;
			if (elapsedSeconds === undefined || elapsedSeconds < 0) continue;
			snapshots.push({ requestId: entry.request_id, generatedTokens, tokensPerSecond, elapsedSeconds });
		}
		return snapshots;
	}
	return [];
}

/** Pick this turn's generating entry. Stick to a tracked request once seen. */
export function selectGeneratingSnapshot(
	entries: readonly GeneratingSnapshot[],
	trackedRequestId: string | undefined,
	maxElapsedSeconds?: number,
): GeneratingSnapshot | undefined {
	const candidates = ageBounded(entries, maxElapsedSeconds);
	if (trackedRequestId !== undefined) {
		return candidates.find((entry) => entry.requestId === trackedRequestId);
	}
	return candidates.reduce<GeneratingSnapshot | undefined>(
		(best, entry) => (best === undefined || entry.elapsedSeconds > best.elapsedSeconds ? entry : best),
		undefined,
	);
}

/** Strip a trailing `/v1` (the provider base URL) so the admin path can be appended. */
export function normalizeServerBaseUrl(raw: string): string | undefined {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return undefined;
	try {
		const url = new URL(trimmed);
		if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
		const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
		return `${url.origin}${path}`;
	} catch {
		return undefined;
	}
}

/** Row layout for the decoding and done rows: styled segments the widget turns into text spans. */
export type SegmentTone = "accent" | "muted" | "dim" | "success" | "warning" | "text";

export interface RowSegment {
	text: string;
	tone: SegmentTone;
}

export function segmentsToText(segments: readonly RowSegment[]): string {
	return segments.map((segment) => segment.text).join("");
}

/**
 * Stats beside the meter, which already shows the percent as its label.
 * Drop the least important parts first so the row clears the host chrome at the right edge.
 */
export function liveStatsText(snapshot: PrefillSnapshot, columns: number): string {
	const parts = [
		`${formatShortTokens(snapshot.processed)} / ${formatShortTokens(snapshot.total)} tok`,
		formatClockDuration(snapshot.elapsedSeconds * 1000),
	];
	if (snapshot.speed > 0 && columns >= 60) parts.push(formatRate(snapshot.speed));
	if (snapshot.eta !== undefined && snapshot.eta > 0 && columns >= 90) parts.push(`${formatClockDuration(snapshot.eta * 1000)} left`);
	return parts.join(" · ");
}

export function layoutDecodingRow(ttftMs: number, decode?: { generatedTokens: number; tokensPerSecond: number }): RowSegment[] {
	const segments: RowSegment[] = [
		{ text: "● ", tone: "accent" },
		{ text: "first token ", tone: "muted" },
		{ text: formatDuration(ttftMs), tone: "text" },
		{ text: " · decoding…", tone: "muted" },
	];
	if (decode !== undefined && decode.tokensPerSecond > 0) {
		segments.push({ text: " · ", tone: "dim" }, { text: formatRate(decode.tokensPerSecond), tone: "text" });
	}
	if (decode !== undefined && decode.generatedTokens > 0) {
		segments.push({ text: " · ", tone: "dim" }, { text: `${formatTokens(decode.generatedTokens)} tok`, tone: "muted" });
	}
	return segments;
}

export interface DoneRowInput {
	ttftMs: number;
	processed: number;
	rate: number | undefined;
	cacheRead: number;
}

export function layoutDoneRow(input: DoneRowInput): RowSegment[] {
	const segments: RowSegment[] = [
		{ text: "✓ ", tone: "success" },
		{ text: "prefill ", tone: "muted" },
		{ text: `${formatTokens(input.processed)} tok`, tone: "text" },
		{ text: ` in ${formatDuration(input.ttftMs)}`, tone: "muted" },
	];
	if (input.rate !== undefined) segments.push({ text: " · ", tone: "dim" }, { text: formatRate(input.rate), tone: "text" });
	if (input.cacheRead > 0) segments.push({ text: " · ", tone: "dim" }, { text: `${formatTokens(input.cacheRead)} cached`, tone: "muted" });
	return segments;
}
