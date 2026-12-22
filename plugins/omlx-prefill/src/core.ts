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

/**
 * Estimated prompt-processing percentage from elapsed time and a learned rate.
 * OMP and the server emit no prefill progress events, so this is an estimate
 * against the estimated prompt size, capped at 99 until the first token lands.
 */
export function estimatePercent(elapsedMs: number, predictedTps: number | undefined, totalTokens: number | undefined): number | undefined {
	if (predictedTps === undefined || totalTokens === undefined || !Number.isFinite(elapsedMs) || elapsedMs < 0 || predictedTps <= 0 || totalTokens <= 0) return undefined;
	return Math.min(99, Math.round((elapsedMs / 1000) * predictedTps / totalTokens * 100));
}

export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

export function formatTokens(n: number): string {
	return Math.round(n).toLocaleString("en-US");
}

export function formatRate(tps: number): string {
	return `${formatTokens(Math.round(tps))} tok/s`;
}

export function formatBar(percent: number, width = 16): string {
	const filled = Math.round(Math.max(0, Math.min(100, percent)) / 100 * width);
	return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
}

export interface LiveRowInput {
	elapsedMs: number;
	totalTokens: number | undefined;
	percent: number | undefined;
}

export function formatLiveRow(input: LiveRowInput): string {
	const base = `omlx prefill ${formatDuration(input.elapsedMs)}`;
	if (input.percent === undefined) {
		return input.totalTokens === undefined ? base : `${base} · ~${formatTokens(input.totalTokens)} tok`;
	}
	return `${base} · ${formatBar(input.percent)} ${input.percent}% est.`;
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

/** Last completed prefill rate per model key. One sample per turn, memory only. */
export class RateLearner {
	readonly #rates = new Map<string, number>();

	get(key: string): number | undefined {
		return this.#rates.get(key);
	}

	update(key: string, rate: number): void {
		if (Number.isFinite(rate) && rate > 0) this.#rates.set(key, rate);
	}
}
