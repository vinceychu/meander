import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { installModalDom } from "./modal-dom.ts";
import { ProblemWorkspace } from "../components/courses/problem-workspace.tsx";
import type { CourseProblem } from "../src/core/courses.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true });
const restoreModalDom = installModalDom(dom);
after(restoreModalDom);

const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = undefined;
	host?.remove();
	host = undefined;
	globalThis.fetch = originalFetch;
});

const problem: CourseProblem = {
	id: "p1", unitId: "u1", title: "Read a file", slug: "course/p1", specUrl: "",
	variant: "standard", language: "python", distributionUrls: [], files: [], estimateMinutes: 10, grader: "none",
};

function payload(files: Array<{ name: string; content: string; language: string }>) {
	return {
		problem, unit: { id: "u1", title: "Unit one" }, folder: "/tmp/problem",
		files, vscode: { local: "vscode://file/tmp/problem", remote: "remote://problem" },
	};
}

const LESSON = [
	"# The lesson",
	"",
	"Compute $x^2$ for each row.",
	"",
	"| a | b |",
	"|---|---|",
	"| 1 | 2 |",
].join("\n");

async function mount(files: Array<{ name: string; content: string; language: string }>) {
	globalThis.fetch = async (input) => {
		const url = String(input);
		if (url.includes("/api/courses/c1/problems/p1") && !url.endsWith("/check")) {
			return { ok: true, json: async () => payload(files) } as Response;
		}
		throw new Error(`unexpected fetch: ${url}`);
	};
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
	await act(async () => {
		root!.render(
			<AppRouterContext.Provider value={router as never}>
				<ProblemWorkspace courseId="c1" problemId="p1" />
			</AppRouterContext.Provider>,
		);
	});
	await act(async () => {});
	return host;
}

function buttons(root: ParentNode) {
	return [...root.querySelectorAll("button")];
}

it("opens on the README as a rendered Lesson tab, first in the bar, with no Save", async () => {
	const host = await mount([
		{ name: "lab01/lab01.py", content: "print('hi')\n", language: "python" },
		{ name: "lab01/ReadMe.md", content: LESSON, language: "text" },
	]);
	const tabs = host.querySelector(".overflow-x-auto");
	assert.ok(tabs, "the file tab bar renders");
	const labels = [...tabs.querySelectorAll("button")].map((b) => b.textContent?.trim());
	assert.deepEqual(labels.slice(0, 2), ["Lesson", "lab01/lab01.py"], "the lesson tab is first and labelled Lesson");

	const prose = host.querySelector(".lh-prose");
	assert.ok(prose, "the lesson renders as prose, not raw markdown");
	assert.ok(prose.querySelector("h1"), "the markdown heading rendered");
	assert.ok(prose.querySelector(".katex"), "the inline math rendered");
	assert.ok(prose.querySelector("table"), "the GFM table rendered");
	assert.ok(!prose.textContent?.includes("$x^2$"), "no raw math delimiter leaks through");

	assert.ok(!buttons(host).some((b) => b.textContent?.includes("Save")), "the lesson view has no Save button");
	assert.ok(buttons(host).some((b) => b.textContent?.trim() === "Edit source"), "the Edit source toggle is offered");
});

// The Edit source / View swap mounts CodeMirror, which needs a real
// Selection/measurement DOM that linkedom does not provide — covered by
// the toggle's presence above and by manual/browser verification.
