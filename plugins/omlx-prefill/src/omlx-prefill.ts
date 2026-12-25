import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { JSXNode } from "@oh-my-pi/pi-tui";
import { getPluginSettings } from "@oh-my-pi/pi-coding-agent/extensibility/plugins";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import manifest from "../package.json";

import {
	computePrefillRate,
	isOmlxModel,
	normalizeOmlxBaseUrl,
	parsePrefillSnapshots,
	processedTokens,
	selectPrefillSnapshot,
	type DoneRowInput,
	type ModelIdentity,
	type PrefillSnapshot,
	type UsageBuckets,
} from "./core.ts";
import { decodingRow, doneRow, liveRow } from "./widget.tsx";

const WIDGET_KEY = "omlx-prefill";
const TICK_MS = 200;
const POLL_MS = 500;

type Phase = "idle" | "prefill" | "decode";

interface TurnState {
	startMs: number;
	firstTokenMs: number | undefined;
	phase: Phase;
	model: ModelIdentity;
	trackedRequestId: string | undefined;
	snapshot: PrefillSnapshot | undefined;
	lastFetchMs: number;
	fetchInFlight: boolean;
	serverUnavailable: boolean;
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

export default function omlxPrefill(pi: ExtensionAPI): void {
	let enabled = manifest.omp.settings.enabled.default;
	let baseUrl = normalizeOmlxBaseUrl(manifest.omp.settings.baseUrl.default);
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
		if (turn === undefined || turn.phase !== "prefill") return;
		lastCtx = ctx;
		const current = turn;
		show(ctx, (columns) => liveRow(current.snapshot, Date.now() - current.startMs, columns));
	}

	async function pollActivity(ctx: ExtensionContext): Promise<void> {
		if (turn === undefined || turn.phase !== "prefill" || turn.fetchInFlight || turn.serverUnavailable || baseUrl === undefined) return;
		if (Date.now() - turn.lastFetchMs < POLL_MS) return;
		const current = turn;
		current.fetchInFlight = true;
		current.lastFetchMs = Date.now();
		try {
			const headers: Record<string, string> = {};
			const authToken = ensureToken();
			if (authToken !== undefined) headers.Authorization = `Bearer ${authToken}`;
			const response = await fetch(`${baseUrl}/admin/api/activity`, { headers, signal: AbortSignal.timeout(2000) });
			if (!response.ok) {
				if (response.status === 401 || response.status === 403) current.serverUnavailable = true;
				return;
			}
			if (turn !== current || current.phase !== "prefill") return;
			const snapshots = parsePrefillSnapshots(await response.json(), current.model.id);
			const selected = selectPrefillSnapshot(snapshots, current.trackedRequestId);
			if (selected !== undefined) {
				current.trackedRequestId = selected.requestId;
				current.snapshot = selected;
				refreshLive(ctx);
			}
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
		baseUrl = normalizeOmlxBaseUrl(manifest.omp.settings.baseUrl.default);
		tokenFile = manifest.omp.settings.tokenFile.default;
		token = undefined;
		tokenLoaded = false;
		clear(ctx);
		const stored = await getPluginSettings("omlx-prefill", ctx.cwd);
		if (typeof stored["enabled"] === "boolean") enabled = stored["enabled"];
		if (typeof stored["baseUrl"] === "string") baseUrl = normalizeOmlxBaseUrl(stored["baseUrl"]);
		if (typeof stored["tokenFile"] === "string" && stored["tokenFile"].trim().length > 0) tokenFile = stored["tokenFile"];
		if (!enabled) clear(ctx);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		stopTimer();
		turn = undefined;
		if (eligible(ctx)) ctx.ui.setWidget(WIDGET_KEY, undefined);
	});

	pi.on("turn_start", async (_event, ctx) => {
		const model = ctx.models.current();
		if (!enabled || !eligible(ctx) || !isOmlxModel(model)) {
			clear(ctx);
			return;
		}
		tokenLoaded = false;
		turn = {
			startMs: Date.now(),
			firstTokenMs: undefined,
			phase: "prefill",
			model,
			trackedRequestId: undefined,
			snapshot: undefined,
			lastFetchMs: 0,
			fetchInFlight: false,
			serverUnavailable: false,
		};
		refreshLive(ctx);
		startTimer();
		await pollActivity(ctx);
	});

	pi.on("message_update", (_event, ctx) => {
		if (turn === undefined || turn.phase !== "prefill" || !eligible(ctx)) return;
		const ttftMs = Date.now() - turn.startMs;
		turn.firstTokenMs = Date.now();
		turn.phase = "decode";
		stopTimer();
		show(ctx, () => decodingRow(ttftMs));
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
		const input: DoneRowInput = { ttftMs, processed, rate, cacheRead: usage.cacheRead };
		show(ctx, () => doneRow(input));
	});
}
