/**
 * VAULT SYNC FORMAT (2026-12-30). The whole index of a large vault is tens of
 * megabytes. The notes app polled it every 5 s, so over a slow link downloads
 * piled up, held every connection to the server, and saves waited behind them.
 * Now the first load is packed and every later poll carries only what changed.
 * Pure: the server packs, the app applies.
 */
import { NOTE_EXT, dirname, isNotePath, noteTitle, vaultMaps, type NoteMeta, type VaultFile, type VaultIndex } from "./notes.ts";

/** A link: an index into `paths` when it is a plain [[path]] link, else
 *  [path index or -1, target, embed, heading, block]. */
type PackedLink = number | [number, string, 0 | 1, string | null, string | null];
type PackedNote = [
	path: string, size: number, mtime: number, ctime: number, props: NoteMeta["props"], tags: string[], aliases: string[],
	headings: [number, string, number][], links: PackedLink[], tasksTotal: number, tasksDone: number, words: number,
];

export interface VaultPayload {
	version: string;
	/** The version this applies to; null = a complete index. */
	base: string | null;
	vault: { root: string; custom: boolean; defaultRoot: string };
	paths: string[];
	notes: PackedNote[];
	/** Files without a note row: other types, and notes that cannot be read (a note's own row carries the same fields). */
	files: [path: string, size: number, mtime: number, ctime: number][];
	gone: string[];
	folders: string[] | null;
}
/** What GET /api/notes/sync answers. */
export type VaultSync = VaultPayload | { version: string; same: true };

export const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

const bare = (path: string) => (isNotePath(path) ? path.slice(0, -NOTE_EXT.length) : path);

export function packVault(
	part: { notes: readonly NoteMeta[]; files: readonly VaultFile[]; gone?: string[]; folders: string[] | null },
	head: Pick<VaultPayload, "version" | "base" | "vault">,
): VaultPayload {
	const paths: string[] = [];
	const at = new Map<string, number>();
	const ref = (p: string | null) => {
		if (p === null) return -1;
		let i = at.get(p);
		if (i === undefined) at.set(p, (i = paths.push(p) - 1));
		return i;
	};
	const noted = new Set(part.notes.map((n) => n.path));
	return {
		...head,
		paths,
		notes: part.notes.map((n) => [
			n.path, n.size, n.mtime, n.ctime, n.props, n.tags, n.aliases,
			n.headings.map((h) => [h.level, h.text, h.line]),
			n.links.map((l) =>
				l.path !== null && l.target === bare(l.path) && !l.embed && l.heading === undefined && l.block === undefined
					? ref(l.path)
					: [ref(l.path), l.target, l.embed ? 1 : 0, l.heading ?? null, l.block ?? null]),
			n.tasks.total, n.tasks.done, n.words,
		]),
		files: part.files.filter((f) => !noted.has(f.path)).map((f) => [f.path, f.size, f.mtime, f.ctime]),
		gone: part.gone ?? [],
		folders: part.folders,
	};
}

function unpackNote(n: PackedNote, paths: readonly string[]): NoteMeta {
	const [path, size, mtime, ctime, props, tags, aliases, headings, links, total, done, words] = n;
	return {
		path, title: noteTitle(path), folder: dirname(path), size, mtime, ctime, props, tags, aliases,
		headings: headings.map(([level, text, line]) => ({ level, text, line })),
		links: links.map((l) => {
			if (typeof l === "number") return { target: bare(paths[l]!), path: paths[l]!, embed: false };
			const [i, target, embed, heading, block] = l;
			return { target, path: i < 0 ? null : paths[i]!, embed: embed === 1, ...(heading !== null ? { heading } : {}), ...(block !== null ? { block } : {}) };
		}),
		tasks: { total, done },
		words,
	};
}

/** Same outgoing links and tags: the vault-wide maps cannot have changed. */
function sameRelations(a: NoteMeta | undefined, b: NoteMeta): boolean {
	return !!a && a.links.length === b.links.length && a.tags.length === b.tags.length
		&& a.tags.every((t, i) => t === b.tags[i])
		&& a.links.every((l, i) => l.path === b.links[i]!.path && l.target === b.links[i]!.target);
}

/** The index after `payload`, or null when it does not apply to `prev`. */
export function applyVault(prev: { version: string; index: VaultIndex } | null, payload: VaultPayload): VaultIndex | null {
	if (payload.base !== null && prev?.version !== payload.base) return null;
	const before = payload.base === null ? null : prev!.index;
	const notes = new Map(before?.notes.map((n) => [n.path, n]));
	const files = new Map(before?.files.map((f) => [f.path, f]));
	let relations = before === null;
	for (const p of payload.gone) {
		if (notes.delete(p)) relations = true;
		files.delete(p);
	}
	for (const packed of payload.notes) {
		const n = unpackNote(packed, payload.paths);
		relations ||= !sameRelations(notes.get(n.path), n);
		notes.set(n.path, n);
		files.set(n.path, { path: n.path, size: n.size, mtime: n.mtime, ctime: n.ctime });
	}
	for (const [path, size, mtime, ctime] of payload.files) {
		if (notes.delete(path)) relations = true;
		files.set(path, { path, size, mtime, ctime });
	}
	const list = [...notes.values()].sort(byPath);
	const maps = relations ? vaultMaps(list) : { backlinks: before!.backlinks, tags: before!.tags, unresolved: before!.unresolved };
	return { notes: list, files: [...files.values()].sort(byPath), folders: payload.folders ?? before?.folders ?? [], ...maps };
}
