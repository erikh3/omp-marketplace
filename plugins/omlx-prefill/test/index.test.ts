import { describe, expect, mock, test } from "bun:test";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const getPluginSettings = mock(async (_name: string, _cwd: string): Promise<Record<string, unknown>> => ({}));

mock.module("@oh-my-pi/pi-coding-agent/extensibility/plugins", () => ({ getPluginSettings }));

// Static import cannot work: mock.module must run before the plugin module is evaluated.
const { default: omlxPrefill } = await import("../src/omlx-prefill.ts");

interface ModelStub {
	id: string;
	provider: string;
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

function renderLastCall(calls: WidgetCall[]): string[] {
	const last = calls.at(-1);
	if (last === undefined || typeof last.content !== "function") throw new Error("expected a widget factory");
	return (last.content as () => { render(width: number): readonly string[] })().render(80) as string[];
}

describe("omlx-prefill extension", () => {
	test("registers turn, update, and end handlers", () => {
		const { handlers } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider: "omlx" });
		expect(handlers.has("turn_start")).toBe(true);
		expect(handlers.has("message_update")).toBe(true);
		expect(handlers.has("turn_end")).toBe(true);
	});

	test("shows a live row below the editor for omlx turns", () => {
		const { handlers, calls, ctx } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider: "omlx" });
		handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
		expect(calls.at(-1)?.key).toBe("omlx-prefill");
		expect(calls.at(-1)?.options).toEqual({ placement: "belowEditor" });
		expect(renderLastCall(calls)[0]).toContain("omlx prefill");
		handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
	});

	test("clears the row for non-omlx models", () => {
		const { handlers, calls, ctx } = makeWorld({ id: "gpt-6.1-terra", provider: "hai-openai" });
		handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
		expect(calls.at(-1)?.content).toBeUndefined();
	});

	test("first message_update switches to decoding, turn_end shows retrospective rate", () => {
		const { handlers, calls, ctx } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider: "omlx" });
		handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
		handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
		expect(renderLastCall(calls)[0]).toContain("first token");
		handlers.get("turn_end")?.(
			{ turnIndex: 0, message: { role: "assistant", usage: { input: 34, output: 3, cacheRead: 30624, cacheWrite: 0 } } },
			ctx,
		);
		const row = renderLastCall(calls)[0] ?? "";
		expect(row).toContain("omlx prefill 34 tok in");
		expect(row).toContain("30,624 cached");
	});
	test("polls /admin/api/activity and shows the server prefill percentage", async () => {
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				active_models: {
					models: [{
						id: "Muse-Glimmer-1.5-30B-INT4-Q4_K",
						prefilling: [{ request_id: "live", processed: 24576, total: 31200, speed: 524, eta: 13, elapsed: 12, detail: null }],
					}],
				},
			}),
		})) as unknown as typeof fetch;
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider: "omlx" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			const row = renderLastCall(calls)[0] ?? "";
			expect(row).toContain("79%");
			expect(row).toContain("24.6k / 31.2k tok");
			expect(row).toContain("524 tok/s");
			expect(row).toContain("13.0s left");
			handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
