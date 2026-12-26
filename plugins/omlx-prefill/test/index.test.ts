import { describe, expect, mock, test } from "bun:test";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { UiNode } from "@oh-my-pi/pi-tui";

const getPluginSettings = mock(async (_name: string, _cwd: string): Promise<Record<string, unknown>> => ({}));

mock.module("@oh-my-pi/pi-coding-agent/extensibility/plugins", () => ({ getPluginSettings }));

// Static import cannot work: mock.module must run before the plugin module is evaluated.
const { default: omlxPrefill } = await import("../src/omlx-prefill.ts");

interface ModelStub {
	id: string;
	provider: string;
	baseUrl?: string;
	api?: string;
	apiKey?: string;
}

interface WidgetCall {
	key: string;
	content: unknown;
	options: { placement?: string } | undefined;
}

interface ContextStub {
	agent: { kind: "main" | "sub" };
	hasUI: boolean;
	mode: "tui" | "rpc";
	cwd: string;
	models: { current(): ModelStub | undefined };
	modelRegistry: {
		getApiKeyAndHeaders(model: ModelStub): Promise<{ ok: true; apiKey?: string; headers?: Record<string, string> } | { ok: false; error: string }>;
	};
	getContextUsage(): { tokens: number; contextWindow: number; percent: number } | undefined;
	ui: { setWidget(key: string, content: unknown, options?: { placement?: string }): void };
}

function makeWorld(model: ModelStub | undefined): { handlers: Map<string, (event: unknown, ctx: ContextStub) => unknown>; calls: WidgetCall[]; ctx: ContextStub } {
	const handlers = new Map<string, (event: unknown, ctx: ContextStub) => unknown>();
	const calls: WidgetCall[] = [];
	const pi = {
		on: (name: string, handler: (event: unknown, ctx: ContextStub) => unknown) => {
			handlers.set(name, handler);
		},
	} as unknown as ExtensionAPI;
	const ctx: ContextStub = {
		agent: { kind: "main" },
		hasUI: true,
		mode: "tui",
		cwd: "/tmp",
		modelRegistry: {
			getApiKeyAndHeaders: async (model) => ({ ok: true, apiKey: model.apiKey, headers: model.apiKey === undefined ? undefined : { Authorization: `Bearer ${model.apiKey}` } }),
		},
		models: { current: () => model },
		getContextUsage: () => ({ tokens: 30658, contextWindow: 1048576, percent: 3 }),
		ui: {
			setWidget: (key: string, content: unknown, options?: { placement?: string }) => {
				calls.push({ key, content, options });
			},
		},
	};
	omlxPrefill(pi);
	return { handlers, calls, ctx };
}

function renderLastCall(calls: WidgetCall[], width = 80): unknown {
	const last = calls.at(-1);
	if (last === undefined || typeof last.content !== "function") throw new Error("expected a widget factory");
	const factory = last.content as unknown as (ui: { size(): { columns: number; rows: number } }) => unknown;
	return factory({ size: () => ({ columns: width, rows: 43 }) });
}

function childTextOf(node: UiNode): string {
	const text = node.children().find((child) => child.kind === "text");
	if (text === undefined) throw new Error("expected a text child");
	const props = text.props() as { text?: string; spans?: readonly { t: string }[] };
	return props.spans?.map((span) => span.t).join("") ?? props.text ?? "";
}

function allTextOf(node: UiNode): string {
	return node.children().filter((child) => child.kind === "text").map((child) => {
		const props = child.props() as { text?: string; spans?: readonly { t: string }[] };
		return props.spans?.map((span) => span.t).join("") ?? props.text ?? "";
	}).join(" ");
}

describe("omlx-prefill extension", () => {
	test("registers turn, update, and end handlers", () => {
		const { handlers } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider: "omlx" });
		expect(handlers.has("turn_start")).toBe(true);
		expect(handlers.has("message_update")).toBe(true);
		expect(handlers.has("turn_end")).toBe(true);
	});

	test("shows a live row below the editor for tracked local providers", async () => {
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ active_models: { models: [] } }) })) as unknown as typeof fetch;
		try {
			for (const provider of ["omlx", "splash"]) {
				const { handlers, calls, ctx } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider, baseUrl: "http://127.0.0.1:8583/v1" });
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				expect(calls.at(-1)?.key).toBe("omlx-prefill");
				expect(calls.at(-1)?.options).toEqual({ placement: "belowEditor" });
				expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("● prefill");
				handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
			}
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
	test("first message_update switches to decoding, turn_end shows retrospective rate", () => {
		const { handlers, calls, ctx } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider: "omlx" });
		handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
		handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
		expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("first token");
		handlers.get("turn_end")?.(
			{ turnIndex: 0, message: { role: "assistant", usage: { input: 34, output: 3, cacheRead: 30624, cacheWrite: 0 } } },
			ctx,
		);
		const row = childTextOf(renderLastCall(calls) as UiNode);
		expect(row).toContain("✓ prefill 34 tok in");
		expect(row).toContain("30,624 cached");
	});

	test("clears the row for unrelated providers", () => {
		const { handlers, calls, ctx } = makeWorld({ id: "gpt-6.1-terra", provider: "hai-openai" });
		handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
		expect(calls.at(-1)?.content).toBeUndefined();
	});


	test("shows oMLX load elapsed time and switches to decoding", async () => {
		const originalFetch = globalThis.fetch;
		const requests: string[] = [];
		globalThis.fetch = (async (input) => {
			requests.push(String(input));
			return { ok: true, status: 200, json: async () => ({ active_models: { models: [{ id: "glimmer", is_loading: true, loading_elapsed_seconds: 12.4, loading_estimated_seconds: 20 }] } }) };
		}) as typeof fetch;
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "glimmer", provider: "omlx" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			const loading = renderLastCall(calls) as UiNode;
			expect(allTextOf(loading)).toContain("loading");
			const meter = loading.children().find((child) => child.kind === "meter");
			expect((meter?.props() as { label?: string }).label).toBe("~62%");
			expect(allTextOf(loading)).toContain("12.4s");
			expect(requests.at(-1)).toContain("/admin/api/activity");
			handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
			expect(allTextOf(renderLastCall(calls) as UiNode)).toContain("first token");
			handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("shows server-reported oMLX prefill activity", async () => {
		const originalFetch = globalThis.fetch;
		let requestedUrl = "";
		globalThis.fetch = (async (input) => {
			requestedUrl = String(input);
			return { ok: true, status: 200, json: async () => ({ active_models: { models: [{ id: "glimmer", is_loading: false, prefilling: [{ request_id: "live", processed: 2048, total: 4096, speed: 100, eta: 20, elapsed: 3 }] }] } }) };
		}) as typeof fetch;
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "glimmer", provider: "omlx" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			const row = renderLastCall(calls) as UiNode;
			expect(requestedUrl).toContain("/admin/api/activity");
			const meter = row.children().find((child) => child.kind === "meter");
			expect((meter?.props() as { label?: string }).label).toBe("50%");
			handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("shows Splash weight-restore elapsed time without a percentage", async () => {
		const originalFetch = globalThis.fetch;
		let requestedUrl = "";
		let requestedAuthorization: string | undefined;
		globalThis.fetch = (async (input, init) => {
			requestedUrl = String(input);
			requestedAuthorization = new Headers(init?.headers).get("Authorization") ?? undefined;
			return { ok: true, status: 200, json: async () => ({ weights: { restoring: true } }) };
		}) as typeof fetch;
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "glimmer", provider: "splash", baseUrl: "http://127.0.0.1:8583/v1", apiKey: "local-secret" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			const row = renderLastCall(calls) as UiNode;
			expect(requestedUrl).toBe("http://127.0.0.1:8583/status");
			expect(requestedAuthorization).toBe("Bearer local-secret");
			expect(allTextOf(row)).toMatch(/loading \d+(?:\.\d+)?(?:ms|s)/);
			expect(row.children().some((child) => child.kind === "meter")).toBe(false);
			handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

});
