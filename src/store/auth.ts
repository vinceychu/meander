/**
 * The AuthStore adapter (auth-keys wave, 2026-09-19): the flat {VAR: value}
 * auth.json map at config.AUTH_FILE — the SAME file the Electron app has
 * always hand-edited (owner decision: option A — same file, env-located,
 * zero migration). 0600, atomic writes, hand-edits keep working (the file
 * is re-read from disk on every access). Reserved endpoint-bound metadata
 * is kept in the same record but excluded from ordinary env-key projection.
 *
 * The server applies shape validation before ordinary key writes and env
 * precedence on top of authVars(). Endpoint-bound custom credentials use
 * their dedicated atomic writers below. Ordinary key reads fall back to
 * the backup when the primary file is absent or corrupt. Strict reads
 * use the backup only when the primary file is absent, so writes cannot
 * overwrite an unreadable or corrupt record as {}.
 * All writes preserve unrelated JSON values, including entries not yet
 * understood by this version. Only the ordinary read projection filters
 * out non-string values.
 */

import fs from "node:fs";
import path from "node:path";
import { AUTH_FILE } from "../../config.ts";
import type { AuthStore } from "../core/ports.ts";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { CUSTOM_AUTH_BINDING, parseCustomAuthBinding, type CustomAuthBinding } from "../core/custom-provider-auth.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** A second copy of the keys beside auth.json: if auth.json ever goes
 *  missing or corrupt (a bad hand-edit, a half-finished copy), the keys
 *  come back from here instead of looking like "no keys yet". */
const BACKUP_FILE = () => path.join(path.dirname(AUTH_FILE), "auth.backup.json");

/** Custom transcription credentials are private to their one API base URL.
 * Never project the record into the ordinary key inventory or environment. */
const CUSTOM_STT_AUTH = "LH_CUSTOM_STT_AUTH";
export interface CustomSttAuth { baseUrl: string; key: string }

/** Storage failures happen before the atomic replacement commits. The
 * HTTP adapter may report that no changes were saved without disclosing
 * file contents, locations or filesystem errors. */
export class AuthStorageError extends Error {
	constructor(readonly code?: string) { super("Authorization storage unavailable"); }
}

/** ENOENT can also mean a dangling symlink in the file or its ancestors.
 * Confirm that the nearest existing parent is a usable directory, as for
 * the strict settings reader. */
function authFileIsAbsent(): boolean {
	let candidate = AUTH_FILE;
	for (;;) {
		try { fs.lstatSync(/* turbopackIgnore: true */ candidate); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
			const parent = path.dirname(candidate);
			if (parent === candidate) return false;
			candidate = parent;
			continue;
		}
		if (candidate === AUTH_FILE) return false;
		try {
			if (!fs.statSync(/* turbopackIgnore: true */ candidate).isDirectory()) return false;
			fs.accessSync(/* turbopackIgnore: true */ candidate, fs.constants.R_OK | fs.constants.X_OK);
			return true;
		} catch { return false; }
	}
}

/** The strict read behind every write: an absent file is the
 * backup, or {} without one. An
 * unreadable, corrupt or non-object file throws, so a hand-edit typo is
 * never rewritten as a one-key file (issue #523). */
function readStoredMap(): Record<string, unknown> {
	let text: string;
	try {
		text = fs.readFileSync(AUTH_FILE, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT" && authFileIsAbsent()) return readBackup() ?? {};
		throw new AuthStorageError();
	}
	const map = parseMap(text);
	if (!map) throw new AuthStorageError();
	return map;
}

/** The JSON object in text, or null when it is corrupt or not an object. */
function parseMap(text: string): Record<string, unknown> | null {
	try {
		const raw: unknown = JSON.parse(text);
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
		return raw as Record<string, unknown>;
	} catch {
		return null;
	}
}

/** The backup copy, or null when it is absent, unreadable or corrupt. */
function readBackup(): Record<string, unknown> | null {
	try {
		return parseMap(fs.readFileSync(BACKUP_FILE(), "utf8"));
	} catch {
		return null;
	}
}

/** The ordinary string projection: non-string values drop. */
function stringVars(raw: Record<string, unknown>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(raw).filter(([name, v]) => name !== CUSTOM_STT_AUTH && typeof v === "string") as [string, string][],
	);
}

/** The flat string→string map. Ordinary reads never throw: an unusable
 *  file falls back to the backup, and with no backup is {}. */
function readMap(): Record<string, string> {
	try {
		return stringVars(readStoredMap());
	} catch {
		return stringVars(readBackup() ?? {});
	}
}

/** Presence only, on one strict read: malformed/unreadable storage is not
 * known absence. The forgiving env/admission read above stays unchanged. */
export function readStoredAuthPresence(ids: readonly string[]): boolean | null {
	try {
		const vars = stringVars(readStoredMap());
		return ids.some(id => Object.hasOwn(vars, id));
	} catch {
		return null;
	}
}

/** Write the map atomically at mode 0600: a partial write must never
 *  leave a 0644 file (secrets) or a truncated JSON (looks like "no keys").
 *  atomic-write.ts sets the mode on the temp file before the rename, so
 *  the mode never exists relaxed on the final path. A second copy
 *  (BACKUP_FILE) is written best effort so a lost auth.json never loses
 *  the keys. */
function writeMap(map: Record<string, unknown>): void {
	try {
		writeFile(AUTH_FILE, map);
	} catch (error) {
		throw new AuthStorageError((error as NodeJS.ErrnoException).code);
	}
	try {
		writeFile(BACKUP_FILE(), map);
	} catch {
		/* the backup is best effort; auth.json is already saved */
	}
}

function writeFile(file: string, map: Record<string, unknown>): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(map, null, "\t")}\n`, { mode: 0o600 });
}

export const authStore: AuthStore = {
	authVars() {
		return readMap();
	},
	setAuthVar(name, value) {
		assertOrdinaryVar(name);
		const map = readStoredMap();
		Object.defineProperty(map, name, { value, enumerable: true, configurable: true, writable: true });
		writeMap(map);
	},
	deleteAuthVar(name) {
		assertOrdinaryVar(name);
		const map = readStoredMap();
		if (!Object.hasOwn(map, name)) return; // absent = silent success, idempotent
		delete map[name];
		writeMap(map);
	},
};

/** Custom reads/writes additionally validate the reserved credential pair. */
function readCustomMap(): Record<string, unknown> {
	const map = readStoredMap();
	if (Object.hasOwn(map, CUSTOM_AUTH_BINDING) && !parseCustomAuthBinding(map[CUSTOM_AUTH_BINDING])) throw new Error("Invalid custom authorization record");
	if (Object.hasOwn(map, CUSTOM_PROVIDER.envVar) && typeof map[CUSTOM_PROVIDER.envVar] !== "string") throw new Error("Invalid custom credential record");
	return map;
}
function assertOrdinaryVar(name: string): void {
	if (name === CUSTOM_AUTH_BINDING || name === CUSTOM_PROVIDER.envVar || name === CUSTOM_STT_AUTH) throw new Error("Use the custom endpoint editor");
}
/** One immutable file snapshot. Keyless callers never invoke fileKey(). */
export function readCustomAuth() {
	const map = readCustomMap();
	return { binding: parseCustomAuthBinding(map[CUSTOM_AUTH_BINDING]), fileKey: () => map[CUSTOM_PROVIDER.envVar] as string | undefined };
}
/** Replace just the custom pair in ONE existing atomic record write. */
export function writeCustomAuth(binding: CustomAuthBinding | undefined, fileKey: string | undefined): void {
	const map = readCustomMap();
	if (binding && !parseCustomAuthBinding(JSON.stringify(binding))) throw new Error("Invalid custom authorization record");
	if (fileKey === undefined) delete map[CUSTOM_PROVIDER.envVar];
	else Object.defineProperty(map, CUSTOM_PROVIDER.envVar, { value: fileKey, enumerable: true, configurable: true, writable: true });
	if (binding === undefined) delete map[CUSTOM_AUTH_BINDING];
	else Object.defineProperty(map, CUSTOM_AUTH_BINDING, { value: JSON.stringify(binding), enumerable: true, configurable: true, writable: true });
	writeMap(map);
}

/** Read the bound credential from one snapshot; malformed/absent records are
 * unusable. Strict writes preserve unrelated entries in the auth file. */
export function readCustomSttAuth(): CustomSttAuth | undefined {
	try {
		const raw = readStoredMap()[CUSTOM_STT_AUTH];
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
		const { baseUrl, key } = raw as Record<string, unknown>;
		if (typeof baseUrl !== "string" || typeof key !== "string" || !/^[!-~]{1,8192}$/.test(key)) return undefined;
		return { baseUrl, key };
	} catch { return undefined; }
}

export function writeCustomSttAuth(credential: CustomSttAuth | undefined): void {
	const map = readStoredMap();
	if (credential) map[CUSTOM_STT_AUTH] = credential;
	else {
		if (!Object.hasOwn(map, CUSTOM_STT_AUTH)) return;
		delete map[CUSTOM_STT_AUTH];
	}
	writeMap(map);
}
