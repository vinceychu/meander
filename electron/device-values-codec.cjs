"use strict";

// Meander's own per-device settings (day/night mode, Notes tabs, bookmarks and
// view options). The app keeps them in localStorage, which is empty on every
// launch of a desktop app that starts its own server on a new port; this is the
// copy in the desktop's preference file. Format:
// {"version":1,"values":{storageKey:rawString}}. Names aren't an allowlist, so
// builds of different versions can share the file.
const DEVICE_VALUES_KEY = "meander:device";
const MAX_NAMES = 64;
const MAX_BYTES = 512 * 1024;

const isName = name => /^lh:[a-z][a-z0-9-]{0,60}$/.test(name);
const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);

/** The saved strings by storage key, or undefined for anything unreadable. */
function readDeviceValues(raw) {
	if (raw === null) return {};
	if (typeof raw !== "string" || byteLength(raw) > MAX_BYTES) return;
	let data;
	try { data = JSON.parse(raw); }
	catch { return; }
	if (data?.version !== 1 || !isObject(data.values)) return;
	const entries = Object.entries(data.values);
	if (entries.length > MAX_NAMES || !entries.every(([name, value]) => isName(name) && typeof value === "string")) return;
	return data.values;
}
// Shared with the browser bundle, which has no Buffer.
const byteLength = text => new TextEncoder().encode(text).length;

const writeDeviceValues = values => JSON.stringify({ version: 1, values });
/** A save carries only what changed; keep the other values. */
const mergeDeviceValues = (saved, next) => ({ ...saved, ...next, values: { ...saved.values, ...next.values } });

module.exports = { DEVICE_VALUES_KEY, MAX_BYTES, readDeviceValues, writeDeviceValues, mergeDeviceValues };
