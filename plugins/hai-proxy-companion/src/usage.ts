import type { Model } from "@oh-my-pi/pi-ai";

import type { CompanionConfig } from "./config.ts";

export interface UsageSnapshot {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
}

export interface CostRates {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

export function isHaiModel(model: Model | undefined, config: CompanionConfig): boolean {
	if (!model?.baseUrl) return false;
	try {
		const url = new URL(model.baseUrl);
		return url.hostname === config.proxyHost && Number(url.port || (url.protocol === "https:" ? 443 : 80)) === config.proxyPort;
	} catch {
		return false;
	}
}

/** Raw estimate in USD, before any conversion to EUR. */
export function estimateCostUsd(usage: UsageSnapshot, rates: CostRates): number {
	return (usage.inputTokens * rates.input + usage.outputTokens * rates.output + usage.cacheReadTokens * rates.cacheRead + usage.cacheWriteTokens * rates.cacheWrite) / 1_000_000;
}

/** Backwards-compatible alias: rates are USD per million tokens. */
export const estimateCostEur = estimateCostUsd;

function readRates(source: Record<string, unknown>): CostRates | undefined {
	const read = (key: string): number | undefined => typeof source[key] === "number" ? source[key] : undefined;
	const input = read("input");
	const output = read("output");
	const cacheRead = read("cacheRead");
	const cacheWrite = read("cacheWrite");
	return input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined ? undefined : { input, output, cacheRead, cacheWrite };
}

/**
 * Select the rate card for a usage snapshot. Long-context rates apply to the
 * whole request when prompt input (uncached + cache read + cache write) meets
 * the threshold.
 */
export function parseCostRatesForUsage(value: unknown, usage: UsageSnapshot): CostRates | undefined {
	if (value === null || typeof value !== "object") return;
	const source = value as Record<string, unknown>;
	const base = readRates(source);
	if (!base) return;
	const longContext = source["longContext"];
	if (longContext === null || typeof longContext !== "object") return base;
	const lc = longContext as Record<string, unknown>;
	const threshold = lc["inputThreshold"];
	if (typeof threshold !== "number") return base;
	const promptInput = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
	const inclusive = lc["inputThresholdInclusive"] === true;
	const qualifies = inclusive ? promptInput >= threshold : promptInput > threshold;
	if (!qualifies) return base;
	const longRates = readRates(lc);
	return longRates ?? base;
}

/** Base rates only, kept for callers that do not have a usage snapshot. */
export function parseCostRates(value: unknown): CostRates | undefined {
	if (value === null || typeof value !== "object") return;
	return readRates(value as Record<string, unknown>);
}

export function isDailyCapError(value: unknown): boolean {
	if (typeof value === "string") return value.includes("DAILY_CAP_EXCEEDED");
	if (value instanceof Error) return value.message.includes("DAILY_CAP_EXCEEDED");
	if (value !== null && typeof value === "object" && "errorMessage" in value) return isDailyCapError(value.errorMessage);
	return false;
}
