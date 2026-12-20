/**
 * Tests for the git-commit-linter extension orchestrator (src/index.ts).
 *
 * Every external dependency is replaced with a handler-map mock. No git
 * subprocesses, no disk I/O, no commitlint evaluation.
 */

import { describe, it, expect, mock, beforeEach, afterEach } from "bun:test";
import type {
	ExtensionAPI,
	ExtensionContext,
	ToolCallEvent,
	ToolCallEventResult,
	ToolResultEvent,
	ToolResultEventResult,
} from "@oh-my-pi/pi-coding-agent";
import type {
	ShellAnalysis,
	ResolvedCommit,
	ConfigLoadResult,
	CommitLintResult,
	CommitInvocation,
	GitGlobalOptions,
	CommitOptions,
	EffectiveLintConfig,
} from "../src/types.ts";
import type { LintRuleOutcome } from "@commitlint/types";

interface CommitCandidateCase {
	readonly name: string;
	readonly expected: boolean;
	readonly command: string;
}

const commitCandidateCases = (await Bun.file(`${import.meta.dir}/commit-candidates.csv`).text())
	.trim()
	.split("\n")
	.slice(1)
	.map((line): CommitCandidateCase => {
		const [name, expected, command] = line.split(",", 3);
		if (name === undefined || expected === undefined || command === undefined) throw new Error(`Invalid candidate case: ${line}`);
		return { name, expected: expected === "true", command: command.replaceAll("\\n", "\n") };
	});

// ---------------------------------------------------------------------------
// Shared invocation fixtures
// ---------------------------------------------------------------------------

const defaultGlobalOptions: GitGlobalOptions = {
	C: [],
	gitDir: undefined,
	workTree: undefined,
	namespace: undefined,
	execPath: undefined,
	noPager: false,
	leadingAssignments: new Map(),
};

const defaultCommitOptions: CommitOptions = {
	amend: false,
	noEdit: false,
	fixup: undefined,
	squash: undefined,
	allowEmptyMessage: false,
};

function makeInvocation(cwd: string = "/repo"): CommitInvocation {
	return {
		tokenStart: 0,
		tokenEnd: 10,
		effectiveCwd: cwd,
		gitGlobalOptions: defaultGlobalOptions,
		commitOptions: defaultCommitOptions,
		messageSource: { kind: "inline", paragraphs: ["feat: add thing"] },
		cleanupOverride: undefined,
		isGeneratedMessage: false,
	};
}

function makeError(name: string, message: string): LintRuleOutcome {
	return { level: 2, valid: false, name, message };
}

// ---------------------------------------------------------------------------
// Mock setup helpers
// ---------------------------------------------------------------------------

/**
 * Map of event-name → registered handler function, built up by pi.on().
 * Tests invoke these directly to simulate OMP lifecycle.
 */
type HandlerMap = {
	tool_call?: (event: ToolCallEvent, ctx: ExtensionContext) => Promise<ToolCallEventResult | void>;
	tool_result?: (event: ToolResultEvent, ctx: ExtensionContext) => ToolResultEventResult | void;
	session_shutdown?: (event: { type: "session_shutdown" }, ctx: ExtensionContext) => void;
};

/** Result from makeCtx — a fake ExtensionContext bundled with test introspection handles. */
interface CtxHarness {
	ctx: ExtensionContext;
	notifyCalls: Array<[string, string | undefined]>;
	clearTimerCalls: Timer[];
	pendingTimers: Map<Timer, { cb: () => void; fired: boolean }>;
	advanceTimers: () => void;
}

/** Flat harness returned by buildExtension: handlers + bare ExtensionContext + introspection. */
interface ExtensionHarness {
	handlers: HandlerMap;
	ctx: ExtensionContext;
	notifyCalls: Array<[string, string | undefined]>;
	clearTimerCalls: Timer[];
	pendingTimers: Map<Timer, { cb: () => void; fired: boolean }>;
	advanceTimers: () => void;
}

/** Create a fake ExtensionContext with controllable timers. */
function makeCtx(cwd: string = "/workspace"): CtxHarness {
	const notifyCalls: Array<[string, string | undefined]> = [];
	const clearTimerCalls: Timer[] = [];
	// Simple fake timer: stores callback, fires on advanceTimers()
	const pendingTimers = new Map<Timer, { cb: () => void; fired: boolean }>();
	let timerSeq = 1;

	const ctx = {
		cwd,
		ui: {
			notify: (msg: string, type?: "info" | "warning" | "error") => {
				notifyCalls.push([msg, type]);
			},
		},
		setTimeout: (cb: (...args: unknown[]) => void, _ms?: number): Timer => {
			const handle = timerSeq++ as unknown as Timer;
			pendingTimers.set(handle, { cb: cb as () => void, fired: false });
			return handle;
		},
		clearTimer: (timer: Timer) => {
			clearTimerCalls.push(timer);
			pendingTimers.delete(timer);
		},
		// Stub everything else we don't exercise in these tests.
		setInterval: () => 0 as unknown as Timer,
		mode: "tui" as const,
		model: undefined,
		models: {} as ExtensionContext["models"],
		hasUI: true,
		sessionManager: {} as ExtensionContext["sessionManager"],
		modelRegistry: {} as ExtensionContext["modelRegistry"],
		isIdle: () => true,
		abort: () => {},
		hasPendingMessages: () => false,
		shutdown: () => {},
		getSystemPrompt: () => [],
		getContextUsage: () => undefined,
		getAsyncJobSnapshot: () => null,
		compact: async () => {},
		isProjectTrusted: () => true,
	} as unknown as ExtensionContext;

	const advanceTimers = () => {
		for (const [handle, entry] of pendingTimers) {
			if (!entry.fired) {
				entry.fired = true;
				entry.cb();
				pendingTimers.delete(handle);
			}
		}
	};

	return { ctx, notifyCalls, clearTimerCalls, pendingTimers, advanceTimers };
}

// ---------------------------------------------------------------------------
// Mock modules
// ---------------------------------------------------------------------------

// We declare the mutable mock-control objects outside mock.module() so tests
// can change return values without re-evaluating modules.

let mockAnalyzeResult: ShellAnalysis = { kind: "no-commit" };
let analyzeCallCount = 0;
let mockResolveResult: ResolvedCommit = {
	resolution: "lint",
	invocation: makeInvocation(),
	repoRoot: "/repo",
	message: "feat: add thing",
};
let mockConfigResult: ConfigLoadResult = {
	kind: "ready",
	config: {
		commitlint: {} as unknown as EffectiveLintConfig["commitlint"],
		gitCommitLinter: {},
	},
};
let mockLintResult: CommitLintResult = {
	repoRoot: "/repo",
	invocation: makeInvocation(),
	message: "feat: add thing",
	valid: true,
	errors: [],
	warnings: [],
};

/**
 * Optional per-call override for resolveCommit. When set, called with the
 * invocation index (0-based) so tests can return different results per call.
 */
let mockResolveOverride: ((callIndex: number, inv: CommitInvocation) => ResolvedCommit) | undefined;
let mockResolveCallIndex = 0;

/**
 * Optional per-call override for lintCommit. Same pattern.
 */
let mockLintOverride: ((callIndex: number) => CommitLintResult) | undefined;
let mockLintCallIndex = 0;

mock.module("../src/commit-command.ts", () => ({
	analyzeCommand: (_cmd: string, _cwd: string) => {
		analyzeCallCount++;
		return mockAnalyzeResult;
	},
}));
mock.module("../src/git-resolver.ts", () => ({
	resolveCommit: (inv: CommitInvocation) => {
		if (mockResolveOverride !== undefined) {
			return Promise.resolve(mockResolveOverride(mockResolveCallIndex++, inv));
		}
		return Promise.resolve(mockResolveResult);
	},
}));
mock.module("../src/config.ts", () => ({
	loadConfig: (_root: string) => Promise.resolve(mockConfigResult),
}));
mock.module("../src/lint.ts", () => ({
	lintCommit: (_msg: string, inv: CommitInvocation) => {
		if (mockLintOverride !== undefined) {
			return Promise.resolve(mockLintOverride(mockLintCallIndex++));
		}
		return Promise.resolve(mockLintResult);
	},
}));

// Also mock the OMP module so isToolCallEventType works correctly without
// the full runtime. We re-export a real implementation of the type guard.
mock.module("@oh-my-pi/pi-coding-agent", () => ({
	isToolCallEventType: (toolName: string, event: { toolName: string }) =>
		event.toolName === toolName,
}));

// Import the extension after mocks are in place.
const { default: gitCommitLinterExtension } = await import("../src/index.ts");

// ---------------------------------------------------------------------------
// Helper: build extension and extract handlers
// ---------------------------------------------------------------------------

function buildExtension(cwd: string = "/workspace"): ExtensionHarness {
	const handlers: HandlerMap = {};
	const harness = makeCtx(cwd);

	const loggerStub = {
		warn: () => {},
		error: () => {},
		info: () => {},
		debug: () => {},
	};

	const pi = {
		on: (event: string, handler: unknown) => {
			(handlers as Record<string, unknown>)[event] = handler;
		},
		logger: loggerStub,
	} as unknown as ExtensionAPI;

	gitCommitLinterExtension(pi);
	return {
		handlers,
		ctx: harness.ctx,
		notifyCalls: harness.notifyCalls,
		clearTimerCalls: harness.clearTimerCalls,
		pendingTimers: harness.pendingTimers,
		advanceTimers: harness.advanceTimers,
	};
}

/** Build a bash tool_call event. */
function makeToolCallEvent(
	toolCallId: string,
	command: string,
	cwd?: string,
): ToolCallEvent {
	return {
		type: "tool_call",
		toolCallId,
		toolName: "bash",
		input: { command, ...(cwd !== undefined ? { cwd } : {}) },
	} as unknown as ToolCallEvent;
}

/** Build a bash tool_result event. */
function makeToolResultEvent(
	toolCallId: string,
	text: string,
	isError = false,
): ToolResultEvent {
	return {
		type: "tool_result",
		toolCallId,
		toolName: "bash",
		input: {},
		content: [{ type: "text", text }],
		isError,
	} as unknown as ToolResultEvent;
}

/** Build a non-bash tool_call event. */
function makeReadToolCallEvent(toolCallId: string): ToolCallEvent {
	return {
		type: "tool_call",
		toolCallId,
		toolName: "read",
		input: { path: "/some/file" },
	} as unknown as ToolCallEvent;
}

/** Build a non-bash tool_result event. */
function makeReadToolResultEvent(toolCallId: string): ToolResultEvent {
	return {
		type: "tool_result",
		toolCallId,
		toolName: "read",
		input: {},
		content: [{ type: "text", text: "file content" }],
		isError: false,
	} as unknown as ToolResultEvent;
}

// ---------------------------------------------------------------------------
// Reset mocks between tests
// ---------------------------------------------------------------------------

beforeEach(() => {
	mockAnalyzeResult = { kind: "no-commit" };
	mockResolveResult = {
		resolution: "lint",
		invocation: makeInvocation(),
		repoRoot: "/repo",
		message: "feat: add thing",
	};
	mockConfigResult = {
		kind: "ready",
		config: {
			commitlint: {} as unknown as EffectiveLintConfig["commitlint"],
			gitCommitLinter: {},
		},
	};
	mockLintResult = {
		repoRoot: "/repo",
		invocation: makeInvocation(),
		message: "feat: add thing",
		valid: true,
		errors: [],
		warnings: [],
	};
	mockResolveOverride = undefined;
	mockResolveCallIndex = 0;
	mockLintOverride = undefined;
	mockLintCallIndex = 0;
	analyzeCallCount = 0;
});

afterEach(() => {});

// ---------------------------------------------------------------------------
// Non-Bash / no-commit pass-through
// ---------------------------------------------------------------------------

describe("non-Bash tool_call events", () => {
	it("passes through read events without modification", async () => {
		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeReadToolCallEvent("id-1"),
			ctx,
		);
		expect(result).toBeUndefined();
	});

});

describe("commit-candidate dispatch", () => {
	for (const { name, expected, command } of commitCandidateCases) {
		it(name, async () => {
			const { handlers, ctx } = buildExtension();
			await handlers.tool_call!(makeToolCallEvent("id-1", command), ctx);
			expect(analyzeCallCount).toBe(expected ? 1 : 0);
		});
	}
});

// ---------------------------------------------------------------------------
// Valid commit message — pass-through
// ---------------------------------------------------------------------------

describe("valid commit message", () => {
	it("returns undefined when lint passes", async () => {
		mockAnalyzeResult = {
			kind: "commits",
			invocations: [makeInvocation()],
		};
		mockResolveResult = {
			resolution: "lint",
			invocation: makeInvocation(),
			repoRoot: "/repo",
			message: "feat: add thing",
		};
		mockLintResult = {
			repoRoot: "/repo",
			invocation: makeInvocation(),
			message: "feat: add thing",
			valid: true,
			errors: [],
			warnings: [],
		};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("id-1", "git commit -m 'feat: add thing'"),
			ctx,
		);
		expect(result).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// Invalid commit message — block
// ---------------------------------------------------------------------------

describe("invalid commit message", () => {
	it("blocks with formatted lint error reason", async () => {
		mockAnalyzeResult = {
			kind: "commits",
			invocations: [makeInvocation()],
		};
		mockResolveResult = {
			resolution: "lint",
			invocation: makeInvocation(),
			repoRoot: "/repo",
			message: "bad message no type",
		};
		mockLintResult = {
			repoRoot: "/repo",
			invocation: makeInvocation(),
			message: "bad message no type",
			valid: false,
			errors: [makeError("type-empty", "type may not be empty")],
			warnings: [],
		};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("id-1", "git commit -m 'bad message no type'"),
			ctx,
		);

		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("git commit blocked");
		expect(result?.reason).toContain("type-empty");
		expect(result?.reason).toContain("type may not be empty");
	});

	it("includes a bounded header preview in the block reason", async () => {
		mockAnalyzeResult = {
			kind: "commits",
			invocations: [makeInvocation()],
		};
		const longMessage = "x".repeat(100);
		mockResolveResult = {
			resolution: "lint",
			invocation: makeInvocation(),
			repoRoot: "/repo",
			message: longMessage,
		};
		mockLintResult = {
			repoRoot: "/repo",
			invocation: makeInvocation(),
			message: longMessage,
			valid: false,
			errors: [makeError("type-empty", "type may not be empty")],
			warnings: [],
		};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("id-1", `git commit -m '${longMessage}'`),
			ctx,
		);

		expect(result?.block).toBe(true);
		// Header preview should be truncated to 72 code points max (71 + ellipsis).
		const reason = result?.reason ?? "";
		const headerLine = reason.split("\n").find((l) => l.startsWith("Header:"));
		expect(headerLine).toBeDefined();
		// The header value after "Header: " should be ≤72 code points.
		const headerValue = headerLine!.slice("Header: ".length);
		expect([...headerValue].length).toBeLessThanOrEqual(72);
	});
});

// ---------------------------------------------------------------------------
// Parser-level block
// ---------------------------------------------------------------------------

describe("parser-level block", () => {
	it("blocks when analyzeCommand returns blocked", async () => {
		mockAnalyzeResult = {
			kind: "blocked",
			reason: "expansion in git word",
		};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("id-1", 'git commit -m "$(inject)"'),
			ctx,
		);

		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("expansion in git word");
	});
});

// ---------------------------------------------------------------------------
// Resolver-level block
// ---------------------------------------------------------------------------

describe("resolver-level block", () => {
	it("blocks when resolveCommit returns blocked", async () => {
		mockAnalyzeResult = {
			kind: "commits",
			invocations: [makeInvocation()],
		};
		mockResolveResult = {
			resolution: "blocked",
			invocation: makeInvocation(),
			reason: "could not determine commit message",
		};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("id-1", "git commit -F /tmp/msg"),
			ctx,
		);

		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("could not determine commit message");
	});
});

// ---------------------------------------------------------------------------
// Fatal config block
// ---------------------------------------------------------------------------

describe("fatal config error", () => {
	it("blocks when loadConfig returns fatal", async () => {
		mockAnalyzeResult = {
			kind: "commits",
			invocations: [makeInvocation()],
		};
		mockResolveResult = {
			resolution: "lint",
			invocation: makeInvocation(),
			repoRoot: "/repo",
			message: "feat: add thing",
		};
		mockConfigResult = {
			kind: "fatal",
			error: new Error("JSONC parse error: unexpected token"),
		};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("id-1", "git commit -m 'feat: add thing'"),
			ctx,
		);

		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("Plugin config error");
		expect(result?.reason).toContain("JSONC parse error");
	});
});

// ---------------------------------------------------------------------------
// Broken repo config — fail-closed
// ---------------------------------------------------------------------------

describe("broken repository config", () => {
	it("blocks the commit when the repository config is broken", async () => {
		mockAnalyzeResult = {
			kind: "commits",
			invocations: [makeInvocation()],
		};
		mockResolveResult = {
			resolution: "lint",
			invocation: makeInvocation(),
			repoRoot: "/repo",
			message: "feat: add thing",
		};
		mockConfigResult = {
			kind: "broken-repository-config",
			error: new Error("commitlint config invalid"),
		};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("call-1", "git commit -m 'feat: add thing'"),
			ctx,
		);
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("Broken repository config");
		expect(result?.reason).toContain("commitlint config invalid");
	});
});


// ---------------------------------------------------------------------------
// Skip / outside-repository resolutions — pass-through
// ---------------------------------------------------------------------------

describe("skip and outside-repository resolutions", () => {
	it("allows Bash when all resolutions are skip", async () => {
		mockAnalyzeResult = {
			kind: "commits",
			invocations: [makeInvocation()],
		};
		mockResolveResult = {
			resolution: "skip",
			invocation: makeInvocation(),
			repoRoot: "/repo",
		};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("skip-1", "git commit --amend --no-edit"),
			ctx,
		);
		expect(result?.block).toBeUndefined();
	});

	it("allows Bash when all resolutions are outside-repository", async () => {
		mockAnalyzeResult = {
			kind: "commits",
			invocations: [makeInvocation()],
		};
		mockResolveResult = {
			resolution: "outside-repository",
			invocation: makeInvocation(),
		};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("outside-1", "git commit -m 'x'"),
			ctx,
		);
		expect(result?.block).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// Compound command (multiple invocations)
// ---------------------------------------------------------------------------

describe("compound commands", () => {
	it("blocks if any commit in a compound command has lint errors", async () => {
		const inv1 = makeInvocation("/repo1");
		const inv2 = { ...makeInvocation("/repo2"), effectiveCwd: "/repo2" };

		mockAnalyzeResult = { kind: "commits", invocations: [inv1, inv2] };

		// resolveCommit: call 0 → lint/pass, call 1 → lint/fail.
		mockResolveOverride = (idx) =>
			idx === 0
				? { resolution: "lint", invocation: inv1, repoRoot: "/repo1", message: "feat: ok" }
				: { resolution: "lint", invocation: inv2, repoRoot: "/repo2", message: "bad message" };

		// lintCommit: call 0 → valid, call 1 → invalid.
		mockLintOverride = (idx) =>
			idx === 0
				? { repoRoot: "/repo1", invocation: inv1, message: "feat: ok", valid: true, errors: [], warnings: [] }
				: {
						repoRoot: "/repo2",
						invocation: inv2,
						message: "bad message",
						valid: false,
						errors: [makeError("type-empty", "type may not be empty")],
						warnings: [],
					};

		const { handlers, ctx } = buildExtension();
		const result = await handlers.tool_call!(
			makeToolCallEvent("compound-1", "git commit -m 'feat: ok' && git commit -m 'bad message'"),
			ctx,
		);

		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("type-empty");
	});
});


// ---------------------------------------------------------------------------
// No user_bash registration
// ---------------------------------------------------------------------------

describe("no user_bash registration", () => {
	it("never registers a user_bash handler", () => {
		const { handlers } = buildExtension();
		// The handlers map should not contain a user_bash key.
		expect((handlers as Record<string, unknown>)["user_bash"]).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// cwd resolution
// ---------------------------------------------------------------------------

describe("effective cwd resolution", () => {
	it("uses ctx.cwd when event has no cwd", async () => {
		let capturedCwd: string | undefined;
		mock.module("../src/commit-command.ts", () => ({
			analyzeCommand: (_cmd: string, cwd: string) => {
				capturedCwd = cwd;
				return { kind: "no-commit" } satisfies ShellAnalysis;
			},
		}));

		const { handlers, ctx } = buildExtension("/workspace-cwd");
		await handlers.tool_call!(makeToolCallEvent("cwd-1", "git commit --amend --no-edit"), ctx);

		expect(capturedCwd).toBe("/workspace-cwd");

		// Restore mock.
		mock.module("../src/commit-command.ts", () => ({
			analyzeCommand: (_cmd: string, _cwd: string) => mockAnalyzeResult,
		}));
	});

	it("resolves event.input.cwd against ctx.cwd when present", async () => {
		let capturedCwd: string | undefined;
		mock.module("../src/commit-command.ts", () => ({
			analyzeCommand: (_cmd: string, cwd: string) => {
				capturedCwd = cwd;
				return { kind: "no-commit" } satisfies ShellAnalysis;
			},
		}));

		const { handlers, ctx } = buildExtension("/workspace");
		// Absolute cwd in event — should be passed as-is (resolve("/workspace", "/absolute/path") = "/absolute/path").
		await handlers.tool_call!(makeToolCallEvent("cwd-2", "git commit --amend --no-edit", "/absolute/path"), ctx);

		expect(capturedCwd).toBe("/absolute/path");

		// Restore mock.
		mock.module("../src/commit-command.ts", () => ({
			analyzeCommand: (_cmd: string, _cwd: string) => mockAnalyzeResult,
		}));
	});
});
