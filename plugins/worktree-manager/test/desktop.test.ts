import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

import { AdvisoryTracker } from "../src/advisory.ts";
import { selectBackend } from "../src/backends.ts";
import worktreeManager from "../src/worktree-manager.ts";
import { IncidentStore } from "../src/incident-store.ts";
import { WorktreeService } from "../src/worktree-service.ts";

const directories: string[] = [];

afterEach(async () => {
	await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function setup(settings?: unknown) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "worktree-manager-desktop-")));
	directories.push(root);
	const appHome = join(root, "app");
	if (settings !== undefined) {
		await mkdir(appHome);
		await writeFile(join(appHome, "settings.json"), JSON.stringify(settings));
	}
	let worktrees = `worktree ${root}\nbranch refs/heads/main\n`;
	const calls: Array<{ command: string; args: string[] }> = [];
	const runner = {
		exec: async (command: string, args: string[]) => {
			calls.push({ command, args });
			return {
				stdout: args[0] === "rev-parse" && args[1] === "--show-toplevel" ? `${root}\n`
					: args[0] === "worktree" && args[1] === "list" ? worktrees : "",
				stderr: "", code: 0, killed: false,
			};
		},
	};
	const backend = selectBackend(runner, { HC_TERMINAL_ID: "t1", HERDR_APP_HOME: appHome });
	const incidents = new IncidentStore(join(root, "incidents.json"));
	const service = new WorktreeService(runner, incidents, backend);
	return { root, appHome, runner, calls, backend, incidents, service, setWorktrees: (output: string) => { worktrees = output; } };
}

describe("Desktop placement", () => {
	test("creates and removes slash-named branches through Git in the configured directory", async () => {
		const state = await setup();
		await mkdir(state.appHome);
		await writeFile(join(state.appHome, "settings.json"), JSON.stringify({ worktrees: { directory: join(state.root, "checkouts") } }));
		const path = join(state.root, "checkouts", basename(state.root), "fix-topic");
		const created = await state.service.execute({ action: "create", repository: state.root, branch: "fix/topic", baseRef: "HEAD", gitGlobalArgs: [], worktreeArgs: [] });
		expect(created.backend).toBe("herdr-desktop");
		expect(created.path).toBe(path);
		expect(state.calls).toContainEqual({ command: "git", args: ["worktree", "add", "-b", "fix/topic", path, "HEAD"] });
		await mkdir(path, { recursive: true });
		state.setWorktrees(`worktree ${state.root}\nbranch refs/heads/main\n\nworktree ${path}\nbranch refs/heads/fix/topic\n`);
		await state.service.execute({ action: "remove", repository: state.root, path, gitGlobalArgs: [], worktreeArgs: [] });
		expect(state.calls).toContainEqual({ command: "git", args: ["worktree", "remove", path] });
		expect(state.calls.every((call) => call.command === "git")).toBeTrue();
	});

	for (const settings of [undefined, {}, { worktrees: {} }]) {
		test(`uses the Desktop default with settings ${JSON.stringify(settings)}`, async () => {
			const { root, backend } = await setup(settings);
			expect(await backend.placementPolicy({ repository: root })).toEqual({
				kind: "local", expected: join(homedir(), ".herdr", "worktrees", basename(root)),
				managedRoot: join(homedir(), ".herdr", "worktrees", basename(root)),
			});
		});
	}

	test("resolves a home-relative directory", async () => {
		const { root, backend } = await setup({ worktrees: { directory: "~/custom-worktrees" } });
		const policy = await backend.placementPolicy({ repository: root });
		if (policy.kind !== "local") throw new Error("Expected Desktop placement");
		expect(policy.managedRoot).toBe(join(homedir(), "custom-worktrees", basename(root)));
	});

	for (const directory of ["relative/worktrees", "", 42]) {
		test(`rejects invalid configured directory ${JSON.stringify(directory)} before creation`, async () => {
			const { root, service, calls } = await setup({ worktrees: { directory } });
			await expect(service.execute({ action: "create", repository: root, branch: "topic", baseRef: "HEAD", gitGlobalArgs: [], worktreeArgs: [] })).rejects.toThrow("absolute or home-relative");
			expect(calls.some((call) => call.args[1] === "add")).toBeFalse();
		});
	}

	test("does not create under a fallback directory when settings are malformed", async () => {
		const { root, appHome, service, calls } = await setup({});
		await writeFile(join(appHome, "settings.json"), "{");
		await expect(service.execute({ action: "create", repository: root, branch: "topic", baseRef: "HEAD", gitGlobalArgs: [], worktreeArgs: [] })).rejects.toThrow("Invalid Herdr Desktop settings");
		expect(calls.some((call) => call.args[1] === "add")).toBeFalse();
	});

	test("keeps nested TUI placement and uses plain Git without a terminal marker", async () => {
		const { runner } = await setup();
		expect(selectBackend(runner, { HERDR_ENV: "1", HC_TERMINAL_ID: "t1" }).id).toBe("herdr");
		expect(selectBackend(runner, {}).id).toBe("git");
		expect(selectBackend(runner, { HC_TERMINAL_ID: " " }).id).toBe("git");
	});

	test("does not warn for Desktop placement but still warns for an outside checkout", async () => {
		const { root, backend, service, incidents } = await setup();
		const policy = await backend.placementPolicy({ repository: root });
		if (policy.kind !== "local") throw new Error("Expected Desktop placement");
		const tracker = new AdvisoryTracker(service, incidents);
		const ctx = { setTimeout: () => Symbol("timer"), clearTimer: () => {} } as unknown as ExtensionContext;
		await tracker.observe("accepted", `git worktree add ${join(policy.managedRoot, "topic")} HEAD`, root, ctx);
		expect(await tracker.complete("accepted", false, ctx)).toBeUndefined();
		await tracker.observe("outside", `git worktree add ${join(root, "outside")} HEAD`, root, ctx);
		expect(await tracker.complete("outside", false, ctx)).toContain("herdr-desktop placement policy");
	});

	test("startup clears removed and Desktop-accepted incidents but retains genuine mismatches", async () => {
		const { root, backend, service, incidents, runner, setWorktrees } = await setup();
		const policy = await backend.placementPolicy({ repository: root });
		if (policy.kind !== "local") throw new Error("Expected Desktop placement");
		const accepted = join(policy.managedRoot, "topic");
		const outside = join(root, "outside");
		for (const path of [accepted, outside, join(root, "removed")]) {
			await incidents.record({ repository: root, path, backend: "git", expected: join(root, ".omp", "worktrees"), createdAt: "2026-01-01T00:00:00.000Z" });
		}
		setWorktrees(`worktree ${root}\nbranch refs/heads/main\n\nworktree ${accepted}\nbranch refs/heads/topic\n\nworktree ${outside}\nbranch refs/heads/outside\n`);
		const handlers: Record<string, (event: unknown, ctx: ExtensionContext) => unknown> = {};
		const messages: string[] = [];
		const schema = { describe: () => schema, optional: () => schema };
		const api = {
			...runner,
			zod: { array: () => schema, enum: () => schema, object: () => schema, string: () => schema },
			registerTool: () => {},
			on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => { handlers[event] = handler; },
			sendMessage: (message: string) => { messages.push(message); },
		} as unknown as ExtensionAPI;
		worktreeManager(api, { incidents, service });
		await handlers["session_start"]?.({}, { cwd: root } as ExtensionContext);
		expect(await incidents.list(root)).toEqual([expect.objectContaining({ path: outside })]);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain(outside);
		expect(messages[0]).not.toContain(accepted);
		expect(messages[0]).not.toContain(join(root, "removed"));
	});
});
