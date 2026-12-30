/**
 * Unsaved note text, kept on this device's disk (2026-12-30). Every edit goes
 * here at once, before any network. A crash, a force quit, a server restart or
 * a lost connection leaves the text to be restored on the next open. A draft
 * goes away only when the server confirms that exact text.
 *
 * IndexedDB with strict durability, not localStorage: Chromium writes
 * localStorage to disk only every so often, and killing the app lost up to
 * 40 s of it.
 */
export interface NoteDraft {
	/** The vault it belongs to: the same path can exist in another one. */
	vault: string;
	path: string;
	text: string;
	/** The disk time of the note the edit started from. */
	mtime: number;
	/** Text sent to the server since. If the disk holds it, that is our own
	 *  save whose answer never came, not another device's edit. */
	sent?: string;
	at: number;
}
/** Two windows can edit one note. Each keeps its own draft. */
const WINDOW = Math.random().toString(36).slice(2, 10);
const STORE = "drafts";
const keyOf = (vault: string, path: string, win = WINDOW) => JSON.stringify([vault, path, win]);

/** What is on disk, or on its way there. */
const drafts = new Map<string, NoteDraft>();
/** Notes whose text could not be written to disk. */
const failed = new Set<string>();
let db: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
	return (db ??= new Promise<IDBDatabase>((resolve, reject) => {
		const req = indexedDB.open("meander-drafts", 1);
		req.onupgradeneeded = () => req.result.createObjectStore(STORE);
		req.onsuccess = () => {
			req.result.onclose = () => { db = null; };
			resolve(req.result);
		};
		req.onerror = () => reject(req.error);
	}).catch((err) => {
		db = null;
		throw err;
	}));
}

/** One write per key at a time; while it runs only the newest text waits. */
const writing = new Map<string, { again: boolean }>();
function persist(key: string): void {
	const now = writing.get(key);
	if (now) {
		now.again = true;
		return;
	}
	const state = { again: false };
	writing.set(key, state);
	void open()
		.then((d) => new Promise<void>((resolve, reject) => {
			const tx = d.transaction(STORE, "readwrite", { durability: "strict" });
			const draft = drafts.get(key);
			if (draft) tx.objectStore(STORE).put(draft, key);
			else tx.objectStore(STORE).delete(key);
			tx.oncomplete = () => resolve();
			tx.onerror = tx.onabort = () => reject(tx.error);
		}))
		.then(() => failed.delete(key), () => { if (drafts.has(key)) failed.add(key); })
		.finally(() => {
			writing.delete(key);
			if (state.again) persist(key);
		});
}

let loading: Promise<void> | null = null;
/** Read what an earlier run left. Every read below needs this first. */
export function loadDrafts(): Promise<void> {
	return (loading ??= open()
		.then((d) => new Promise<void>((resolve, reject) => {
			const store = d.transaction(STORE).objectStore(STORE);
			const keys = store.getAllKeys(), values = store.getAll();
			values.onsuccess = () => {
				(values.result as NoteDraft[]).forEach((v, i) => {
					const key = String(keys.result[i]);
					if (!drafts.has(key)) drafts.set(key, v);
				});
				resolve();
			};
			values.onerror = () => reject(values.error);
		}))
		.catch(() => { /* No storage here: the server copy is the only one. */ }));
}

export function writeDraft(vault: string, path: string, text: string, mtime: number): void {
	const key = keyOf(vault, path);
	drafts.set(key, { vault, path, text, mtime, sent: drafts.get(key)?.sent, at: Date.now() });
	persist(key);
}

/** A save of this text is about to leave. */
export function draftSent(vault: string, path: string, sent: string): void {
	const key = keyOf(vault, path);
	const d = drafts.get(key);
	if (!d) return;
	drafts.set(key, { ...d, sent });
	persist(key);
}

/** The newest draft of a note, from any window. It becomes this window's own. */
export function takeDraft(vault: string, path: string): NoteDraft | null {
	let found: [string, NoteDraft] | null = null;
	for (const e of drafts) if (e[1].vault === vault && e[1].path === path && (!found || e[1].at > found[1].at)) found = e;
	if (!found) return null;
	const [key, draft] = found;
	const own = keyOf(vault, path);
	if (key !== own) {
		drafts.set(own, draft);
		persist(own);
		drafts.delete(key);
		persist(key);
	}
	return draft;
}

/** Drop this window's draft; with `text`, only if it still holds that text. */
export function clearDraft(vault: string, path: string, text?: string): void {
	const key = keyOf(vault, path);
	const d = drafts.get(key);
	if (!d || (text !== undefined && d.text !== text)) return;
	drafts.delete(key);
	persist(key);
}

/** The note moved: its drafts go with it. */
export function moveDrafts(vault: string, moved: (path: string) => string | null): void {
	for (const [key, d] of [...drafts]) {
		const to = d.vault === vault ? moved(d.path) : null;
		if (to === null) continue;
		const next = keyOf(vault, to, (JSON.parse(key) as string[])[2]);
		drafts.set(next, { ...d, path: to });
		persist(next);
		drafts.delete(key);
		persist(key);
	}
}

/** The note was deleted on purpose. */
export function dropDrafts(vault: string, gone: (path: string) => boolean): void {
	for (const [key, d] of [...drafts]) if (d.vault === vault && gone(d.path)) {
		drafts.delete(key);
		persist(key);
	}
}

export function draftPaths(vault: string): string[] {
	return [...new Set([...drafts.values()].filter((d) => d.vault === vault).map((d) => d.path))];
}

/** True when this note's unsaved text exists only in memory. */
export function draftFailed(vault: string, path: string): boolean {
	return failed.has(keyOf(vault, path));
}
