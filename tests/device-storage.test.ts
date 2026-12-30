/** Meander's per-device settings survive a desktop relaunch on a new port. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { restoreDeviceItems, setDeviceItem } from "../components/device-storage";
import { DEVICE_VALUES_KEY, MAX_BYTES, readDeviceValues } from "../electron/device-values-codec.cjs";
import { readPreference, updatePreference } from "../electron/ui-preference-values.cjs";

/** One launch: a fresh localStorage over the one desktop file. */
function launch(file: { raw: string | null }, local: Record<string, string> = {}) {
	const items = new Map(Object.entries(local)), session = new Map<string, string>();
	const win = {
		sessionStorage: { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v) },
		localStorage: { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) },
		lh: { uiPreferences: {
			read: (key: string) => { const v = readPreference(key, file.raw); if (file.raw !== null && v === undefined) throw new Error("unreadable"); return v ?? null; },
			write: async (key: string, raw: string) => { file.raw = updatePreference(key, file.raw, raw); },
		} },
	};
	const window = Object.assign(win, { document: { defaultView: win } }) as unknown as Window;
	restoreDeviceItems(window);
	return { window, items };
}

test("night mode and notes tabs come back on the next launch, saved one at a time", () => {
	const file = { raw: null as string | null };
	const first = launch(file);
	setDeviceItem("lh:theme", "light", first.window);
	setDeviceItem("lh:notes-bookmarks", '["a.md"]', first.window);
	assert.deepEqual(Object.fromEntries(launch(file).items), { "lh:theme": "light", "lh:notes-bookmarks": '["a.md"]' });
});

test("a reload keeps what this launch changed, even if the file missed it", () => {
	const file = { raw: null as string | null };
	const { window, items } = launch(file);
	setDeviceItem("lh:theme", "light", window);
	items.set("lh:theme", "dark");
	restoreDeviceItems(window);
	assert.equal(items.get("lh:theme"), "dark");
});

test("settings made before the file existed carry over; an unreadable file is left alone", () => {
	const file = { raw: null as string | null };
	launch(file, { "lh:theme": "dark", "lh:other": "x" });
	assert.deepEqual(readDeviceValues(file.raw), { "lh:theme": "dark" });
	const bad = { raw: '{"version":2}' as string | null };
	launch(bad, { "lh:theme": "dark" });
	assert.equal(bad.raw, '{"version":2}');
});

test("the codec refuses other shapes and oversize files", () => {
	for (const raw of ['{"version":1,"values":{"lh:theme":1}}', '{"version":1,"values":{"theme":"x"}}', "nope",
		JSON.stringify({ version: 1, values: { "lh:theme": "é".repeat(MAX_BYTES / 2) } })]) assert.equal(readDeviceValues(raw), undefined);
	assert.equal(readPreference(DEVICE_VALUES_KEY, '{"version":1,"values":{}}'), '{"version":1,"values":{}}');
});

test("a browser keeps using localStorage alone", () => {
	const items = new Map<string, string>();
	const win = { localStorage: { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) } } as unknown as Window;
	restoreDeviceItems(win);
	setDeviceItem("lh:theme", "dark", win);
	assert.equal(items.get("lh:theme"), "dark");
});
