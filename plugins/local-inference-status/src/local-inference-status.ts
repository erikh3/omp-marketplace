import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { JSXNode } from "@oh-my-pi/pi-tui";
import { getPluginSettings } from "@oh-my-pi/pi-coding-agent/extensibility/plugins";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import manifest from "../package.json";

import {
	computePrefillRate,
	isTrackedModel,
	modelKey,
	normalizeServerBaseUrl,
	parseLoadingSnapshot,
	parsePrefillSnapshots,
	parseGeneratingSnapshots,
	parseSplashLoading,
	processedTokens,
	selectPrefillSnapshot,
	selectGeneratingSnapshot,
	type DoneRowInput,
	type GeneratingSnapshot,
	type ModelIdentity,
	type PrefillSnapshot,
	type UsageBuckets,
} from "./core.ts";
import { decodingRow, doneRow, liveRow } from "./widget.tsx";

const WIDGET_KEY = "local-inference-status";
const TICK_MS = 200;
const POLL_MS = 500;

type Phase = "prefill" | "decode";

interface TurnState {
	startMs: number;
	firstTokenMs: number | undefined;
	phase: Phase;
	model: ModelIdentity;
	apiBaseUrl: string;
	trackedRequestId: string | undefined;
	snapshot: PrefillSnapshot | undefined;
	decode: GeneratingSnapshot | undefined;
	loading: boolean;
	loadingPercent: number | undefined;
	loadingStartedMs: number | undefined;
	lastFetchMs: number;
	fetchInFlight: boolean;
	serverUnavailable: boolean;
	authResolved: boolean;
	authHeaders: Record<string, string> | undefined;
	lastDecodeRenderKey: string | undefined;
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

function expandHome(path: string): string {
	if (path === "~") return homedir();
	if (path.startsWith("~/")) return join(homedir(), path.slice(2));
	return path;
}

export default function localInferenceStatus(pi: ExtensionAPI): void {
	let enabled = manifest.omp.settings.enabled.default;
	let baseUrl = normalizeServerBaseUrl(manifest.omp.settings.baseUrl.default);
	let tokenFile = manifest.omp.settings.tokenFile.default;
	let token: string | undefined;
	let tokenLoaded = false;
	let turn: TurnState | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let lastCtx: ExtensionContext | undefined;

	function ensureToken(): string | undefined {
		if (tokenLoaded) return token;
		tokenLoaded = true;
		try {
			const value = readFileSync(expandHome(tokenFile), "utf8").trim();
			token = value.length > 0 ? value : undefined;
		} catch {
			token = undefined;
		}
		return token;
	}

	function eligible(ctx: ExtensionContext): boolean {
		return ctx.agent.kind === "main" && ctx.hasUI && ctx.mode === "tui";
	}

	/** OMP has no model-change event, so re-check at every turn boundary and poll. */
	function stillCurrent(ctx: ExtensionContext, state: TurnState): boolean {
		const model = ctx.models.current();
		return isTrackedModel(model) && modelKey(model) === modelKey(state.model);
	}

	function clear(ctx: ExtensionContext): void {
		stopTimer();
		turn = undefined;
		if (eligible(ctx)) ctx.ui.setWidget(WIDGET_KEY, undefined);
	}

	function stopTimer(): void {
		if (timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	}

	function show(ctx: ExtensionContext, build: (columns: () => number) => JSXNode): void {
		lastCtx = ctx;
		ctx.ui.setWidget(WIDGET_KEY, (ui) => build(() => ui.size().columns), { placement: "belowEditor" });
	}

	function refreshLive(ctx: ExtensionContext): void {
		if (turn === undefined) return;
		if (!stillCurrent(ctx, turn)) {
			clear(ctx);
			return;
		}
		lastCtx = ctx;
		const current = turn;
		if (current.phase === "decode") {
			if (current.firstTokenMs === undefined) return;
			// Decode stats only change on 500ms polls; avoid re-rendering at tick rate.
			const decodeKey = current.decode === undefined ? undefined : `${current.decode.requestId}:${current.decode.generatedTokens}:${current.decode.tokensPerSecond}`;
			if (decodeKey === current.lastDecodeRenderKey) return;
			current.lastDecodeRenderKey = decodeKey;
			const ttftMs = current.firstTokenMs - current.startMs;
			show(ctx, () => decodingRow(ttftMs, current.decode));
			return;
		}
		if (current.phase !== "prefill") return;
		const elapsedMs = Date.now() - (current.loading ? current.loadingStartedMs ?? current.startMs : current.startMs);
		show(ctx, (columns) => liveRow(current.snapshot, elapsedMs, columns, current.loading, current.loadingPercent));
	}

	async function pollActivity(ctx: ExtensionContext): Promise<void> {
		if (turn === undefined || turn.fetchInFlight || turn.serverUnavailable) return;
		if (turn.phase !== "prefill" && turn.phase !== "decode") return;
		if (turn.model.provider === "splash" && turn.phase === "decode") return;
		if (!stillCurrent(ctx, turn)) {
			clear(ctx);
			return;
		}
		const current = turn;
		const phaseAtStart = current.phase;
		if (Date.now() - current.lastFetchMs < POLL_MS) return;
		current.fetchInFlight = true;
		current.lastFetchMs = Date.now();
		try {
			const headers: Record<string, string> = {};
			if (current.model.provider === "omlx") {
				const authToken = ensureToken();
				if (authToken !== undefined) headers.Authorization = `Bearer ${authToken}`;
		} else {
			if (!current.authResolved) {
				const model = ctx.models.current();
				if (model !== undefined) {
					const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
					if (turn !== current) return;
					if (auth.ok) {
						current.authHeaders = auth.headers === undefined ? {} : { ...auth.headers };
						if (auth.apiKey !== undefined && auth.apiKey !== "N/A" && current.authHeaders.Authorization === undefined) current.authHeaders.Authorization = `Bearer ${auth.apiKey}`;
						current.authResolved = true;
					}
				}
			}
			if (current.authHeaders !== undefined) Object.assign(headers, current.authHeaders);
		}
			const path = current.model.provider === "omlx" ? "/admin/api/activity" : "/status";
			const response = await fetch(`${current.apiBaseUrl}${path}`, { headers, signal: AbortSignal.timeout(2000) });
			if (!response.ok) {
				if (response.status === 401 || response.status === 403) current.serverUnavailable = true;
				return;
			}
			const payload: unknown = await response.json();
			if (turn !== current || current.phase !== phaseAtStart) return;
			if (!stillCurrent(ctx, current)) {
				clear(ctx);
				return;
			}
			if (current.model.provider === "omlx" && phaseAtStart === "decode") {
				// `generating[].elapsed_seconds` counts decode time only, so bound
				// against the first token rather than the turn start.
				const decodeStartedMs = current.firstTokenMs ?? current.startMs;
				const maxElapsedSeconds = (Date.now() - decodeStartedMs) / 1000 + 2;
				const selected = selectGeneratingSnapshot(parseGeneratingSnapshots(payload, current.model.id), current.trackedRequestId, maxElapsedSeconds);
				if (selected !== undefined) {
					current.trackedRequestId = selected.requestId;
					current.decode = selected;
				}
				refreshLive(ctx);
				return;
			}
			if (current.model.provider === "omlx") {
				const loading = parseLoadingSnapshot(payload, current.model.id);
				current.loading = loading !== undefined;
				current.loadingStartedMs = loading === undefined ? undefined : Date.now() - loading.elapsedSeconds * 1000;
				current.loadingPercent = loading?.percent;
				if (loading !== undefined) current.snapshot = undefined;
				else {
					const snapshots = parsePrefillSnapshots(payload, current.model.id);
					const maxElapsedSeconds = (Date.now() - current.startMs) / 1000 + 2;
					const selected = selectPrefillSnapshot(snapshots, current.trackedRequestId, maxElapsedSeconds);
					if (selected !== undefined) {
						current.trackedRequestId = selected.requestId;
						current.snapshot = selected;
					}
				}
			} else {
				current.loading = parseSplashLoading(payload);
				current.loadingPercent = undefined;
				if (current.loading && current.loadingStartedMs === undefined) current.loadingStartedMs = Date.now();
				if (!current.loading) current.loadingStartedMs = undefined;
			}
			refreshLive(ctx);
		} catch {
			// Transient fetch or parse failure: keep the last server snapshot, or elapsed-only.
		} finally {
			current.fetchInFlight = false;
		}
	}

	function startTimer(): void {
		stopTimer();
		timer = setInterval(() => {
			if (lastCtx === undefined) return;
			refreshLive(lastCtx);
			void pollActivity(lastCtx);
		}, TICK_MS);
	}

	pi.on("session_start", async (_event, ctx) => {
		enabled = manifest.omp.settings.enabled.default;
		baseUrl = normalizeServerBaseUrl(manifest.omp.settings.baseUrl.default);
		tokenFile = manifest.omp.settings.tokenFile.default;
		token = undefined;
		tokenLoaded = false;
		clear(ctx);
		let stored = await getPluginSettings("local-inference-status", ctx.cwd);
		if (!("enabled" in stored) && !("baseUrl" in stored) && !("tokenFile" in stored)) {
			stored = await getPluginSettings("omlx-prefill", ctx.cwd);
		}
		if (typeof stored["enabled"] === "boolean") enabled = stored["enabled"];
		const storedBaseUrl = typeof stored["baseUrl"] === "string" ? normalizeServerBaseUrl(stored["baseUrl"]) : undefined;
		if (storedBaseUrl !== undefined) baseUrl = storedBaseUrl;
		if (typeof stored["tokenFile"] === "string" && stored["tokenFile"].trim().length > 0) tokenFile = stored["tokenFile"];
		if (!enabled) clear(ctx);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		stopTimer();
		turn = undefined;
		if (eligible(ctx)) ctx.ui.setWidget(WIDGET_KEY, undefined);
	});

	pi.on("session_switch", (_event, ctx) => {
		clear(ctx);
	});

	pi.on("session_clear", (_event, ctx) => {
		clear(ctx);
	});

	pi.on("turn_start", async (_event, ctx) => {
		const model = ctx.models.current();
		if (!enabled || !eligible(ctx) || !isTrackedModel(model)) {
			clear(ctx);
			return;
		}
		tokenLoaded = false;
		const apiBaseUrl = model.provider === "omlx" ? baseUrl : model.baseUrl === undefined ? undefined : normalizeServerBaseUrl(model.baseUrl);
		if (apiBaseUrl === undefined) {
			clear(ctx);
			return;
		}
		const modelIdentity: ModelIdentity = { id: model.id, provider: model.provider };
		turn = {
			startMs: Date.now(),
			firstTokenMs: undefined,
			phase: "prefill",
			model: modelIdentity,
			apiBaseUrl,
			trackedRequestId: undefined,
			snapshot: undefined,
			decode: undefined,
			loading: false,
			loadingPercent: undefined,
			loadingStartedMs: undefined,
			lastFetchMs: 0,
			fetchInFlight: false,
			serverUnavailable: false,
			authResolved: model.provider === "omlx",
			authHeaders: undefined,
			lastDecodeRenderKey: undefined,
		};
		refreshLive(ctx);
		startTimer();
		await pollActivity(ctx);
	});

	pi.on("message_update", async (event, ctx) => {
		if (turn === undefined || turn.phase !== "prefill" || !eligible(ctx)) return;
		// A retry re-emits `start` before any token arrives; do not lock TTFT on it.
		if (event.assistantMessageEvent?.type === "start") return;
		if (!stillCurrent(ctx, turn)) {
			clear(ctx);
			return;
		}
		const current = turn;
		const now = Date.now();
		current.firstTokenMs = now;
		current.phase = "decode";
		stopTimer();
		show(ctx, () => decodingRow(now - current.startMs));
		if (current.model.provider === "omlx") {
			startTimer();
			current.lastFetchMs = 0;
			current.lastDecodeRenderKey = undefined;
			await pollActivity(ctx);
		}
	});
	pi.on("turn_end", (event, ctx) => {
		if (turn === undefined || !eligible(ctx)) return;
		if (!stillCurrent(ctx, turn)) {
			clear(ctx);
			return;
		}
		const doneTurn = turn;
		const usage = usageOf(event.message);
		turn = undefined;
		stopTimer();
		if (usage === undefined || doneTurn.firstTokenMs === undefined) {
			if (eligible(ctx)) ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		const ttftMs = doneTurn.firstTokenMs - doneTurn.startMs;
		const processed = processedTokens(usage);
		const rate = computePrefillRate(processed, ttftMs);
		const input: DoneRowInput = { ttftMs, processed, rate, cacheRead: usage.cacheRead };
		show(ctx, () => doneRow(input));
	});
}
