import { describe, expect, mock, test } from "bun:test";
import type { ExtensionAPI, ToolCallEvent } from "@oh-my-pi/pi-coding-agent";

import commentGuard, { statusCardLines } from "../src/github-comment-guard.ts";

type ToolCallHandler = (event: ToolCallEvent) => Promise<unknown>;
type CommandHandler = (args: string, ctx: { ui: { notify: (message: string, level: string) => void } }) => Promise<void>;
function makeApi(
	author: { login: string; type: "Bot" | "User" },
	options: { gateEnabled?: boolean; persistGateState?: boolean } = {},
) {
	const saveGateState = mock(() => {});
	let handler: ToolCallHandler | undefined;
	let commandHandler: CommandHandler | undefined;
	const renderers = new Map<string, (message: unknown, _options: unknown, theme: unknown) => { render: () => string[] }>();
	const messages: { customType: string; content: string; details?: { gateEnabled: boolean } }[] = [];
	const exec = mock(async (_command: string, args: string[]) => {
		if (args.some((arg) => arg.includes("/pulls/comments/"))) {
			return { code: 0, stdout: JSON.stringify({ user: { login: author.login } }), stderr: "" };
		}
		return { code: 0, stdout: JSON.stringify({ type: author.type }), stderr: "" };
	});
	const pi = {
		exec,
		logger: { debug() {}, info() {}, warn() {} },
		registerCommand(_name: string, command: { handler: CommandHandler }) {
			commandHandler = command.handler;
		},
		registerMessageRenderer(name: string, renderer: (message: unknown, _options: unknown, theme: unknown) => { render: () => string[] }) {
			renderers.set(name, renderer);
		},
		sendMessage(message: typeof messages[number]) { messages.push(message); },
		on(event: string, callback: ToolCallHandler) {
			if (event === "tool_call") handler = callback;
		},
	} as unknown as ExtensionAPI;
	commentGuard(pi, {
		state: { gateEnabled: options.gateEnabled ?? true },
		persistGateState: options.persistGateState ?? false,
		saveGateState,
	});
	if (!handler) throw new Error("tool_call handler was not registered");
	if (!commandHandler) throw new Error("command handler was not registered");
	return { handler, commandHandler, messages, exec, saveGateState, renderers };
}
function event(toolName: string, input: Record<string, unknown>) {
	return { toolName, input } as ToolCallEvent;
}

describe("github-comment-guard", () => {

	test("blocks a human reply using the current MCP schema", async () => {
		const { handler, exec } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event(
			"mcp__tools_github_mcp__add_reply_to_pull_request_comment",
			{ owner: "owner", repo: "repo", pullNumber: 7, commentId: 42, body: "reply" },
		));

		expect(result).toEqual(expect.objectContaining({ block: true }));
		expect(exec).toHaveBeenCalledTimes(2);
		expect(exec.mock.calls[0]?.[1]?.[3]).toContain("/repos/owner/repo/pulls/comments/42");
	});

	test("uses the enterprise host for MCP author lookup", async () => {
		const { handler, exec } = makeApi({ login: "octocat", type: "User" });
		await handler(event(
			"mcp__tools_github_mcp__add_reply_to_pull_request_comment",
			{ owner: "owner", repo: "repo", pullNumber: 7, commentId: 42, body: "reply" },
		));

		expect(exec.mock.calls[0]?.[1]?.[0]).toStartWith("GH_HOST=github.tools.sap");
	});

	test("allows a bot reply using the current MCP schema", async () => {
		const { handler } = makeApi({ login: "dependabot[bot]", type: "Bot" });
		const result = await handler(event(
			"mcp__tools_github_mcp__add_reply_to_pull_request_comment",
			{ owner: "owner", repo: "repo", pullNumber: 7, commentId: 42, body: "reply" },
		));

		expect(result).toBeUndefined();
	});

	test("blocks comments added to a pending review", async () => {
		const { handler, exec } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event(
			"mcp__tools_github_mcp__add_comment_to_pending_review",
			{ owner: "owner", repo: "repo", pullNumber: 7, path: "src/index.ts", body: "comment" },
		));

		expect(result).toEqual(expect.objectContaining({ block: true }));
		expect(exec).not.toHaveBeenCalled();
	});

	test("blocks creating and submitting pull request reviews", async () => {
		const { handler } = makeApi({ login: "octocat", type: "User" });

		for (const method of ["create", "submit_pending"]) {
			const result = await handler(event(
				"mcp__tools_github_mcp__pull_request_review_write",
				{ owner: "owner", repo: "repo", pullNumber: 7, method },
			));
			expect(result).toEqual(expect.objectContaining({ block: true }));
		}
	});

	test("allows review cleanup operations", async () => {
		const { handler } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event(
			"mcp__tools_github_mcp__pull_request_review_write",
			{ owner: "owner", repo: "repo", pullNumber: 7, method: "delete_pending" },
		));

		expect(result).toBeUndefined();
	});

	test("allows pending review comments while the gate is off", async () => {
		const { handler } = makeApi(
			{ login: "octocat", type: "User" },
			{ gateEnabled: false },
		);
		const result = await handler(event(
			"mcp__tools_github_mcp__add_comment_to_pending_review",
			{ owner: "owner", repo: "repo", pullNumber: 7, path: "src/index.ts", body: "comment" },
		));

		expect(result).toBeUndefined();
	});

	test("allows read-only gh api calls", async () => {
		const { handler, exec } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event("bash", {
			command: "gh api /repos/owner/repo/pulls/comments/42",
		}));

		expect(result).toBeUndefined();
		expect(exec).not.toHaveBeenCalled();
	});

	test("blocks gh api replies to human review comments", async () => {
		const { handler } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event("bash", {
			command: "gh api --method POST /repos/owner/repo/pulls/7/comments/42/replies -f body=reply",
		}));

		expect(result).toEqual(expect.objectContaining({ block: true }));
	});

	test("ignores GitHub comment tools that do not create replies", async () => {
		const { handler, exec } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event("mcp__tools_github_mcp__add_issue_comment", {
			owner: "owner", repo: "repo", issue_number: 7, comment_id: 42, reaction: "+1",
		}));

		expect(result).toBeUndefined();
		expect(exec).not.toHaveBeenCalled();
	});

	test("status leaves both gate states and persistence unchanged", async () => {
		for (const gateEnabled of [true, false]) {
			const { handler, commandHandler, saveGateState } = makeApi(
				{ login: "octocat", type: "User" }, { gateEnabled, persistGateState: true },
			);
			await commandHandler("status", { ui: { notify() {} } });
			const result = await handler(event("mcp__tools_github_mcp__add_comment_to_pending_review", {}));
			if (gateEnabled) expect(result).toEqual(expect.objectContaining({ block: true }));
			else expect(result).toBeUndefined();
			expect(saveGateState).not.toHaveBeenCalled();
		}
	});

	test("does not persist command changes when persistence is disabled", async () => {
		const { handler, commandHandler, saveGateState } = makeApi(
			{ login: "octocat", type: "User" }, { persistGateState: false },
		);
		await commandHandler("off", { ui: { notify() {} } });
		expect(await handler(event("mcp__tools_github_mcp__add_comment_to_pending_review", {}))).toBeUndefined();
		expect(saveGateState).not.toHaveBeenCalled();
	});

	test("persists command changes when persistence is enabled", async () => {
		const { commandHandler, saveGateState } = makeApi(
			{ login: "octocat", type: "User" },
			{ persistGateState: true },
		);
		await commandHandler("off", { ui: { notify() {} } });

		expect(saveGateState).toHaveBeenCalledWith({ gateEnabled: false });
	});

	test("bare command toggles the gate and persists each transition", async () => {
		const { handler, commandHandler, saveGateState } = makeApi(
			{ login: "octocat", type: "User" }, { persistGateState: true },
		);
		await commandHandler("", { ui: { notify() {} } });
		expect(await handler(event("mcp__tools_github_mcp__add_comment_to_pending_review", {}))).toBeUndefined();
		expect(saveGateState).toHaveBeenLastCalledWith({ gateEnabled: false });
		await commandHandler("", { ui: { notify() {} } });
		expect(await handler(event("mcp__tools_github_mcp__add_comment_to_pending_review", {})))
			.toEqual(expect.objectContaining({ block: true }));
		expect(saveGateState).toHaveBeenLastCalledWith({ gateEnabled: true });
	});

	test("explicit commands remain idempotent and accept existing argument normalization", async () => {
		const { handler, commandHandler } = makeApi({ login: "octocat", type: "User" });
		for (const command of ["off", " OFF "]) {
			await commandHandler(command, { ui: { notify() {} } });
			expect(await handler(event("mcp__tools_github_mcp__add_comment_to_pending_review", {}))).toBeUndefined();
		}
		for (const command of ["on", " ON "]) {
			await commandHandler(command, { ui: { notify() {} } });
			expect(await handler(event("mcp__tools_github_mcp__add_comment_to_pending_review", {})))
				.toEqual(expect.objectContaining({ block: true }));
		}
	});

	test("invalid arguments warn without changing either gate state", async () => {
		for (const gateEnabled of [true, false]) {
			const { handler, commandHandler, messages, saveGateState } = makeApi(
				{ login: "octocat", type: "User" }, { gateEnabled, persistGateState: true },
			);
			const notify = mock(() => {});
			for (const command of ["unknown", "on off"]) await commandHandler(command, { ui: { notify } });
			expect(notify).toHaveBeenCalledTimes(2);
			expect(messages).toHaveLength(0);
			expect(saveGateState).not.toHaveBeenCalled();
			const result = await handler(event("mcp__tools_github_mcp__add_comment_to_pending_review", {}));
			if (gateEnabled) expect(result).toEqual(expect.objectContaining({ block: true }));
			else expect(result).toBeUndefined();
		}
	});

	const fakeTheme = {
		fg: (color: string, text: string) => `<fg:${color}>${text}</fg>`,
		bold: (text: string) => `**${text}**`,
		bg: (color: string, text: string) => `<bg:${color}>${text}</bg>`,
		symbols: {
			icon: (name: string) => (name === "shield" ? "🛡" : ""),
			symbol: (key: string) => (key === "status.disabled" ? "✗" : key === "status.success" ? "✓" : ""),
		},
	};

	test("status renderer shows bordered card with background and padding when gate is on", () => {
		const { renderers } = makeApi({ login: "octocat", type: "User" }, { gateEnabled: true });
		const renderer = renderers.get("github-comment-gate-status");
		if (!renderer) throw new Error("status renderer was not registered");
		const lines = renderer({ details: { gateEnabled: true, persistGateState: true } }, {}, fakeTheme).render();
		const joined = lines.join("\n");
		expect(lines[0]).toContain("╭");
		expect(lines[0]).toContain("╮");
		expect(lines.at(-1)).toContain("╰");
		expect(lines.at(-1)).toContain("╯");
		for (const line of lines.slice(1, -1)) expect(line).toContain("│");
		expect(joined).toContain("customMessageBg");
		expect(joined).toContain("GitHub gate ON");
		expect(joined).toContain("persistent");
		expect(joined).toContain("Blocked");
		expect(joined).toContain("Reviews, human replies");
		expect(joined).toContain("Allowed");
		expect(joined).toContain("Bot replies, top-level comments");
		expect(lines[1]).toMatch(/ {2,}.*<\/bg>/);
	});

	test("status renderer shows OFF state with session-only mode", () => {
		const lines = statusCardLines(false, false, fakeTheme);
		const joined = lines.join("\n");
		expect(joined).toContain("GitHub gate OFF");
		expect(joined).toContain("session-only");
		expect(joined).toContain("╭");
		expect(joined).toContain("customMessageBg");
	});

	test("gate-state renderer shows on and off", () => {
		const { renderers } = makeApi({ login: "octocat", type: "User" });
		const renderer = renderers.get("github-comment-gate-state");
		if (!renderer) throw new Error("state renderer was not registered");
		expect(renderer({ details: { gateEnabled: true } }, {}, fakeTheme).render()[0]).toContain("GitHub gate on.");
		expect(renderer({ details: { gateEnabled: false } }, {}, fakeTheme).render()[0]).toContain("GitHub gate off.");
	});

	test("blocks quote injection in repo", async () => {
		const { handler, exec } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event(
			"mcp__tools_github_mcp__add_reply_to_pull_request_comment",
			{ owner: "owner'; rm -rf / #", repo: "repo", commentId: 42, body: "reply" },
		));
		expect(result).toEqual(expect.objectContaining({ block: true }));
		expect(exec).not.toHaveBeenCalled();
	});

	test("blocks non-numeric comment ID", async () => {
		const { handler, exec } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event(
			"mcp__tools_github_mcp__add_reply_to_pull_request_comment",
			{ owner: "owner", repo: "repo", commentId: "42; evil", body: "reply" },
		));
		expect(result).toEqual(expect.objectContaining({ block: true }));
		expect(exec).not.toHaveBeenCalled();
	});

	test("blocks when author lookup fails", async () => {
		const { handler, exec } = makeApi({ login: "octocat", type: "User" });
		(exec as unknown as { mockImplementation: (fn: () => Promise<unknown>) => void }).mockImplementation(async () => ({ code: 1, stdout: "", stderr: "fail" }));
		const result = await handler(event(
			"mcp__tools_github_mcp__add_reply_to_pull_request_comment",
			{ owner: "owner", repo: "repo", commentId: 42, body: "reply" },
		));
		expect(result).toEqual(expect.objectContaining({ block: true, reason: expect.stringContaining("lookup failed") }));
	});

	test("blocks gh pr review in Bash", async () => {
		const { handler } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event("bash", { command: "gh pr review 7 --approve" }));
		expect(result).toEqual(expect.objectContaining({ block: true }));
	});

	test("blocks POST to /pulls/<n>/reviews in Bash", async () => {
		const { handler } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event("bash", { command: "gh api /repos/owner/repo/pulls/7/reviews --method POST -f event=APPROVE" }));
		expect(result).toEqual(expect.objectContaining({ block: true }));
	});

	test("allows read-only review listing in Bash", async () => {
		const { handler } = makeApi({ login: "octocat", type: "User" });
		const result = await handler(event("bash", { command: "gh api /repos/owner/repo/pulls/7/reviews" }));
		expect(result).toBeUndefined();
	});
});
