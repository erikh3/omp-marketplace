import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { getPluginSettings } from "@oh-my-pi/pi-coding-agent/extensibility/plugins";
import manifest from "../package.json";

import {
	formatRow,
	initialCrossingState,
	modelIdMatchesGpt6,
	onAgentStart,
	onReset,
	onSettledCompletion,
	resolveConfig,
	type ContextSample,
	type CrossingState,
	type ModelIdentity,
} from "./core.ts";

const WIDGET_KEY = "gpt6-context-warning";
const defaults = {
	enabled: manifest.omp.settings.enabled.default,
	thresholdTokens: manifest.omp.settings.thresholdTokens.default,
};

interface PluginState {
	config: { enabled: boolean; thresholdTokens: number } | undefined;
	identity: ModelIdentity | undefined;
	crossing: CrossingState;
	rememberedCwd: string | undefined;
}

export default function gpt6ContextWarning(pi: ExtensionAPI): void {
	let plugin: PluginState = { config: undefined, identity: undefined, crossing: initialCrossingState(), rememberedCwd: undefined };

	function eligible(ctx: ExtensionContext): boolean {
		return ctx.agent.kind === "main" && ctx.hasUI && ctx.mode === "tui";
	}

	function liveIdentity(ctx: ExtensionContext): ModelIdentity | undefined {
		const model = ctx.models.current();
		return model ? { id: model.id, provider: model.provider } : undefined;
	}

	function currentSample(ctx: ExtensionContext): ContextSample | undefined {
		const usage = ctx.getContextUsage();
		if (!usage || typeof usage.tokens !== "number") return undefined;
		return { tokens: usage.tokens };
	}

	function clearRow(ctx: ExtensionContext): void {
		if (eligible(ctx)) ctx.ui.setWidget(WIDGET_KEY, undefined);
	}

	function showRow(ctx: ExtensionContext, tokens: number, thresholdTokens: number): void {
		const row = formatRow(tokens, thresholdTokens);
		ctx.ui.setWidget(WIDGET_KEY, () => ({
			render: (_width: number): readonly string[] => [ctx.ui.theme.fg("warning", row)],
		}), { placement: "belowEditor" });
	}

	function sameIdentity(a: ModelIdentity | undefined, b: ModelIdentity | undefined): boolean {
		if (a === undefined || b === undefined) return a === b;
		return a.id === b.id && a.provider === b.provider;
	}

	/**
	 * Compare the full live model/provider identity. A detected change, including a
	 * transition to or from an unresolved model, clears the row and the latch.
	 */
	function syncIdentity(ctx: ExtensionContext): ModelIdentity | undefined {
		const live = liveIdentity(ctx);
		if (!sameIdentity(live, plugin.identity)) {
			plugin.crossing = onReset();
			clearRow(ctx);
		}
		plugin.identity = live;
		return plugin.identity;
	}

	/**
	 * Load the settings for the current cwd. The row and the crossing state are
	 * cleared immediately, before the asynchronous settings read, so an old-session
	 * row never outlives the boundary that starts the reload.
	 */
	async function initialize(ctx: ExtensionContext): Promise<void> {
		plugin.config = undefined;
		plugin.crossing = onReset();
		plugin.identity = liveIdentity(ctx);
		plugin.rememberedCwd = ctx.cwd;
		clearRow(ctx);
		const stored = await getPluginSettings("gpt6-context-warning", ctx.cwd);
		plugin.config = resolveConfig(defaults, stored);
	}

	function refresh(ctx: ExtensionContext): void {
		if (plugin.config === undefined || !plugin.config.enabled) {
			plugin.crossing = onReset();
			clearRow(ctx);
			return;
		}
		if (!eligible(ctx)) {
			clearRow(ctx);
			return;
		}
		const identity = syncIdentity(ctx);
		if (identity === undefined || !modelIdMatchesGpt6(identity.id)) {
			plugin.crossing = onReset();
			clearRow(ctx);
			return;
		}
		const sample = currentSample(ctx);
		const result = onSettledCompletion(plugin.crossing, { sample, thresholdTokens: plugin.config.thresholdTokens });
		plugin.crossing = result.state;
		if (result.state.visible && result.state.lastValidTokens !== undefined) {
			showRow(ctx, result.state.lastValidTokens, plugin.config.thresholdTokens);
		} else {
			clearRow(ctx);
		}
	}

	function hideForActiveTurn(ctx: ExtensionContext): void {
		syncIdentity(ctx);
		plugin.crossing = onAgentStart(plugin.crossing);
		clearRow(ctx);
	}

	function resetWithoutEmit(ctx: ExtensionContext): void {
		syncIdentity(ctx);
		plugin.crossing = onReset();
		clearRow(ctx);
	}

	pi.on("session_start", async (_event, ctx) => {
		await initialize(ctx);
	});

	pi.on("session_switch", async (_event, ctx) => {
		await initialize(ctx);
	});

	pi.on("session_clear", (_event, ctx) => resetWithoutEmit(ctx));
	pi.on("session_branch", (_event, ctx) => resetWithoutEmit(ctx));
	pi.on("session_tree", (_event, ctx) => resetWithoutEmit(ctx));
	pi.on("session_compact", (_event, ctx) => resetWithoutEmit(ctx));
	pi.on("session_before_compact", (_event, ctx) => resetWithoutEmit(ctx));
	pi.on("session_shutdown", (_event, ctx) => {
		plugin.config = undefined;
		plugin.identity = undefined;
		plugin.crossing = onReset();
		plugin.rememberedCwd = undefined;
		clearRow(ctx);
	});

	pi.on("auto_compaction_start", (_event, ctx) => resetWithoutEmit(ctx));

	pi.on("agent_start", async (_event, ctx) => {
		if (ctx.cwd !== plugin.rememberedCwd) {
			await initialize(ctx);
		}
		hideForActiveTurn(ctx);
	});

	pi.on("agent_end", async (event, ctx) => {
		if (event.willContinue === true || event.awaitingAsyncWork === true) return;
		if (ctx.cwd !== plugin.rememberedCwd) {
			await initialize(ctx);
		}
		refresh(ctx);
	});
}