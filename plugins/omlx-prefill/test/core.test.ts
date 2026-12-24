import { describe, expect, test } from "bun:test";

import {
	computePrefillRate,
	formatBar,
	formatDoneRow,
	formatLiveRow,
	formatRate,
	formatShortTokens,
	formatTokens,
	isOmlxModel,
	normalizeOmlxBaseUrl,
	parsePrefillSnapshots,
	processedTokens,
	selectPrefillSnapshot,
	type PrefillSnapshot,
} from "../src/core.ts";

describe("isOmlxModel", () => {
	test("accepts omlx only", () => {
		expect(isOmlxModel({ id: "Qwen4-35B-A3B-UD-Q4_K_M", provider: "omlx" })).toBe(true);
		expect(isOmlxModel({ id: "mlx-community/Muse-Glimmer-1.5-30B-MLX-4bit", provider: "omlx" })).toBe(true);
		expect(isOmlxModel({ id: "gpt-6.1-terra", provider: "hai-openai" })).toBe(false);
		expect(isOmlxModel({ id: "mlx-community/Muse-Glimmer-1.5-30B-MLX-4bit", provider: "splash" })).toBe(false);
		expect(isOmlxModel(undefined)).toBe(false);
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

describe("selectPrefillSnapshot", () => {
	const older: PrefillSnapshot = { requestId: "main", processed: 100, total: 1000, speed: 100, eta: 9, elapsedSeconds: 12, percent: 10 };
	const newer: PrefillSnapshot = { requestId: "subagent", processed: 100, total: 1000, speed: 100, eta: 9, elapsedSeconds: 2, percent: 10 };

	test("prefers the tracked request once locked", () => {
		expect(selectPrefillSnapshot([newer, older], "main")).toBe(older);
		expect(selectPrefillSnapshot([older], "gone")).toBe(older);
	});

	test("before tracking, prefers the earliest started request", () => {
		expect(selectPrefillSnapshot([newer, older], undefined)).toBe(older);
		expect(selectPrefillSnapshot([], undefined)).toBeUndefined();
	});
});

describe("normalizeOmlxBaseUrl", () => {
	test("accepts the server root and strips a provider /v1 suffix", () => {
		expect(normalizeOmlxBaseUrl("http://127.0.0.1:8584")).toBe("http://127.0.0.1:8584");
		expect(normalizeOmlxBaseUrl("http://127.0.0.1:8584/v1")).toBe("http://127.0.0.1:8584");
		expect(normalizeOmlxBaseUrl("http://127.0.0.1:8584/v1/")).toBe("http://127.0.0.1:8584");
	});

	test("rejects empty and non-HTTP values", () => {
		expect(normalizeOmlxBaseUrl("")).toBeUndefined();
		expect(normalizeOmlxBaseUrl("ftp://127.0.0.1:8584")).toBeUndefined();
		expect(normalizeOmlxBaseUrl("not a url")).toBeUndefined();
	});
});

describe("formatting", () => {
	test("formatBar fills proportionally", () => {
		expect(formatBar(0, 8)).toBe("░░░░░░░░");
		expect(formatBar(50, 8)).toBe("████░░░░");
		expect(formatBar(100, 8)).toBe("████████");
		expect(formatBar(200, 8)).toBe("████████");
	});

	test("formatShortTokens compacts thousands", () => {
		expect(formatShortTokens(233)).toBe("233");
		expect(formatShortTokens(24576)).toBe("24.6k");
		expect(formatShortTokens(31200)).toBe("31.2k");
		expect(formatShortTokens(96096)).toBe("96.1k");
	});

	test("formatLiveRow uses the server snapshot when present", () => {
		const snapshot: PrefillSnapshot = { requestId: "live", processed: 24576, total: 31200, speed: 524, eta: 13, elapsedSeconds: 12, percent: 79 };
		expect(formatLiveRow({ elapsedMs: 12000, snapshot })).toBe("omlx prefill █████████████░░░ 79% · 24.6k / 31.2k tok · 12.0s · 524 tok/s · 13.0s left");
	});

	test("formatLiveRow omits rate and ETA for cached jumps, falls back to elapsed only without a snapshot", () => {
		const snapshot: PrefillSnapshot = { requestId: "jump", processed: 62752, total: 64690, speed: 0, eta: undefined, elapsedSeconds: 18.3, percent: 97 };
		expect(formatLiveRow({ elapsedMs: 18300, snapshot })).toBe("omlx prefill ████████████████ 97% · 62.8k / 64.7k tok · 18.3s");
		expect(formatLiveRow({ elapsedMs: 850, snapshot: undefined })).toBe("omlx prefill 850ms");
	});

	test("formatDoneRow reports rate and cache reads", () => {
		expect(formatDoneRow({ ttftMs: 10330, processed: 34, rate: 3.29, cacheRead: 30624 })).toBe("omlx prefill 34 tok in 10.3s · 3 tok/s · 30,624 cached");
		expect(formatDoneRow({ ttftMs: 68000, processed: 30658, rate: 450.85, cacheRead: 0 })).toBe("omlx prefill 30,658 tok in 68.0s · 451 tok/s");
		expect(formatRate(2967.2)).toBe("2,967 tok/s");
		expect(formatTokens(30658)).toBe("30,658");
	});
});
