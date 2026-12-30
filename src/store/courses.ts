/**
 * COURSES STORE (2026-11-09): one folder per course under the data dir
 * (config.PATHS.courses):
 *
 *   <courses>/<courseId>/course.json      the plan (core/courses.ts Course)
 *   <courses>/<courseId>/progress.json    the learner's per-problem progress
 *   <courses>/<courseId>/pretest.json     the learner's pretest answers
 *   <courses>/<courseId>/pages/<hash>.html the fetched syllabus pages
 *   <courses>/<courseId>/pages.json        url → cached page index
 *
 * The page cache is what makes a course work OFFLINE after the first fetch:
 * the syllabus, the notes and the problem specs are all re-readable from
 * disk with no network. Reads are fresh (no in-memory cache): a course
 * folder is small, and a stale read would show the learner the wrong
 * progress.
 *
 * Writes go through writeFileAtomicSync (the store discipline: a reader
 * sees the old bytes or the complete new bytes, never a half-written file).
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { applyPretestUpdate, applyProgress, pretestKey, type ChatBinding, type Course, type CourseProgress, type CourseProgressEntry, type PretestEntry, type PretestGrade, type PretestRecord, type ProblemStatus } from "../core/courses.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** One course's folder. The id reaches here from URLs, and deleteCourse
 *  removes the folder recursively, so it must be a single plain folder name. */
export function courseDir(courseId: string): string {
	if (!courseId || courseId.startsWith(".") || /[\\/\0]/.test(courseId)) throw new Error(`Invalid course id: ${JSON.stringify(courseId)}`);
	return path.join(/* turbopackIgnore: true */ PATHS.courses, courseId);
}

function courseFile(courseId: string): string {
	return path.join(/* turbopackIgnore: true */ courseDir(courseId), "course.json");
}

function progressFile(courseId: string): string {
	return path.join(/* turbopackIgnore: true */ courseDir(courseId), "progress.json");
}

function pretestFile(courseId: string): string {
	return path.join(/* turbopackIgnore: true */ courseDir(courseId), "pretest.json");
}

function pagesIndexFile(courseId: string): string {
	return path.join(/* turbopackIgnore: true */ courseDir(courseId), "pages.json");
}

function pagesDir(courseId: string): string {
	return path.join(/* turbopackIgnore: true */ courseDir(courseId), "pages");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readMap<T>(file: string): Record<string, T> {
	try {
		const raw: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
		return isRecord(raw) ? (raw as Record<string, T>) : {};
	} catch {
		return {};
	}
}

/** The read half of a read-modify-write. An unreadable file must not count as
 *  an empty one here: the write that follows would erase the learner's record.
 *  Damaged bytes are kept beside the file; any other read failure throws. */
function readMapForUpdate<T>(file: string): Record<string, T> {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
	try {
		const raw: unknown = JSON.parse(text);
		if (isRecord(raw)) return raw as Record<string, T>;
	} catch {
		/* damaged: kept below */
	}
	const kept = `${file}.damaged-${Date.now()}`;
	fs.copyFileSync(file, kept, fs.constants.COPYFILE_EXCL);
	console.error(`[courses] ${file} is damaged; its contents were kept at ${kept}`);
	return {};
}

/** The course ids on disk (the folder names). */
export function listCourseIds(): string[] {
	try {
		return fs
			.readdirSync(PATHS.courses, { withFileTypes: true })
			.filter((e) => e.isDirectory())
			.map((e) => e.name)
			.sort();
	} catch {
		return [];
	}
}

/** Read one course record (null when it does not exist or is unreadable). */
export function readCourse(courseId: string): Course | null {
	try {
		const raw: unknown = JSON.parse(fs.readFileSync(courseFile(courseId), "utf-8"));
		// One damaged plan must not break the list of every course.
		if (!isRecord(raw) || typeof raw.updatedAt !== "string" || !Array.isArray(raw.units) || !raw.units.every((u) => isRecord(u) && Array.isArray(u.problems) && u.problems.every(isRecord))) {
			console.error(`[course ${courseId}] malformed course.json, skipping it`);
			return null;
		}
		return raw as unknown as Course;
	} catch {
		return null;
	}
}

/** Every course on disk, newest first. */
export function listCourses(): Course[] {
	const out: Course[] = [];
	for (const id of listCourseIds()) {
		const course = readCourse(id);
		if (course) out.push(course);
	}
	return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/** Write the course record (the whole plan). */
export function writeCourse(course: Course): Course {
	fs.mkdirSync(courseDir(course.id), { recursive: true });
	writeFileAtomicSync(courseFile(course.id), JSON.stringify(course, null, "\t"), { allowInPlaceFallback: true });
	return course;
}

/** Delete a course folder (the plan, the progress and the cached pages). */
export function deleteCourse(courseId: string): void {
	fs.rmSync(courseDir(courseId), { recursive: true, force: true });
}

/** The course's progress map (empty when there is none). */
export function readProgress(courseId: string): CourseProgress {
	return readMap(progressFile(courseId));
}

/** Write the progress map. */
export function writeProgress(courseId: string, progress: CourseProgress): CourseProgress {
	fs.mkdirSync(courseDir(courseId), { recursive: true });
	writeFileAtomicSync(progressFile(courseId), JSON.stringify(progress, null, "\t"), { allowInPlaceFallback: true });
	return progress;
}

/** Merge one progress update and persist it (absolute attempt counts). */
export function updateProgress(
	courseId: string,
	update: {
		unitId: string;
		problemId: string;
		status?: ProblemStatus;
		attempts?: number;
		hintsUsed?: number;
		solutionShown?: boolean;
		lastCheck?: string;
	},
	now = new Date().toISOString(),
): CourseProgressEntry {
	const progress = applyProgress(readMapForUpdate(progressFile(courseId)), courseId, update, now);
	writeProgress(courseId, progress);
	const key = `${update.unitId}/${update.problemId}`;
	return progress[key]!;
}

// ─── the pretest ─────────────────────────────────────────────────────────────

/** The course's pretest record (empty when there is none or it is corrupt). */
export function readPretest(courseId: string): PretestRecord {
	return readMap(pretestFile(courseId));
}

/** Write the pretest record. */
export function writePretest(courseId: string, record: PretestRecord): PretestRecord {
	fs.mkdirSync(courseDir(courseId), { recursive: true });
	writeFileAtomicSync(pretestFile(courseId), JSON.stringify(record, null, "\t"), { allowInPlaceFallback: true });
	return record;
}

/** Merge one pretest update and persist it (the commit-then-reveal rules
 *  live in core's applyPretestUpdate). */
export function updatePretest(
	courseId: string,
	unitId: string,
	questionId: string,
	update: { answer?: string; reveal?: boolean; grade?: PretestGrade },
	now = new Date().toISOString(),
): { ok: true; entry: PretestEntry } | { ok: false; error: string } {
	const record: PretestRecord = readMapForUpdate(pretestFile(courseId));
	const result = applyPretestUpdate(record[pretestKey(unitId, questionId)], update, now);
	if (!result.ok) return result;
	record[pretestKey(unitId, questionId)] = result.entry;
	writePretest(courseId, record);
	return result;
}

// ─── the page cache ──────────────────────────────────────────────────────────

interface PageIndex {
	[url: string]: { file: string; at: string };
}

function readPageIndex(courseId: string): PageIndex {
	return readMap(pagesIndexFile(courseId));
}

function pageFileName(url: string): string {
	return `${crypto.createHash("sha256").update(url).digest("hex").slice(0, 24)}.html`;
}

/** The cached page for a URL (null when it was never fetched). */
export function readCachedPage(courseId: string, url: string): string | null {
	const index = readPageIndex(courseId);
	const entry = index[url];
	if (!entry) return null;
	try {
		return fs.readFileSync(path.join(/* turbopackIgnore: true */ pagesDir(courseId), entry.file), "utf-8");
	} catch {
		return null;
	}
}

/** Cache a fetched page (the fetch layer calls this on every hit). */
export function writeCachedPage(courseId: string, url: string, html: string): void {
	const dir = pagesDir(courseId);
	fs.mkdirSync(dir, { recursive: true });
	const file = pageFileName(url);
	fs.writeFileSync(path.join(/* turbopackIgnore: true */ dir, file), html, "utf-8");
	const index = readPageIndex(courseId);
	index[url] = { file, at: new Date().toISOString() };
	writeFileAtomicSync(pagesIndexFile(courseId), JSON.stringify(index, null, "\t"), { allowInPlaceFallback: true });
}

/** The cached page index (url → file + timestamp) — for diagnostics. */
export function cachedPageIndex(courseId: string): PageIndex {
	return readPageIndex(courseId);
}

// ─── the course requests ─────────────────────────────────────────────────────

const REQUESTS_FILE = path.join(/* turbopackIgnore: true */ PATHS.courses, "requests.json");

/** One course's request: where it came from, so it can be rebuilt. */
export interface CourseRequestRecord {
	courseId: string;
	/** What the learner gave (a catalogue id, a URL, a name). */
	ref: string;
	title: string;
	source: string;
	edition?: string;
	/** Which adapter read it ("cs50", "generic"). */
	adapter: string;
}

function readRequests(): Record<string, CourseRequestRecord> {
	return readMap(REQUESTS_FILE);
}

/** One course's request (null when it was never recorded). */
export function readCourseRequest(courseId: string): CourseRequestRecord | null {
	return readRequests()[courseId] ?? null;
}

/** Record a course's request (the course remembers where it came from). */
export function writeCourseRequest(courseId: string, record: CourseRequestRecord): CourseRequestRecord {
	const requests = readMapForUpdate<CourseRequestRecord>(REQUESTS_FILE);
	requests[courseId] = record;
	fs.mkdirSync(PATHS.courses, { recursive: true });
	writeFileAtomicSync(REQUESTS_FILE, JSON.stringify(requests, null, "\t"), { allowInPlaceFallback: true });
	return record;
}

// ─── the chat bindings ──────────────────────────────────────────────────────

const BINDINGS_FILE = path.join(/* turbopackIgnore: true */ PATHS.courses, "bindings.json");

/** Which course each chat is working on (chatId → binding). */
export function readChatBindings(): Record<string, ChatBinding> {
	return readMap(BINDINGS_FILE);
}

/** One chat's binding (null when it has none). */
export function chatBinding(chatId: string): ChatBinding | null {
	return readChatBindings()[chatId] ?? null;
}

/** Bind a chat to a course (and optionally a problem). */
export function bindChat(chatId: string, binding: ChatBinding): void {
	const bindings = readMapForUpdate<ChatBinding>(BINDINGS_FILE);
	bindings[chatId] = binding;
	fs.mkdirSync(PATHS.courses, { recursive: true });
	writeFileAtomicSync(BINDINGS_FILE, JSON.stringify(bindings, null, "\t"), { allowInPlaceFallback: true });
}
