/** Typed text must always reach the disk or stay as a draft on the device. */
import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import { NoteSaver, type SavingNote } from "../components/notes/note-saver.ts";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let draft: string | null = null;
let note: SavingNote, disk: { content: string; mtime: number }, puts: string[], fail: "" | "before" | "after", retries: (string | null)[];
let saver: NoteSaver;
const type = (text: string) => { note.text = text; draft = text; };

beforeEach(() => {
	draft = null;
	note = { path: "n.md", vault: "/v", text: "a", saved: "a", mtime: 1, conflict: null };
	disk = { content: "a", mtime: 1 }; puts = []; fail = ""; retries = [];
	saver = new NoteSaver({
		get: () => note,
		// The rules of src/store/notes.ts writeText, behind a slow link.
		put: async ({ mtime: base }, content) => {
			await wait(15);
			if (fail === "before") throw new Error("offline");
			if (disk.mtime !== base && disk.content !== content) throw Object.assign(new Error("conflict"), { status: 409 });
			puts.push(content); disk = { content, mtime: disk.mtime + 10 };
			if (fail === "after") throw new Error("answer lost");
			return { mtime: disk.mtime };
		},
		read: async () => ({ ...disk }),
		onSaved: (_i, saved, mtime) => { note.saved = saved; note.mtime = mtime; },
		onClean: (_n, text) => { if (draft === text) draft = null; },
		onConflict: (_i, mtime) => { note.conflict = { mtime }; },
		onRetry: (_i, e) => { retries.push(e); },
	}, 5);
});

it("typing during a slow save is saved next, never taken for a conflict", async () => {
	type("ab"); const first = saver.flush("1");
	await wait(3); type("abc"); void saver.flush("1");
	await wait(3); type("abcd"); void saver.flush("1");
	await first;
	assert.equal(note.conflict, null);
	assert.equal(disk.content, "abcd");
	assert.deepEqual(puts, ["ab", "abcd"]);
	assert.equal(draft, null);
});
it("a dead server keeps the draft and retries until it lands", async () => {
	fail = "before"; type("ab"); await saver.flush("1");
	assert.equal(draft, "ab");
	assert.deepEqual(retries, ["offline"]);
	fail = ""; await wait(60);
	assert.equal(disk.content, "ab");
	assert.equal(draft, null);
	assert.equal(retries.at(-1), null);
});
it("a save whose answer was lost does not block the next one", async () => {
	fail = "after"; type("ab"); await saver.flush("1");
	fail = ""; type("abc"); await saver.flush("1");
	assert.equal(note.conflict, null);
	assert.equal(disk.content, "abc");
});
it("a real edit from another device is a conflict, and the draft stays", async () => {
	disk = { content: "theirs", mtime: 50 }; type("mine"); await saver.flush("1");
	assert.deepEqual(note.conflict, { mtime: 50 });
	assert.equal(disk.content, "theirs");
	assert.equal(draft, "mine");
});
it("a new date on the same text is not a conflict", async () => {
	disk.mtime = 50; type("ab"); await saver.flush("1");
	assert.equal(note.conflict, null); assert.equal(disk.content, "ab");
});
it("typed and undone leaves no draft behind", async () => {
	type("ab"); type("a"); await saver.flush("1");
	assert.equal(draft, null); assert.deepEqual(puts, []);
});
it("a closed app stops retrying: the draft carries the text", async () => {
	fail = "before"; type("ab"); await saver.flush("1"); saver.stop(); fail = "";
	await wait(60);
	assert.deepEqual(puts, []); assert.equal(draft, "ab");
});
