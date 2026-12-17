export interface ContextWarningConfig {
	enabled: boolean;
	thresholdTokens: number;
}

export interface ModelIdentity {
	id: string;
	provider: string;
}

export interface ContextSample {
	tokens: number;
}

export interface ManifestDefaults {
	enabled: boolean;
	thresholdTokens: number;
}

export function resolveConfig(defaults: ManifestDefaults, stored: Record<string, unknown>): ContextWarningConfig | undefined {
	const enabled = resolveEnabled(stored["enabled"], defaults.enabled);
	if (enabled === undefined) return undefined;
	const thresholdTokens = resolveThreshold(stored["thresholdTokens"], defaults.thresholdTokens);
	if (thresholdTokens === undefined) return undefined;
	return { enabled, thresholdTokens };
}

function resolveEnabled(value: unknown, fallback: boolean): boolean | undefined {
	if (value === undefined) return fallback;
	if (typeof value === "boolean") return value;
	return undefined;
}

function resolveThreshold(value: unknown, fallback: number): number | undefined {
	if (value === undefined) return fallback;
	if (typeof value !== "number" || value < 1 || !Number.isSafeInteger(value)) return undefined;
	return value;
}

export function modelIdMatchesGpt6(modelId: string): boolean {
	const separator = Math.max(modelId.lastIndexOf("/"), modelId.lastIndexOf(":"));
	const base = separator === -1 ? modelId : modelId.slice(separator + 1);
	const candidate = /^openai\./i.test(base) ? base.slice("openai.".length) : base;
	return /^gpt-6(?:\.[0-9]+)?(?:-[a-z0-9][a-z0-9._-]*)?$/i.test(candidate);
}

export interface CrossingState {
	lastValidTokens: number | undefined;
	aboveThreshold: boolean;
	visible: boolean;
}

export interface SettledTurn {
	sample: ContextSample | undefined;
	thresholdTokens: number | undefined;
}

export type Transition = "show" | "update" | "remove" | "none";

export function isValidSample(value: unknown): value is number {
	return typeof value === "number" && value >= 0 && Number.isSafeInteger(value);
}

export function initialCrossingState(): CrossingState {
	return { lastValidTokens: undefined, aboveThreshold: false, visible: false };
}

export function onAgentStart(state: CrossingState): CrossingState {
	return { ...state, visible: false };
}

export function onSettledCompletion(state: CrossingState, turn: SettledTurn): { state: CrossingState; transition: Transition } {
	const { sample, thresholdTokens } = turn;
	if (sample === undefined || !isValidSample(sample.tokens)) {
		return { state: { ...state, visible: false }, transition: "none" };
	}
	if (thresholdTokens === undefined) {
		return { state: { ...state, visible: false }, transition: "none" };
	}
	if (sample.tokens < thresholdTokens) {
		return { state: { ...state, lastValidTokens: sample.tokens, aboveThreshold: false, visible: false }, transition: "remove" };
	}
	return {
		state: { lastValidTokens: sample.tokens, aboveThreshold: true, visible: true },
		transition: state.visible ? "update" : "show",
	};
}

export function onReset(): CrossingState {
	return { lastValidTokens: undefined, aboveThreshold: false, visible: false };
}

export function formatRow(tokens: number, thresholdTokens: number): string {
	return `GPT-6 context warning: ~${tokens.toLocaleString("en-US")} tokens >= ${thresholdTokens.toLocaleString("en-US")}. Consider /compact.`;
}