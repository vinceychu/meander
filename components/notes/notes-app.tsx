"use client";
/**
 * NOTES WORKSPACE (2026-11-06): Meander's Obsidian. A vault of plain
 * Markdown files with a file tree, tabs, Live Preview / Source / Reading
 * modes, properties, a Connections panel (backlinks, outgoing and ghost
 * links, unlinked mentions, shared tags, related notes, local graph),
 * outline, global graph, Bases (table / cards / kanban), full-text search with
 * operators, tags, bookmarks, daily notes, templates, a quick switcher
 * (Mod-O) and command palette (Mod-P).
 *
 * Better than Obsidian, because it lives in a learning app: any note can
 * become a lesson ("Teach me this"), a practice session, or knowledge-graph
 * propositions in one click; changes from other devices reload live, and
 * edits that collide with a newer copy on disk are caught, never lost.
 */
import { setDeviceItem, type DeviceKey } from "@/components/device-storage";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
	BookmarkIcon,
	CalendarDaysIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	DatabaseIcon,
	DumbbellIcon,
	EyeIcon,
	FilePlusIcon,
	FileTextIcon,
	FolderIcon,
	FolderOpenIcon,
	FolderPlusIcon,
	GraduationCapIcon,
	HashIcon,
	ImageIcon,
	Link2Icon,
	MoreHorizontalIcon,
	NetworkIcon,
	PanelLeftIcon,
	PanelRightIcon,
	PencilIcon,
	PlusIcon,
	SearchIcon,
	Settings2Icon,
	SparklesIcon,
	Trash2Icon,
	XIcon,
	CodeIcon,
	type LucideIcon,
} from "lucide-react";
import { Notes, localDate } from "@/src/core";
import { cn } from "@/lib/utils";
import { NoteEditor, type EditorHost, type NoteEditorHandle } from "./note-editor";
import { NoteReader } from "./note-reader";
import { NotesGraph } from "./notes-graph";
import { askName, AskNameHost } from "./ask-name";
import { BaseView } from "./base-view";
import { clearDraft, draftFailed, draftPaths, draftSent, dropDrafts, loadDrafts, moveDrafts, takeDraft, writeDraft } from "./note-drafts";
import { NoteSaver, type SavingNote } from "./note-saver";
import { VaultStore, type VaultState } from "./vault-store";
import { ThemeToggle } from "@/components/theme-toggle";
import { SessionStarter } from "@/components/start-session";

// ─── Types / prefs ──────────────────────────────────────────────────────────

type Mode = "live" | "source" | "reading";
type TabKind = "note" | "base" | "graph" | "file";
interface Tab {
	id: string;
	kind: TabKind;
	path: string | null;
	text: string;
	saved: string;
	/** The vault it was read from. */
	vault: string;
	/** When `saved` was last known true (performance.now()). */
	syncedAt: number;
	mtime: number;
	mode: Mode;
	loaded: boolean;
	conflict: { mtime: number } | null;
	nonce: number;
	scrollTo?: { line: number; nonce: number } | null;
}

interface Prefs {
	defaultOpen: "last" | "daily" | "new" | "specific";
	specificNote: string;
	dailyFolder: string;
	dailyFormat: string;
	templatesFolder: string;
	attachmentsFolder: string;
	newNoteFolder: string;
	defaultMode: Mode;
	readableWidth: boolean;
	spellcheck: boolean;
	confirmDelete: boolean;
	/** null = automatic: on while the vault has fewer than 10 links. */
	showRelatedEdges: boolean | null;
}

const DEFAULT_PREFS: Prefs = {
	defaultOpen: "last",
	specificNote: "",
	dailyFolder: "Daily",
	dailyFormat: "YYYY-MM-DD",
	templatesFolder: "Templates",
	attachmentsFolder: "attachments",
	newNoteFolder: "",
	defaultMode: "live",
	readableWidth: true,
	spellcheck: true,
	confirmDelete: true,
	showRelatedEdges: null,
};

const PREFS_KEY = "lh:notes-prefs";
const STATE_KEY = "lh:notes-state";
const BOOKMARKS_KEY = "lh:notes-bookmarks";

function load<T>(key: string, fallback: T): T {
	try {
		const v = localStorage.getItem(key);
		return v ? { ...fallback, ...JSON.parse(v) } : fallback;
	} catch {
		return fallback;
	}
}
function loadArr(key: string): string[] {
	try {
		const v = JSON.parse(localStorage.getItem(key) ?? "[]");
		return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
	} catch {
		return [];
	}
}
function save(key: DeviceKey, v: unknown) {
	try {
		setDeviceItem(key, JSON.stringify(v));
	} catch {
		/* private mode */
	}
}

let tabSeq = 0;
const newTabId = () => `t${Date.now().toString(36)}${(tabSeq++).toString(36)}`;

function kindOf(path: string): TabKind {
	if (Notes.isNotePath(path)) return "note";
	if (path.endsWith(Notes.BASE_EXT)) return "base";
	return "file";
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, init);
	const body = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { status: res.status, body });
	return body;
}

function formatDate(fmt: string, d: Date): string {
	return Notes.fillTemplate(`{{date:${fmt}}}`, "", d);
}

// ─── Component ──────────────────────────────────────────────────────────────

/** `path` is `dir`, or in it. */
const within = (path: string, dir: string) => path === dir || path.startsWith(dir + "/");
const NO_INDEX: Notes.VaultIndex = { notes: [], files: [], folders: [], backlinks: {}, tags: {}, unresolved: {} };

export function NotesApp() {
	const router = useRouter();
	const params = useSearchParams();
	const [live, setIndex] = useState<Notes.VaultIndex | null>(null);
	const [vault, setVault] = useState<{ root: string; custom: boolean; defaultRoot: string } | null>(null);
	const [tabs, renderTabs] = useState<Tab[]>([]);
	// The newest tabs, ahead of the render: a save or a load that reads them
	// between a keystroke and its render must see that keystroke.
	const tabsRef = useRef(tabs);
	const setTabs = useCallback((next: Tab[] | ((ts: Tab[]) => Tab[])) => {
		tabsRef.current = typeof next === "function" ? next(tabsRef.current) : next;
		renderTabs(tabsRef.current);
	}, []);
	const [activeId, setActiveId] = useState<string | null>(null);
	const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
	const [bookmarks, setBookmarks] = useState<string[]>([]);
	const [recent, setRecent] = useState<string[]>([]);
	const [leftOpen, setLeftOpen] = useState(true);
	const [rightOpen, setRightOpen] = useState(true);
	const [leftTab, setLeftTab] = useState<"files" | "search" | "tags" | "bookmarks">("files");
	const [rightTab, setRightTab] = useState<"connections" | "outline" | "graph">("connections");
	const [lastNotePath, setLastNotePath] = useState<string | null>(null);
	const [relatedEdges, setRelatedEdges] = useState<Notes.RelatedEdge[]>([]);
	const [searchQ, setSearchQ] = useState("");
	const [modal, setModal] = useState<null | "switcher" | "palette" | "settings" | "template" | "move">(null);
	const [toast, setToast] = useState<string | null>(null);
	const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
	const [cursorLine, setCursorLine] = useState(0);
	const [menu, setMenu] = useState<{ x: number; y: number; items: { label: string; icon?: LucideIcon; run: () => void; danger?: boolean }[] } | null>(null);
	const [renaming, setRenaming] = useState<string | null>(null);
	// Only one rename input may mount: two autoFocus inputs steal focus and the loser's blur cancels the rename.
	const [renameInTree, setRenameInTree] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const editorHandle = useRef<NoteEditorHandle | null>(null);
	const indexRef = useRef(live);
	indexRef.current = live;
	const activeRef = useRef(activeId);
	activeRef.current = activeId;
	const saveTimers = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; since: number }>());
	const textCache = useRef(new Map<string, string>());
	const starter = useRef(new SessionStarter());
	const booted = useRef(false);
	const graphFromQuery = useRef(false);

	const active = tabs.find((t) => t.id === activeId) ?? null;
	const activeMeta = active?.path ? live?.notes.find((n) => n.path === active.path) ?? null : null;

	const flash = useCallback((msg: string) => {
		setToast(msg);
		setTimeout(() => setToast((t) => (t === msg ? null : t)), 2600);
	}, []);

	// ── Index loading + live refresh (other devices, other apps) ──
	const store = useRef(new VaultStore());
	const show = useCallback((st: VaultState) => {
		// Set here too: a caller that awaited refresh() reads it before the render.
		indexRef.current = st.index;
		setIndex(st.index);
		setVault((v) => (v && v.root === st.vault.root && v.custom === st.vault.custom ? v : st.vault));
		return st.index;
	}, []);
	/** Reload clean tabs whose file changed on disk. After every check, also one
	 *  that brought nothing new: an earlier reload may have failed. */
	const reloadChanged = useRef<(index: Notes.VaultIndex) => void>(() => {});
	const openRef = useRef<(path: string) => void>(() => {});
	const refresh = useCallback(async () => {
		try {
			const index = show(await store.current.refresh());
			reloadChanged.current(index);
			return index;
		} catch (err) {
			flash(`Couldn't read the vault: ${(err as Error).message}`);
			return null;
		}
	}, [flash, show]);

	useEffect(() => {
		setPrefs(load(PREFS_KEY, DEFAULT_PREFS));
		setBookmarks(loadArr(BOOKMARKS_KEY));
		const mq = matchMedia("(max-width: 900px)");
		const on = () => {
			setNarrow(mq.matches);
			if (mq.matches) {
				setLeftOpen(false);
				setRightOpen(false);
			}
		};
		on();
		mq.addEventListener("change", on);
		return () => mq.removeEventListener("change", on);
	}, []);

	useEffect(() => {
		let mounted = true;
		const poll = () => {
			if (document.visibilityState === "visible" && !store.current.busy) void refresh();
		};
		void store.current.restore().then((copy) => {
			if (!mounted) return;
			if (copy) show(copy);
			void refresh();
		});
		const id = setInterval(poll, 5000);
		const onVis = poll;
		document.addEventListener("visibilitychange", onVis);
		return () => {
			mounted = false;
			clearInterval(id);
			document.removeEventListener("visibilitychange", onVis);
		};
	}, [refresh, show]);

	const resolver = useMemo(() => (live ? new Notes.LinkResolver(live.files, live.notes) : null), [live]);

	// ── Saving ──
	/** Closed tabs whose last edit is still on its way to the server. */
	const closing = useRef(new Map<string, Tab>());
	/** Paths being renamed: a save under the old name would bring it back. */
	const moving = useRef<string[]>([]);
	const [unsaved, setUnsaved] = useState<Record<string, string>>({});
	const patchTab = useCallback((id: string, patch: Partial<Tab>) => {
		const closed = closing.current.get(id);
		if (closed) {
			const next = { ...closed, ...patch };
			// A conflict keeps its draft, and shows when the note is next opened.
			if (next.text === next.saved || next.conflict) closing.current.delete(id);
			else closing.current.set(id, next);
		}
		setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
	}, [setTabs]);
	const saver = useRef<NoteSaver>(null!);
	saver.current ??= new NoteSaver({
		get: (id): SavingNote | null => {
			const t = tabsRef.current.find((x) => x.id === id && x.loaded) ?? closing.current.get(id);
			return t && !(t.path && moving.current.some((from) => within(t.path!, from))) ? t : null;
		},
		put: ({ path, vault, mtime: baseMtime }, content) => {
			draftSent(vault, path, content);
			return api("/api/notes/file", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ path, content, baseMtime, vault }),
			signal: AbortSignal.timeout(20_000),
			});
		},
		read: (path) => api(`/api/notes/file?path=${encodeURIComponent(path)}`, { signal: AbortSignal.timeout(20_000) }),
		onSaved: (id, saved, mtime) => {
			const path = (tabsRef.current.find((t) => t.id === id) ?? closing.current.get(id))?.path;
			if (path) textCache.current.set(path, saved);
			patchTab(id, { saved, mtime, syncedAt: performance.now() });
			// Typed during that save: the draft now builds on it.
			const t = tabsRef.current.find((x) => x.id === id) ?? closing.current.get(id);
			if (t?.path && t.text !== t.saved) writeDraft(t.vault, t.path, t.text, t.mtime);
		},
		onClean: (t, text) => t.path && clearDraft(t.vault, t.path, text),
		onConflict: (id, mtime) => patchTab(id, { conflict: { mtime } }),
		onRetry: (id, error) => setUnsaved((u) => {
			const { [id]: _old, ...rest } = u;
			return error === null ? rest : { ...rest, [id]: error };
		}),
	});
	const flushSave = useCallback((id: string) => saver.current.flush(id), []);

	// ── Tabs ──
	const loadTab = useCallback(async (id: string, path: string, reload: boolean | "discard" = false) => {
		const asked = performance.now();
		try {
			const [r] = await Promise.all([api<{ content: string; mtime: number; vault: string }>(`/api/notes/file?path=${encodeURIComponent(path)}`), loadDrafts()]);
			// Text typed or saved while this was on its way is newer: keep it.
			const now = tabsRef.current.find((t) => t.id === id);
			if (!now || (reload !== "discard" && now.loaded && (now.text !== now.saved || now.syncedAt > asked))) return;
			textCache.current.set(path, r.content);
			if (reload === "discard") clearDraft(r.vault, path);
			const draft = takeDraft(r.vault, path);
			const kept = draft && draft.text !== r.content ? draft : null;
			if (draft && !kept) clearDraft(r.vault, path);
			const conflict = kept && kept.sent !== r.content && Math.abs(kept.mtime - r.mtime) > 1 ? { mtime: r.mtime } : null;
			// A note can ask to open in reading view (front matter `meander-view: reading`): long reference tables read badly in the editor.
			const wantsReading = !reload && !kept && String(Notes.parseFrontmatter(r.content).props["meander-view"] ?? "") === "reading";
			setTabs((ts) =>
				ts.map((t) =>
					t.id === id
						? { ...t, vault: r.vault, text: kept?.text ?? r.content, saved: r.content, mtime: r.mtime, syncedAt: asked, loaded: true, conflict, nonce: reload ? t.nonce + 1 : t.nonce, ...(wantsReading ? { mode: "reading" as Mode } : {}) }
						: t,
				),
			);
			if (kept) {
				flash("Restored text that had not been saved.");
				void flushSave(id);
			}
		} catch (err) {
			if ((err as { status?: number }).status !== 404) {
				// Offline or restarting: the tab stays, and tries again.
				setTimeout(() => {
					const t = tabsRef.current.find((x) => x.id === id);
					if (t && !t.loaded && t.path === path) void loadTab(id, path);
				}, 3000);
				return;
			}
			await loadDrafts();
			const root = store.current.state?.vault.root ?? (await store.current.refresh().catch(() => null))?.vault.root;
			const draft = root === undefined ? null : takeDraft(root, path);
			if (draft) {
				// The file is gone but unsaved text is not: saving it puts the note back.
				setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, vault: draft.vault, text: draft.text, saved: "", mtime: draft.mtime, syncedAt: asked, loaded: true, conflict: null } : t)));
				void flushSave(id);
				return;
			}
			const at = tabsRef.current.findIndex((t) => t.id === id);
			if (at < 0) return;
			setTabs((ts) => ts.filter((t) => t.id !== id));
			const left = tabsRef.current;
			setActiveId((cur) => (cur === id ? left[Math.min(at, left.length - 1)]?.id ?? null : cur));
			flash(`${Notes.basename(path)} no longer exists.`);
			if (left.length === 0) {
				const idx = indexRef.current ?? (await refresh());
				const newest = [...(idx?.notes ?? [])].sort((a, b) => b.mtime - a.mtime)[0];
				if (newest && tabsRef.current.length === 0) openRef.current(newest.path);
			}
		}
	}, [flash, flushSave, refresh, setTabs]);

	reloadChanged.current = (index) => {
		for (const t of tabsRef.current) {
			if (!t.path || !t.loaded || t.kind === "graph" || t.kind === "file") continue;
			const f = index.files.find((x) => x.path === t.path);
			// Only an index asked for after this tab's own last load or save knows more than it.
			if (f && Math.abs(f.mtime - t.mtime) > 1 && t.text === t.saved && store.current.state!.asOf > t.syncedAt) void loadTab(t.id, t.path, true);
		}
	};

	const pushRecent = useCallback((path: string) => {
		setRecent((r) => {
			const next = [path, ...r.filter((x) => x !== path)].slice(0, 30);
			return next;
		});
	}, []);

	const open = useCallback(
		(path: string, opts: { newTab?: boolean; sub?: string | null } = {}) => {
			const kind = kindOf(path);
			if (kind === "note") setLastNotePath(path);
			const existing = tabsRef.current.find((t) => t.path === path);
			pushRecent(path);
			if (narrow) setLeftOpen(false);
			const scrollFor = (text: string) => {
				if (!opts.sub) return null;
				const sub = opts.sub.startsWith("^") ? { block: opts.sub.slice(1) } : { heading: opts.sub };
				if (sub.heading) {
					const h = Notes.extractHeadings(text).find((x) => Notes.slugHeading(x.text) === Notes.slugHeading(sub.heading!));
					return h ? { line: h.line, nonce: Date.now() } : null;
				}
				const b = Notes.extractBlockIds(text).find((x) => x.id === sub.block);
				return b ? { line: b.line, nonce: Date.now() } : null;
			};
			if (existing) {
				setActiveId(existing.id);
				if (opts.sub) setTabs((ts) => ts.map((t) => (t.id === existing.id ? { ...t, scrollTo: scrollFor(t.text) } : t)));
				return;
			}
			// A closed tab still saving this note: its draft comes back with the note.
			for (const [id, t] of closing.current) if (t.path === path) {
				closing.current.delete(id);
				saver.current.drop(id);
			}
			const tab: Tab = { id: newTabId(), kind, path, vault: "", text: "", saved: "", mtime: 0, mode: load(PREFS_KEY, DEFAULT_PREFS).defaultMode, loaded: kind === "file", conflict: null, nonce: 0, syncedAt: 0 };
			setTabs((ts) => {
				const cur = ts.findIndex((t) => t.id === activeId);
				const replace = !opts.newTab && cur >= 0 && ts[cur]!.text === ts[cur]!.saved && ts[cur]!.kind !== "graph";
				if (replace) return ts.map((t, i) => (i === cur ? tab : t));
				return [...ts.slice(0, cur + 1), tab, ...ts.slice(cur + 1)];
			});
			setActiveId(tab.id);
			if (kind !== "file") {
				void loadTab(tab.id, path).then(() => {
					if (opts.sub) setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, scrollTo: scrollFor(t.text) } : t)));
				});
			}
		},
		[activeId, loadTab, narrow, prefs.defaultMode, pushRecent],
	);

	openRef.current = open;

	const openGraph = useCallback(() => {
		const existing = tabsRef.current.find((t) => t.kind === "graph");
		if (existing) return setActiveId(existing.id);
		const tab: Tab = { id: newTabId(), kind: "graph", path: null, vault: "", text: "", saved: "", mtime: 0, mode: "live", loaded: true, conflict: null, nonce: 0, syncedAt: 0 };
		setTabs((ts) => [...ts, tab]);
		setActiveId(tab.id);
	}, []);

	const setText = useCallback(
		(id: string, text: string) => {
			setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, text } : t)));
			const t = tabsRef.current.find((x) => x.id === id);
			if (t?.path) writeDraft(t.vault, t.path, text, t.mtime);
			// 600 ms after the last key, and at least every 2 s of steady typing.
			const timers = saveTimers.current, now = Date.now();
			const since = timers.get(id)?.since ?? now;
			clearTimeout(timers.get(id)?.timer);
			const timer = setTimeout(() => {
				timers.delete(id);
				void flushSave(id);
			}, Math.min(600, Math.max(0, since + 2000 - now)));
			timers.set(id, { timer, since });
		},
		[flushSave],
	);

	// Leaving: every unsaved edit is already a draft on this device, so nothing
	// has to hold the window open (in the desktop app that blocks quitting).
	useEffect(() => {
		const saveAll = () => {
			for (const t of tabsRef.current) void flushSave(t.id);
		};
		const onHide = () => document.visibilityState === "hidden" && saveAll();
		const onOnline = () => saver.current.retryNow();
		// Only text that is neither on the server nor on this disk holds the window.
		const onUnload = (e: BeforeUnloadEvent) => {
			if (tabsRef.current.some((t) => t.path && t.text !== t.saved && draftFailed(t.vault, t.path))) e.preventDefault();
		};
		window.addEventListener("beforeunload", onUnload);
		window.addEventListener("pagehide", saveAll);
		window.addEventListener("online", onOnline);
		document.addEventListener("visibilitychange", onHide);
		return () => {
			window.removeEventListener("pagehide", saveAll);
			window.removeEventListener("online", onOnline);
			window.removeEventListener("beforeunload", onUnload);
			document.removeEventListener("visibilitychange", onHide);
			saveAll();
			saver.current.stop();
		};
	}, [flushSave]);

	const closeTab = useCallback(
		(id: string) => {
			const closed = tabsRef.current.find((t) => t.id === id);
			if (closed && closed.text !== closed.saved) closing.current.set(id, closed);
			void flushSave(id);
			setTabs((ts) => {
				const i = ts.findIndex((t) => t.id === id);
				const next = ts.filter((t) => t.id !== id);
				if (id === activeId) setActiveId(next[Math.min(i, next.length - 1)]?.id ?? null);
				return next;
			});
		},
		[activeId, flushSave],
	);

	// ── File operations ──
	const uniquePath = useCallback((folder: string, stem: string, ext: string) => {
		const files = new Set((indexRef.current?.files ?? []).map((f) => f.path.toLowerCase()));
		const base = folder ? `${folder}/` : "";
		let p = `${base}${stem}${ext}`;
		for (let i = 1; files.has(p.toLowerCase()); i++) p = `${base}${stem} ${i}${ext}`;
		return p;
	}, []);

	const createNote = useCallback(
		async (opts: { folder?: string; title?: string; content?: string; open?: boolean; newTab?: boolean } = {}) => {
			// Without the index every name looks free, and an old note would open as the new one.
			if (!indexRef.current && !(await refresh())) return null;
			const folder = opts.folder ?? (active?.path ? Notes.dirname(active.path) : prefs.newNoteFolder);
			const title = (opts.title ?? "Untitled").replace(Notes.ILLEGAL_NAME_CHARS, " ").trim() || "Untitled";
			const path = opts.title && !opts.folder && opts.title.includes("/") ? `${opts.title.replace(/\.md$/, "")}.md` : uniquePath(folder, title, ".md");
			try {
				await api("/api/notes/file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, content: opts.content ?? "" }) });
			} catch (err) {
				if ((err as { status?: number }).status !== 409) {
					flash((err as Error).message);
					return null;
				}
			}
			await refresh();
			if (opts.open !== false) {
				open(path, { newTab: opts.newTab });
				if (!opts.title) setRenaming(path);
			}
			return path;
		},
		[active?.path, flash, open, prefs.newNoteFolder, refresh, uniquePath],
	);

	const createBase = useCallback(async () => {
		if (!indexRef.current && !(await refresh())) return;
		const folder = active?.path ? Notes.dirname(active.path) : "";
		const path = uniquePath(folder, "Untitled", ".base");
		await api("/api/notes/file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, content: Notes.stringifyBase(Notes.defaultBase()) }) });
		await refresh();
		open(path);
	}, [active?.path, open, refresh, uniquePath]);

	const rename = useCallback(
		async (from: string, to: string) => {
			if (!to || from === to) return;
			const moved = (p: string) => (within(p, from) ? to + p.slice(from.length) : null);
			const ids = [...tabsRef.current, ...closing.current.values()].filter((t) => t.path && within(t.path, from)).map((t) => t.id);
			await Promise.all(ids.map(flushSave));
			moving.current = [...moving.current, from];
			await Promise.all(ids.map((id) => saver.current.settled(id)));
			const release = () => {
				moving.current = moving.current.filter((p) => p !== from);
				for (const id of ids) void flushSave(id);
			};
			try {
				const r = await api<{ updated: string[] }>("/api/notes/rename", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from, to }) });
				const move = (t: Tab): Tab => ({ ...t, path: (t.path && moved(t.path)) ?? t.path });
				setTabs((ts) => ts.map(move));
				for (const [id, t] of closing.current) closing.current.set(id, move(t));
				if (store.current.state) moveDrafts(store.current.state.vault.root, moved);
				release();
				setBookmarks((b) => {
					const next = b.map((x) => (x === from ? to : x.startsWith(from + "/") ? to + x.slice(from.length) : x));
					save(BOOKMARKS_KEY, next);
					return next;
				});
				const idx = await refresh();
				// Notes whose links were rewritten: reload open copies.
				for (const t of tabsRef.current) if (t.path && r.updated.includes(t.path)) void loadTab(t.id, t.path, true);
				if (r.updated.length) flash(`Updated links in ${r.updated.length} note${r.updated.length === 1 ? "" : "s"}.`);
				void idx;
			} catch (err) {
				release();
				flash((err as Error).message);
			}
		},
		[flash, flushSave, loadTab, refresh],
	);

	/** A section is a folder. The open note can go straight into it. */
	const [reveal, setReveal] = useState<{ path: string } | null>(null);
	const createFolder = useCallback(
		async (parent = "") => {
			const note = active?.kind === "note" ? active.path : null;
			const answer = await askName({
				title: parent ? `New section in ${Notes.basename(parent)}` : "New section",
				placeholder: "Name, for example HSK",
				action: "Create",
				...(note ? { option: `Move "${Notes.noteTitle(note)}" into it`, optionOn: !Notes.dirname(note) } : {}),
			});
			const name = answer?.name.replace(Notes.ILLEGAL_NAME_CHARS, " ").trim();
			if (!answer || !name) return;
			const path = parent ? `${parent}/${name}` : name;
			try {
				await api("/api/notes/folder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
				if (note && answer.option) await rename(note, `${path}/${Notes.basename(note)}`);
				else await refresh();
				setLeftTab("files");
				setLeftOpen(true);
				setReveal({ path });
			} catch (err) {
				flash((err as Error).message);
			}
		},
		[active?.kind, active?.path, flash, refresh, rename],
	);

	const remove = useCallback(
		async (path: string) => {
			let attachments = false;
			if (Notes.isNotePath(path)) {
				const r = await api<{ attachments: string[] }>(`/api/notes/file?path=${encodeURIComponent(path)}&orphans=1`).catch(() => ({ attachments: [] as string[] }));
				if (prefs.confirmDelete && !confirm(`Move "${Notes.noteTitle(path)}" to the vault trash?`)) return;
				if (r.attachments.length) attachments = confirm(`Also delete ${r.attachments.length} attachment${r.attachments.length === 1 ? "" : "s"} only this note uses?\n\n${r.attachments.join("\n")}`);
			} else if (prefs.confirmDelete && !confirm(`Move "${Notes.basename(path)}" to the vault trash?`)) return;
			// The trash gets the last words too.
			await Promise.all(tabsRef.current.filter((t) => t.path && within(t.path, path)).map((t) => flushSave(t.id)));
			await api(`/api/notes/file?path=${encodeURIComponent(path)}${attachments ? "&attachments=1" : ""}`, { method: "DELETE" });
			setTabs((ts) => ts.filter((t) => t.path !== path && !t.path?.startsWith(path + "/")));
			// Deleted on purpose: an unsaved draft must not bring it back.
			if (store.current.state) dropDrafts(store.current.state.vault.root, (p) => within(p, path));
			await refresh();
		},
		[prefs.confirmDelete, flushSave, refresh, setTabs],
	);

	const upload = useCallback(
		async (files: File[]) => {
			const fd = new FormData();
			for (const f of files) {
				const name = f.name && f.name !== "image.png" ? f.name : `Pasted image ${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}.${(f.type.split("/")[1] ?? "png").replace("jpeg", "jpg")}`;
				fd.append("files", new File([f], name, { type: f.type }));
			}
			fd.append("folder", prefs.attachmentsFolder || "attachments");
			try {
				const r = await api<{ paths: string[] }>("/api/notes/upload", { method: "POST", body: fd });
				await refresh();
				return r.paths;
			} catch (err) {
				flash((err as Error).message);
				return [];
			}
		},
		[flash, prefs.attachmentsFolder, refresh],
	);

	// ── Daily notes, templates ──
	const templates = useMemo(() => (live?.notes ?? []).filter((n) => prefs.templatesFolder && (n.folder === prefs.templatesFolder || n.folder.startsWith(prefs.templatesFolder + "/"))), [live, prefs.templatesFolder]);

	const openDaily = useCallback(
		async (date = new Date()) => {
			const name = formatDate(prefs.dailyFormat || "YYYY-MM-DD", date);
			const path = `${prefs.dailyFolder ? prefs.dailyFolder + "/" : ""}${name}.md`;
			if (!indexRef.current?.files.some((f) => f.path === path)) {
				const tpl = indexRef.current?.notes.find((n) => n.path === `${prefs.templatesFolder}/Daily.md` || n.path === `${prefs.templatesFolder}/Daily note.md`);
				let content = `# ${name}\n\n`;
				if (tpl) {
					const r = await api<{ content: string }>(`/api/notes/file?path=${encodeURIComponent(tpl.path)}`).catch(() => null);
					if (r) content = Notes.fillTemplate(r.content, name, date);
				}
				await api("/api/notes/file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, content }) }).catch(() => null);
				await refresh();
			}
			open(path);
		},
		[open, prefs.dailyFolder, prefs.dailyFormat, prefs.templatesFolder, refresh],
	);

	const insertText = useCallback((text: string) => {
		const view = editorHandle.current?.view;
		if (!view) return false;
		const r = view.state.selection.main;
		view.dispatch({ changes: { from: r.from, to: r.to, insert: text }, selection: { anchor: r.from + text.length } });
		view.focus();
		return true;
	}, []);

	const applyTemplate = useCallback(
		async (tplPath: string) => {
			const r = await api<{ content: string }>(`/api/notes/file?path=${encodeURIComponent(tplPath)}`);
			const filled = Notes.fillTemplate(r.content, active?.path ? Notes.noteTitle(active.path) : "", new Date());
			const fm = Notes.parseFrontmatter(filled);
			if (active && fm.present && Object.keys(fm.props).length) {
				// Typed while the template was loading: build on that.
				const text = tabsRef.current.find((t) => t.id === active.id)?.text ?? active.text;
				const cur = Notes.parseFrontmatter(text);
				const merged = Notes.withProps(text, { ...fm.props, ...cur.props });
				setText(active.id, merged);
				setTabs((ts) => ts.map((t) => (t.id === active.id ? { ...t, nonce: t.nonce + 1 } : t)));
				setTimeout(() => insertText(fm.body), 50);
			} else if (!insertText(filled)) flash("Open a note in edit mode first.");
		},
		[active, flash, insertText, setText],
	);

	// ── AI actions (the part Obsidian can't do) ──
	const teach = useCallback(
		async (kind: "teach" | "practice") => {
			if (!active?.path || !Notes.isNotePath(active.path)) return;
			await flushSave(active.id);
			const title = Notes.noteTitle(active.path);
			const body = Notes.parseFrontmatter(active.text).body.trim().slice(0, 24000);
			const prompt =
				kind === "teach"
					? `Teach me what's in my note "${title}". Check what I already know first, then go through it properly.\n\n---\n${body}`
					: `Give me practice problems on my note "${title}".\n\n---\n${body}`;
			try {
				const href = await starter.current.start({ title: prompt, ...(kind === "practice" ? { kind: "practice" as const } : {}) }, fetch);
				router.push(href);
			} catch (err) {
				flash((err as Error).message);
			}
		},
		[active, flash, flushSave, router],
	);

	const addToGraph = useCallback(async () => {
		if (!active?.path) return;
		await flushSave(active.id);
		const fd = new FormData();
		fd.append("files", new File([active.text], Notes.basename(active.path), { type: "text/markdown" }));
		fd.append("paths", `notes/${active.path}`);
		flash("Extracting into your knowledge graph… (progress in the activity dock)");
		try {
			const r = await api<{ results: { ok: boolean; error?: string; stats?: { nodes?: number } }[] }>("/api/graph/import", { method: "POST", body: fd });
			const first = r.results?.[0];
			flash(first?.ok ? "Added to your knowledge graph." : `Graph import: ${first?.error ?? "failed"}`);
		} catch (err) {
			flash(`Graph import: ${(err as Error).message}`);
		}
	}, [active, flash, flushSave]);

	// ── Properties ──
	const setProps = useCallback(
		(props: Notes.Props) => {
			if (!active) return;
			setText(active.id, Notes.withProps(active.text, props));
		},
		[active, setText],
	);

	const setPropOn = useCallback(
		async (path: string, prop: string, value: Notes.PropValue) => {
			const open = tabsRef.current.find((t) => t.path === path);
			if (open) {
				const props = { ...Notes.parseFrontmatter(open.text).props, [prop]: value };
				if (value === null) delete props[prop];
				setText(open.id, Notes.withProps(open.text, props));
				setTabs((ts) => ts.map((t) => (t.id === open.id ? { ...t, nonce: t.nonce + 1 } : t)));
				setTimeout(() => void flushSave(open.id).then(refresh), 700);
				return;
			}
			const r = await api<{ content: string; mtime: number }>(`/api/notes/file?path=${encodeURIComponent(path)}`);
			const props = { ...Notes.parseFrontmatter(r.content).props, [prop]: value };
			if (value === null) delete props[prop];
			await api("/api/notes/file", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, content: Notes.withProps(r.content, props), baseMtime: r.mtime }) });
			await refresh();
		},
		[flushSave, refresh, setText],
	);

	// ── Boot: ?open / ?tag / ?create / ?view=graph, then the default file ──
	useEffect(() => {
		if (booted.current) return;
		const wantGraph = params.get("view") === "graph";
		const p = params.get("open");
		const tag = params.get("tag");
		const create = params.get("create");
		const st = load<{ tabs: string[]; active: string | null; recent: string[] }>(STATE_KEY, { tabs: [], active: null, recent: [] });
		const pf = load(PREFS_KEY, DEFAULT_PREFS);
		const last = !tag && !create && !wantGraph && !["daily", "new", "specific"].includes(pf.defaultOpen) && st.tabs?.length > 0;
		// Known notes open at once. The rest needs the index, seconds away on a slow link.
		if (!live && !(p && !wantGraph) && !last) return;
		booted.current = true;
		setRecent(st.recent ?? []);
		const finish = () => {
			if (!wantGraph) return;
			graphFromQuery.current = true;
			openGraph();
		};
		if (p) {
			open(p);
			return finish();
		}
		if (tag) {
			setLeftTab("search");
			setSearchQ(`tag:#${tag}`);
			return finish();
		}
		if (create) {
			void createNote({ title: create, folder: prefs.newNoteFolder }).then(() => finish());
			return;
		}
		const exists = (x: string) => !live || live.files.some((f) => f.path === x);
		if (pf.defaultOpen === "daily") {
			void openDaily().then(() => finish());
			return;
		}
		if (pf.defaultOpen === "new") {
			void createNote({}).then(() => finish());
			return;
		}
		if (pf.defaultOpen === "specific" && pf.specificNote && exists(pf.specificNote)) {
			open(pf.specificNote);
			return finish();
		}
		const restore = (st.tabs ?? []).filter(exists);
		if (restore.length) {
			for (const t of restore) open(t, { newTab: true });
			// A graph deep-link wins over restoring the last note as the active tab.
			if (wantGraph) return finish();
			if (st.active && exists(st.active)) setTimeout(() => open(st.active!), 0);
			return;
		}
		if (!live) return;
		if (live.notes.length === 0) {
			void seedWelcome().then(() => finish());
			return;
		}
		open([...live.notes].sort((a, b) => b.mtime - a.mtime)[0]!.path);
		finish();
	}, [live]);

	// Unsaved text from a crash or a force quit comes back in a tab of its own,
	// behind the note that is open.
	const recovered = useRef<string | null>(null);
	useEffect(() => {
		const root = live ? store.current.state?.vault.root : undefined;
		if (root === undefined || recovered.current === root) return;
		recovered.current = root;
		void loadDrafts().then(() => {
			const missing = draftPaths(root).filter((p) => !tabsRef.current.some((t) => t.path === p));
			if (!missing.length) return;
			for (const p of missing) open(p, { newTab: true });
			setActiveId((cur) => activeRef.current ?? cur);
		});
	}, [live, open]);

	// Navigations inside the page (/notes?open=…, /notes?view=graph from the app sidebar).
	useEffect(() => {
		if (!booted.current) return;
		const p = params.get("open");
		if (p) open(p);
		const tag = params.get("tag");
		if (tag) {
			setLeftOpen(true);
			setLeftTab("search");
			setSearchQ(`tag:#${tag}`);
		}
		if (params.get("view") === "graph") {
			graphFromQuery.current = true;
			openGraph();
		} else if (graphFromQuery.current) {
			graphFromQuery.current = false;
			const note = [...tabsRef.current].reverse().find((t) => t.kind === "note" && t.path);
			if (note) setActiveId(note.id);
		}
	}, [params]);

	useEffect(() => {
		if (!booted.current) return;
		save(STATE_KEY, { tabs: tabs.filter((t) => t.path).map((t) => t.path), active: active?.path ?? null, recent });
	}, [tabs, active?.path, recent]);

	const seedWelcome = useCallback(async () => {
		const welcome = `---
tags: [meander]
status: doing
---
# Welcome to your notes

Plain Markdown files in your Meander data folder (or any folder you choose in ⚙ settings — an existing Obsidian vault works as-is).

- [[Second note]] — type \`[[\` to link a note, \`#\` to tag it.
- **Live Preview** hides the Markdown while you write; ⌘E flips to Reading.
- ⌘O quick switcher · ⌘P commands · ⌘⇧F search · ⌘⇧D today's note.
- ⋯ → **Teach me this** turns a note into a lesson, **Practice** into problems, **Add to knowledge graph** into propositions.

> [!tip] Bases
> New base (the database icon) makes table, card and kanban views over note properties like \`status\`.

- [ ] Try checking this box
- [x] Open the graph view (the Graph button, or ⌘G)

==Highlights== and =={blue}colored highlights==, $e^{i\\pi}+1=0$, and mermaid:

\`\`\`mermaid
graph LR; Note-->Lesson; Note-->Practice; Note-->Graph
\`\`\`
`;
		await api("/api/notes/file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: "Welcome.md", content: welcome }) }).catch(() => null);
		await api("/api/notes/file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: "Second note.md", content: "---\nstatus: todo\n---\nLinks back to [[Welcome]]. #meander\n" }) }).catch(() => null);
		await refresh();
		open("Welcome.md");
	}, [open, refresh]);

	const linkCount = useMemo(() => (live ? Notes.noteLinkCount(live.notes) : 0), [live]);
	const showRelatedEdges = prefs.showRelatedEdges ?? linkCount < Notes.RELATED_EDGES_AUTO_MAX_LINKS;
	// Connections stays useful while the graph tab is in front: fall back to the last note.
	const connectionPath = active?.kind === "note" && active.path ? active.path : lastNotePath;
	const connectionMeta = connectionPath ? live?.notes.find((n) => n.path === connectionPath) ?? null : null;

	useEffect(() => {
		if (!showRelatedEdges) return;
		let alive = true;
		fetch("/api/notes/related?edges=1")
			.then((r) => r.json())
			.then((b: { edges?: Notes.RelatedEdge[]; tooLarge?: boolean }) => {
				if (alive && b.tooLarge) flash("Too many notes to draw similarity lines.");
				if (alive) setRelatedEdges(Array.isArray(b.edges) ? b.edges : []);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [showRelatedEdges, live]);

	const setShowRelatedEdges = useCallback((on: boolean) => {
		setPrefs((p) => {
			const next = { ...p, showRelatedEdges: on };
			save(PREFS_KEY, next);
			return next;
		});
	}, []);

	const focusConnections = useCallback(() => {
		setRightOpen(true);
		setRightTab("connections");
		setLastNotePath((current) => {
			if (current && indexRef.current?.notes.some((n) => n.path === current)) return current;
			const activeNote = tabsRef.current.find((t) => t.id === activeId && t.kind === "note" && t.path);
			if (activeNote?.path) return activeNote.path;
			const newest = [...(indexRef.current?.notes ?? [])].sort((a, b) => b.mtime - a.mtime)[0];
			return newest?.path ?? current;
		});
	}, [activeId]);

	const linkRelated = useCallback(
		async (targetPath: string) => {
			const notePath = connectionPath;
			if (!notePath || !resolver || targetPath === notePath) return;
			const label = resolver.linkText(targetPath);
			const tab = tabsRef.current.find((t) => t.path === notePath && t.kind === "note");
			if (tab?.loaded) {
				const next = Notes.appendRelatedLink(tab.text, label);
				if (next === tab.text) return flash("Already linked.");
				setText(tab.id, next);
				// The editor reads its document only when it mounts.
				setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, nonce: t.nonce + 1 } : t)));
				return flash("Linked under Related.");
			}
			try {
				const r = await api<{ content: string; mtime: number }>(`/api/notes/file?path=${encodeURIComponent(notePath)}`);
				const next = Notes.appendRelatedLink(r.content, label);
				if (next === r.content) return flash("Already linked.");
				await api("/api/notes/file", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: notePath, content: next, baseMtime: r.mtime }) });
				await refresh();
				flash("Linked under Related.");
			} catch (err) {
				flash(`Couldn't link: ${(err as Error).message}`);
			}
		},
		[connectionPath, flash, refresh, resolver, setText],
	);

	const linkMention = useCallback(
		async (mentionPath: string) => {
			if (!connectionPath) return;
			const title = Notes.noteTitle(connectionPath);
			const re = new RegExp(`(^|[^\\p{L}\\p{N}\\[])(${Notes.escapeRe(title)})(?=$|[^\\p{L}\\p{N}\\]])`, "iu");
			const rewrite = (content: string) => content.replace(re, (_m, pre: string, word: string) => `${pre}[[${word === title ? title : `${title}|${word}`}]]`);
			// An open tab is the copy the user is looking at. Writing the disk
			// file underneath it loses the link on the next autosave.
			const tab = tabsRef.current.find((t) => t.path === mentionPath && t.kind === "note" && t.loaded);
			if (tab) {
				const next = rewrite(tab.text);
				if (next === tab.text) return;
				setText(tab.id, next);
				setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, nonce: t.nonce + 1 } : t)));
				return flash("Linked.");
			}
			try {
				const r = await api<{ content: string; mtime: number }>(`/api/notes/file?path=${encodeURIComponent(mentionPath)}`);
				const next = rewrite(r.content);
				if (next === r.content) return;
				await api("/api/notes/file", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: mentionPath, content: next, baseMtime: r.mtime }) });
				await refresh();
				flash("Linked.");
			} catch (err) {
				flash(`Couldn't link: ${(err as Error).message}`);
			}
		},
		[connectionPath, flash, refresh, setText],
	);

	// ── Commands ──
	const commands = useMemo(
		() =>
			[
				{ id: "new", label: "New note", hint: "⌘N", run: () => void createNote({}) },
				{ id: "new-tab", label: "New note in new tab", run: () => void createNote({ newTab: true }) },
				{ id: "new-base", label: "New base", run: () => void createBase() },
				{ id: "new-folder", label: "New folder", run: () => void createFolder(active?.path ? Notes.dirname(active.path) : "") },
				{ id: "daily", label: "Open today's daily note", hint: "⌘⇧D", run: () => void openDaily() },
				{ id: "yesterday", label: "Open yesterday's daily note", run: () => void openDaily(new Date(Date.now() - 86_400_000)) },
				{ id: "switcher", label: "Quick switcher", hint: "⌘O", run: () => setModal("switcher") },
				{ id: "search", label: "Search all notes", hint: "⌘⇧F", run: () => { setLeftOpen(true); setLeftTab("search"); } },
				{ id: "graph", label: "Open graph view", hint: "⌘G", run: openGraph },
				{ id: "connections", label: "Show connections", run: focusConnections },
				{ id: "mode", label: "Toggle reading / editing", hint: "⌘E", run: () => active && setTabs((ts) => ts.map((t) => (t.id === active.id ? { ...t, mode: t.mode === "reading" ? prefs.defaultMode === "reading" ? "live" : prefs.defaultMode : "reading" } : t))) },
				{ id: "source", label: "Toggle Live Preview / Source mode", run: () => active && setTabs((ts) => ts.map((t) => (t.id === active.id ? { ...t, mode: t.mode === "source" ? "live" : "source", nonce: t.nonce + 1 } : t))) },
				{ id: "template", label: "Insert template", run: () => setModal("template") },
				{ id: "teach", label: "Teach me this note", run: () => void teach("teach") },
				{ id: "practice", label: "Practice this note", run: () => void teach("practice") },
				{ id: "graph-import", label: "Add this note to the knowledge graph", run: () => void addToGraph() },
				{ id: "rename", label: "Rename note", hint: "F2", run: () => active?.path && setRenaming(active.path) },
				{ id: "move", label: "Move note to section…", run: () => active?.path && setModal("move") },
				{ id: "delete", label: "Delete note", run: () => active?.path && void remove(active.path) },
				{ id: "bookmark", label: "Bookmark / unbookmark note", run: () => active?.path && toggleBookmark(active.path) },
				{ id: "copy-link", label: "Copy wikilink to note", run: () => active?.path && resolver && void navigator.clipboard?.writeText(`[[${resolver.linkText(active.path)}]]`).then(() => flash("Link copied.")) },
				{ id: "left", label: "Toggle left sidebar", run: () => setLeftOpen((v) => !v) },
				{ id: "right", label: "Toggle right sidebar", run: () => setRightOpen((v) => !v) },
				{ id: "settings", label: "Notes settings", run: () => setModal("settings") },
				{ id: "close", label: "Close tab", hint: "⌘W", run: () => active && closeTab(active.id) },
			] as { id: string; label: string; hint?: string; run: () => void }[],
		[active, createNote, createBase, createFolder, openDaily, openGraph, focusConnections, prefs.defaultMode, teach, addToGraph, remove, resolver, closeTab, flash],
	);

	const toggleBookmark = useCallback((path: string) => {
		setBookmarks((b) => {
			const next = b.includes(path) ? b.filter((x) => x !== path) : [...b, path];
			save(BOOKMARKS_KEY, next);
			return next;
		});
	}, []);

	// ── Keyboard (document level: fires before the app's window registry,
	//    so the notes page owns ⌘O/⌘P/⌘N/⌘E/⌘W/⌘G while it's mounted) ──
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.target as HTMLElement | null)?.closest?.("[data-testid=ask-name]")) return;
			const mod = e.metaKey || e.ctrlKey;
			const inEditor = !!(e.target as HTMLElement | null)?.closest?.("[data-lh-notes-keys]");
			const claim = () => {
				e.preventDefault();
				e.stopPropagation();
			};
			if (modal && e.key === "Escape") {
				claim();
				setModal(null);
				return;
			}
			if (lightbox && e.key === "Escape") {
				claim();
				setLightbox(null);
				return;
			}
			if (menu && e.key === "Escape") {
				claim();
				setMenu(null);
				return;
			}
			if (mod && !e.altKey) {
				const k = e.key.toLowerCase();
				if (k === "o") return claim(), setModal("switcher");
				if (k === "p") return claim(), setModal("palette");
				if (k === "n" && !e.shiftKey) return claim(), void createNote({});
				if (k === "e" && !inEditor) return claim(), commands.find((c) => c.id === "mode")!.run();
				if (k === "e" && inEditor && active?.mode !== "reading" && e.shiftKey) return claim(), commands.find((c) => c.id === "mode")!.run();
				if (k === "w") return claim(), active && closeTab(active.id);
				if (k === "g") return claim(), openGraph();
				if (k === "d" && e.shiftKey) return claim(), void openDaily();
				if (k === "f" && e.shiftKey) return claim(), (setLeftOpen(true), setLeftTab("search"), setTimeout(() => document.querySelector<HTMLInputElement>("[data-notes-search]")?.focus(), 30));
				if (k === "s") return claim(), active && void flushSave(active.id);
				if (k === "\\") return claim(), setRightOpen((v) => !v);
			}
			if (e.key === "F2" && active?.path) return claim(), setRenaming(active.path);
			// Keys the editor handled (formatting, Tab) must not reach the
			// app's global shortcuts (⌘B sidebar, Tab field cycling).
			if (inEditor && (e.defaultPrevented || e.key === "Tab" || (mod && ["b", "i", "k", "f", "l", "d"].includes(e.key.toLowerCase())))) e.stopPropagation();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [active, closeTab, commands, createNote, flushSave, lightbox, menu, modal, openDaily, openGraph]);

	useEffect(() => {
		const onBox = (e: Event) => setLightbox((e as CustomEvent<{ src: string; alt: string }>).detail);
		window.addEventListener("lh:notes-lightbox", onBox);
		return () => window.removeEventListener("lh:notes-lightbox", onBox);
	}, []);

	useEffect(() => {
		if (!menu) return;
		const close = () => setMenu(null);
		window.addEventListener("pointerdown", close);
		return () => window.removeEventListener("pointerdown", close);
	}, [menu]);

	// ── Editor host ──
	const host: EditorHost = useMemo(
		() => ({
			resolve: (t) => resolver?.resolve(t, active?.path ?? undefined) ?? null,
			rawHref: Notes.rawHref,
			isImage: Notes.isImagePath,
			noteOptions: () => {
				const out: { label: string; detail?: string; path: string }[] = [];
				for (const n of indexRef.current?.notes ?? []) {
					out.push({ label: n.title, detail: n.folder || undefined, path: n.path });
					for (const a of n.aliases) out.push({ label: a, detail: `→ ${n.title}`, path: n.path });
				}
				for (const f of indexRef.current?.files ?? []) if (!Notes.isNotePath(f.path)) out.push({ label: Notes.basename(f.path), detail: Notes.dirname(f.path) || undefined, path: f.path });
				return out;
			},
			headingsOf: (p) => indexRef.current?.notes.find((n) => n.path === p)?.headings.map((h) => h.text) ?? [],
			tagOptions: () => Object.values(indexRef.current?.tags ?? {}).sort((a, b) => b.count - a.count),
			openLink: (target, newTab) => {
				const [t, sub] = target.split("#");
				const p = t ? resolver?.resolve(t, active?.path ?? undefined) : active?.path;
				if (p) open(p, { newTab, sub: sub ?? null });
				// Before the index is here an existing note looks missing: do not create a second one.
				else if (t && !resolver) flash("Your notes are still loading. Try again in a moment.");
				else if (t) void createNote({ title: t, folder: prefs.newNoteFolder, newTab });
			},
			openTag: (tag) => {
				setLeftOpen(true);
				setLeftTab("search");
				setSearchQ(`tag:#${tag}`);
			},
			upload,
			linkText: (p) => resolver?.linkText(p) ?? Notes.noteTitle(p),
		}),
		[resolver, active?.path, flash, open, createNote, prefs.newNoteFolder, upload],
	);

	const readNote = useCallback((p: string) => {
		const t = tabsRef.current.find((x) => x.path === p);
		if (t?.loaded) return t.text;
		const cached = textCache.current.get(p);
		if (cached !== undefined) return cached;
		void fetch(`/api/notes/file?path=${encodeURIComponent(p)}`)
			.then((r) => r.json())
			.then((b: { content?: string }) => {
				if (typeof b.content === "string") {
					textCache.current.set(p, b.content);
					setTabs((ts) => [...ts]);
				}
			});
		return null;
	}, []);
	const resolveForReading = useCallback((t: string) => resolver?.resolve(t, active?.path ?? undefined) ?? null, [resolver, active?.path]);

	// ── Render ──
	// An open note does not wait for the index: the sidebar fills in when it comes.
	if (!live && tabs.length === 0) {
		return <div className="flex h-dvh items-center justify-center font-ui text-xs text-muted-foreground">Opening vault…</div>;
	}

	const index = live ?? NO_INDEX;
	const fm = active?.kind === "note" ? Notes.parseFrontmatter(active.text) : null;
	const fmLines = fm?.present ? active!.text.slice(0, fm.bodyStart).split("\n").length - 1 : 0;
	const editorDoc = active?.kind === "note" ? (active.mode === "source" ? active.text : fm!.body) : "";

	return (
		<div className="lh-notes relative flex h-dvh min-w-0 flex-col bg-background" data-testid="notes-app">
			{/* Top bar */}
			<div className="flex h-10 shrink-0 items-center gap-1 border-b px-2 font-ui text-xs">
				<IconBtn icon={PanelLeftIcon} label="Toggle left sidebar" onClick={() => setLeftOpen((v) => !v)} />
				<div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
					{tabs.map((t) => (
						<div
							key={t.id}
							className={cn("group flex max-w-48 shrink-0 items-center gap-1 rounded-md px-2 py-1", t.id === activeId ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50")}
							onMouseDown={(e) => {
								if (e.button === 1) {
									e.preventDefault();
									closeTab(t.id);
								}
							}}
						>
							<button type="button" className="flex min-w-0 items-center gap-1" onClick={() => setActiveId(t.id)}>
								{t.kind === "graph" ? <NetworkIcon className="size-3 shrink-0" /> : t.kind === "base" ? <DatabaseIcon className="size-3 shrink-0" /> : t.kind === "file" ? <ImageIcon className="size-3 shrink-0" /> : <FileTextIcon className="size-3 shrink-0" />}
								<span className="truncate">{t.kind === "graph" ? "Graph" : t.path ? Notes.noteTitle(t.path) : "…"}</span>
								{t.text !== t.saved && <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground" title="Unsaved" />}
							</button>
							<button type="button" aria-label="Close tab" className="rounded opacity-0 hover:bg-background/60 group-hover:opacity-100" onClick={() => closeTab(t.id)}>
								<XIcon className="size-3" />
							</button>
						</div>
					))}
					<IconBtn icon={PlusIcon} label="New note (⌘N)" onClick={() => void createNote({ newTab: true })} />
				</div>
				<IconBtn icon={SearchIcon} label="Quick switcher (⌘O)" onClick={() => setModal("switcher")} />
				<button
					type="button"
					onClick={openGraph}
					title="Graph view (⌘G)"
					aria-label="Graph view (⌘G)"
					data-testid="notes-graph-button"
					className={cn(
						"flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-2.5 py-1 font-ui text-xs font-medium text-primary-foreground hover:opacity-90",
						active?.kind === "graph" && "ring-2 ring-ring",
					)}
				>
					<NetworkIcon className="size-3.5" />
					Graph
				</button>
				<ThemeToggle />
				<IconBtn icon={PanelRightIcon} label="Toggle right sidebar (⌘\)" onClick={() => setRightOpen((v) => !v)} />
			</div>

			<div className="relative flex min-h-0 flex-1">
				{/* Left sidebar */}
				{leftOpen && (
					<aside className={cn("flex w-64 shrink-0 flex-col border-r bg-card/40", narrow && "absolute inset-y-0 left-0 z-30 w-[85vw] max-w-80 bg-background shadow-2xl")} data-testid="notes-left">
						<div className="flex items-center gap-0.5 border-b px-2 py-1.5">
							{([["files", FolderIcon, "Files"], ["search", SearchIcon, "Search"], ["tags", HashIcon, "Tags"], ["bookmarks", BookmarkIcon, "Bookmarks"]] as const).map(([k, Icon, lbl]) => (
								<IconBtn key={k} icon={Icon} label={lbl} active={leftTab === k} onClick={() => setLeftTab(k)} />
							))}
							<div className="ml-auto flex items-center">
								<IconBtn icon={FilePlusIcon} label="New note" onClick={() => void createNote({ folder: prefs.newNoteFolder })} />
								<IconBtn icon={FolderPlusIcon} label="New section" onClick={() => void createFolder()} />
								<IconBtn icon={DatabaseIcon} label="New base" onClick={() => void createBase()} />
								<IconBtn icon={CalendarDaysIcon} label="Today's note (⌘⇧D)" onClick={() => void openDaily()} />
							</div>
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto py-1">
							{leftTab === "files" && (
								<button type="button" data-testid="new-section" onClick={() => void createFolder()} className="mx-1 mb-1 flex h-7 w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
									<FolderPlusIcon className="size-3.5 shrink-0" />
									New section
								</button>
							)}
							{leftTab === "files" && (
								<FileTree
									index={index}
									reveal={reveal}
									onRevealed={() => setReveal(null)}
									loading={!live}
									activePath={active?.path ?? null}
									renaming={renameInTree ? renaming : null}
									onRenameDone={(from, to) => {
										setRenaming(null);
										setRenameInTree(false);
										if (to) void rename(from, to);
									}}
									onOpen={(p, newTab) => open(p, { newTab })}
									onMove={(from, toFolder) => void rename(from, toFolder ? `${toFolder}/${Notes.basename(from)}` : Notes.basename(from))}
									onContext={(e, path, isFolder) => {
										e.preventDefault();
										const items = isFolder
											? [
													{ label: "New note here", icon: FilePlusIcon, run: () => void createNote({ folder: path }) },
													{ label: "New section here", icon: FolderPlusIcon, run: () => void createFolder(path) },
													{ label: "Rename", icon: PencilIcon, run: () => { setRenameInTree(true); setRenaming(path); } },
													{ label: "Delete", icon: Trash2Icon, run: () => void remove(path), danger: true },
												]
											: [
													{ label: "Open in new tab", icon: PlusIcon, run: () => open(path, { newTab: true }) },
													{ label: "Rename", icon: PencilIcon, run: () => { setRenameInTree(true); setRenaming(path); } },
													{ label: bookmarks.includes(path) ? "Remove bookmark" : "Bookmark", icon: BookmarkIcon, run: () => toggleBookmark(path) },
													{ label: "Copy wikilink", icon: Link2Icon, run: () => resolver && void navigator.clipboard?.writeText(`[[${resolver.linkText(path)}]]`) },
													{ label: "Delete", icon: Trash2Icon, run: () => void remove(path), danger: true },
												];
										setMenu({ x: e.clientX, y: e.clientY, items });
									}}
								/>
							)}
							{leftTab === "search" && <SearchPanel q={searchQ} setQ={setSearchQ} onOpen={(p, line) => { open(p); if (line !== undefined) setTimeout(() => setTabs((ts) => ts.map((t) => (t.path === p ? { ...t, scrollTo: { line, nonce: Date.now() } } : t))), 120); }} />}
							{leftTab === "tags" && (
								<TagTree tags={index.tags} onPick={(t) => { setLeftTab("search"); setSearchQ(`tag:#${t}`); }} />
							)}
							{leftTab === "bookmarks" && (
								<div className="flex flex-col px-1">
									{bookmarks.length === 0 && <Empty text="Bookmark notes from their ⋯ menu or right-click." />}
									{bookmarks.map((b) => (
										<Row key={b} icon={BookmarkIcon} label={Notes.noteTitle(b)} detail={Notes.dirname(b)} active={active?.path === b} onClick={() => open(b)} />
									))}
									{recent.length > 0 && (
										<>
											<div className="mt-3 px-2 pb-1 font-ui text-[10px] uppercase tracking-wider text-muted-foreground">Recent</div>
											{recent.filter((r) => index.files.some((f) => f.path === r)).slice(0, 12).map((r) => (
												<Row key={r} icon={FileTextIcon} label={Notes.noteTitle(r)} detail={Notes.dirname(r)} onClick={() => open(r)} />
											))}
										</>
									)}
								</div>
							)}
						</div>
						<div className="flex items-center gap-1 border-t px-2 py-1.5 font-ui text-[10px] text-muted-foreground">
							<span className="truncate" title={vault?.root}>
								{live ? `${index.notes.length} notes` : "Loading"} · {vault?.custom ? Notes.basename(vault.root) : "Meander vault"}
							</span>
							<IconBtn icon={Settings2Icon} label="Notes settings" className="ml-auto" onClick={() => setModal("settings")} />
						</div>
					</aside>
				)}
				{narrow && (leftOpen || rightOpen) && <div className="absolute inset-0 z-20 bg-black/30" onClick={() => { setLeftOpen(false); setRightOpen(false); }} />}

				{/* Main */}
				<main className="flex min-w-0 flex-1 flex-col">
					{!active && (
						<div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
							<div className="font-title text-2xl text-foreground">Notes</div>
							<div className="flex flex-col items-center gap-1 font-ui text-xs">
								<button type="button" className="hover:text-foreground" onClick={() => void createNote({})}>Create new note (⌘N)</button>
								<button type="button" className="hover:text-foreground" onClick={() => setModal("switcher")}>Go to file (⌘O)</button>
								<button type="button" className="hover:text-foreground" onClick={() => void openDaily()}>Today&apos;s note (⌘⇧D)</button>
								<button type="button" className="hover:text-foreground" onClick={openGraph}>Graph view (⌘G)</button>
							</div>
						</div>
					)}
					{active?.kind === "graph" && (
						<NotesGraph
							index={index}
							active={null}
							local={false}
							onOpen={(p) => open(p)}
							relatedEdges={relatedEdges}
							showRelated={showRelatedEdges}
							onShowRelatedChange={setShowRelatedEdges}
							onOpenConnections={focusConnections}
						/>
					)}
					{active?.kind === "file" && active.path && <FileViewer path={active.path} />}
					{active?.kind === "base" && active.path && active.loaded && (
						<div className="flex min-h-0 flex-1 flex-col">
							<NoteHeader
								path={active.path}
								renaming={renaming === active.path && !renameInTree}
								onRename={(to) => { setRenaming(null); if (to) void rename(active.path!, to); }}
								onStartRename={() => setRenaming(active.path)}
							/>
							<BaseView
								config={Notes.parseBase(active.text)}
								onConfig={(cfg) => setText(active.id, Notes.stringifyBase(cfg))}
								notes={index.notes}
								index={index}
								onOpen={(p) => open(p)}
								onSetProp={(p, k, v) => void setPropOn(p, k, v)}
								onNewNote={(props) => void createNote({ open: true }).then((p) => p && setTimeout(() => void setPropOn(p, Object.keys(props)[0]!, Object.values(props)[0]!), 300))}
							/>
						</div>
					)}
					{active?.kind === "note" && active.path && (
						<div className="flex min-h-0 flex-1 flex-col">
							<div className="flex items-center gap-1 px-4 pt-2 font-ui text-xs text-muted-foreground">
								<span className="truncate">{Notes.dirname(active.path).split("/").filter(Boolean).join(" / ")}</span>
								<div className="ml-auto flex items-center gap-0.5">
									<ModeSwitch mode={active.mode} onMode={(m) => setTabs((ts) => ts.map((t) => (t.id === active.id ? { ...t, mode: m, nonce: t.nonce + 1 } : t)))} />
									<IconBtn icon={GraduationCapIcon} label="Teach me this note" onClick={() => void teach("teach")} />
									<IconBtn
										icon={MoreHorizontalIcon}
										label="More"
										onClick={(e) =>
											setMenu({
												x: (e as React.MouseEvent).clientX - 200,
												y: (e as React.MouseEvent).clientY + 10,
												items: [
													{ label: "Teach me this", icon: GraduationCapIcon, run: () => void teach("teach") },
													{ label: "Practice this", icon: DumbbellIcon, run: () => void teach("practice") },
													{ label: "Add to knowledge graph", icon: SparklesIcon, run: () => void addToGraph() },
													{ label: "Add property", icon: PlusIcon, run: () => void askName({ title: "Add property", placeholder: "Name", action: "Add" }).then((a) => a && setProps({ ...fm!.props, [a.name]: null })) },
													{ label: "Insert template", icon: FileTextIcon, run: () => setModal("template") },
													{ label: bookmarks.includes(active.path!) ? "Remove bookmark" : "Bookmark", icon: BookmarkIcon, run: () => toggleBookmark(active.path!) },
													{ label: "Rename", icon: PencilIcon, run: () => setRenaming(active.path) },
													{ label: "Move to section…", icon: FolderOpenIcon, run: () => setModal("move") },
													{ label: "Copy wikilink", icon: Link2Icon, run: () => resolver && void navigator.clipboard?.writeText(`[[${resolver.linkText(active.path!)}]]`).then(() => flash("Link copied.")) },
													{ label: "Delete", icon: Trash2Icon, run: () => void remove(active.path!), danger: true },
												],
											})
										}
									/>
								</div>
							</div>
							{active.conflict && (
								<div className="mx-4 mt-2 flex flex-wrap items-center gap-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 font-ui text-xs">
									This note changed on disk (another device or app) while you were editing. Your text is kept on this device until you choose.
									<button type="button" className="rounded border px-2 py-0.5 hover:bg-accent" onClick={() => void loadTab(active.id, active.path!, "discard")}>
										Load the disk version
									</button>
									<button
										type="button"
										className="rounded border px-2 py-0.5 hover:bg-accent"
										onClick={() => {
											setTabs((ts) => ts.map((t) => (t.id === active.id ? { ...t, conflict: null, mtime: active.conflict!.mtime } : t)));
											setTimeout(() => void flushSave(active.id), 0);
										}}
									>
										Keep mine (overwrite)
									</button>
								</div>
							)}
							<div className="min-h-0 flex-1 overflow-y-auto" data-testid="note-scroll">
								<div className={cn("mx-auto px-6 pb-[40vh] pt-4", prefs.readableWidth ? "max-w-[46rem]" : "max-w-none")}>
									<NoteHeader
										path={active.path}
										renaming={renaming === active.path && !renameInTree}
										onRename={(to) => { setRenaming(null); if (to) void rename(active.path!, to); }}
										onStartRename={() => setRenaming(active.path)}
										onEnter={() => setTimeout(() => editorHandle.current?.view?.focus(), 150)}
										big
									/>
									{active.mode !== "source" && fm && (fm.present || Object.keys(fm.props).length > 0) && (
										<PropertiesBlock props={fm.props} onChange={setProps} readOnly={active.mode === "reading"} index={index} onOpen={(t) => host.openLink(t, false)} />
									)}
									{!active.loaded ? (
										<div className="py-8 font-ui text-xs text-muted-foreground">Loading…</div>
									) : active.mode === "reading" ? (
										<NoteReader
											text={active.text}
											resolve={resolveForReading}
											readNote={readNote}
											onOpen={(p, sub, newTab) => open(p, { sub, newTab })}
											onTag={host.openTag}
											onCreate={(t) => host.openLink(t, false)}
											onToggleTask={(i) => {
												const task = Notes.extractTasks(active.text)[i];
												if (task) setText(active.id, Notes.toggleTaskLine(active.text, task.line, localDate(Date.now())));
											}}
										/>
									) : (
										<NoteEditor
											key={`${active.id}:${active.mode}:${active.nonce}`}
											docKey={`${active.id}:${active.mode}:${active.nonce}`}
											initial={editorDoc}
											mode={active.mode === "source" ? "source" : "live"}
											host={host}
											handleRef={editorHandle}
											spellcheck={prefs.spellcheck}
											scrollToLine={active.scrollTo ? { line: Math.max(0, active.scrollTo.line - (active.mode === "source" ? 0 : fmLines)), nonce: active.scrollTo.nonce } : null}
											onCursorLine={(l) => setCursorLine(l + (active.mode === "source" ? 0 : fmLines))}
											onChange={(doc) => {
												const cur = tabsRef.current.find((t) => t.id === active.id);
												if (!cur) return;
												if (active.mode === "source") setText(active.id, doc);
												else {
													const f = Notes.parseFrontmatter(cur.text);
													setText(active.id, (f.present ? cur.text.slice(0, f.bodyStart) : "") + doc);
												}
											}}
										/>
									)}
								</div>
							</div>
							<div className="flex items-center justify-end gap-3 border-t px-3 py-1 font-ui text-[10px] text-muted-foreground">
								{activeMeta && activeMeta.tasks.total > 0 && <span>{activeMeta.tasks.done}/{activeMeta.tasks.total} tasks</span>}
								<button type="button" className="rounded px-1 hover:bg-accent hover:text-foreground" title="Show connections" onClick={focusConnections}>
									{(index.backlinks[active.path] ?? []).length} backlinks
								</button>
								<button type="button" className="rounded px-1 hover:bg-accent hover:text-foreground" title="Show connections" onClick={focusConnections}>
									{dedupe(activeMeta?.links ?? []).length} outgoing
								</button>
								<span>{Notes.wordCount(active.text)} words</span>
								<span>{active.text.length} characters</span>
								<span title={unsaved[active.id]} className={cn(unsaved[active.id] && "text-destructive")}>{active.conflict ? "conflict" : active.text === active.saved ? "saved" : unsaved[active.id] ? (draftFailed(active.vault, active.path!) ? "can't save: keep this window open" : "can't reach the server, kept on this device") : "saving…"}</span>
							</div>
						</div>
					)}
				</main>

				{/* Right sidebar */}
				{rightOpen && (
					<aside className={cn("flex w-72 shrink-0 flex-col border-l bg-card/40", narrow && "absolute inset-y-0 right-0 z-30 w-[85vw] max-w-80 bg-background shadow-2xl")} data-testid="notes-right">
						<div className="flex items-center gap-0.5 border-b px-1.5 py-1.5" role="tablist" aria-label="Note relations">
							{([["connections", "Connections"], ["outline", "Outline"], ["graph", "Local graph"]] as const).map(([k, lbl]) => (
								<button
									key={k}
									type="button"
									role="tab"
									aria-selected={rightTab === k}
									onClick={() => setRightTab(k)}
									className={cn(
										"min-w-0 flex-1 truncate rounded-md px-1 py-1 text-center font-ui text-[10px] uppercase tracking-wide",
										rightTab === k ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
									)}
								>
									{lbl}
								</button>
							))}
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto">
							{rightTab === "connections" ? (
								connectionPath ? (
									<ConnectionsPanel
										path={connectionPath}
										meta={connectionMeta}
										index={index}
										indexKey={index}
										showRelated={showRelatedEdges}
										relatedEdges={relatedEdges}
										onOpenNote={(p, opts) => {
											open(p, { sub: opts?.sub ?? null });
											if (opts?.line !== undefined) {
												const line = opts.line;
												setTimeout(() => setTabs((ts) => ts.map((t) => (t.path === p ? { ...t, scrollTo: { line, nonce: Date.now() } } : t))), 150);
											}
										}}
										onLinkMention={(p) => void linkMention(p)}
										onCreate={(target) => void createNote({ title: target, folder: prefs.newNoteFolder })}
										onLinkRelated={(p) => void linkRelated(p)}
									/>
								) : (
									<Empty text="Open a note to see how it connects." />
								)
							) : !active?.path || active.kind !== "note" ? (
								<Empty text="Open a note to see its outline and neighborhood." />
							) : rightTab === "outline" ? (
								<div className="flex flex-col py-1">
									{Notes.extractHeadings(active.text).length === 0 && <Empty text="No headings." />}
									{Notes.extractHeadings(active.text).map((h, i, all) => {
										const next = all[i + 1];
										const current = cursorLine >= h.line && (!next || cursorLine < next.line);
										return (
											<button
												key={i}
												type="button"
												style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
												className={cn("truncate py-1 pr-2 text-left text-xs hover:bg-accent", current ? "text-foreground" : "text-muted-foreground")}
												onClick={() => {
													if (active.mode === "reading") {
														const el = [...document.querySelectorAll(".lh-note-reading h1, .lh-note-reading h2, .lh-note-reading h3, .lh-note-reading h4, .lh-note-reading h5, .lh-note-reading h6")].find((x) => Notes.slugHeading(x.textContent ?? "") === Notes.slugHeading(h.text));
														el?.scrollIntoView({ behavior: "smooth", block: "start" });
													} else setTabs((ts) => ts.map((t) => (t.id === active.id ? { ...t, scrollTo: { line: h.line, nonce: Date.now() } } : t)));
												}}
											>
												{h.text}
											</button>
										);
									})}
								</div>
							) : (
								<div className="h-full min-h-80">
									<NotesGraph index={index} active={active.path} local compact showRelated={showRelatedEdges} relatedEdges={relatedEdges} onOpen={(p) => open(p)} />
								</div>
							)}
						</div>
					</aside>
				)}
			</div>

			{/* Overlays */}
			<AskNameHost />
			{modal === "switcher" && (
				<Picker
					placeholder="Find or create a note…"
					items={[...index.notes.map((n) => ({ key: n.path, label: n.title, detail: n.folder, aliases: n.aliases, mtime: n.mtime })), ...index.files.filter((f) => !Notes.isNotePath(f.path)).map((f) => ({ key: f.path, label: Notes.basename(f.path), detail: Notes.dirname(f.path), aliases: [] as string[], mtime: f.mtime }))]}
					recent={recent}
					onPick={(k, newTab) => {
						setModal(null);
						open(k, { newTab });
					}}
					onCreate={!live ? undefined : (q) => {
						setModal(null);
						void createNote({ title: q, folder: q.includes("/") ? undefined : prefs.newNoteFolder });
					}}
					onClose={() => setModal(null)}
				/>
			)}
			{modal === "palette" && (
				<Picker
					placeholder="Run a command…"
					items={commands.map((c) => ({ key: c.id, label: c.label, detail: c.hint ?? "", aliases: [], mtime: 0 }))}
					onPick={(k) => {
						setModal(null);
						commands.find((c) => c.id === k)?.run();
					}}
					onClose={() => setModal(null)}
				/>
			)}
			{modal === "template" && (
				<Picker
					placeholder={templates.length ? "Insert template…" : `No templates yet — add notes to the "${prefs.templatesFolder}" folder`}
					items={templates.map((t) => ({ key: t.path, label: t.title, detail: t.folder, aliases: [], mtime: t.mtime }))}
					onPick={(k) => {
						setModal(null);
						void applyTemplate(k);
					}}
					onClose={() => setModal(null)}
				/>
			)}
			{modal === "move" && active?.path && (
				<Picker
					placeholder="Move to section… (type a new name to create it)"
					items={[{ key: "", label: "/ (vault root)", detail: "", aliases: [], mtime: 0 }, ...index.folders.map((f) => ({ key: f, label: f, detail: "", aliases: [], mtime: 0 }))]}
					onPick={(k) => {
						setModal(null);
						void rename(active.path!, k ? `${k}/${Notes.basename(active.path!)}` : Notes.basename(active.path!));
					}}
					onCreate={(q) => {
						setModal(null);
						void rename(active.path!, `${q.replace(/\/+$/, "")}/${Notes.basename(active.path!)}`);
					}}
					onClose={() => setModal(null)}
				/>
			)}
			{modal === "settings" && (
				<SettingsModal
					prefs={prefs}
					vault={vault}
					notes={index.notes}
					onPrefs={(p) => {
						setPrefs(p);
						save(PREFS_KEY, p);
					}}
					onVault={async (path) => {
						try {
							const all = [...tabsRef.current, ...closing.current.values()];
							await Promise.all(all.map((t) => flushSave(t.id)));
							if ([...tabsRef.current, ...closing.current.values()].some((t) => t.path && t.text !== t.saved)) throw new Error("A note is not saved yet. Switch the vault once it is.");
							await api("/api/notes/vault", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
							setTabs([]);
							setActiveId(null);
							booted.current = false;
							await refresh();
							flash("Vault switched.");
						} catch (err) {
							flash((err as Error).message);
						}
					}}
					onClose={() => setModal(null)}
				/>
			)}
			{menu && (
				<div className="fixed z-50 flex min-w-48 flex-col rounded-lg border bg-popover p-1 font-ui text-xs shadow-xl" style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 220)), top: Math.min(menu.y, window.innerHeight - menu.items.length * 30 - 16) }} onPointerDown={(e) => e.stopPropagation()}>
					{menu.items.map((it) => (
						<button
							key={it.label}
							type="button"
							className={cn("flex items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent", it.danger && "text-destructive")}
							onClick={() => {
								setMenu(null);
								it.run();
							}}
						>
							{it.icon && <it.icon className="size-3.5" />}
							{it.label}
						</button>
					))}
				</div>
			)}
			{lightbox && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6" onClick={() => setLightbox(null)} data-testid="notes-lightbox">
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img src={lightbox.src} alt={lightbox.alt} className="max-h-full max-w-full object-contain shadow-2xl" />
					<button type="button" aria-label="Close" className="absolute right-4 top-4 rounded-full bg-black/50 p-2 text-white" onClick={() => setLightbox(null)}>
						<XIcon className="size-4" />
					</button>
				</div>
			)}
			{toast && <div className="pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg border bg-popover px-4 py-2 font-ui text-xs shadow-xl">{toast}</div>}
		</div>
	);
}

function dedupe<T extends { path: string | null; target: string }>(ls: T[]): T[] {
	const seen = new Set<string>();
	return ls.filter((l) => {
		const k = l.path ?? "?" + l.target;
		if (seen.has(k)) return false;
		seen.add(k);
		return true;
	});
}

// ─── Small pieces ───────────────────────────────────────────────────────────

function IconBtn({ icon: Icon, label, onClick, active, className }: { icon: LucideIcon; label: string; onClick: (e: React.MouseEvent) => void; active?: boolean; className?: string }) {
	return (
		<button type="button" aria-label={label} title={label} onClick={onClick} className={cn("flex items-center justify-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground", active && "bg-accent text-foreground", className)}>
			<Icon className="size-3.5" />
		</button>
	);
}

function Empty({ text }: { text: string }) {
	return <div className="px-4 py-6 text-center font-ui text-xs text-muted-foreground">{text}</div>;
}

function Row({ icon: Icon, label, detail, active, muted, ghost, onClick }: { icon: LucideIcon; label: string; detail?: string; active?: boolean; muted?: boolean; ghost?: boolean; onClick: () => void }) {
	return (
		<button type="button" onClick={onClick} className={cn("flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs hover:bg-accent", ghost && "border border-dashed border-border", active ? "bg-accent text-foreground" : muted ? "text-muted-foreground/70" : "text-muted-foreground hover:text-foreground")}>
			<Icon className="size-3 shrink-0" />
			<span className="truncate">{label}</span>
			{detail && <span className={cn("ml-auto shrink-0 truncate pl-2 text-[10px] opacity-60", ghost && "uppercase tracking-wider")}>{detail}</span>}
		</button>
	);
}

function ModeSwitch({ mode, onMode }: { mode: Mode; onMode: (m: Mode) => void }) {
	return (
		<div className="flex items-center rounded-md border p-0.5" role="radiogroup" aria-label="View mode">
			{([["live", PencilIcon, "Live Preview"], ["source", CodeIcon, "Source mode"], ["reading", EyeIcon, "Reading view (⌘E)"]] as const).map(([m, Icon, lbl]) => (
				<button key={m} type="button" role="radio" aria-checked={mode === m} title={lbl} aria-label={lbl} onClick={() => onMode(m)} className={cn("rounded p-1", mode === m ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")} data-testid={`mode-${m}`}>
					<Icon className="size-3" />
				</button>
			))}
		</div>
	);
}

function NoteHeader({ path, renaming, onRename, onStartRename, onEnter, big }: { path: string; renaming: boolean; onRename: (to: string | null) => void; onStartRename: () => void; onEnter?: () => void; big?: boolean }) {
	const title = Notes.noteTitle(path);
	const ext = Notes.extOf(path);
	const committed = useRef(false);
	useEffect(() => {
		if (renaming) committed.current = false;
	}, [renaming]);
	const commit = (v: string) => {
		// Enter commits, then the input unmounts and fires blur; commit once.
		if (committed.current) return;
		committed.current = true;
		const clean = v.replace(Notes.ILLEGAL_NAME_CHARS, " ").trim();
		if (!clean || clean === title) return onRename(null);
		const dir = Notes.dirname(path);
		onRename(`${dir ? dir + "/" : ""}${clean}${ext}`);
	};
	if (renaming)
		return (
			<input
				autoFocus
				defaultValue={title}
				onFocus={(e) => e.currentTarget.select()}
				onBlur={(e) => commit(e.currentTarget.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						commit(e.currentTarget.value);
						onEnter?.();
					}
					if (e.key === "Escape") {
						committed.current = true;
						onRename(null);
					}
				}}
				className={cn("w-full bg-transparent font-title outline-none", big ? "mb-3 text-3xl" : "px-4 py-2 text-lg")}
				data-testid="note-title-input"
			/>
		);
	return (
		<h1 onClick={onStartRename} className={cn("cursor-text font-title", big ? "mb-3 text-3xl leading-tight" : "px-4 py-2 text-lg")} data-testid="note-title">
			{title}
		</h1>
	);
}

function PropertiesBlock({ props, onChange, readOnly, index, onOpen }: { props: Notes.Props; onChange: (p: Notes.Props) => void; readOnly: boolean; index: Notes.VaultIndex; onOpen: (target: string) => void }) {
	const [open, setOpen] = useState(true);
	const entries = Object.entries(props);
	const keys = useMemo(() => Notes.allPropKeys(index.notes), [index.notes]);
	return (
		<div className="mb-4 rounded-lg border bg-card/40 px-3 py-2 font-ui text-xs" data-testid="note-properties">
			<button type="button" onClick={() => setOpen((v) => !v)} className="flex items-center gap-1 text-muted-foreground">
				{open ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
				Properties
			</button>
			{open && (
				<div className="mt-1.5 flex flex-col gap-1">
					{entries.map(([k, v]) => (
						<div key={k} className="group flex items-start gap-2">
							<span className="w-28 shrink-0 truncate pt-1 text-muted-foreground" title={k}>
								{k}
							</span>
							{readOnly ? (
								<PropDisplay v={v} onOpen={onOpen} />
							) : typeof v === "boolean" ? (
								<input type="checkbox" checked={v} onChange={(e) => onChange({ ...props, [k]: e.target.checked })} className="mt-1" />
							) : (
								<input
									key={Notes.propToText(v)}
									defaultValue={Array.isArray(v) ? v.map((x) => Notes.propToText(x)).join(", ") : Notes.propToText(v)}
									placeholder="Empty"
									className="min-w-0 flex-1 rounded bg-transparent px-1 py-0.5 hover:bg-accent/60 focus:bg-accent/60"
									onBlur={(e) => {
										const raw = e.currentTarget.value;
										let next: Notes.PropValue;
										if (Array.isArray(v) || k === "tags" || k === "aliases") next = raw.split(",").map((s) => s.trim()).filter(Boolean);
										else if (raw === "") next = null;
										else if (/^-?\d+(\.\d+)?$/.test(raw)) next = Number(raw);
										else next = raw;
										if (JSON.stringify(next) !== JSON.stringify(v)) onChange({ ...props, [k]: next });
									}}
									onKeyDown={(e) => {
										if (e.key === "Enter") e.currentTarget.blur();
									}}
								/>
							)}
							{!readOnly && (
								<button type="button" aria-label={`Remove ${k}`} className="rounded p-0.5 opacity-0 hover:bg-accent group-hover:opacity-100" onClick={() => { const n = { ...props }; delete n[k]; onChange(n); }}>
									<XIcon className="size-3" />
								</button>
							)}
						</div>
					))}
					{!readOnly && (
						<div className="flex items-center gap-1">
							<input
								list="lh-prop-keys"
								placeholder="+ Add property"
								className="w-28 rounded bg-transparent px-1 py-0.5 text-muted-foreground hover:bg-accent/60"
								onKeyDown={(e) => {
									if (e.key === "Enter" && e.currentTarget.value.trim()) {
										onChange({ ...props, [e.currentTarget.value.trim()]: null });
										e.currentTarget.value = "";
									}
								}}
							/>
							<datalist id="lh-prop-keys">
								{keys.map((k) => (
									<option key={k} value={k} />
								))}
							</datalist>
						</div>
					)}
				</div>
			)}
		</div>
	);
}

function PropDisplay({ v, onOpen }: { v: Notes.PropValue; onOpen: (t: string) => void }) {
	const items = Array.isArray(v) ? v : [v];
	return (
		<span className="flex flex-wrap gap-1 pt-1">
			{items.map((x, i) => {
				const s = Notes.propToText(x);
				const link = /^\[\[([^\]]+)\]\]$/.exec(s);
				if (link)
					return (
						<button key={i} type="button" className="lh-note-link" onClick={() => onOpen(link[1]!)}>
							{link[1]!.split("|").pop()}
						</button>
					);
				return <span key={i}>{s}</span>;
			})}
		</span>
	);
}

interface TreeNode {
	name: string;
	path: string;
	folder: boolean;
	children: TreeNode[];
}

function buildTree(index: Notes.VaultIndex): TreeNode {
	const root: TreeNode = { name: "", path: "", folder: true, children: [] };
	const folders = new Map<string, TreeNode>([["", root]]);
	const ensure = (p: string): TreeNode => {
		if (folders.has(p)) return folders.get(p)!;
		const parent = ensure(Notes.dirname(p));
		const node: TreeNode = { name: Notes.basename(p), path: p, folder: true, children: [] };
		parent.children.push(node);
		folders.set(p, node);
		return node;
	};
	for (const f of index.folders) ensure(f);
	for (const f of index.files) ensure(Notes.dirname(f.path)).children.push({ name: Notes.basename(f.path), path: f.path, folder: false, children: [] });
	const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
	const sort = (n: TreeNode) => {
		n.children.sort((a, b) => (a.folder !== b.folder ? (a.folder ? -1 : 1) : byName.compare(a.name, b.name)));
		n.children.forEach(sort);
	};
	sort(root);
	return root;
}

/** Every row is this tall, so only the rows on screen are drawn. */
const TREE_ROW = 24;

interface FileTreeProps {
	index: Notes.VaultIndex;
	/** The index has not arrived yet. */
	loading: boolean;
	/** Open the way to this path and scroll to it (a new object each time). */
	reveal: { path: string } | null;
	onRevealed: () => void;
	activePath: string | null;
	renaming: string | null;
	onRenameDone: (from: string, to: string | null) => void;
	onOpen: (p: string, newTab: boolean) => void;
	onMove: (from: string, toFolder: string) => void;
	onContext: (e: React.MouseEvent, path: string, folder: boolean) => void;
}

/** Redrawn only when what it shows changes, not on every keystroke in a note. */
function FileTree(props: FileTreeProps) {
	const latest = useRef(props);
	latest.current = props;
	const [on] = useState(() => ({
		onRevealed: () => latest.current.onRevealed(),
		onRenameDone: (from: string, to: string | null) => latest.current.onRenameDone(from, to),
		onOpen: (p: string, newTab: boolean) => latest.current.onOpen(p, newTab),
		onMove: (from: string, toFolder: string) => latest.current.onMove(from, toFolder),
		onContext: (e: React.MouseEvent, path: string, folder: boolean) => latest.current.onContext(e, path, folder),
	}));
	return <FileTreeRows index={props.index} loading={props.loading} reveal={props.reveal} activePath={props.activePath} renaming={props.renaming} {...on} />;
}

const FileTreeRows = memo(function FileTreeRows({ index, loading, reveal, onRevealed, activePath, renaming, onRenameDone, onOpen, onMove, onContext }: FileTreeProps) {
	const tree = useMemo(() => buildTree(index), [index]);
	const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(loadArr("lh:notes-collapsed")));
	const [dropTarget, setDropTarget] = useState<string | null>(null);
	const toggle = (p: string) =>
		setCollapsed((c) => {
			const n = new Set(c);
			if (n.has(p)) n.delete(p);
			else n.add(p);
			save("lh:notes-collapsed", [...n]);
			return n;
		});
	const rows = useMemo(() => {
		const list: { node: TreeNode; depth: number }[] = [];
		const walk = (node: TreeNode, depth: number) => {
			for (const c of node.children) {
				list.push({ node: c, depth });
				if (c.folder && !collapsed.has(c.path)) walk(c, depth + 1);
			}
		};
		walk(tree, 0);
		return list;
	}, [tree, collapsed]);
	const box = useRef<HTMLDivElement>(null);
	const [target, setTarget] = useState<string | null>(null);
	useEffect(() => {
		if (!reveal) return;
		setTarget(reveal.path);
		onRevealed();
		setCollapsed((c) => {
			const n = new Set([...c].filter((p) => reveal.path !== p && !reveal.path.startsWith(p + "/")));
			save("lh:notes-collapsed", [...n]);
			return n;
		});
	}, [reveal, onRevealed]);
	useEffect(() => {
		// Its row may only come with the next index.
		const at = target === null ? -1 : rows.findIndex((r) => r.node.path === target);
		const scroller = box.current?.parentElement;
		if (at < 0 || !scroller) return;
		scroller.scrollTop = Math.max(0, at * TREE_ROW - scroller.clientHeight / 3);
		setTarget(null);
	}, [target, rows]);
	const [span, setSpan] = useState<[number, number]>([0, 60]);
	useEffect(() => {
		const scroller = box.current?.parentElement;
		if (!scroller) return;
		const measure = () => {
			// Steps of 10 rows with 20 spare each way: most scrolling draws nothing.
			const from = Math.max(0, Math.floor(scroller.scrollTop / TREE_ROW / 10) * 10 - 20);
			const to = from + Math.ceil(scroller.clientHeight / TREE_ROW / 10) * 10 + 50;
			setSpan((s) => (s[0] === from && s[1] === to ? s : [from, to]));
		};
		measure();
		scroller.addEventListener("scroll", measure, { passive: true });
		const size = new ResizeObserver(measure);
		size.observe(scroller);
		return () => {
			scroller.removeEventListener("scroll", measure);
			size.disconnect();
		};
	}, []);
	const draw = ({ node: c, depth }: { node: TreeNode; depth: number }): React.ReactNode => {
			const isOpen = !collapsed.has(c.path);
			const pad = { paddingLeft: 8 + depth * 14 };
			if (renaming === c.path) {
				const ext = c.folder ? "" : Notes.extOf(c.name);
				const stem = c.folder ? c.name : Notes.noteTitle(c.name);
				const done = (v: string) => {
					const clean = v.replace(Notes.ILLEGAL_NAME_CHARS, " ").trim();
					const dir = Notes.dirname(c.path);
					onRenameDone(c.path, clean && clean !== stem ? `${dir ? dir + "/" : ""}${clean}${ext}` : null);
				};
				return (
					<div key={c.path} style={pad} className="h-6 pr-2">
						<input autoFocus defaultValue={stem} onFocus={(e) => e.currentTarget.select()} onBlur={(e) => done(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter") done(e.currentTarget.value); if (e.key === "Escape") onRenameDone(c.path, null); }} className="w-full rounded border bg-background px-1 py-0.5 text-xs" />
					</div>
				);
			}
			if (c.folder)
				return (
						<button
							key={c.path}
							type="button"
							style={pad}
							draggable
							onDragStart={(e) => e.dataTransfer.setData("application/x-lh-note", c.path)}
							onDragOver={(e) => { e.preventDefault(); setDropTarget(c.path); }}
							onDragLeave={() => setDropTarget((d) => (d === c.path ? null : d))}
							onDrop={(e) => { e.preventDefault(); setDropTarget(null); const p = e.dataTransfer.getData("application/x-lh-note"); if (p && p !== c.path && !c.path.startsWith(p + "/")) onMove(p, c.path); }}
							onClick={() => toggle(c.path)}
							onContextMenu={(e) => onContext(e, c.path, true)}
							className={cn("flex h-6 w-full items-center gap-1 rounded-md pr-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground", dropTarget === c.path && "bg-accent ring-1 ring-ring")}
						>
							{isOpen ? <ChevronDownIcon className="size-3 shrink-0" /> : <ChevronRightIcon className="size-3 shrink-0" />}
							<span className="truncate">{c.name}</span>
						</button>
				);
			const kind = kindOf(c.path);
			return (
				<button
					key={c.path}
					type="button"
					style={{ paddingLeft: 8 + depth * 14 + 14 }}
					draggable
					onDragStart={(e) => {
						e.dataTransfer.setData("application/x-lh-note", c.path);
						e.dataTransfer.setData("text/plain", `[[${Notes.noteTitle(c.path)}]]`);
					}}
					onClick={(e) => onOpen(c.path, e.metaKey || e.ctrlKey)}
					onAuxClick={(e) => e.button === 1 && onOpen(c.path, true)}
					onContextMenu={(e) => onContext(e, c.path, false)}
					className={cn("flex h-6 w-full items-center gap-1.5 rounded-md pr-2 text-left text-xs hover:bg-accent", activePath === c.path ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}
					data-testid="tree-file"
				>
					{kind === "base" ? <DatabaseIcon className="size-3 shrink-0 opacity-70" /> : kind === "file" ? <ImageIcon className="size-3 shrink-0 opacity-70" /> : null}
					<span className="truncate">{kind === "note" ? Notes.noteTitle(c.name) : c.name}</span>
				</button>
			);
	};
	const from = Math.min(span[0], rows.length), to = Math.min(span[1], rows.length);
	// The row being renamed stays drawn wherever it is, or scrolling would drop the typed name.
	const renamed = renaming === null ? -1 : rows.findIndex((r) => r.node.path === renaming);
	const drawn: React.ReactNode[] = [];
	let next = 0;
	const drawRange = (a: number, b: number, gap: string) => {
		drawn.push(<div key={gap} className="shrink-0" style={{ height: (a - next) * TREE_ROW }} />, ...rows.slice(a, b).map(draw));
		next = b;
	};
	if (renamed >= 0 && renamed < from) drawRange(renamed, renamed + 1, "gap-before");
	drawRange(from, to, "gap");
	if (renamed >= to) drawRange(renamed, renamed + 1, "gap-after");
	drawRange(rows.length, rows.length, "gap-end");
	return (
		<div
			ref={box}
			className="flex min-h-full flex-col px-1"
			onDragOver={(e) => e.preventDefault()}
			onDrop={(e) => {
				const p = e.dataTransfer.getData("application/x-lh-note");
				if (p && Notes.dirname(p) !== "" && e.target === e.currentTarget) onMove(p, "");
			}}
		>
			{rows.length === 0 && <Empty text={loading ? "Loading your notes…" : "No notes yet."} />}
			{drawn}
		</div>
	);
});

function TagTree({ tags, onPick }: { tags: Notes.VaultIndex["tags"]; onPick: (t: string) => void }) {
	const list = Object.values(tags).sort((a, b) => a.tag.localeCompare(b.tag));
	if (!list.length) return <Empty text="No tags yet. Type #tag in a note or add tags: in its properties." />;
	return (
		<div className="flex flex-col px-1">
			{list.map((t) => {
				const depth = t.tag.split("/").length - 1;
				return (
					<button key={t.tag} type="button" style={{ paddingLeft: 8 + depth * 14 }} onClick={() => onPick(t.tag)} className="flex items-center gap-1 rounded-md py-1 pr-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
						<HashIcon className="size-3 shrink-0" />
						<span className="truncate">{t.tag.split("/").pop()}</span>
						<span className="ml-auto text-[10px] opacity-60">{t.count}</span>
					</button>
				);
			})}
		</div>
	);
}

function SearchPanel({ q, setQ, onOpen }: { q: string; setQ: (q: string) => void; onOpen: (p: string, line?: number) => void }) {
	const [hits, setHits] = useState<Notes.SearchHit[]>([]);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		if (!q.trim()) {
			setHits([]);
			return;
		}
		setBusy(true);
		const id = setTimeout(() => {
			fetch(`/api/notes/search?q=${encodeURIComponent(q)}`)
				.then((r) => r.json())
				.then((b: { hits?: Notes.SearchHit[] }) => setHits(b.hits ?? []))
				.finally(() => setBusy(false));
		}, 180);
		return () => clearTimeout(id);
	}, [q]);
	return (
		<div className="flex flex-col gap-1 px-2">
			<input data-notes-search autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="rounded-md border bg-background px-2 py-1.5 text-xs" />
			<div className="px-1 font-ui text-[10px] leading-snug text-muted-foreground">tag:#x · path:folder · file:name · &quot;phrase&quot; · -exclude · [prop:value] · task-todo: · /regex/</div>
			{busy && <div className="px-1 font-ui text-[10px] text-muted-foreground">Searching…</div>}
			{!busy && q.trim() && <div className="px-1 font-ui text-[10px] text-muted-foreground">{hits.length} result{hits.length === 1 ? "" : "s"}</div>}
			{hits.map((h) => (
				<div key={h.path} className="flex flex-col">
					<button type="button" onClick={() => onOpen(h.path)} className="truncate rounded px-1 py-1 text-left text-xs font-medium hover:bg-accent">
						{h.title}
					</button>
					{h.matches.slice(0, 4).map((m) => (
						<button key={m.line} type="button" onClick={() => onOpen(h.path, m.line)} className="truncate rounded px-2 py-0.5 text-left text-[11px] text-muted-foreground hover:bg-accent">
							{highlightRanges(m.text, m.ranges)}
						</button>
					))}
				</div>
			))}
		</div>
	);
}

function highlightRanges(text: string, ranges: [number, number][]) {
	if (!ranges.length) return text;
	const out: React.ReactNode[] = [];
	let last = 0;
	ranges.forEach(([a, b], i) => {
		if (a < last) return;
		out.push(text.slice(last, a));
		out.push(<mark key={i} className="rounded bg-[var(--lh-mark)] px-0.5 text-foreground">{text.slice(a, b)}</mark>);
		last = b;
	});
	out.push(text.slice(last));
	return out;
}

/** A tag plus its ancestors, so #proj/alpha shares #proj. */
function tagForms(tags: readonly string[]): Map<string, string> {
	const map = new Map<string, string>();
	for (const t of tags) {
		const parts = t.split("/").filter(Boolean);
		for (let i = 1; i <= parts.length; i++) {
			const sub = parts.slice(0, i).join("/");
			const k = sub.toLowerCase();
			if (!map.has(k)) map.set(k, sub);
		}
	}
	return map;
}

function sharedByTag(notes: readonly Notes.NoteMeta[], path: string): { path: string; title: string; tags: string[] }[] {
	const self = notes.find((n) => n.path === path);
	if (!self) return [];
	const mine = tagForms(self.tags);
	if (mine.size === 0) return [];
	const out: { path: string; title: string; tags: string[] }[] = [];
	for (const n of notes) {
		if (n.path === path) continue;
		const tags: string[] = [];
		const seen = new Set<string>();
		for (const [k, label] of tagForms(n.tags)) {
			if (!mine.has(k) || seen.has(k)) continue;
			seen.add(k);
			tags.push(mine.get(k) ?? label);
		}
		if (tags.length) out.push({ path: n.path, title: n.title, tags });
	}
	out.sort((a, b) => b.tags.length - a.tags.length || a.title.localeCompare(b.title));
	return out;
}

function ConnSection({ title, count, empty, children }: { title: string; count: number; empty: string; children?: React.ReactNode }) {
	return (
		<section className="flex flex-col gap-1">
			<h3 className="px-1 font-ui text-[10px] uppercase tracking-wider text-muted-foreground">
				{title} · {count}
			</h3>
			{count === 0 ? <p className="px-1 py-1 font-ui text-xs text-muted-foreground">{empty}</p> : children}
		</section>
	);
}

function ConnectionsPanel({
	path,
	meta,
	index,
	indexKey,
	showRelated,
	relatedEdges,
	onOpenNote,
	onLinkMention,
	onCreate,
	onLinkRelated,
}: {
	path: string;
	meta: Notes.NoteMeta | null;
	index: Notes.VaultIndex;
	/** A new index: the vault changed. */
	indexKey: object;
	showRelated: boolean;
	relatedEdges: readonly Notes.RelatedEdge[];
	onOpenNote: (path: string, opts?: { line?: number; sub?: string | null }) => void;
	onLinkMention: (path: string) => void;
	onCreate: (target: string) => void;
	onLinkRelated: (path: string) => void;
}) {
	const [back, setBack] = useState<{ linked: { path: string; title: string; hits: { line: number; snippet: string }[] }[]; mentions: { path: string; line: number; snippet: string }[] } | null>(null);
	const [related, setRelated] = useState<{ path: string; title: string; score: number }[] | null>(null);
	const shownFor = useRef<{ path: string; at: number } | null>(null);
	useEffect(() => {
		const load = () => {
			shownFor.current = { path, at: Date.now() };
			const q = encodeURIComponent(path);
			// A newer index does not void an answer on its way; another note does.
			const current = () => shownFor.current?.path === path;
			fetch(`/api/notes/backlinks?path=${q}`)
				.then((r) => r.json())
				.then((b) => current() && setBack(b))
				.catch(() => current() && setBack((old) => old ?? { linked: [], mentions: [] }));
			fetch(`/api/notes/related?path=${q}`)
				.then((r) => r.json())
				.then((b: { related?: { path: string; title: string; score: number }[] }) => current() && setRelated(b.related ?? []))
				.catch(() => current() && setRelated((old) => old ?? []));
		};
		if (shownFor.current?.path !== path) {
			setBack(null);
			setRelated(null);
			load();
			return;
		}
		// Both read every note on the server, and each save changes the vault:
		// for the note already shown, refresh at most every 30 s, in place.
		const timer = setTimeout(load, Math.max(0, 30_000 - (Date.now() - shownFor.current.at)));
		return () => clearTimeout(timer);
	}, [path, indexKey]);
	const outgoing = dedupe(meta?.links ?? []);
	const shared = useMemo(() => sharedByTag(index.notes, path), [index, path]);
	const topScore = related?.[0]?.score || 1;
	return (
		<div className="flex flex-col" data-testid="connections">
			<div className="px-3 pt-2 font-ui text-[10px] uppercase tracking-wider text-muted-foreground">Local graph</div>
			<div className="mx-2 mb-2 h-40 overflow-hidden rounded-md border bg-background/40">
				<NotesGraph index={index} active={path} local compact showRelated={showRelated} relatedEdges={relatedEdges} onOpen={(p) => onOpenNote(p)} />
			</div>
			<div className="flex flex-col gap-3 px-2 pb-4">
				<ConnSection title="Linked mentions" count={back?.linked.length ?? 0} empty={back ? "No backlinks yet. Notes that link here show the linking line." : "Loading…"}>
					{back?.linked.map((l) => (
						<div key={l.path} className="flex flex-col rounded-md border bg-background/50 p-1.5" data-testid="backlinks">
							<button type="button" onClick={() => onOpenNote(l.path)} className="truncate text-left text-xs font-medium hover:underline">
								{l.title}
							</button>
							{l.hits.map((h) => (
								<button key={h.line} type="button" onClick={() => onOpenNote(l.path, { line: h.line })} className="mt-0.5 line-clamp-2 text-left text-[11px] text-muted-foreground hover:text-foreground">
									{h.snippet}
								</button>
							))}
						</div>
					))}
				</ConnSection>
				<ConnSection title="Outgoing links" count={outgoing.length} empty="No outgoing links. Type [[ to link a note.">
					{outgoing.map((l, i) => (
						<Row
							key={`${l.path ?? l.target}:${i}`}
							ghost={!l.path}
							icon={l.path ? (Notes.isNotePath(l.path) ? FileTextIcon : ImageIcon) : FilePlusIcon}
							label={l.path ? Notes.noteTitle(l.path) : l.target}
							detail={l.path ? (l.heading ? `› ${l.heading}` : undefined) : "Create"}
							muted={!l.path}
							onClick={() => (l.path ? onOpenNote(l.path, { sub: l.heading ?? (l.block ? `^${l.block}` : null) }) : onCreate(l.target))}
						/>
					))}
				</ConnSection>
				<ConnSection title="Unlinked mentions" count={back?.mentions.length ?? 0} empty={back ? "No plain-text mentions of this title." : "Loading…"}>
					{back?.mentions.map((m) => (
						<div key={m.path} className="flex flex-col rounded-md border bg-background/50 p-1.5">
							<div className="flex items-center gap-1">
								<button type="button" onClick={() => onOpenNote(m.path, { line: m.line })} className="truncate text-left text-xs font-medium hover:underline">
									{Notes.noteTitle(m.path)}
								</button>
								<button type="button" onClick={() => onLinkMention(m.path)} className="ml-auto rounded border px-1.5 py-0.5 font-ui text-[10px] hover:bg-accent">
									Link
								</button>
							</div>
							<div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">{m.snippet}</div>
						</div>
					))}
				</ConnSection>
				<ConnSection title="Shared tags" count={shared.length} empty="No shared tags. Add #tag in a note, or a tags property.">
					{shared.map((n) => (
						<div key={n.path} className="flex flex-col rounded-md px-1 py-1">
							<button type="button" onClick={() => onOpenNote(n.path)} className="truncate text-left text-xs font-medium hover:underline">
								{n.title}
							</button>
							<div className="mt-0.5 flex flex-wrap gap-1">
								{n.tags.map((t) => (
									<span key={t} className="rounded bg-[var(--lh-tag-bg)] px-1 font-ui text-[10px] text-[var(--lh-tag)]">
										#{t}
									</span>
								))}
							</div>
						</div>
					))}
				</ConnSection>
				<ConnSection title="Related notes" count={related?.length ?? 0} empty={related ? "No similar notes yet. Write a bit more and suggestions show up here." : "Loading…"}>
					{related?.map((r) => (
						<div key={r.path} className="flex flex-col rounded-md border bg-background/50 p-1.5">
							<button type="button" onClick={() => onOpenNote(r.path)} className="truncate text-left text-xs font-medium hover:underline">
								{r.title}
							</button>
							<div className="mt-1 flex items-center gap-2">
								<div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-accent" title={`${Math.round(r.score * 100)}% similar`}>
									<div className="h-full rounded-full bg-[var(--lh-link)]" style={{ width: `${Math.max(8, Math.round((r.score / topScore) * 100))}%` }} />
								</div>
								<span className="shrink-0 font-ui text-[10px] tabular-nums text-muted-foreground">{Math.round(r.score * 100)}%</span>
								<button type="button" onClick={() => onLinkRelated(r.path)} className="shrink-0 rounded border px-1.5 py-0.5 font-ui text-[10px] hover:bg-accent">
									Link
								</button>
							</div>
						</div>
					))}
				</ConnSection>
			</div>
		</div>
	);
}

function FileViewer({ path }: { path: string }) {
	const src = Notes.rawHref(path);
	const ext = Notes.extOf(path);
	return (
		<div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
			{Notes.isImagePath(path) ? (
				// eslint-disable-next-line @next/next/no-img-element
				<img src={src} alt={Notes.basename(path)} className="max-h-full max-w-full cursor-zoom-in object-contain" onClick={() => window.dispatchEvent(new CustomEvent("lh:notes-lightbox", { detail: { src, alt: Notes.basename(path) } }))} />
			) : ext === ".pdf" ? (
				<iframe src={src} className="h-full w-full rounded border" title={Notes.basename(path)} />
			) : [".mp3", ".wav", ".m4a"].includes(ext) ? (
				<audio src={src} controls />
			) : [".mp4", ".webm", ".mov"].includes(ext) ? (
				<video src={src} controls className="max-h-full max-w-full" />
			) : (
				<a href={src} className="lh-note-link">
					Open {Notes.basename(path)}
				</a>
			)}
		</div>
	);
}

function Picker({ placeholder, items, recent = [], onPick, onCreate, onClose }: { placeholder: string; items: { key: string; label: string; detail: string; aliases: string[]; mtime: number }[]; recent?: string[]; onPick: (key: string, newTab: boolean) => void; onCreate?: (q: string) => void; onClose: () => void }) {
	const [q, setQ] = useState("");
	const [sel, setSel] = useState(0);
	const list = useMemo(() => {
		if (!q.trim()) {
			const byRecent = [...items].sort((a, b) => {
				const ra = recent.indexOf(a.key);
				const rb = recent.indexOf(b.key);
				if (ra >= 0 || rb >= 0) return (ra < 0 ? 1e9 : ra) - (rb < 0 ? 1e9 : rb);
				return b.mtime - a.mtime;
			});
			return byRecent.slice(0, 50);
		}
		return items
			.map((it) => ({ it, s: Math.max(Notes.fuzzyMatch(q, it.label) + 5, Notes.fuzzyMatch(q, `${it.detail}/${it.label}`), ...it.aliases.map((a) => Notes.fuzzyMatch(q, a))) }))
			.filter((x) => x.s >= 0)
			.sort((a, b) => b.s - a.s)
			.slice(0, 50)
			.map((x) => x.it);
	}, [q, items, recent]);
	const canCreate = !!onCreate && q.trim() && !items.some((i) => i.label.toLowerCase() === q.trim().toLowerCase());
	const total = list.length + (canCreate ? 1 : 0);
	return (
		<div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[12vh]" onClick={onClose}>
			<div className="w-[min(36rem,92vw)] overflow-hidden rounded-xl border bg-popover shadow-2xl" onClick={(e) => e.stopPropagation()} data-testid="notes-picker">
				<input
					autoFocus
					value={q}
					onChange={(e) => {
						setQ(e.target.value);
						setSel(0);
					}}
					onKeyDown={(e) => {
						if (e.key === "ArrowDown") {
							e.preventDefault();
							setSel((s) => Math.min(s + 1, total - 1));
						} else if (e.key === "ArrowUp") {
							e.preventDefault();
							setSel((s) => Math.max(s - 1, 0));
						} else if (e.key === "Enter") {
							e.preventDefault();
							if ((e.shiftKey || sel >= list.length) && canCreate) onCreate!(q.trim());
							else if (list[sel]) onPick(list[sel]!.key, e.metaKey || e.ctrlKey);
						} else if (e.key === "Escape") onClose();
						e.stopPropagation();
					}}
					placeholder={placeholder}
					className="w-full border-b bg-transparent px-4 py-3 text-sm outline-none"
				/>
				<div className="max-h-[50vh] overflow-y-auto p-1">
					{list.map((it, i) => (
						<button key={it.key} type="button" onMouseEnter={() => setSel(i)} onClick={(e) => onPick(it.key, e.metaKey || e.ctrlKey)} className={cn("flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm", i === sel ? "bg-accent text-foreground" : "text-muted-foreground")}>
							<span className="truncate">{it.label}</span>
							{it.detail && <span className="ml-auto shrink-0 truncate font-ui text-[11px] opacity-60">{it.detail}</span>}
						</button>
					))}
					{canCreate && (
						<button type="button" onMouseEnter={() => setSel(list.length)} onClick={() => onCreate!(q.trim())} className={cn("flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm", sel === list.length ? "bg-accent text-foreground" : "text-muted-foreground")}>
							<FilePlusIcon className="size-3.5" /> Create &ldquo;{q.trim()}&rdquo; <span className="ml-auto font-ui text-[11px] opacity-60">⇧↵</span>
						</button>
					)}
					{total === 0 && <div className="px-3 py-4 text-center font-ui text-xs text-muted-foreground">Nothing found.</div>}
				</div>
				<div className="flex gap-3 border-t px-3 py-1.5 font-ui text-[10px] text-muted-foreground">
					<span>↑↓ navigate</span>
					<span>↵ open</span>
					<span>⌘↵ new tab</span>
					{onCreate && <span>⇧↵ create</span>}
					<span>esc close</span>
				</div>
			</div>
		</div>
	);
}

function SettingsModal({ prefs, vault, notes, onPrefs, onVault, onClose }: { prefs: Prefs; vault: { root: string; custom: boolean; defaultRoot: string } | null; notes: Notes.NoteMeta[]; onPrefs: (p: Prefs) => void; onVault: (path: string | null) => Promise<void>; onClose: () => void }) {
	const [folder, setFolder] = useState(vault?.custom ? vault.root : "");
	const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => onPrefs({ ...prefs, [k]: v });
	const row = "flex items-center justify-between gap-3 py-1.5";
	const input = "w-48 rounded border bg-background px-2 py-1 text-xs";
	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
			<div className="max-h-[85vh] w-[min(34rem,94vw)] overflow-y-auto rounded-xl border bg-popover p-5 font-ui text-xs shadow-2xl" onClick={(e) => e.stopPropagation()} data-testid="notes-settings">
				<div className="mb-3 flex items-center">
					<h2 className="text-sm font-medium">Notes settings</h2>
					<button type="button" aria-label="Close" onClick={onClose} className="ml-auto rounded p-1 hover:bg-accent">
						<XIcon className="size-4" />
					</button>
				</div>
				<div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">Vault</div>
				<div className="mb-1 text-muted-foreground">Now: {vault?.root}</div>
				<div className="flex gap-2 py-1">
					<input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={`Default (${vault?.defaultRoot ?? "data/notes"})`} className="flex-1 rounded border bg-background px-2 py-1 text-xs" />
					<button type="button" className="rounded border px-2 hover:bg-accent" onClick={() => void onVault(folder.trim() || null)}>
						Use folder
					</button>
				</div>
				<div className="mb-3 text-[11px] text-muted-foreground">Point this at an existing Obsidian vault to use it as-is (its .obsidian folder is left alone). Paths are on the machine running Meander.</div>

				<div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">Files &amp; links</div>
				<label className={row}>
					Default file to open
					<select value={prefs.defaultOpen} onChange={(e) => set("defaultOpen", e.target.value as Prefs["defaultOpen"])} className={input}>
						<option value="last">Last opened files</option>
						<option value="daily">Daily note</option>
						<option value="new">New note</option>
						<option value="specific">Specific note</option>
					</select>
				</label>
				{prefs.defaultOpen === "specific" && (
					<label className={row}>
						Note
						<select value={prefs.specificNote} onChange={(e) => set("specificNote", e.target.value)} className={input}>
							<option value="">—</option>
							{notes.map((n) => (
								<option key={n.path} value={n.path}>
									{n.path}
								</option>
							))}
						</select>
					</label>
				)}
				<label className={row}>
					New notes go in
					<input value={prefs.newNoteFolder} onChange={(e) => set("newNoteFolder", e.target.value)} placeholder="vault root" className={input} />
				</label>
				<label className={row}>
					Attachments folder
					<input value={prefs.attachmentsFolder} onChange={(e) => set("attachmentsFolder", e.target.value)} className={input} />
				</label>
				<label className={row}>
					Confirm before deleting
					<input type="checkbox" checked={prefs.confirmDelete} onChange={(e) => set("confirmDelete", e.target.checked)} />
				</label>

				<div className="mb-1 mt-3 text-[10px] uppercase tracking-wider text-muted-foreground">Editor</div>
				<label className={row}>
					Default view for new tabs
					<select value={prefs.defaultMode} onChange={(e) => set("defaultMode", e.target.value as Mode)} className={input}>
						<option value="live">Live Preview</option>
						<option value="source">Source mode</option>
						<option value="reading">Reading view</option>
					</select>
				</label>
				<label className={row}>
					Readable line length
					<input type="checkbox" checked={prefs.readableWidth} onChange={(e) => set("readableWidth", e.target.checked)} />
				</label>
				<label className={row}>
					Spellcheck
					<input type="checkbox" checked={prefs.spellcheck} onChange={(e) => set("spellcheck", e.target.checked)} />
				</label>

				<div className="mb-1 mt-3 text-[10px] uppercase tracking-wider text-muted-foreground">Daily notes &amp; templates</div>
				<label className={row}>
					Daily notes folder
					<input value={prefs.dailyFolder} onChange={(e) => set("dailyFolder", e.target.value)} className={input} />
				</label>
				<label className={row}>
					Daily note name format
					<input value={prefs.dailyFormat} onChange={(e) => set("dailyFormat", e.target.value)} className={input} />
				</label>
				<label className={row}>
					Templates folder
					<input value={prefs.templatesFolder} onChange={(e) => set("templatesFolder", e.target.value)} className={input} />
				</label>
				<div className="text-[11px] text-muted-foreground">A note named &ldquo;Daily&rdquo; in the templates folder becomes the daily-note template. Variables: {"{{title}} {{date}} {{time}} {{date:YYYY-MM-DD}}"}.</div>
			</div>
		</div>
	);
}
