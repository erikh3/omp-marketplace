import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { binDirsForPlugins, prependToPath } from "../src/plugins-bin-to-path.ts";

function makePluginRoot(name: string, withBin: boolean): string {
	const root = mkdtempSync(join(tmpdir(), "plugins-bin-test-"));
	const pluginDir = join(root, "node_modules", name);
	mkdirSync(join(pluginDir, "bin"), { recursive: true });
	if (!withBin) rmSync(join(pluginDir, "bin"), { recursive: true, force: true });
	return pluginDir;
}

describe("binDirsForPlugins", () => {
	test("user-only plugin bin appears", () => {
		const dir = makePluginRoot("user-plugin", true);
		expect(binDirsForPlugins([{ name: "user-plugin", path: dir, scope: "user" }])).toEqual([join(dir, "bin")]);
		rmSync(join(dir, "..", ".."), { recursive: true, force: true });
	});

	test("project-only plugin bin appears", () => {
		const dir = makePluginRoot("project-plugin", true);
		expect(binDirsForPlugins([{ name: "project-plugin", path: dir, scope: "project" }])).toEqual([join(dir, "bin")]);
		rmSync(join(dir, "..", ".."), { recursive: true, force: true });
	});

	test("project entry shadows user entry with the same name", () => {
		const userDir = makePluginRoot("shared", true);
		const projectDir = makePluginRoot("shared", true);
		expect(binDirsForPlugins([
			{ name: "shared", path: userDir, scope: "user" },
			{ name: "shared", path: projectDir, scope: "project" },
		])).toEqual([join(projectDir, "bin")]);
		rmSync(join(userDir, "..", ".."), { recursive: true, force: true });
		rmSync(join(projectDir, "..", ".."), { recursive: true, force: true });
	});

	test("disabled plugins are skipped and missing bin directories are skipped", () => {
		const disabledDir = makePluginRoot("disabled-plugin", true);
		const noBinDir = makePluginRoot("no-bin", false);
		expect(binDirsForPlugins([
			{ name: "disabled-plugin", path: disabledDir, scope: "user", enabled: false },
			{ name: "no-bin", path: noBinDir, scope: "user" },
		])).toEqual([]);
		rmSync(join(disabledDir, "..", ".."), { recursive: true, force: true });
		rmSync(join(noBinDir, "..", ".."), { recursive: true, force: true });
	});

	test("duplicate bin directories are deduplicated", () => {
		const dir = makePluginRoot("dup", true);
		expect(binDirsForPlugins([
			{ name: "dup", path: dir, scope: "user" },
			{ name: "dup-again", path: dir, scope: "user" },
		])).toEqual([join(dir, "bin")]);
		rmSync(join(dir, "..", ".."), { recursive: true, force: true });
	});

	test("uses the injected existence check", () => {
		expect(binDirsForPlugins([{ name: "x", path: "/nonexistent" }], () => true)).toEqual(["/nonexistent/bin"]);
		expect(binDirsForPlugins([{ name: "x", path: "/nonexistent" }], () => false)).toEqual([]);
	});
});

describe("prependToPath", () => {
	test("prepends without duplicating", () => {
		const current = ["/usr/bin", "/bin"].join(delimiter);
		expect(prependToPath(["/plugin/bin", "/usr/bin"], current)).toBe(["/plugin/bin", "/usr/bin", "/bin"].join(delimiter));
	});

	test("returns the current PATH unchanged when there is nothing to add", () => {
		expect(prependToPath([], "/usr/bin")).toBe("/usr/bin");
		expect(prependToPath(["/usr/bin"], "/usr/bin")).toBe("/usr/bin");
	});
});
