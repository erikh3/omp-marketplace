import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { UiNode } from "@oh-my-pi/pi-tui";

const getPluginSettings = mock(async (_name: string, _cwd: string): Promise<Record<string, unknown>> => ({}));

mock.module("@oh-my-pi/pi-coding-agent/extensibility/plugins", () => ({ getPluginSettings }));

// Static import cannot work: mock.module must run before the plugin module is evaluated.
const { default: localInferenceStatus } = await import("../src/local-inference-status.ts");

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

function makeWorld(initialModel: ModelStub | undefined): { handlers: Map<string, (event: unknown, ctx: ContextStub) => unknown>; calls: WidgetCall[]; ctx: ContextStub; setModel(model: ModelStub | undefined): void } {
	let currentModel = initialModel;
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
		models: { current: () => currentModel },
		getContextUsage: () => ({ tokens: 30658, contextWindow: 1048576, percent: 3 }),
		ui: {
			setWidget: (key: string, content: unknown, options?: { placement?: string }) => {
				calls.push({ key, content, options });
			},
		},
	};
	localInferenceStatus(pi);
	const world = { handlers, calls, ctx, setModel: (model: ModelStub | undefined) => { currentModel = model; } };
	lastWorld = world;
	return world;
}

let lastWorld: { handlers: Map<string, (event: unknown, ctx: ContextStub) => unknown>; ctx: ContextStub } | undefined;
afterEach(() => {
	lastWorld?.handlers.get("session_shutdown")?.({}, lastWorld.ctx);
	lastWorld = undefined;
});

function stubFetch(handler: (input: unknown, init?: RequestInit) => Promise<unknown>): () => void {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = handler as unknown as typeof fetch;
	return () => { globalThis.fetch = originalFetch; };
}

const emptyActivity = async () => ({ ok: true, status: 200, json: async () => ({ active_models: { models: [] } }) });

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


describe("local-inference-status extension", () => {
	test("registers turn, update, and end handlers", () => {
		const { handlers } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider: "omlx" });
		expect(handlers.has("turn_start")).toBe(true);
		expect(handlers.has("message_update")).toBe(true);
		expect(handlers.has("turn_end")).toBe(true);
		expect(handlers.has("session_switch")).toBe(true);
		expect(handlers.has("session_clear")).toBe(true);
	});
	test("falls back to legacy omlx-prefill settings when the new namespace is empty", async () => {
		getPluginSettings.mockClear();
		getPluginSettings.mockImplementation(async (name: string) => (name === "omlx-prefill" ? { enabled: false } : {}));
		try {
			const { handlers, ctx } = makeWorld({ id: "glimmer", provider: "omlx" });
			await handlers.get("session_start")?.({}, ctx);
			expect(getPluginSettings.mock.calls.map((call) => call[0])).toEqual(["local-inference-status", "omlx-prefill"]);
		} finally {
			getPluginSettings.mockImplementation(async () => ({}));
		}
	});
	describe("provider switching", () => {
		const omlxModel: ModelStub = { id: "glimmer", provider: "omlx" };
		const splashModel: ModelStub = { id: "glimmer", provider: "splash", baseUrl: "http://127.0.0.1:8583/v1", apiKey: "local-secret" };
		const haiModel: ModelStub = { id: "gpt-6.1-terra", provider: "hai-openai" };

		test("hides the row when the next turn starts on an untracked provider", async () => {
			const restore = stubFetch(async () => emptyActivity());
			try {
				const { handlers, calls, ctx, setModel } = makeWorld(omlxModel);
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				expect(typeof calls.at(-1)?.content).toBe("function");
				setModel(haiModel);
				await handlers.get("turn_start")?.({ turnIndex: 1, timestamp: 2 }, ctx);
				expect(calls.at(-1)?.content).toBeUndefined();
			} finally {
				restore();
			}
		});

		test("shows the row when switching from an untracked provider to omlx", async () => {
			const restore = stubFetch(async () => emptyActivity());
			try {
				const { handlers, calls, ctx, setModel } = makeWorld(haiModel);
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				expect(calls.at(-1)?.content).toBeUndefined();
				setModel(omlxModel);
				await handlers.get("turn_start")?.({ turnIndex: 1, timestamp: 2 }, ctx);
				expect(typeof calls.at(-1)?.content).toBe("function");
				expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("● prefill");
			} finally {
				restore();
			}
		});

		test("switching omlx to splash polls the splash base URL, not the oMLX admin API", async () => {
			const requests: string[] = [];
			const restore = stubFetch(async (input) => {
				requests.push(String(input));
				return { ok: true, status: 200, json: async () => ({ weights: { restoring: false } }) };
			});
			try {
				const { handlers, calls, ctx, setModel } = makeWorld(omlxModel);
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				setModel(splashModel);
				await handlers.get("turn_start")?.({ turnIndex: 1, timestamp: 2 }, ctx);
				expect(requests.at(-1)).toBe("http://127.0.0.1:8583/status");
				expect(requests).not.toContain("http://127.0.0.1:8583/admin/api/activity");
				expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("● prefill");
			} finally {
				restore();
			}
		});

		test("switching splash to omlx polls the plugin base URL", async () => {
			const requests: string[] = [];
			const restore = stubFetch(async (input) => {
				requests.push(String(input));
				return { ok: true, status: 200, json: async () => ({ active_models: { models: [] } }) };
			});
			try {
				const { handlers, ctx, setModel } = makeWorld(splashModel);
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				setModel(omlxModel);
				await handlers.get("turn_start")?.({ turnIndex: 1, timestamp: 2 }, ctx);
				expect(requests.at(-1)).toBe("http://127.0.0.1:8584/admin/api/activity");
			} finally {
				restore();
			}
		});

		test("switching between omlx models drops the previous model's snapshot", async () => {
			let payload = { active_models: { models: [{ id: "model-a", prefilling: [{ request_id: "a", processed: 2048, total: 4096, speed: 100, eta: 20, elapsed: 0.1 }] }] } };
			const restore = stubFetch(async () => ({ ok: true, status: 200, json: async () => payload }));
			try {
				const { handlers, calls, ctx, setModel } = makeWorld({ id: "model-a", provider: "omlx" });
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				expect((renderLastCall(calls) as UiNode).children().some((child) => child.kind === "meter")).toBe(true);
				payload = { active_models: { models: [] } };
				setModel({ id: "model-b", provider: "omlx" });
				await handlers.get("turn_start")?.({ turnIndex: 1, timestamp: 2 }, ctx);
				const row = renderLastCall(calls) as UiNode;
				expect(row.children().some((child) => child.kind === "meter")).toBe(false);
				expect(childTextOf(row)).toContain("● prefill");
			} finally {
				restore();
			}
		});

		test("a switch during prefill clears the row instead of showing decoding", async () => {
			const restore = stubFetch(async () => emptyActivity());
			try {
				const { handlers, calls, ctx, setModel } = makeWorld(omlxModel);
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				setModel(haiModel);
				handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
				expect(calls.at(-1)?.content).toBeUndefined();
			} finally {
				restore();
			}
		});

		test("a switch to another tracked model during prefill clears the row", async () => {
			const restore = stubFetch(async () => emptyActivity());
			try {
				const { handlers, calls, ctx, setModel } = makeWorld(omlxModel);
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				setModel({ id: "other", provider: "omlx" });
				handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
				expect(calls.at(-1)?.content).toBeUndefined();
			} finally {
				restore();
			}
		});

		test("a switch during decoding suppresses the retrospective row", async () => {
			const restore = stubFetch(async () => emptyActivity());
			try {
				const { handlers, calls, ctx, setModel } = makeWorld(omlxModel);
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				await handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
				setModel(haiModel);
				handlers.get("turn_end")?.(
					{ turnIndex: 0, message: { role: "assistant", usage: { input: 34, output: 3, cacheRead: 30624, cacheWrite: 0 } } },
					ctx,
				);
				expect(calls.at(-1)?.content).toBeUndefined();
			} finally {
				restore();
			}
		});

		test("session_switch and session_clear clear a retained retrospective row", async () => {
			const restore = stubFetch(async () => emptyActivity());
			try {
				const { handlers, calls, ctx } = makeWorld(omlxModel);
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				await handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
				handlers.get("turn_end")?.(
					{ turnIndex: 0, message: { role: "assistant", usage: { input: 34, output: 3, cacheRead: 30624, cacheWrite: 0 } } },
					ctx,
				);
				expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("✓ prefill");
				handlers.get("session_switch")?.({}, ctx);
				expect(calls.at(-1)?.content).toBeUndefined();
				handlers.get("session_clear")?.({}, ctx);
				expect(calls.at(-1)?.content).toBeUndefined();
			} finally {
				restore();
			}
		});

		test("clears the row when no model is current or a splash model has no base URL", async () => {
			const restore = stubFetch(async () => emptyActivity());
			try {
				const noModel = makeWorld(undefined);
				await noModel.handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, noModel.ctx);
				expect(noModel.calls.at(-1)?.content).toBeUndefined();
				const noBaseUrl = makeWorld({ id: "glimmer", provider: "splash" });
				await noBaseUrl.handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, noBaseUrl.ctx);
				expect(noBaseUrl.calls.at(-1)?.content).toBeUndefined();
			} finally {
				restore();
			}
		});
	});
	test("shows a live row below the editor for tracked local providers", async () => {
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ active_models: { models: [] } }) })) as unknown as typeof fetch;
		try {
			for (const provider of ["omlx", "splash"]) {
				const { handlers, calls, ctx } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider, baseUrl: "http://127.0.0.1:8583/v1" });
				await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
				expect(calls.at(-1)?.key).toBe("local-inference-status");
				expect(calls.at(-1)?.options).toEqual({ placement: "belowEditor" });
				expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("● prefill");
				handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
			}
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
	test("first message_update switches to decoding, turn_end shows retrospective rate", async () => {
		const restore = stubFetch(async () => emptyActivity());
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "Muse-Glimmer-1.5-30B-INT4-Q4_K", provider: "omlx" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			await handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
			expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("first token");
			handlers.get("turn_end")?.(
				{ turnIndex: 0, message: { role: "assistant", usage: { input: 34, output: 3, cacheRead: 30624, cacheWrite: 0 } } },
				ctx,
			);
			const row = childTextOf(renderLastCall(calls) as UiNode);
			expect(row).toContain("✓ prefill 34 tok in");
			expect(row).toContain("30,624 cached");
		} finally {
			restore();
		}
	});

	test("a retry start event does not switch to decoding", async () => {
		const restore = stubFetch(async () => emptyActivity());
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "glimmer", provider: "omlx" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			await handlers.get("message_update")?.({ assistantMessageEvent: { type: "start" } }, ctx);
			expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("● prefill");
			await handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
			expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("first token");
			handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
		} finally {
			restore();
		}
	});

	test("shows server-reported decode rate after the first token", async () => {
		let payload: unknown = { active_models: { models: [] } };
		const restore = stubFetch(async () => ({ ok: true, status: 200, json: async () => payload }));
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "glimmer", provider: "omlx" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			payload = { active_models: { models: [{ id: "glimmer", generating: [{ request_id: "gen", elapsed_seconds: 0.5, generated_tokens: 527, tokens_per_second: 54.4 }] }] } };
			await handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
			const row = childTextOf(renderLastCall(calls) as UiNode);
			expect(row).toContain("first token");
			expect(row).toContain("54 tok/s");
			expect(row).toContain("527 tok");
			handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
		} finally {
			restore();
		}
	});

	test("ignores a concurrent session's older request on the same model", async () => {
		const restore = stubFetch(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				active_models: {
					models: [{
						id: "glimmer",
						prefilling: [
							{ request_id: "other-session", processed: 9999, total: 10000, speed: 100, eta: 1, elapsed: 120 },
							{ request_id: "this-turn", processed: 2048, total: 4096, speed: 100, eta: 20, elapsed: 1 },
						],
					}],
				},
			}),
		}));
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "glimmer", provider: "omlx" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			const meter = (renderLastCall(calls) as UiNode).children().find((child) => child.kind === "meter");
			expect((meter?.props() as { label?: string }).label).toBe("50%");
			handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
		} finally {
			restore();
		}
	});

	test("splash decode keeps the static row without polling /status again", async () => {
		let requests = 0;
		const restore = stubFetch(async () => {
			requests += 1;
			return { ok: true, status: 200, json: async () => ({ weights: { restoring: false } }) };
		});
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "glimmer", provider: "splash", baseUrl: "http://127.0.0.1:8583/v1", apiKey: "local-secret" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			const afterStart = requests;
			await handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
			expect(requests).toBe(afterStart);
			expect(childTextOf(renderLastCall(calls) as UiNode)).toContain("first token");
			handlers.get("turn_end")?.({ turnIndex: 0, message: { role: "user", content: [] } }, ctx);
		} finally {
			restore();
		}
	});

	test("clears the row for unrelated providers", async () => {
		const restore = stubFetch(async () => emptyActivity());
		try {
			const { handlers, calls, ctx } = makeWorld({ id: "gpt-6.1-terra", provider: "hai-openai" });
			await handlers.get("turn_start")?.({ turnIndex: 0, timestamp: 1 }, ctx);
			expect(calls.at(-1)?.content).toBeUndefined();
		} finally {
			restore();
		}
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
			expect(allTextOf(loading)).toContain("12s");
			expect(requests.at(-1)).toContain("/admin/api/activity");
			await handlers.get("message_update")?.({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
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
			return { ok: true, status: 200, json: async () => ({ active_models: { models: [{ id: "glimmer", is_loading: false, prefilling: [{ request_id: "live", processed: 2048, total: 4096, speed: 100, eta: 20, elapsed: 0.1 }] }] } }) };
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
