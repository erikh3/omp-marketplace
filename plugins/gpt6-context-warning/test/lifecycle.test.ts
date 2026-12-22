import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

// A static import cannot be intercepted: mock.module must run before the plugin
// module is evaluated so its getPluginSettings import resolves to the mock.
const getPluginSettings = mock(async (_name: string, _cwd: string): Promise<Record<string, unknown>> => ({}));

mock.module("@oh-my-pi/pi-coding-agent/extensibility/plugins", () => ({ getPluginSettings }));

interface ModelStub {
	id: string;
	provider: string;
}

interface ThemeStub {
	fg(color: string, text: string): string;
}

interface UiStub {
	theme: ThemeStub;
	setWidget(key: string, content: unknown, options?: { placement?: string }): void;
}

interface ContextStub {
	agent: { kind: "main" | "sub" | "advisor" | "clone" };
	hasUI: boolean;
	mode: "tui" | "rpc" | "json" | "print";
	cwd: string;
	getContextUsage(): { tokens: number; contextWindow: number; percent: number } | undefined;
	models: { current(): ModelStub | undefined };
	ui: UiStub;
}

interface WidgetEntry {
	factory: (ui: { theme: ThemeStub }, theme: ThemeStub) => { render(width: number): readonly string[] };
	options?: { placement?: string };
}

interface World {
	ctx: ContextStub;
	widgets: Map<string, WidgetEntry>;
	model: ModelStub | undefined;
	tokens: number | undefined;
	agentKind: "main" | "sub" | "advisor" | "clone";
	hasUI: boolean;
	mode: "tui" | "rpc" | "json" | "print";
	usageCalls: number;
	widgetCalls: number;
}

function makeWorld(): World {
	const world: World = {
		widgets: new Map(),
		model: { id: "gpt-6.1-sol", provider: "openai" },
		tokens: undefined,
		agentKind: "main",
		hasUI: true,
		mode: "tui",
		usageCalls: 0,
		widgetCalls: 0,
		ctx: null as unknown as ContextStub,
	};
	const ctx: ContextStub = {
		agent: {
			get kind() {
				return world.agentKind;
			},
		},
		get hasUI() {
			return world.hasUI;
		},
		get mode() {
			return world.mode;
		},
		cwd: "/tmp/gpt6-context-warning-test",
		getContextUsage: () => {
			world.usageCalls += 1;
			return world.tokens === undefined ? undefined : { tokens: world.tokens, contextWindow: 1_000_000, percent: 0 };
		},
		models: {
			current: () => world.model,
		},
		ui: {
			theme: {
				fg: (color: string, text: string) => `<<${color}:${text}>>`,
			},
			setWidget: (key: string, content: unknown, options?: { placement?: string }) => {
				world.widgetCalls += 1;
				if (content === undefined) {
					world.widgets.delete(key);
					return;
				}
				if (typeof content !== "function") throw new Error("widget content must be a factory");
				world.widgets.set(key, { factory: content as WidgetEntry["factory"], options });
			},
		},
	};
	world.ctx = ctx;
	return world;
}

// The plugin module is imported only after the settings mock is installed.
let plugin: (pi: ExtensionAPI) => void;

async function loadPlugin(): Promise<void> {
	const module = await import("../src/gpt6-context-warning.ts");
	plugin = module.default;
}

function handlersFor(world: World): Map<string, (event: Record<string, unknown>, ctx: ContextStub) => unknown> {
	const handlers = new Map<string, (event: Record<string, unknown>, ctx: ContextStub) => unknown>();
	const pi = {
		on(event: string, handler: (event: Record<string, unknown>, ctx: ContextStub) => unknown) {
			handlers.set(event, handler);
		},
	} as unknown as ExtensionAPI;
	plugin(pi);
	return handlers;
}

function rowText(world: World, key = "gpt6-context-warning"): string {
	const widget = world.widgets.get(key);
	if (!widget) return "";
	const rendered = widget.factory({ theme: world.ctx.ui.theme }, world.ctx.ui.theme);
	return rendered.render(200)[0] ?? "";
}

function fire(handlers: Map<string, (event: Record<string, unknown>, ctx: ContextStub) => unknown>, event: string, world: World, eventData: Record<string, unknown> = {}): void {
	const handler = handlers.get(event);
	if (!handler) throw new Error(`no handler for ${event}`);
	handler(eventData, world.ctx);
}

async function fireAsync(handlers: Map<string, (event: Record<string, unknown>, ctx: ContextStub) => unknown>, event: string, world: World, eventData: Record<string, unknown> = {}): Promise<void> {
	const handler = handlers.get(event);
	if (!handler) throw new Error(`no handler for ${event}`);
	await handler(eventData, world.ctx);
}

describe("gpt6-context-warning lifecycle", () => {
	beforeEach(async () => {
		getPluginSettings.mockClear();
		getPluginSettings.mockResolvedValue({});
		await loadPlugin();
	});

	test("startup is silent: an above-threshold sample during session_start shows no row", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		expect(world.widgets.size).toBe(0);
	});

	test("a settled completion above the threshold shows exactly one keyed row", async () => {
		const world = makeWorld();
		world.tokens = 272_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		expect(world.widgets.get("gpt6-context-warning")?.options?.placement).toBe("belowEditor");
	});

	test("an omitted terminal flag on agent_end samples and shows a row", async () => {
		const world = makeWorld();
		world.tokens = 272_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
	});

	test("an explicit false terminal flag on agent_end samples and shows a row", async () => {
		const world = makeWorld();
		world.tokens = 272_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world, { willContinue: false, awaitingAsyncWork: false });
		expect(world.widgets.size).toBe(1);
	});

	test("a willContinue agent_end does not sample or show a row", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world, { willContinue: true });
		expect(world.usageCalls).toBe(0);
		expect(world.widgets.size).toBe(0);
	});

	test("an awaitingAsyncWork agent_end does not sample or show a row", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world, { awaitingAsyncWork: true });
		expect(world.usageCalls).toBe(0);
		expect(world.widgets.size).toBe(0);
	});

	test("an intermediate non-terminal agent_end never calls getContextUsage when either flag is set", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world, { willContinue: true, awaitingAsyncWork: true });
		expect(world.usageCalls).toBe(0);
		expect(world.widgets.size).toBe(0);
	});

	test("a GPT-5 model shows no row regardless of context usage", async () => {
		const world = makeWorld();
		world.model = { id: "gpt-5.2", provider: "openai" };
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(0);
	});

	test("a non-GPT-6 model never calls getContextUsage", async () => {
		const world = makeWorld();
		world.model = { id: "gemini-2.5-pro", provider: "google" };
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.usageCalls).toBe(0);
		expect(world.widgets.size).toBe(0);
	});

	test("a subagent context shows no row", async () => {
		const world = makeWorld();
		world.agentKind = "sub";
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgetCalls).toBe(0);
		expect(world.widgets.size).toBe(0);
	});

	test("a non-TUI mode shows no row", async () => {
		const world = makeWorld();
		world.mode = "print";
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgetCalls).toBe(0);
		expect(world.widgets.size).toBe(0);
	});

	test("hasUI false shows no row", async () => {
		const world = makeWorld();
		world.hasUI = false;
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgetCalls).toBe(0);
		expect(world.widgets.size).toBe(0);
	});

	const ineligibleContexts = [
		{ name: "subagent", agentKind: "sub", mode: "tui", hasUI: true },
		{ name: "advisor", agentKind: "advisor", mode: "tui", hasUI: true },
		{ name: "clone", agentKind: "clone", mode: "tui", hasUI: true },
		{ name: "print mode", agentKind: "main", mode: "print", hasUI: true },
		{ name: "json mode", agentKind: "main", mode: "json", hasUI: true },
		{ name: "rpc mode", agentKind: "main", mode: "rpc", hasUI: true },
		{ name: "hasUI false", agentKind: "main", mode: "tui", hasUI: false },
	] as const;

	test.each(ineligibleContexts)("an ineligible context ($name) performs no widget operation across any event", async (config) => {
		const world = makeWorld();
		world.agentKind = config.agentKind;
		world.mode = config.mode;
		world.hasUI = config.hasUI;
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_start", world);
		fire(handlers, "agent_end", world, { willContinue: true });
		fire(handlers, "agent_end", world, { awaitingAsyncWork: true });
		fire(handlers, "agent_end", world);
		fire(handlers, "session_clear", world);
		fire(handlers, "session_branch", world);
		fire(handlers, "session_tree", world);
		fire(handlers, "session_compact", world);
		fire(handlers, "session_before_compact", world);
		fire(handlers, "auto_compaction_start", world);
		await fireAsync(handlers, "session_switch", world);
		fire(handlers, "session_shutdown", world);
		expect(world.widgetCalls).toBe(0);
		expect(world.widgets.size).toBe(0);
	});

	test("invalid configuration shows no row", async () => {
		getPluginSettings.mockResolvedValue({ thresholdTokens: 272_000.5 });
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(0);
	});

	test("disabling clears the row and the crossing state", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		getPluginSettings.mockResolvedValue({ enabled: false });
		await fireAsync(handlers, "session_switch", world);
		expect(world.widgets.size).toBe(0);
	});

	test("agent_start hides the row but a fresh settled sample restores it", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		fire(handlers, "agent_start", world);
		expect(world.widgets.size).toBe(0);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
	});

	test("an unknown sample after agent_start does not restore a stale row", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		fire(handlers, "agent_start", world);
		expect(world.widgets.size).toBe(0);
		world.tokens = undefined;
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(0);
	});

	test("a below-threshold settled sample removes the row and re-arms", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		world.tokens = 271_999;
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(0);
		world.tokens = 272_000;
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
	});

	test("272000, 290000, 300000 on settled turns update the same keyed row", async () => {
		const world = makeWorld();
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		for (const tokens of [272_000, 290_000, 300_000]) {
			world.tokens = tokens;
			fire(handlers, "agent_end", world);
			expect(world.widgets.size).toBe(1);
		}
		expect(rowText(world)).toBe("<<warning:GPT-6 context warning: ~300,000 tokens >= 272,000. Consider /compact.>>");
	});

	test("session resets remove the row without warning, each from a fresh visible row", async () => {
		for (const event of ["session_clear", "session_branch", "session_tree", "session_compact", "session_before_compact", "auto_compaction_start"]) {
			const world = makeWorld();
			world.tokens = 300_000;
			const handlers = handlersFor(world);
			await fireAsync(handlers, "session_start", world);
			fire(handlers, "agent_end", world);
			expect(world.widgets.size).toBe(1);
			fire(handlers, event, world);
			expect(world.widgets.size).toBe(0);
		}
	});

	test("shutdown clears the row", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		fire(handlers, "session_shutdown", world);
		expect(world.widgets.size).toBe(0);
	});

	test("a custom threshold changes where the warning appears", async () => {
		getPluginSettings.mockResolvedValue({ thresholdTokens: 300_000 });
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		expect(rowText(world)).toBe("<<warning:GPT-6 context warning: ~300,000 tokens >= 300,000. Consider /compact.>>");
	});

	test("a custom threshold below equality removes the row", async () => {
		getPluginSettings.mockResolvedValue({ thresholdTokens: 300_000 });
		const world = makeWorld();
		world.tokens = 299_999;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(0);
	});

	test("the rendered row uses the live theme warning token", async () => {
		const world = makeWorld();
		world.tokens = 272_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(rowText(world)).toBe("<<warning:GPT-6 context warning: ~272,000 tokens >= 272,000. Consider /compact.>>");
	});

	test("a live theme mutation after the row is visible changes the rendered color", async () => {
		const world = makeWorld();
		world.tokens = 272_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(rowText(world)).toBe("<<warning:GPT-6 context warning: ~272,000 tokens >= 272,000. Consider /compact.>>");
		world.ctx.ui.theme = { fg: (color, text) => `[mutated:${color}]${text}` };
		expect(rowText(world)).toBe("[mutated:warning]GPT-6 context warning: ~272,000 tokens >= 272,000. Consider /compact.");
	});

	test("an identity change clears the row and re-samples only at the next settled end", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		world.model = { id: "gpt-6.1-sol", provider: "hai-openai" };
		fire(handlers, "agent_start", world);
		expect(world.widgets.size).toBe(0);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
	});

	test("a model switch to another GPT-6 id clears the row", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		world.model = { id: "gpt-6-mini", provider: "openai" };
		fire(handlers, "agent_start", world);
		expect(world.widgets.size).toBe(0);
	});

	test("an unresolved model clears the row", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		world.model = undefined;
		fire(handlers, "agent_start", world);
		expect(world.widgets.size).toBe(0);
	});

	test("an unrelated widget key is retained across show and reset", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		world.widgets.set("other-plugin", { factory: () => ({ render: () => ["other"] }) });
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.has("gpt6-context-warning")).toBe(true);
		expect(world.widgets.has("other-plugin")).toBe(true);
		fire(handlers, "agent_start", world);
		expect(world.widgets.has("gpt6-context-warning")).toBe(false);
		expect(world.widgets.has("other-plugin")).toBe(true);
	});

	test("a GPT-6 id through a proxy prefix is eligible", async () => {
		const world = makeWorld();
		world.model = { id: "proxy/openai/gpt-6.1-sol", provider: "proxy" };
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
	});

	test("a GPT-60 model is not eligible", async () => {
		const world = makeWorld();
		world.model = { id: "gpt-60", provider: "openai" };
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(0);
	});

	test("a cwd change at agent_start loads new disabled settings and hides the row immediately", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		world.ctx.cwd = "/tmp/new-cwd";
		getPluginSettings.mockResolvedValue({ enabled: false });
		await fireAsync(handlers, "agent_start", world);
		expect(world.widgets.size).toBe(0);
		await fireAsync(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(0);
		expect(getPluginSettings).toHaveBeenLastCalledWith("gpt6-context-warning", "/tmp/new-cwd");
	});

	test("a cwd change first observed at settled end loads the new threshold and shows a fresh row on the same completion", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		world.ctx.cwd = "/tmp/switched-cwd";
		getPluginSettings.mockResolvedValue({ thresholdTokens: 300_000 });
		await fireAsync(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		expect(rowText(world)).toBe("<<warning:GPT-6 context warning: ~300,000 tokens >= 300,000. Consider /compact.>>");
		expect(getPluginSettings).toHaveBeenLastCalledWith("gpt6-context-warning", "/tmp/switched-cwd");
	});

	test("session_switch removes a visible row immediately before the settings promise resolves and does not sample", async () => {
		const world = makeWorld();
		world.tokens = 300_000;
		const handlers = handlersFor(world);
		await fireAsync(handlers, "session_start", world);
		fire(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
		const usageCallsBeforeSwitch = world.usageCalls;
		let resolveSettings: (value: Record<string, unknown>) => void = () => {};
		getPluginSettings.mockImplementation(() => new Promise<Record<string, unknown>>(resolve => {
			resolveSettings = resolve;
		}));
		const pending = handlers.get("session_switch")!({}, world.ctx);
		expect(world.widgets.size).toBe(0);
		expect(world.usageCalls).toBe(usageCallsBeforeSwitch);
		resolveSettings({});
		await pending;
		expect(world.widgets.size).toBe(0);
		await fireAsync(handlers, "agent_end", world);
		expect(world.widgets.size).toBe(1);
	});
});