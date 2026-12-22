import { describe, expect, test } from "bun:test";

import {
	computePrefillRate,
	estimatePercent,
	formatBar,
	formatDoneRow,
	formatLiveRow,
	formatRate,
	formatTokens,
	isOmlxModel,
	processedTokens,
	RateLearner,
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

describe("estimatePercent", () => {
	test("estimates from elapsed time and learned rate", () => {
		expect(estimatePercent(5000, 1000, 20000)).toBe(25);
	});
	test("caps at 99 until first token", () => {
		expect(estimatePercent(60000, 1000, 20000)).toBe(99);
	});
	test("undefined without a learned rate or prompt size", () => {
		expect(estimatePercent(5000, undefined, 20000)).toBeUndefined();
		expect(estimatePercent(5000, 1000, undefined)).toBeUndefined();
		expect(estimatePercent(5000, 1000, 0)).toBeUndefined();
	});
});

describe("formatting", () => {
	test("formatBar fills proportionally", () => {
		expect(formatBar(0, 8)).toBe("░░░░░░░░");
		expect(formatBar(50, 8)).toBe("████░░░░");
		expect(formatBar(100, 8)).toBe("████████");
		expect(formatBar(200, 8)).toBe("████████");
	});
	test("formatLiveRow with and without estimate", () => {
		expect(formatLiveRow({ elapsedMs: 12300, totalTokens: 30658, percent: 42 })).toBe("omlx prefill 12.3s · ███████░░░░░░░░░ 42% est.");
		expect(formatLiveRow({ elapsedMs: 12300, totalTokens: 30658, percent: undefined })).toBe("omlx prefill 12.3s · ~30,658 tok");
		expect(formatLiveRow({ elapsedMs: 850, totalTokens: undefined, percent: undefined })).toBe("omlx prefill 850ms");
	});
	test("formatDoneRow reports rate and cache reads", () => {
		expect(formatDoneRow({ ttftMs: 10330, processed: 34, rate: 3.29, cacheRead: 30624 })).toBe("omlx prefill 34 tok in 10.3s · 3 tok/s · 30,624 cached");
		expect(formatDoneRow({ ttftMs: 68000, processed: 30658, rate: 450.85, cacheRead: 0 })).toBe("omlx prefill 30,658 tok in 68.0s · 451 tok/s");
		expect(formatRate(2967.2)).toBe("2,967 tok/s");
		expect(formatTokens(30658)).toBe("30,658");
	});
});

describe("RateLearner", () => {
	test("keeps the last completed rate per model", () => {
		const learner = new RateLearner();
		expect(learner.get("omlx/a")).toBeUndefined();
		learner.update("omlx/a", 1000);
		learner.update("omlx/a", 2000);
		learner.update("omlx/b", 500);
		expect(learner.get("omlx/a")).toBe(2000);
		expect(learner.get("omlx/b")).toBe(500);
		learner.update("omlx/a", Number.NaN);
		expect(learner.get("omlx/a")).toBe(2000);
	});
});
