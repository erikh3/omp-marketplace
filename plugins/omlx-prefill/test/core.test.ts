import { describe, expect, test } from "bun:test";

import {
	computePrefillRate,
	formatClockDuration,
	formatRate,
	formatShortTokens,
	formatTokens,
	isTrackedModel,
	layoutDecodingRow,
	layoutDoneRow,
	liveStatsText,
	normalizeServerBaseUrl,
	parseLoadingSnapshot,
	parsePrefillSnapshots,
	parseGeneratingSnapshots,
	parseSplashLoading,
	processedTokens,
	selectPrefillSnapshot,
	selectGeneratingSnapshot,
	segmentsToText,
	type PrefillSnapshot,
} from "../src/core.ts";

describe("isTrackedModel", () => {
	test("accepts omlx and splash providers only", () => {
		expect(isTrackedModel({ id: "Qwen4-35B-A3B-UD-Q4_K_M", provider: "omlx" })).toBe(true);
		expect(isTrackedModel({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider: "splash" })).toBe(true);
		expect(isTrackedModel({ id: "gpt-6.1-terra", provider: "hai-openai" })).toBe(false);
		expect(isTrackedModel(undefined)).toBe(false);
	});

	test("provider match is exact: case, whitespace, and other providers fail", () => {
		for (const provider of ["OMLX", "Omlx", "omlx ", " splash", "hai-anthropic", "claude", "google", "openai", ""]) {
			expect(isTrackedModel({ id: "x", provider })).toBe(false);
		}
	});
});

describe("processedTokens", () => {
	test("counts new input and cache writes, excludes cache reads", () => {
		expect(processedTokens({ input: 34, output: 3, cacheRead: 30624, cacheWrite: 0 })).toBe(34);
		expect(processedTokens({ input: 30658, output: 27, cacheRead: 0, cacheWrite: 0 })).toBe(30658);
		expect(processedTokens({ input: 100, output: 5, cacheRead: 900, cacheWrite: 50 })).toBe(150);
	});
});

describe("computePrefillRate", () => {
	test("divides processed tokens by TTFT seconds", () => {
		expect(computePrefillRate(30658, 68000)).toBeCloseTo(450.8529, 3);
		expect(computePrefillRate(30658, 10330)).toBeCloseTo(2967.86, 1);
	});
	test("rejects invalid inputs", () => {
		expect(computePrefillRate(0, 1000)).toBeUndefined();
		expect(computePrefillRate(100, 0)).toBeUndefined();
		expect(computePrefillRate(Number.NaN, 1000)).toBeUndefined();
	});
});

describe("parsePrefillSnapshots", () => {
	const payload = {
		active_models: {
			models: [
				{
					id: "other-model",
					prefilling: [{ request_id: "other", processed: 100, total: 200, speed: 50, eta: 2, elapsed: 2 }],
				},
				{
					id: "Muse-Glimmer-1.5-30B-INT4-Q4_K",
					prefilling: [
						{ request_id: "warmup", processed: 0, total: 0, speed: 0.0, eta: null, elapsed: 0.002, detail: null },
						{ request_id: "live", processed: 24576, total: 31200, speed: 524.1, eta: 13.2, elapsed: 12.4, detail: null },
						{ request_id: "cached-jump", processed: 62752, total: 64690, speed: 0.0, eta: null, elapsed: 18.3, detail: null },
					],
				},
			],
		},
	};

	test("extracts only the requested model and skips the 0/0 warmup entry", () => {
		const snapshots = parsePrefillSnapshots(payload, "Muse-Glimmer-1.5-30B-INT4-Q4_K");
		expect(snapshots.map((snapshot) => snapshot.requestId)).toEqual(["live", "cached-jump"]);
		expect(snapshots[0]).toMatchObject({ processed: 24576, total: 31200, speed: 524.1, eta: 13.2, elapsedSeconds: 12.4, percent: 79 });
		expect(snapshots[1]).toMatchObject({ percent: 97, speed: 0, eta: undefined });
	});

	test("rejects malformed payloads", () => {
		expect(parsePrefillSnapshots(null, "x")).toEqual([]);
		expect(parsePrefillSnapshots({}, "x")).toEqual([]);
		expect(parsePrefillSnapshots({ active_models: { models: [] } }, "x")).toEqual([]);
		expect(parsePrefillSnapshots(payload, "missing")).toEqual([]);
	});
});

describe("parseLoadingSnapshot", () => {
	test("returns elapsed time for the requested model while it loads", () => {
		const payload = { active_models: { models: [
			{ id: "other", is_loading: true, loading_elapsed_seconds: 8 },
			{ id: "glimmer", is_loading: true, loading_elapsed_seconds: 12.4 },
		] } };
		expect(parseLoadingSnapshot(payload, "glimmer")).toEqual({ elapsedSeconds: 12.4 });
		expect(parseLoadingSnapshot(payload, "missing")).toBeUndefined();
	});

	test("uses a valid server total to calculate a capped estimate", () => {
		const payload = { active_models: { models: [{ id: "glimmer", is_loading: true, loading_elapsed_seconds: 12.4, loading_estimated_seconds: 30 }] } };
		expect(parseLoadingSnapshot(payload, "glimmer")).toEqual({ elapsedSeconds: 12.4, percent: 41 });
		expect(parseLoadingSnapshot({ active_models: { models: [{ id: "glimmer", is_loading: true, loading_elapsed_seconds: 80, loading_estimated_seconds: 30 }] } }, "glimmer")?.percent).toBe(99);
	});

	test("omits estimates when totals or elapsed measurements are invalid", () => {
		for (const loading_estimated_seconds of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			const loading = parseLoadingSnapshot({ active_models: { models: [{ id: "glimmer", is_loading: true, loading_elapsed_seconds: 2, loading_estimated_seconds }] } }, "glimmer");
			expect(loading).toEqual({ elapsedSeconds: 2 });
		}
		expect(parseLoadingSnapshot({ active_models: { models: [{ id: "glimmer", is_loading: true, loading_elapsed_seconds: -1, loading_estimated_seconds: 30 }] } }, "glimmer")).toEqual({ elapsedSeconds: 0 });
		expect(parseLoadingSnapshot({ active_models: { models: [{ id: "glimmer", is_loading: true, loading_estimated_seconds: 30 }] } }, "glimmer")).toEqual({ elapsedSeconds: 0 });
	});
});

describe("parseSplashLoading", () => {
	test("detects model-weight restoration without estimating its percentage", () => {
		expect(parseSplashLoading({ weights: { restoring: true } })).toBe(true);
		expect(parseSplashLoading({ weights: { restoring: false } })).toBe(false);
		expect(parseSplashLoading({})).toBe(false);
	});
});

describe("selectPrefillSnapshot", () => {
	const older: PrefillSnapshot = { requestId: "main", processed: 100, total: 1000, speed: 100, eta: 9, elapsedSeconds: 12, percent: 10 };
	const newer: PrefillSnapshot = { requestId: "subagent", processed: 100, total: 1000, speed: 100, eta: 9, elapsedSeconds: 2, percent: 10 };

	test("prefers the tracked request once locked and sticks to it when absent", () => {
		expect(selectPrefillSnapshot([newer, older], "main")).toBe(older);
		expect(selectPrefillSnapshot([older], "gone")).toBeUndefined();
	});


	test("before tracking, prefers the earliest started request", () => {
		expect(selectPrefillSnapshot([newer, older], undefined)).toBe(older);
		expect(selectPrefillSnapshot([], undefined)).toBeUndefined();
	});

	test("excludes requests older than the turn, including a stale tracked id", () => {
		const otherSession: PrefillSnapshot = { requestId: "other", processed: 100, total: 1000, speed: 100, eta: 9, elapsedSeconds: 120, percent: 10 };
		expect(selectPrefillSnapshot([otherSession, newer], undefined, 14)).toBe(newer);
		expect(selectPrefillSnapshot([otherSession, newer], "other", 14)).toBeUndefined();
		expect(selectPrefillSnapshot([otherSession], undefined, 14)).toBeUndefined();
	});
});

describe("parseGeneratingSnapshots", () => {
	const payload = {
		active_models: {
			models: [
				{ id: "other", generating: [{ request_id: "other", generated_tokens: 10, tokens_per_second: 5, elapsed_seconds: 2 }] },
				{
					id: "glimmer",
					generating: [
						{ request_id: "live", elapsed_seconds: 2.146, generated_tokens: 58, tokens_per_second: 27.024, last_activity_age_seconds: 0.044, prompt_tokens: 137135, max_tokens: 32768 },
						{ request_id: "bad", generated_tokens: -1, tokens_per_second: 10, elapsed_seconds: 1 },
						{ request_id: "missing", generated_tokens: 3, elapsed_seconds: 1 },
					],
				},
			],
		},
	};

	test("extracts only the requested model and skips malformed entries", () => {
		expect(parseGeneratingSnapshots(payload, "glimmer")).toEqual([{ requestId: "live", generatedTokens: 58, tokensPerSecond: 27.024, elapsedSeconds: 2.146 }]);
		expect(parseGeneratingSnapshots(payload, "missing")).toEqual([]);
		expect(parseGeneratingSnapshots(null, "glimmer")).toEqual([]);
		expect(parseGeneratingSnapshots({ active_models: { models: [] } }, "glimmer")).toEqual([]);
	});
});

describe("selectGeneratingSnapshot", () => {
	const older = { requestId: "main", generatedTokens: 500, tokensPerSecond: 50, elapsedSeconds: 12 };
	const newer = { requestId: "subagent", generatedTokens: 10, tokensPerSecond: 50, elapsedSeconds: 2 };

	test("prefers the tracked request once locked, else the earliest started", () => {
		expect(selectGeneratingSnapshot([newer, older], "main")).toBe(older);
		expect(selectGeneratingSnapshot([newer, older], undefined)).toBe(older);
		expect(selectGeneratingSnapshot([], undefined)).toBeUndefined();
	});

	test("excludes requests older than the turn, including a stale tracked id", () => {
		const otherSession = { requestId: "other", generatedTokens: 9000, tokensPerSecond: 60, elapsedSeconds: 300 };
		expect(selectGeneratingSnapshot([otherSession, newer], undefined, 14)).toBe(newer);
		expect(selectGeneratingSnapshot([otherSession, newer], "other", 14)).toBeUndefined();
		expect(selectGeneratingSnapshot([otherSession], undefined, 14)).toBeUndefined();
	});
});

describe("normalizeOmlxBaseUrl", () => {
	test("accepts the server root and strips a provider /v1 suffix", () => {
		expect(normalizeServerBaseUrl("http://127.0.0.1:8584")).toBe("http://127.0.0.1:8584");
		expect(normalizeServerBaseUrl("http://127.0.0.1:8584/v1")).toBe("http://127.0.0.1:8584");
		expect(normalizeServerBaseUrl("http://127.0.0.1:8584/v1/")).toBe("http://127.0.0.1:8584");
	});

	test("rejects empty and non-HTTP values", () => {
		expect(normalizeServerBaseUrl("")).toBeUndefined();
		expect(normalizeServerBaseUrl("ftp://127.0.0.1:8584")).toBeUndefined();
		expect(normalizeServerBaseUrl("not a url")).toBeUndefined();
	});
});

describe("formatting", () => {
	test("liveStatsText includes rate and ETA only when the terminal is wide enough", () => {
		const snapshot: PrefillSnapshot = { requestId: "live", processed: 24576, total: 31200, speed: 524, eta: 13, elapsedSeconds: 12, percent: 79 };
		expect(liveStatsText(snapshot, 120)).toBe("24.6k / 31.2k tok · 12s · 524 tok/s · 13s left");
		expect(liveStatsText(snapshot, 71)).toBe("24.6k / 31.2k tok · 12s · 524 tok/s");
		expect(liveStatsText(snapshot, 40)).toBe("24.6k / 31.2k tok · 12s");
	});

	test("liveStatsText omits rate and ETA for cached jumps", () => {
		const snapshot: PrefillSnapshot = { requestId: "jump", processed: 62752, total: 64690, speed: 0, eta: undefined, elapsedSeconds: 18.3, percent: 97 };
		expect(liveStatsText(snapshot, 120)).toBe("62.8k / 64.7k tok · 18s");
	});

	test("formatClockDuration matches the dashboard clock format", () => {
		expect(formatClockDuration(999.6)).toBe("1s");
		expect(formatClockDuration(12_400)).toBe("12s");
		expect(formatClockDuration(59_900)).toBe("59s");
		expect(formatClockDuration(60_000)).toBe("1m 0s");
		expect(formatClockDuration(212_000)).toBe("3m 32s");
		expect(formatClockDuration(124_000)).toBe("2m 4s");
		expect(formatClockDuration(-5)).toBe("0ms");
	});

	test("layoutDecodingRow and layoutDoneRow", () => {
		expect(segmentsToText(layoutDecodingRow(426))).toBe("● first token 426ms · decoding…");
		expect(segmentsToText(layoutDecodingRow(971, { generatedTokens: 527, tokensPerSecond: 54.4 }))).toBe("● first token 971ms · decoding… · 54 tok/s · 527 tok");
		expect(segmentsToText(layoutDecodingRow(971, { generatedTokens: 3, tokensPerSecond: 0 }))).toBe("● first token 971ms · decoding… · 3 tok");
		expect(segmentsToText(layoutDecodingRow(971, { generatedTokens: 0, tokensPerSecond: 0 }))).toBe("● first token 971ms · decoding…");
		expect(segmentsToText(layoutDoneRow({ ttftMs: 10330, processed: 34, rate: 3.29, cacheRead: 30624 }))).toBe("✓ prefill 34 tok in 10.3s · 3 tok/s · 30,624 cached");
		expect(segmentsToText(layoutDoneRow({ ttftMs: 68000, processed: 30658, rate: 450.85, cacheRead: 0 }))).toBe("✓ prefill 30,658 tok in 68.0s · 451 tok/s");
		expect(formatRate(2967.2)).toBe("2,967 tok/s");
		expect(formatTokens(30658)).toBe("30,658");
	});
});
