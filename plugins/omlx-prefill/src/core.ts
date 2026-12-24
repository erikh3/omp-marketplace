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

export function isOmlxModel(model: ModelIdentity | undefined): model is ModelIdentity {
	return model?.provider === "omlx";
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
	if (ms < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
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

export function formatBar(percent: number, width = 16): string {
	const filled = Math.round(Math.max(0, Math.min(100, percent)) / 100 * width);
	return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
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
 * Pick this turn's prefill entry. Stick to a tracked request once seen.
 * Before tracking, prefer the largest server-side elapsed time: the main
 * turn starts before any subagent it spawns, so the earliest request wins.
 */
export function selectPrefillSnapshot(
	entries: readonly PrefillSnapshot[],
	trackedRequestId: string | undefined,
): PrefillSnapshot | undefined {
	if (trackedRequestId !== undefined) {
		const tracked = entries.find((entry) => entry.requestId === trackedRequestId);
		if (tracked !== undefined) return tracked;
	}
	return entries.reduce<PrefillSnapshot | undefined>(
		(best, entry) => (best === undefined || entry.elapsedSeconds > best.elapsedSeconds ? entry : best),
		undefined,
	);
}

/** Strip a trailing `/v1` (the provider base URL) so the admin path can be appended. */
export function normalizeOmlxBaseUrl(raw: string): string | undefined {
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

export interface LiveRowInput {
	elapsedMs: number;
	snapshot: PrefillSnapshot | undefined;
}

export function formatLiveRow(input: LiveRowInput): string {
	if (input.snapshot === undefined) return `omlx prefill ${formatDuration(input.elapsedMs)}`;
	const snapshot = input.snapshot;
	const parts = [
		`omlx prefill ${formatBar(snapshot.percent)} ${snapshot.percent}%`,
		`${formatShortTokens(snapshot.processed)} / ${formatShortTokens(snapshot.total)} tok`,
		formatDuration(snapshot.elapsedSeconds * 1000),
	];
	if (snapshot.speed > 0) parts.push(formatRate(snapshot.speed));
	if (snapshot.eta !== undefined && snapshot.eta > 0) parts.push(`${formatDuration(snapshot.eta * 1000)} left`);
	return parts.join(" · ");
}

export interface DoneRowInput {
	ttftMs: number;
	processed: number;
	rate: number | undefined;
	cacheRead: number;
}

export function formatDoneRow(input: DoneRowInput): string {
	const row = `omlx prefill ${formatTokens(input.processed)} tok in ${formatDuration(input.ttftMs)}`;
	const parts = input.rate === undefined ? [row] : [row, `· ${formatRate(input.rate)}`];
	if (input.cacheRead > 0) parts.push(`· ${formatTokens(input.cacheRead)} cached`);
	return parts.join(" ");
}
