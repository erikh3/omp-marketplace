import type {
	ExtensionAPI,
	ExtensionContext,
	ToolCallEvent,
} from "@oh-my-pi/pi-coding-agent";
import { isToolCallEventType } from "@oh-my-pi/pi-coding-agent/extensibility/extensions";

import { AdvisoryTracker, incidentReminder } from "./advisory.ts";
import { IncidentStore } from "./incident-store.ts";
import { StageAdvisor } from "./stage-advisor.ts";
import { WorktreeService } from "./worktree-service.ts";
import type { WorktreeServiceResult } from "./worktree-service.ts";
import type { WorktreeAction, WorktreeRequest } from "./validation.ts";

export interface WorktreeManagerOptions {
	incidents?: IncidentStore;
	service?: WorktreeService;
}

function textResult(text: string, isError = false) {
	return { content: [{ type: "text" as const, text }], details: {}, isError };
}

function requestFromParams(params: unknown): WorktreeRequest {
	if (!params || typeof params !== "object" || !("action" in params) || !("repository" in params)) {
		throw new Error("Invalid worktree_manager parameters");
	}
	const { action, repository } = params;
	const branch = "branch" in params ? params.branch : undefined;
	const baseRef = "baseRef" in params ? params.baseRef : undefined;
	const path = "path" in params ? params.path : undefined;
	const gitGlobalArgs = "gitGlobalArgs" in params ? params.gitGlobalArgs : undefined;
	const worktreeArgs = "worktreeArgs" in params ? params.worktreeArgs : undefined;
	if (
		(action !== "create" && action !== "list" && action !== "remove")
		|| typeof repository !== "string"
		|| (branch !== undefined && typeof branch !== "string")
		|| (baseRef !== undefined && typeof baseRef !== "string")
		|| (path !== undefined && typeof path !== "string")
		|| (gitGlobalArgs !== undefined && (!Array.isArray(gitGlobalArgs) || !gitGlobalArgs.every((argument) => typeof argument === "string")))
		|| (worktreeArgs !== undefined && (!Array.isArray(worktreeArgs) || !worktreeArgs.every((argument) => typeof argument === "string")))
	) {
		throw new Error("Invalid worktree_manager parameters");
	}
	return {
		action,
		repository,
		branch,
		baseRef,
		path,
		gitGlobalArgs: gitGlobalArgs ?? [],
		worktreeArgs: worktreeArgs ?? [],
	};
}

function formatResult(result: WorktreeServiceResult): string {
	const header = `Backend: ${result.backend}\nRepository: ${result.repository}`;
	if (result.action === "list") {
		const locations = result.worktrees
			?.filter((worktree) => !worktree.isMain && !worktree.isPrunable)
			.map((worktree) => `- ${worktree.path}`)
			?? [];
		return `${header}\nWorktree locations:${locations.length > 0 ? `\n${locations.join("\n")}` : " none"}`;
	}
	if (result.action === "create") {
		const location = `${header}\nNew worktree location: ${result.path}`;
		if (!result.dirtyMainWorktree) return location;
		return `${location}\n\nCutover required: main checkout ${result.dirtyMainWorktree} was dirty before creation. This tool does not transfer or undo edits. Before new task work, transfer and verify only this task's changes in the new worktree, then undo only those changes in main, including staged edits and task-created files. Preserve all user and other-task changes. Main must match its pre-task status and staged and unstaged diffs; if it was clean, it must be clean again. Never use git restore ., git reset --hard, or git clean. If ownership is uncertain, stop cleanup and ask the user. All later task edits, tests, staging, and commits belong in the new worktree.`;
	}
	return `${header}\nRemoved worktree location: ${result.path}`;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function effectiveCwd(event: ToolCallEvent, ctx: ExtensionContext): string {
	if (!isToolCallEventType("bash", event)) return ctx.cwd;
	return typeof event.input.cwd === "string" ? event.input.cwd : ctx.cwd;
}

/** Registers the durable Git worktree tool and non-blocking direct-command advice. */
export default function worktreeManager(pi: ExtensionAPI, options: WorktreeManagerOptions = {}): void {
	const incidents = options.incidents ?? new IncidentStore();
	const runner = { exec: (command: string, args: string[], execOptions?: { cwd?: string; signal?: AbortSignal }) => pi.exec(command, args, execOptions) };
	const service = options.service ?? new WorktreeService(runner, incidents);
	const advisory = new AdvisoryTracker(service, incidents);
	const stageAdvisor = new StageAdvisor(runner);
	const z = pi.zod;

	pi.registerTool({
		name: "worktree_manager",
		label: "Worktree manager",
		description: "Create, list, or remove durable Git worktrees using the selected placement backend. Do not supply a destination path to create.",
		approval: "write",
		parameters: z.object({
			action: z.enum(["create", "list", "remove"]),
			repository: z.string().describe("Git top-level directory"),
			branch: z.string().optional().describe("Required for create"),
			baseRef: z.string().optional().describe("Required for create"),
			path: z.string().optional().describe("Existing worktree path required for remove"),
			gitGlobalArgs: z.array(z.string()).optional().describe("Ordered Git flags placed before worktree"),
			worktreeArgs: z.array(z.string()).optional().describe("Ordered Git worktree flags. Herdr supports --trust-repository and remove-only --force"),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				return textResult(formatResult(await service.execute(requestFromParams(params), signal)));
			} catch (error) {
				return textResult(`worktree_manager: ${message(error)}`, true);
			}
		},
	});

	pi.on("tool_call", async (event, ctx) => {
		if (!isToolCallEventType("bash", event)) return;
		const cwd = effectiveCwd(event, ctx);
		await advisory.observe(event.toolCallId, event.input.command, cwd, ctx);
		stageAdvisor.observe(event.toolCallId, event.input.command, cwd);
	});

	pi.on("tool_result", async (event, ctx) => {
		if (event.toolName !== "bash") return;
		const reminder = await advisory.complete(event.toolCallId, event.isError, ctx);
		const hint = await stageAdvisor.complete(event.toolCallId, event.isError);
		if (!reminder && !hint) return;
		return {
			...(reminder ? { content: [{ type: "text" as const, text: `${reminder}\n\n` }, ...event.content] } : {}),
			...(hint ? { additionalContext: hint } : {}),
		};
	});

	pi.on("session_start", async (_event, ctx) => {
		try {
			const repository = await service.resolveRepository(ctx.cwd);
			const unresolved = await service.unresolvedIncidents(repository);
			if (unresolved.length === 0) return;
			pi.sendMessage(unresolved.map(incidentReminder).join("\n\n"), { deliverAs: "nextTurn" });
		} catch {
			// The session may start outside a Git repository.
		}
	});

	pi.on("session_shutdown", (_event, ctx) => {
		advisory.clear(ctx);
		stageAdvisor.clear();
	});
}
