/**
 * NOTES SERVICE (2026-11-06): the vault index (cached per file mtime, so a
 * 5,000-note vault re-reads only what changed), search, backlinks with
 * context, unlinked mentions, rename with link updating, and attachment
 * cleanup on delete (Obsidian 1.12's "also delete attachments?" prompt).
 */
import * as store from "../store/notes.ts";
import {
	analyzeNote,
	extractWikiLinks,
	extractMdLinks,
	isNotePath,
	LinkResolver,
	linkNote,
	noteTitle,
	rewriteLinks,
	RelatedIndex,
	relatedEdges,
	searchNotes,
	unlinkedMentions,
	vaultFolders,
	vaultMaps,
	type AnalyzedNote,
	type RelatedEdge,
	type RelatedHit,
	type NoteMeta,
	type VaultFile,
	type VaultIndex,
} from "../core/notes.ts";
import { byPath, packVault, type VaultSync } from "../core/notes-sync.ts";
import { randomUUID } from "node:crypto";
import { notesProgressFrom, type NotesProgress } from "../core/notes-progress.ts";

export { NotesPathError, NotesConflictError } from "../store/notes.ts";
export const notesVault = {
	info: store.vaultInfo,
	setRoot: store.setVaultRoot,
	readText: store.readText,
	readBinary: store.readBinary,
	stat: store.statNote,
	exists: store.exists,
	makeFolder: store.makeFolder,
	writeBinary: store.writeBinary,
};

const textCache = new Map<string, { mtime: number; size: number; text: string }>();
let indexCache: { key: string; index: VaultIndex } | null = null;

function cachedText(f: VaultFile): string | null {
	const hit = textCache.get(f.path);
	if (hit && hit.mtime === f.mtime && hit.size === f.size) return hit.text;
	const text = store.readText(f.path);
	if (text === null) return null;
	textCache.set(f.path, { mtime: f.mtime, size: f.size, text });
	return text;
}

/** Each note's analysis and finished row, kept until its file changes. */
const rows = new Map<string, { file: VaultFile; analyzed: AnalyzedNote; meta: NoteMeta | undefined }>();

export function notesIndex(): VaultIndex {
	const { files, folders } = store.listVault();
	// The app keeps this order too: a link that fits two notes opens the same one.
	files.sort(byPath);
	const key = store.vaultInfo().root + "|" + files.map((f) => `${f.path}:${f.mtime}:${f.size}`).join("|") + "|" + folders.join("|");
	if (indexCache?.key === key) return indexCache.index;
	const live = new Set(files.map((f) => f.path));
	for (const k of textCache.keys()) if (!live.has(k)) textCache.delete(k);
	for (const k of rows.keys()) if (!live.has(k)) rows.delete(k);
	const analyzed: AnalyzedNote[] = [];
	for (const file of files) {
		if (!isNotePath(file.path)) continue;
		let row = rows.get(file.path);
		if (!row || row.file.mtime !== file.mtime || row.file.size !== file.size || row.file.ctime !== file.ctime) {
			const text = cachedText(file);
			if (text === null) {
				rows.delete(file.path);
				continue;
			}
			rows.set(file.path, (row = { file, analyzed: analyzeNote(file, text), meta: undefined }));
		}
		analyzed.push(row.analyzed);
	}
	const resolver = new LinkResolver(files, analyzed);
	const notes = analyzed.map((a) => {
		const row = rows.get(a.path)!;
		return (row.meta = linkNote(a, resolver, row.meta));
	});
	const index: VaultIndex = {
		notes,
		files,
		// Empty folders exist too.
		folders: [...new Set([...vaultFolders(files), ...folders])].sort(),
		...vaultMaps(notes),
	};
	indexCache = { key, index };
	return index;
}

/** What each path looked like, and the step at which it last changed, so a
 *  client that has step N gets only what came after it. */
let track: { id: string; root: string; step: number; index: VaultIndex | null; seen: Map<string, { row: object; step: number }>; gone: Map<string, number>; folders: string; foldersStep: number } | null = null;

export function notesSync(since: string | null): VaultSync {
	const vault = store.vaultInfo();
	const index = notesIndex();
	if (track?.root !== vault.root) track = { id: randomUUID().slice(0, 8), root: vault.root, step: 0, index: null, seen: new Map(), gone: new Map(), folders: "", foldersStep: 0 };
	const t = track!;
	if (t.index !== index) {
		const step = t.step + 1;
		let changed = false;
		const live = new Set<string>();
		const see = (path: string, row: object, same: (old: object) => boolean) => {
			live.add(path);
			const old = t.seen.get(path);
			if (old && same(old.row)) return;
			t.seen.set(path, { row, step });
			t.gone.delete(path);
			changed = true;
		};
		// linkNote hands back the same object for an unchanged note.
		for (const n of index.notes) see(n.path, n, (old) => old === n);
		for (const f of index.files) if (!live.has(f.path)) see(f.path, f, (old) => !("links" in old) && (old as VaultFile).mtime === f.mtime && (old as VaultFile).size === f.size);
		for (const path of t.seen.keys()) if (!live.has(path)) {
			t.seen.delete(path);
			t.gone.set(path, step);
			changed = true;
		}
		const folders = index.folders.join("\n");
		if (folders !== t.folders) {
			t.folders = folders;
			t.foldersStep = step;
			changed = true;
		}
		if (changed) t.step = step;
		t.index = index;
	}
	const version = `${t.id}.${t.step}`;
	if (since === version) return { version, same: true };
	const [id, n] = (since ?? "").split(".");
	const from = id === t.id && /^\d+$/.test(n ?? "") && Number(n) <= t.step ? Number(n) : null;
	const after = (path: string) => from === null || t.seen.get(path)!.step > from;
	return packVault(
		{
			notes: index.notes.filter((x) => after(x.path)),
			files: index.files.filter((x) => after(x.path)),
			gone: from === null ? [] : [...t.gone].filter(([, step]) => step > from).map(([path]) => path),
			folders: from === null || t.foldersStep > from ? index.folders : null,
		},
		{ version, base: from === null ? null : since, vault },
	);
}

/** The newest notes under a folder (the phone's home screen). */
export function notesRecent(folder: string, limit: number): { path: string; title: string; mtime: number }[] {
	return store.listVault().files
		.filter((f) => isNotePath(f.path) && f.path.startsWith(folder))
		.sort((a, b) => b.mtime - a.mtime)
		.slice(0, limit)
		.map((f) => ({ path: f.path, title: noteTitle(f.path), mtime: f.mtime }));
}

function noteTexts(index: VaultIndex): { meta: NoteMeta; text: string }[] {
	const files = new Map(index.files.map((f) => [f.path, f]));
	return index.notes.map((meta) => ({ meta, text: cachedText(files.get(meta.path)!) ?? "" }));
}

export function notesSearch(q: string, limit?: number) {
	return searchNotes(q, noteTexts(notesIndex()), limit);
}

/** Checklist progress across the vault (the /stats page's notes section). */
export function notesProgress(now: number = Date.now(), skipFolders: string[] = ["Templates"]): NotesProgress {
	const rows = noteTexts(notesIndex()).map(({ meta, text }) => ({ path: meta.path, title: meta.title, mtime: meta.mtime, text }));
	return notesProgressFrom(rows, now, { skipFolders });
}

/** Backlinks with the linking line for context, plus unlinked mentions. */
export function notesBacklinks(path: string) {
	const index = notesIndex();
	const resolver = new LinkResolver(index.files, index.notes);
	const texts = noteTexts(index);
	const linked = (index.backlinks[path] ?? []).map((from) => {
		const text = texts.find((t) => t.meta.path === from)?.text ?? "";
		const lines = text.split("\n");
		const hits: { line: number; snippet: string }[] = [];
		for (const l of [...extractWikiLinks(text), ...extractMdLinks(text)]) {
			if (resolver.resolve(l.target, from) !== path) continue;
			const line = text.slice(0, l.from).split("\n").length - 1;
			if (!hits.some((h) => h.line === line)) hits.push({ line, snippet: lines[line]!.trim().slice(0, 240) });
		}
		return { path: from, title: noteTitle(from), hits: hits.slice(0, 5) };
	});
	const meta = index.notes.find((n) => n.path === path);
	const mentions = meta
		? unlinkedMentions(meta.title, meta.aliases, texts.map((t) => ({ path: t.meta.path, text: t.text })), path).filter(
				(m) => !(index.backlinks[path] ?? []).includes(m.path),
			)
		: [];
	return { linked, mentions };
}

const related = new RelatedIndex();
let relatedAt: VaultIndex | null = null;
let edgesMemo: { root: string; edges: RelatedEdge[]; at: number; tookMs: number } | null = null;
/** Drawing the edges compares pairs while the whole server waits: 22 s at
 *  8,400 notes. Past this many notes there are none. */
const EDGES_MAX_NOTES = 2000;

function relatedDocs(index: VaultIndex) {
	return noteTexts(index).map(({ meta, text }) => ({ path: meta.path, title: meta.title, text }));
}

/** Top similar notes for the Connections panel. Same scores as the dashed graph edges. */
export function notesRelated(path: string): { path: string; title: string; score: number }[] {
	const index = notesIndex();
	if (!index.notes.some((n) => n.path === path)) return [];
	if (relatedAt !== index) {
		related.update(relatedDocs(index));
		relatedAt = index;
	}
	return related.rank(path, 5).map((h) => ({ ...h, title: noteTitle(h.path) }));
}

/** Pairs above the similarity threshold, for the graph's dashed edges. */
/** null = too many notes. */
export function notesRelatedEdges(): RelatedEdge[] | null {
	const index = notesIndex();
	if (index.notes.length > EDGES_MAX_NOTES) return null;
	const { root } = store.vaultInfo();
	// Working these out stops the whole server. Where that takes long, a save
	// does not repeat it: edges up to ten minutes old are served.
	if (edgesMemo?.root === root && edgesMemo.tookMs > 300 && Date.now() - edgesMemo.at < 600_000) return edgesMemo.edges;
	const start = performance.now();
	const edges = relatedEdges(relatedDocs(index));
	edgesMemo = { root, edges, at: Date.now(), tookMs: performance.now() - start };
	return edges;
}

/** Rename/move a note, attachment or folder; rewrite every link to it. */
export function notesRename(from: string, to: string, updateLinks = true): { updated: string[] } {
	const before = notesIndex();
	const beforeResolver = new LinkResolver(before.files, before.notes);
	const isFolder = before.folders.includes(from) && !before.files.some((f) => f.path === from);
	const moves: [string, string][] = isFolder
		? before.files.filter((f) => f.path.startsWith(from + "/")).map((f) => [f.path, to + f.path.slice(from.length)])
		: [[from, to]];
	store.moveEntry(from, to);
	if (!updateLinks) return { updated: [] };
	const movedFiles = before.files.map((f) => {
		const m = moves.find(([a]) => a === f.path);
		return m ? { ...f, path: m[1] } : f;
	});
	const afterResolver = new LinkResolver(movedFiles, before.notes.map((n) => ({ path: moves.find(([a]) => a === n.path)?.[1] ?? n.path, aliases: n.aliases })));
	const updated: string[] = [];
	for (const n of before.notes) {
		if (!n.links.some((l) => l.path && moves.some(([a]) => a === l.path))) continue;
		const newPath = moves.find(([a]) => a === n.path)?.[1] ?? n.path;
		const text = store.readText(newPath);
		if (text === null) continue;
		let next = text;
		for (const [a, b] of moves) {
			if (!n.links.some((l) => l.path === a)) continue;
			// Links are written relative to where the note lived when they resolved.
			next = rewriteLinks(next, n.path, a, b, beforeResolver, afterResolver);
		}
		if (next !== text) {
			store.writeText(newPath, next);
			updated.push(newPath);
		}
	}
	indexCache = null;
	return { updated };
}

/** Attachments only this note embeds/links (candidates for deletion with it). */
export function notesOrphanAttachments(path: string): string[] {
	const index = notesIndex();
	const meta = index.notes.find((n) => n.path === path);
	if (!meta) return [];
	const mine = new Set(meta.links.map((l) => l.path).filter((p): p is string => !!p && !isNotePath(p) && !p.endsWith(".base")));
	for (const n of index.notes) {
		if (n.path === path) continue;
		for (const l of n.links) if (l.path) mine.delete(l.path);
	}
	return [...mine];
}

export function notesDelete(path: string, withAttachments = false): { trashed: string[] } {
	const trashed: string[] = [];
	const extra = withAttachments ? notesOrphanAttachments(path) : [];
	store.trashEntry(path);
	trashed.push(path);
	for (const a of extra) {
		store.trashEntry(a);
		trashed.push(a);
	}
	indexCache = null;
	return { trashed };
}

export function notesWrite(path: string, text: string, opts: { baseMtime?: number; create?: boolean } = {}): number {
	const m = store.writeText(path, text, opts);
	return m;
}
