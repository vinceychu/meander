/**
 * COURSE PRETESTS (2026-12-20): the cold questions before a lesson.
 *
 * Two halves:
 * - the PURE model (core/courses.ts): the commit-then-reveal rule —
 *   the answer locks at the reveal, the reveal needs a committed
 *   answer, a grade needs a reveal, re-grading is allowed;
 * - the STORE (store/courses.ts): pretest.json under an isolated
 *   LH_DATA_DIR, written atomically like progress.json.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import (the birth-stamp discipline) ─
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pretest-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { applyPretestUpdate, pretestKey, pretestSummary } = await import("../src/core/courses.ts");
import type { CourseUnit, PretestEntry, PretestRecord } from "../src/core/courses.ts";
const { courseDir, readPretest, updatePretest, writeCourse } = await import("../src/store/courses.ts");
const { defaultCourseSettings } = await import("../src/core/courses.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

const NOW = "2026-12-20T00:00:00.000Z";
const LATER = "2026-12-20T00:05:00.000Z";

describe("applyPretestUpdate", () => {
	it("commits an answer, then reveals it", () => {
		const answered = applyPretestUpdate(undefined, { answer: "  a pointer  " }, NOW);
		assert.equal(answered.ok, true);
		if (!answered.ok) return;
		assert.equal(answered.entry.answer, "a pointer", "the answer is trimmed");
		assert.equal(answered.entry.answeredAt, NOW);
		assert.equal(answered.entry.revealedAt, undefined);

		const revealed = applyPretestUpdate(answered.entry, { reveal: true }, LATER);
		assert.equal(revealed.ok, true);
		if (!revealed.ok) return;
		assert.equal(revealed.entry.revealedAt, LATER);
		assert.equal(revealed.entry.answer, "a pointer");
	});

	it("refuses a reveal without a committed answer", () => {
		const result = applyPretestUpdate(undefined, { reveal: true }, NOW);
		assert.deepEqual(result, { ok: false, error: "answer first" });
	});

	it("refuses a grade before the reveal", () => {
		const answered = applyPretestUpdate(undefined, { answer: "a" }, NOW);
		assert.equal(answered.ok, true);
		if (!answered.ok) return;
		const result = applyPretestUpdate(answered.entry, { grade: "right" }, LATER);
		assert.deepEqual(result, { ok: false, error: "reveal first" });
	});

	it("locks the answer once revealed", () => {
		let entry: PretestEntry | undefined;
		for (const update of [{ answer: "a" }, { reveal: true }] as const) {
			const result = applyPretestUpdate(entry, update, NOW);
			assert.equal(result.ok, true);
			if (result.ok) entry = result.entry;
		}
		const result = applyPretestUpdate(entry, { answer: "changed" }, LATER);
		assert.deepEqual(result, { ok: false, error: "answer is locked after reveal" });
	});

	it("keeps the first revealedAt on a double reveal", () => {
		let entry: PretestEntry | undefined;
		for (const [update, at] of [
			[{ answer: "a" }, NOW],
			[{ reveal: true }, NOW],
			[{ reveal: true }, LATER],
		] as const) {
			const result = applyPretestUpdate(entry, update, at);
			assert.equal(result.ok, true);
			if (result.ok) entry = result.entry;
		}
		assert.equal(entry?.revealedAt, NOW);
	});

	it("allows re-grading and stamps gradedAt", () => {
		let entry: PretestEntry | undefined;
		for (const [update, at] of [
			[{ answer: "a" }, NOW],
			[{ reveal: true }, NOW],
			[{ grade: "wrong" as const }, NOW],
			[{ grade: "right" as const }, LATER],
		] as const) {
			const result = applyPretestUpdate(entry, update, at);
			assert.equal(result.ok, true);
			if (result.ok) entry = result.entry;
		}
		assert.equal(entry?.grade, "right");
		assert.equal(entry?.gradedAt, LATER);
	});
});

describe("pretestSummary", () => {
	const unit: CourseUnit = {
		id: "week-1",
		index: 0,
		title: "Week 1",
		summary: "",
		notesUrl: "",
		lesson: "",
		videos: [],
		estimateMinutes: 60,
		problems: [],
		pretest: [
			{ id: "q1", question: "What is a pointer?", answer: "An address." },
			{ id: "q2", question: "What is a struct?", answer: "A record." },
			{ id: "q3", question: "What is malloc?", answer: "Allocation." },
		],
	};

	it("counts the states and lists the misses in unit order", () => {
		const record: PretestRecord = {
			[pretestKey("week-1", "q1")]: { answer: "a", answeredAt: NOW, revealedAt: NOW, grade: "right", gradedAt: NOW },
			[pretestKey("week-1", "q2")]: { answer: "b", answeredAt: NOW, revealedAt: NOW, grade: "wrong", gradedAt: NOW },
			[pretestKey("week-1", "q3")]: { answer: "c", answeredAt: NOW, revealedAt: NOW, grade: "partial", gradedAt: NOW },
		};
		const summary = pretestSummary(unit, record);
		assert.equal(summary.total, 3);
		assert.equal(summary.answered, 3);
		assert.equal(summary.revealed, 3);
		assert.equal(summary.right, 1);
		assert.equal(summary.partial, 1);
		assert.equal(summary.wrong, 1);
		assert.deepEqual(summary.misses.map((q) => q.id), ["q2", "q3"]);
	});

	it("is empty for a unit without a pretest", () => {
		const bare = { ...unit, pretest: undefined };
		const summary = pretestSummary(bare, {});
		assert.equal(summary.total, 0);
		assert.deepEqual(summary.misses, []);
	});
});

describe("the store", () => {
	it("round-trips a pretest through pretest.json", () => {
		writeCourse({
			id: "cs50x",
			title: "CS50x",
			source: "https://cs50.harvard.edu/x/",
			createdAt: NOW,
			updatedAt: NOW,
			settings: defaultCourseSettings(),
			units: [],
		});
		assert.deepEqual(readPretest("cs50x"), {});

		const saved = updatePretest("cs50x", "week-1", "q1", { answer: "a pointer" });
		assert.equal(saved.ok, true);
		const revealed = updatePretest("cs50x", "week-1", "q1", { reveal: true });
		assert.equal(revealed.ok, true);
		const graded = updatePretest("cs50x", "week-1", "q1", { grade: "partial" });
		assert.equal(graded.ok, true);

		const record = readPretest("cs50x");
		const entry = record[pretestKey("week-1", "q1")];
		assert.equal(entry?.answer, "a pointer");
		assert.equal(entry?.grade, "partial");
		assert.ok(fs.existsSync(path.join(courseDir("cs50x"), "pretest.json")));
	});

	it("refuses a bad update without writing", () => {
		const result = updatePretest("cs50x", "week-1", "q2", { reveal: true });
		assert.deepEqual(result, { ok: false, error: "answer first" });
		assert.equal(readPretest("cs50x")[pretestKey("week-1", "q2")], undefined);
	});
});
