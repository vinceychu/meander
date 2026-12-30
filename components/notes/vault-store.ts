/**
 * The vault index on this device (2026-12-30): opened from a local copy at
 * once, then kept current with small updates (src/core/notes-sync.ts). One
 * request at a time, so a slow link never queues them up.
 */
import { applyVault, Notes, packVault, type VaultPayload, type VaultSync } from "@/src/core";

export type VaultHead = VaultPayload["vault"];
export interface VaultState {
	version: string;
	index: Notes.VaultIndex;
	vault: VaultHead;
	/** When the newest answer was asked for (performance.now()). */
	asOf: number;
}
const DB = "meander-notes", STORE = "index";
const COMPACT_BYTES = 6_000_000;

function openDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open(DB, 1);
		req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}
async function inStore<T>(mode: IDBTransactionMode, use: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const db = await openDb();
	try {
		return await new Promise<T>((resolve, reject) => {
			const tx = db.transaction(STORE, mode);
			const req = use(tx.objectStore(STORE));
			tx.oncomplete = () => resolve(req.result);
			tx.onerror = tx.onabort = () => reject(tx.error);
		});
	} finally {
		db.close();
	}
}

export class VaultStore {
	state: VaultState | null = null;
	private running: Promise<VaultState> | null = null;
	private queued: Promise<VaultState> | null = null;
	private updateBytes = 0;

	/** The copy from last time, or null. Never throws. */
	async restore(): Promise<VaultState | null> {
		try {
			for (const text of await inStore("readonly", (s) => s.getAll() as IDBRequest<string[]>)) {
				const p = JSON.parse(text) as VaultPayload;
				const index = applyVault(this.state, p);
				if (!index) continue;
				this.updateBytes = p.base === null ? 0 : this.updateBytes + text.length;
				this.state = { version: p.version, index, vault: p.vault, asOf: -1 };
			}
		} catch {
			this.state = null; // No copy, or a damaged one: load it all.
		}
		return this.state;
	}

	/** True while a request is under way (a poll then has nothing to add). */
	get busy(): boolean {
		return this.running !== null;
	}

	/** Bring the index up to date. A call during a request gets one that
	 *  starts after it, so it always sees what the caller just wrote. */
	refresh(): Promise<VaultState> {
		if (this.queued) return this.queued;
		if (this.running) {
			this.queued = this.running.catch(() => {}).then(() => {
				this.queued = null;
				return this.refresh();
			});
			return this.queued;
		}
		this.running = this.load().finally(() => { this.running = null; });
		return this.running;
	}

	private async load(): Promise<VaultState> {
		const asOf = performance.now();
		const since = this.state?.version;
		const res = await fetch(`/api/notes/sync${since ? `?since=${encodeURIComponent(since)}` : ""}`, { signal: AbortSignal.timeout(120_000) });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const text = await res.text();
		const got = JSON.parse(text) as VaultSync;
		if ("same" in got) return (this.state = { ...this.state!, asOf });
		const index = applyVault(this.state, got);
		if (!index) throw new Error("The vault update did not fit.");
		this.state = { version: got.version, index, vault: got.vault, asOf };
		void this.keep(text, got).catch(() => { /* No local copy: the next open loads it all. */ });
		return this.state;
	}

	private async keep(text: string, p: VaultPayload): Promise<void> {
		this.updateBytes += p.base === null ? 0 : text.length;
		const whole = p.base === null || this.updateBytes > COMPACT_BYTES;
		if (!whole) return void (await inStore("readwrite", (s) => s.add(text)));
		this.updateBytes = 0;
		const { index, version, vault } = this.state!;
		const all = p.base === null ? text : JSON.stringify(packVault(index, { version, base: null, vault }));
		await inStore("readwrite", (s) => {
			s.clear();
			return s.add(all);
		});
	}
}
