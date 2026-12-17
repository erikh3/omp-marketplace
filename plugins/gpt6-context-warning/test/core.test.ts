import { describe, expect, test } from "bun:test";

import {
	formatRow,
	initialCrossingState,
	isValidSample,
	modelIdMatchesGpt6,
	onAgentStart,
	onReset,
	onSettledCompletion,
	resolveConfig,
	type CrossingState,
} from "../src/core.ts";

const DEFAULTS = { enabled: true, thresholdTokens: 272_000 };

function state(overrides: Partial<CrossingState> = {}): CrossingState {
	return { ...initialCrossingState(), ...overrides };
}

describe("modelIdMatchesGpt6", () => {
	test("accepts bare and versioned GPT-6 ids", () => {
		expect(modelIdMatchesGpt6("gpt-6")).toBe(true);
		expect(modelIdMatchesGpt6("gpt-6.1")).toBe(true);
		expect(modelIdMatchesGpt6("gpt-6.10")).toBe(true);
		expect(modelIdMatchesGpt6("GPT-6.1")).toBe(true);
	});

	test("accepts nonempty gpt-6- variants", () => {
		expect(modelIdMatchesGpt6("gpt-6-mini")).toBe(true);
		expect(modelIdMatchesGpt6("gpt-6.1-sol")).toBe(true);
		expect(modelIdMatchesGpt6("gpt-6-x")).toBe(true);
	});

	test("accepts provider-prefixed ids", () => {
		expect(modelIdMatchesGpt6("hai-openai/gpt-6.1-sol")).toBe(true);
		expect(modelIdMatchesGpt6("proxy/openai/gpt-6.1-sol")).toBe(true);
		expect(modelIdMatchesGpt6("openai.gpt-6.1-sol")).toBe(true);
	});

	test("rejects lookalikes and non-GPT-6 families", () => {
		expect(modelIdMatchesGpt6("gpt-60")).toBe(false);
		expect(modelIdMatchesGpt6("gpt-60.1")).toBe(false);
		expect(modelIdMatchesGpt6("gpt-5")).toBe(false);
		expect(modelIdMatchesGpt6("gpt-5.2")).toBe(false);
		expect(modelIdMatchesGpt6("my-gpt-6")).toBe(false);
		expect(modelIdMatchesGpt6("gpt-6x")).toBe(false);
		expect(modelIdMatchesGpt6("gemini-2.5-pro")).toBe(false);
		expect(modelIdMatchesGpt6("claude-sonnet-4.5")).toBe(false);
	});

	test("an openai prefix is removed case-insensitively", () => {
		expect(modelIdMatchesGpt6("OPENAI.gpt-6.1-sol")).toBe(true);
		expect(modelIdMatchesGpt6("OpenAi.gpt-6")).toBe(true);
	});

	test("prefix removal does not create a substring match", () => {
		expect(modelIdMatchesGpt6("notopenai.gpt-6.1")).toBe(false);
		expect(modelIdMatchesGpt6("reopenai.gpt-6")).toBe(false);
	});

	test("a trailing separator with no final component is rejected", () => {
		expect(modelIdMatchesGpt6("gpt-6/")).toBe(false);
		expect(modelIdMatchesGpt6("openai:")).toBe(false);
	});

	test("a colon-separated id with a valid model is accepted", () => {
		expect(modelIdMatchesGpt6("openai:gpt-6.1-sol")).toBe(true);
		expect(modelIdMatchesGpt6("proxy:openai:gpt-6.1-sol")).toBe(true);
	});

	test("an unresolved alias and an unhyphenated digit are rejected", () => {
		expect(modelIdMatchesGpt6("@default")).toBe(false);
		expect(modelIdMatchesGpt6("gpt60")).toBe(false);
	});
});

describe("resolveConfig", () => {
	test("missing values use the declared defaults", () => {
		expect(resolveConfig(DEFAULTS, {})).toEqual({ enabled: true, thresholdTokens: 272_000 });
	});

	test("a present boolean and positive integer are used", () => {
		expect(resolveConfig(DEFAULTS, { enabled: false, thresholdTokens: 272_000 })).toEqual({ enabled: false, thresholdTokens: 272_000 });
	});

	test("a non-boolean enabled is invalid, not a fallback", () => {
		expect(resolveConfig(DEFAULTS, { enabled: null })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { enabled: "true" })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { enabled: 1 })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { enabled: "false" })).toBeUndefined();
	});

	test("fractional, non-finite, nonpositive, and unsafe thresholds are invalid", () => {
		expect(resolveConfig(DEFAULTS, { thresholdTokens: 272_000.5 })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { thresholdTokens: Number.NaN })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { thresholdTokens: Number.POSITIVE_INFINITY })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { thresholdTokens: Number.NEGATIVE_INFINITY })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { thresholdTokens: 0 })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { thresholdTokens: -1 })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { thresholdTokens: Number.MAX_SAFE_INTEGER + 1 })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { thresholdTokens: "272000" })).toBeUndefined();
		expect(resolveConfig(DEFAULTS, { thresholdTokens: null })).toBeUndefined();
	});
});

describe("isValidSample", () => {
	test("finite nonnegative safe integers are valid, including zero", () => {
		expect(isValidSample(0)).toBe(true);
		expect(isValidSample(272_000)).toBe(true);
	});

	test("missing, wrong-type, negative, fractional, and unsafe values are unknown", () => {
		expect(isValidSample(undefined)).toBe(false);
		expect(isValidSample(null)).toBe(false);
		expect(isValidSample("272000")).toBe(false);
		expect(isValidSample(-1)).toBe(false);
		expect(isValidSample(272_000.5)).toBe(false);
		expect(isValidSample(Number.NaN)).toBe(false);
		expect(isValidSample(Number.POSITIVE_INFINITY)).toBe(false);
		expect(isValidSample(Number.NEGATIVE_INFINITY)).toBe(false);
		expect(isValidSample(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
	});

	test("the largest safe integer is a valid sample", () => {
		expect(isValidSample(Number.MAX_SAFE_INTEGER)).toBe(true);
	});
});

describe("crossing transitions", () => {
	test("a valid sample at the threshold shows one row", () => {
		const result = onSettledCompletion(state(), { sample: { tokens: 272_000 }, thresholdTokens: 272_000 });
		expect(result.transition).toBe("show");
		expect(result.state.visible).toBe(true);
		expect(result.state.aboveThreshold).toBe(true);
		expect(result.state.lastValidTokens).toBe(272_000);
	});

	test("a jump from below to above shows one row at the settled end", () => {
		const below = onSettledCompletion(state(), { sample: { tokens: 200_000 }, thresholdTokens: 272_000 });
		expect(below.transition).toBe("remove");
		expect(below.state.visible).toBe(false);
		const above = onSettledCompletion(below.state, { sample: { tokens: 300_000 }, thresholdTokens: 272_000 });
		expect(above.transition).toBe("show");
		expect(above.state.visible).toBe(true);
	});

	test("a retained above-threshold sample updates the same row without stacking", () => {
		const first = onSettledCompletion(state(), { sample: { tokens: 272_000 }, thresholdTokens: 272_000 });
		const second = onSettledCompletion(first.state, { sample: { tokens: 290_000 }, thresholdTokens: 272_000 });
		expect(second.transition).toBe("update");
		expect(second.state.visible).toBe(true);
		expect(second.state.lastValidTokens).toBe(290_000);
	});

	test("272000, 290000, 300000 on settled turns update the same keyed row", () => {
		const first = onSettledCompletion(state(), { sample: { tokens: 272_000 }, thresholdTokens: 272_000 });
		const second = onSettledCompletion(first.state, { sample: { tokens: 290_000 }, thresholdTokens: 272_000 });
		const third = onSettledCompletion(second.state, { sample: { tokens: 300_000 }, thresholdTokens: 272_000 });
		expect(first.transition).toBe("show");
		expect(second.transition).toBe("update");
		expect(third.transition).toBe("update");
		expect(third.state.lastValidTokens).toBe(300_000);
	});

	test("a below-threshold sample removes the row and clears the latch", () => {
		const above = onSettledCompletion(state(), { sample: { tokens: 272_000 }, thresholdTokens: 272_000 });
		const below = onSettledCompletion(above.state, { sample: { tokens: 271_999 }, thresholdTokens: 272_000 });
		expect(below.transition).toBe("remove");
		expect(below.state.visible).toBe(false);
		expect(below.state.aboveThreshold).toBe(false);
	});

	test("a sample one token above the threshold shows the row", () => {
		const result = onSettledCompletion(state(), { sample: { tokens: 272_001 }, thresholdTokens: 272_000 });
		expect(result.transition).toBe("show");
		expect(result.state.visible).toBe(true);
	});

	test("an unknown sample preserves the latch and last valid sample and shows nothing", () => {
		const above = onSettledCompletion(state(), { sample: { tokens: 272_000 }, thresholdTokens: 272_000 });
		const unknown = onSettledCompletion(above.state, { sample: undefined, thresholdTokens: 272_000 });
		expect(unknown.transition).toBe("none");
		expect(unknown.state.visible).toBe(false);
		expect(unknown.state.lastValidTokens).toBe(272_000);
		expect(unknown.state.aboveThreshold).toBe(true);
	});

	test("an unknown sample does not re-arm the crossing state", () => {
		const unknown = onSettledCompletion(state({ aboveThreshold: true, lastValidTokens: 272_000, visible: false }), {
			sample: undefined,
			thresholdTokens: 272_000,
		});
		expect(unknown.transition).toBe("none");
		expect(unknown.state.visible).toBe(false);
	});

	test("agent_start hides the row but retains the latch and last valid sample", () => {
		const above = onSettledCompletion(state(), { sample: { tokens: 272_000 }, thresholdTokens: 272_000 });
		const started = onAgentStart(above.state);
		expect(started.visible).toBe(false);
		expect(started.aboveThreshold).toBe(true);
		expect(started.lastValidTokens).toBe(272_000);
	});

	test("onReset clears the latch and the sample", () => {
		const reset = onReset();
		expect(reset).toEqual(initialCrossingState());
		expect(reset.visible).toBe(false);
		expect(reset.aboveThreshold).toBe(false);
	});
});

describe("formatRow", () => {
	test("formats both values as comma-separated decimals at the defaults", () => {
		expect(formatRow(272_000, 272_000)).toBe("GPT-6 context warning: ~272,000 tokens >= 272,000. Consider /compact.");
	});

	test("keeps the warning label and token estimate at the beginning", () => {
		const row = formatRow(300_000, 272_000);
		expect(row.startsWith("GPT-6 context warning: ~300,000 tokens >= 272,000.")).toBe(true);
	});
});