/** The packed vault index and its updates must rebuild exactly what the server has. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meander-sync-"));
process.env.LH_DATA_DIR = dir;
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const { notesSync, notesIndex, notesVault, notesWrite, notesDelete, notesRename, notesRecent } = await import("../src/server/notes.ts");
const { applyVault } = await import("../src/core/notes-sync.ts");
const { buildIndex } = await import("../src/core/notes.ts");
type State = NonNullable<Parameters<typeof applyVault>[0]>;

const sorted = (x: ReturnType<typeof notesIndex>) => {
	const by = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
	const lists = (m: Record<string, string[]>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [...v].sort()] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
	return JSON.parse(JSON.stringify({ ...x, notes: [...x.notes].sort(by), files: [...x.files].sort(by), backlinks: lists(x.backlinks), unresolved: lists(x.unresolved), tags: Object.fromEntries(Object.entries(x.tags).sort(([a], [b]) => (a < b ? -1 : 1))) }));
};
let state: State | null = null;
function pull(): { full: boolean; same: boolean; notes: number } {
	const got = JSON.parse(JSON.stringify(notesSync(state?.version ?? null)));
	if (got.same) return { full: false, same: true, notes: 0 };
	const index = applyVault(state, got);
	assert.ok(index, "the update applies");
	state = { version: got.version, index };
	const fresh = buildIndex(notesIndex().files, notesVault.readText);
	assert.deepEqual(sorted(index), sorted({ ...fresh, folders: notesIndex().folders }));
	return { full: got.base === null, same: false, notes: got.notes.length };
}

it("starts whole, then sends only what changed", () => {
	notesWrite("A.md", "---\ntags: [x/y]\naliases: [Alpha]\nup: \"[[B]]\"\n---\n# One\nto [[sub/B|bee]] and [[Ghost]] and ![[pic.png]] [[sub/B#Head]] [[#One]] [m](sub/B.md)\n- [x] t\n");
	notesWrite("sub/B.md", "# Head\n[[A]] #tag\n");
	notesVault.writeBinary("pic.png", new Uint8Array([1]));
	assert.deepEqual(pull(), { full: true, same: false, notes: 2 });
	assert.equal(pull().same, true);
	notesWrite("sub/B.md", "# Head\n[[A]] #tag more\n");
	assert.deepEqual(pull(), { full: false, same: false, notes: 1 });
});
it("a new note re-resolves links in notes that were not touched", () => {
	notesWrite("Ghost.md", "boo");
	assert.equal(pull().notes, 2);
	assert.equal(state!.index.unresolved.Ghost, undefined);
});
it("renames, deletes and new folders arrive", () => {
	notesRename("sub/B.md", "deep/er/C.md"); pull();
	notesDelete("Ghost.md"); pull();
	notesVault.makeFolder("empty"); pull();
	assert.ok(state!.index.folders.includes("empty"));
	assert.deepEqual(state!.index.unresolved.Ghost, ["A.md"]);
});
it("an unknown version gets the whole index", () => {
	state = { ...state!, version: "other.3" };
	assert.equal(pull().full, true);
});
it("an update for another version is refused, not misapplied", () => {
	const old = state!.version;
	notesWrite("A.md", "changed");
	const got = notesSync(old);
	assert.equal(applyVault({ ...state!, version: "x.1" }, got as never), null);
});
it("lists the newest notes in a folder", () => {
	assert.deepEqual(notesRecent("deep/", 4).map((n) => n.title), ["C"]);
});
it("the panel's quick ranking equals the full vector ranking", async () => {
	const { rankRelated, RelatedIndex } = await import("../src/core/notes.ts");
	const words = "river delta margin growth chip memory foundry export tariff lesson 醫生 老醫生 小醫生".split(" ");
	const docs = Array.from({ length: 60 }, (_, i) => ({ path: `${i}.md`, title: `${words[i % 13]} ${i}`, text: Array.from({ length: 30 }, (_, k) => words[(i * 7 + k * k * (i % 5)) % 13]).join(" ") }));
	const index = new RelatedIndex();
	const check = (list: typeof docs) => {
		index.update(list);
		for (const d of list) assert.deepEqual(index.rank(d.path).map((h) => h.score), rankRelated(d.path, list).map((h) => h.score));
	};
	check(docs);
	// One edited, one gone, one new: the running counts must match a fresh count.
	check([...docs.slice(1, 40), { ...docs[40]!, text: "delta delta chip 醫生" }, ...docs.slice(41), { path: "new.md", title: "New", text: "foundry memory" }]);
});
it("a note the server cannot read stays in the file list", () => {
	fs.writeFileSync(path.join(notesVault.info().root, "Q3: plan?.md"), "x");
	pull();
	assert.ok(state!.index.files.some((f) => f.path === "Q3: plan?.md"));
	assert.ok(!state!.index.notes.some((n) => n.path === "Q3: plan?.md"));
});
it("a partial path resolves as before", async () => {
	const { LinkResolver } = await import("../src/core/notes.ts");
	const r = new LinkResolver([{ path: "a/x/Note.md" }, { path: "b/x/Note.md" }, { path: "c/img/p.png" }]);
	assert.equal(r.resolve("x/Note"), "a/x/Note.md");
	assert.equal(r.resolve("x/note.md"), "a/x/Note.md");
	assert.equal(r.resolve("img/p.png"), "c/img/p.png");
	assert.equal(r.resolve("y/Note"), null);
});
