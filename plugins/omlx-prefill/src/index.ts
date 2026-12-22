import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { getPluginSettings } from "@oh-my-pi/pi-coding-agent/extensibility/plugins";
import manifest from "../package.json";

import {
	computePrefillRate,
	estimatePercent,
	formatDoneRow,
	formatDuration,
	formatLiveRow,
	isOmlxModel,
	modelKey,
	processedTokens,
	RateLearner,
	type ModelIdentity,
	type UsageBuckets,
} from "./core.ts";

const WIDGET_KEY = "omlx-prefill";
const TICK_MS = 200;

type Phase = "idle" | "prefill" | "decode";

interface TurnState {
	startMs: number;
	firstTokenMs: number | undefined;
	totalTokens: number | undefined;
	phase: Phase;
	model: ModelIdentity;
}

function usageOf(message: unknown): UsageBuckets | undefined {
	if (typeof message !== "object" || message === null || !("role" in message) || message.role !== "assistant") return undefined;
	if (!("usage" in message)) return undefined;
	const usage = message.usage;
	if (typeof usage !== "object" || usage === null) return undefined;
	if (!("input" in usage) || !("cacheRead" in usage) || !("cacheWrite" in usage) || !("output" in usage)) return undefined;
	if (typeof usage.input !== "number" || typeof usage.cacheRead !== "number" || typeof usage.cacheWrite !== "number" || typeof usage.output !== "number") return undefined;
	return { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite };
}

export default function omlxPrefill(pi: ExtensionAPI): void {
	let enabled = manifest.omp.settings.enabled.default;
	let turn: TurnState | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let lastCtx: ExtensionContext | undefined;
	const learner = new RateLearner();

	function eligible(ctx: ExtensionContext): boolean {
		return ctx.agent.kind === "main" && ctx.hasUI && ctx.mode === "tui";
	}

	function clear(ctx: ExtensionContext): void {
		stopTimer();
		turn = undefined;
		if (eligible(ctx)) ctx.ui.setWidget(WIDGET_KEY, undefined);
	}

	function show(ctx: ExtensionContext, line: string): void {
		lastCtx = ctx;
		ctx.ui.setWidget(WIDGET_KEY, () => ({ render: (_width: number) => [line] }), { placement: "belowEditor" });
	}

	function stopTimer(): void {
		if (timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	}

	function refreshLive(ctx: ExtensionContext): void {
		if (turn === undefined || turn.phase !== "prefill") return;
		lastCtx = ctx;
		const elapsedMs = Date.now() - turn.startMs;
		const percent = estimatePercent(elapsedMs, learner.get(modelKey(turn.model)), turn.totalTokens);
		show(ctx, formatLiveRow({ elapsedMs, totalTokens: turn.totalTokens, percent }));
	}

	function startTimer(): void {
		stopTimer();
		timer = setInterval(() => { if (lastCtx !== undefined) refreshLive(lastCtx); }, TICK_MS);
	}

	pi.on("session_start", async (_event, ctx) => {
		enabled = manifest.omp.settings.enabled.default;
		clear(ctx);
		const stored = await getPluginSettings("omlx-prefill", ctx.cwd);
		if (typeof stored["enabled"] === "boolean") enabled = stored["enabled"];
		if (!enabled) clear(ctx);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		stopTimer();
		turn = undefined;
		if (eligible(ctx)) ctx.ui.setWidget(WIDGET_KEY, undefined);
	});

	pi.on("turn_start", (_event, ctx) => {
		const model = ctx.models.current();
		if (!enabled || !eligible(ctx) || !isOmlxModel(model)) {
			clear(ctx);
			return;
		}
		turn = { startMs: Date.now(), firstTokenMs: undefined, totalTokens: ctx.getContextUsage()?.tokens, phase: "prefill", model };
		refreshLive(ctx);
		startTimer();
	});

	pi.on("message_update", (_event, ctx) => {
		if (turn === undefined || turn.phase !== "prefill" || !eligible(ctx)) return;
		turn.firstTokenMs = Date.now();
		turn.phase = "decode";
		stopTimer();
		show(ctx, `omlx first token ${formatDuration(turn.firstTokenMs - turn.startMs)} · decoding…`);
	});

	pi.on("turn_end", (event, ctx) => {
		if (turn === undefined || turn.phase === "idle" || !eligible(ctx)) return;
		const usage = usageOf(event.message);
		const doneTurn = turn;
		turn = undefined;
		stopTimer();
		if (usage === undefined || doneTurn.firstTokenMs === undefined) {
			if (eligible(ctx)) ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		const ttftMs = doneTurn.firstTokenMs - doneTurn.startMs;
		const processed = processedTokens(usage);
		const rate = computePrefillRate(processed, ttftMs);
		if (rate !== undefined) learner.update(modelKey(doneTurn.model), rate);
		show(ctx, formatDoneRow({ ttftMs, processed, rate, cacheRead: usage.cacheRead }));
	});
}
