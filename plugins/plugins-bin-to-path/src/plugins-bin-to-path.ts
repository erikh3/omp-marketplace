import { type ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { getEnabledPlugins } from "@oh-my-pi/pi-coding-agent/extensibility/plugins";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

export interface PluginPathEntry {
	name: string;
	path: string;
	scope?: "user" | "project";
	enabled?: boolean;
}

/**
 * Collect `bin/` directories for enabled plugins. Project entries shadow user
 * entries with the same package name. Duplicates are dropped, and only
 * directories that exist are returned.
 */
export function binDirsForPlugins(
	plugins: readonly PluginPathEntry[],
	exists: (path: string) => boolean = existsSync,
): string[] {
	const byName = new Map<string, PluginPathEntry>();
	for (const plugin of plugins) {
		if (plugin.enabled === false) continue;
		const existing = byName.get(plugin.name);
		if (existing && existing.scope !== "project" && plugin.scope !== "project") continue;
		if (existing?.scope === "project" && plugin.scope !== "project") continue;
		byName.set(plugin.name, plugin);
	}
	const seen = new Set<string>();
	const binDirs: string[] = [];
	for (const plugin of byName.values()) {
		const binDir = join(plugin.path, "bin");
		if (seen.has(binDir)) continue;
		seen.add(binDir);
		if (exists(binDir)) binDirs.push(binDir);
	}
	return binDirs;
}

/** Prepend `binDirs` to a PATH string without duplicate entries. */
export function prependToPath(binDirs: string[], currentPath: string): string {
	if (binDirs.length === 0) return currentPath;
	const existing = currentPath.split(delimiter).filter(Boolean);
	const toAdd = binDirs.filter((dir) => !existing.includes(dir));
	if (toAdd.length === 0) return currentPath;
	return [...toAdd, ...existing].join(delimiter);
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		const plugins = await getEnabledPlugins(ctx.cwd);
		const binDirs = binDirsForPlugins(plugins);
		if (binDirs.length === 0) return;

		// omp caches this object process-wide before extensions load. Every Bash
		// execution reads it, including restricted subagents that load no extensions.
		const shellEnv = pi.pi.settings.getShellConfig().env;
		shellEnv.PATH = prependToPath(binDirs, shellEnv.PATH ?? "");

		// Eval kernels and extension-spawned children read the live process env.
		process.env.PATH = prependToPath(binDirs, process.env.PATH ?? "");
		pi.logger.info(`Bin dirs: ${binDirs}`);
	});
}
