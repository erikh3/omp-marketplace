import { realpath } from "node:fs/promises";

import { selectBackend } from "./backends.ts";
import type { CommandRunner, PlacementPolicy, WorktreeBackend } from "./backends.ts";
import { IncidentStore } from "./incident-store.ts";
import { isPathWithin, requireCreateRequest, requirePathRequest, WorktreeManagerError } from "./validation.ts";
import type { WorktreeRequest } from "./validation.ts";

export interface WorktreeServiceResult {
	action: WorktreeRequest["action"];
	backend: string;
	repository: string;
	path?: string;
	branch?: string;
	worktrees?: Array<{ path: string; branch?: string; isMain: boolean; isPrunable: boolean }>;
	placement?: PlacementPolicy;
	/** Main checkout that had staged, unstaged, or untracked changes before creation. */
	dirtyMainWorktree?: string;
}

/** Coordinates repository validation, backend lifecycle calls, and incident resolution. */
export class WorktreeService {
	private readonly backend: WorktreeBackend;

	constructor(
		private readonly runner: CommandRunner,
		private readonly incidents: IncidentStore,
		backend?: WorktreeBackend,
	) {
		this.backend = backend ?? selectBackend(runner);
	}

	async execute(request: WorktreeRequest, signal?: AbortSignal): Promise<WorktreeServiceResult> {
		const repository = await this.resolveRepository(request.repository, signal);
		const context = { repository, signal };

		switch (request.action) {
			case "create": {
				requireCreateRequest(request);
				const main = (await this.backend.listAll(context)).find((worktree) => worktree.isMain);
				let dirtyMainWorktree: string | undefined;
				if (main) {
					const status = await this.runner.exec("git", ["status", "--porcelain", "--untracked-files=normal"], { cwd: main.path, signal });
					if (status.code !== 0) throw new WorktreeManagerError("Cannot inspect main worktree status before creation");
					if (status.stdout.trim()) dirtyMainWorktree = main.path;
				}
				const created = await this.backend.create(request, context);
				return {
					action: request.action,
					backend: this.backend.id,
					repository,
					branch: request.branch,
					path: created.path,
					placement: created.policy,
					dirtyMainWorktree,
				};
			}
			case "list": {
				const worktrees = await this.backend.listAll(context);
				return { action: request.action, backend: this.backend.id, repository, worktrees };
			}
			case "remove": {
				requirePathRequest(request);
				const originalPath = await this.canonicalPath(request.path);
				await this.backend.remove({ ...request, path: originalPath }, context);
				await this.incidents.clear(repository, originalPath);
				return { action: request.action, backend: this.backend.id, repository, path: originalPath };
			}
		}
	}

	async resolveRepository(repository: string, signal?: AbortSignal): Promise<string> {
		const submitted = await realpath(repository).catch(() => {
			throw new WorktreeManagerError(`Repository path does not exist: ${repository}`);
		});
		const result = await this.runner.exec("git", ["rev-parse", "--show-toplevel"], { cwd: submitted, signal });
		if (result.code !== 0) {
			const detail = (result.stderr || result.stdout).trim();
			throw new WorktreeManagerError(`Repository is not a Git worktree${detail ? `: ${detail}` : ""}`);
		}
		const root = await realpath(result.stdout.trim()).catch(() => {
			throw new WorktreeManagerError("Git did not return a repository root");
		});
		if (submitted !== root) {
			throw new WorktreeManagerError(`Repository must be its Git top-level directory: ${root}`);
		}
		return root;
	}

	async placementForRepository(repository: string, signal?: AbortSignal): Promise<{ repository: string; backend: string; policy: PlacementPolicy }> {
		const root = await this.resolveRepository(repository, signal);
		return {
			repository: root,
			backend: this.backend.id,
			policy: await this.backend.placementPolicy({ repository: root, signal }),
		};
	}

	/** Drops saved incidents whose worktree disappeared or now matches the active placement. */
	async unresolvedIncidents(repository: string) {
		const incidents = await this.incidents.list(repository);
		if (incidents.length === 0) return [];
		const context = { repository };
		const worktrees = await this.backend.listAll(context);
		const policy = await this.backend.placementPolicy(context);
		const unresolved = [];
		for (const incident of incidents) {
			const worktree = worktrees.find((entry) => entry.path === incident.path && !entry.isPrunable);
			if (!worktree || (policy.kind === "local" && isPathWithin(incident.path, policy.managedRoot))) {
				await this.incidents.clear(repository, incident.path);
			} else {
				unresolved.push(incident);
			}
		}
		return unresolved;
	}

	private async canonicalPath(path: string): Promise<string> {
		return realpath(path).catch(() => {
			throw new WorktreeManagerError(`Worktree path does not exist: ${path}`);
		});
	}
}
