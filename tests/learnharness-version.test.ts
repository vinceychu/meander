/**
 * Plugins and the community catalog state their minimum version in LearnHarness
 * numbers. Meander numbers its releases separately, so package.json records the
 * LearnHarness version it is synced to; without it every newer plugin is refused.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import { parsePluginManifest } from "../src/core/plugins";

const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const version = (JSON.parse(read("package.json")) as { learnharnessVersion: string }).learnharnessVersion;

test("every bundled core plugin accepts the recorded LearnHarness version", () => {
	for (const id of JSON.parse(read("core-plugins.json")) as string[]) {
		assert.doesNotThrow(() => parsePluginManifest(JSON.parse(read(`plugins/${id}/manifest.json`)), id, version), id);
	}
});

test("the plugin host uses it, not Meander's own version, and each sync updates it", () => {
	assert.match(version, /^\d+\.\d+\.\d+$/);
	assert.doesNotMatch(read("src/server/plugins.ts"), /appVersion: packageJson\.version/);
	assert.match(read("scripts/sync-upstream.sh"), /\(version\|learnharnessVersion\|/, "its line conflicts together with version, and ours must win");
});
