/**
 * Saving notes (2026-12-30). One save per note at a time: two overlapping
 * saves carried the same base time, so the server took the second for another
 * device's edit, and autosave stopped for that note. A failed save retries
 * until it lands.
 */
export interface SavingNote {
	path: string | null;
	vault: string;
	text: string;
	saved: string;
	mtime: number;
	conflict: { mtime: number } | null;
}
export interface SaverIO {
	/** The note as it is now (it may be typed into during a save). */
	get(id: string): SavingNote | null;
	put(note: SavingNote & { path: string }, content: string): Promise<{ mtime: number }>;
	read(path: string): Promise<{ content: string; mtime: number }>;
	/** `saved` is what the disk holds now, at `mtime`. */
	onSaved(id: string, saved: string, mtime: number): void;
	onConflict(id: string, mtime: number): void;
	onRetry(id: string, error: string | null): void;
	/** Everything typed is on the server (`text`), or was undone. */
	onClean(note: SavingNote, text: string): void;
}
const status = (err: unknown) => (err as { status?: number }).status;

export class NoteSaver {
	private running = new Map<string, Promise<void>>();
	private retries = new Map<string, { timer: ReturnType<typeof setTimeout>; tries: number }>();
	/** Text sent whose answer never came: it may be on disk already. */
	private unconfirmed = new Map<string, string>();
	private stopped = false;

	constructor(private readonly io: SaverIO, private readonly retryMs = 1000) {}

	/** Save until the disk has the newest text. Joins a save under way. */
	flush(id: string): Promise<void> {
		const now = this.running.get(id);
		if (now) return now;
		const run = this.run(id).finally(() => this.running.delete(id));
		this.running.set(id, run);
		return run;
	}

	/** The save under way, if any, is over. */
	async settled(id: string): Promise<void> {
		await this.running.get(id);
	}

	private async run(id: string): Promise<void> {
		for (;;) {
			const t = this.io.get(id);
			if (!t?.path || t.conflict) return;
			if (t.text === t.saved) return this.io.onClean(t, t.text);
			const { path, text } = t;
			try {
				const { mtime } = await this.io.put({ ...t, path }, text);
				this.landed(id, t, text, mtime);
			} catch (err) {
				try {
					if (status(err) !== 409) throw err;
					const disk = await this.io.read(path);
					// Our own earlier save, or nothing but a new date: not a conflict.
					if ([t.saved, text, this.unconfirmed.get(id)].includes(disk.content)) this.landed(id, t, disk.content, disk.mtime);
					else return this.io.onConflict(id, disk.mtime);
				} catch (failure) {
					if (status(err) !== 409) this.unconfirmed.set(id, text);
					return this.retryLater(id, (failure as Error).message);
				}
			}
		}
	}

	private landed(id: string, note: SavingNote, saved: string, mtime: number): void {
		this.unconfirmed.delete(id);
		const r = this.retries.get(id);
		if (r) {
			clearTimeout(r.timer);
			this.retries.delete(id);
			this.io.onRetry(id, null);
		}
		this.io.onClean(note, saved);
		this.io.onSaved(id, saved, mtime);
	}

	private retryLater(id: string, error: string): void {
		if (this.stopped) return; // The draft on disk carries it.
		const old = this.retries.get(id);
		if (old) clearTimeout(old.timer);
		const tries = (old?.tries ?? 0) + 1;
		const timer = setTimeout(() => void this.flush(id), Math.min(30_000, this.retryMs * 2 ** (tries - 1)));
		this.retries.set(id, { timer, tries });
		this.io.onRetry(id, error);
	}

	/** Forget a note whose text someone else now carries. */
	drop(id: string): void {
		clearTimeout(this.retries.get(id)?.timer);
		this.retries.delete(id);
	}

	/** The notes app closed: finish what is under way, retry nothing. */
	stop(): void {
		this.stopped = true;
		for (const id of [...this.retries.keys()]) this.drop(id);
	}

	/** The connection is back: do not sit out the wait. */
	retryNow(): void {
		for (const id of this.retries.keys()) void this.flush(id);
	}
}
