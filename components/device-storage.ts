/**
 * Per-device settings that survive a desktop restart (Meander, 2026-12-30).
 *
 * localStorage belongs to an origin, and a desktop app running its own server
 * gets a new port, so an empty localStorage, on every launch. Upstream moved its
 * panel layout and shortcuts to the desktop's preference file for that reason;
 * this does the same for Meander's own settings. localStorage stays the working
 * copy that everything reads. Browsers and phones keep only localStorage.
 *
 * A new per-device setting: add its key here and save it with setDeviceItem.
 */
import { DEVICE_VALUES_KEY, readDeviceValues, writeDeviceValues } from "../electron/device-values-codec.cjs";
import { uiPreference } from "./ui-preferences";

export const DEVICE_KEYS = ["lh:theme", "lh:notes-prefs", "lh:notes-state", "lh:notes-bookmarks", "lh:notes-collapsed"] as const;
export type DeviceKey = (typeof DEVICE_KEYS)[number];

/** Set per tab and origin: after a reload localStorage is already this launch's
 *  working copy, and newer than the file if a write to it failed. */
const RESTORED_KEY = "meander:device-restored";

function store(win: Window, values: Partial<Record<DeviceKey, string>>): void {
	if (!win.lh?.uiPreferences) return;
	try {
		void Promise.resolve(uiPreference(win.document, DEVICE_VALUES_KEY).write(writeDeviceValues(values as Record<string, string>)))
			.catch(() => { /* It still holds for this launch. */ });
	} catch { /* As above. */ }
}

/** Fill localStorage from the desktop file. Runs once per launch, before
 *  React reads any of these keys. */
export function restoreDeviceItems(win: Window): void {
	if (!win.lh?.uiPreferences) return;
	try {
		if (win.sessionStorage.getItem(RESTORED_KEY)) return;
		win.sessionStorage.setItem(RESTORED_KEY, "1");
		// The desktop bridge answers synchronously.
		const saved = readDeviceValues(uiPreference(win.document, DEVICE_VALUES_KEY).read());
		if (!saved) return;
		const carry: Partial<Record<DeviceKey, string>> = {};
		for (const key of DEVICE_KEYS) {
			const value = saved[key], here = win.localStorage.getItem(key);
			if (value !== undefined) win.localStorage.setItem(key, value);
			// Set before the file existed, on an origin that kept it.
			else if (here !== null) carry[key] = here;
		}
		if (Object.keys(carry).length) store(win, carry);
	} catch { /* Unreadable: defaults, and nothing is saved over the file. */ }
}

/** Save one setting. Throws when localStorage does, as setItem would. */
export function setDeviceItem(key: DeviceKey, value: string, win: Window = window): void {
	store(win, { [key]: value });
	win.localStorage.setItem(key, value);
}

if (typeof window !== "undefined") restoreDeviceItems(window);
