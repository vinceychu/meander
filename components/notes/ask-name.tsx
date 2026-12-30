"use client";

/**
 * Asking for a name (2026-12-30). window.prompt() does not exist in Electron,
 * so in the desktop app "New folder" did nothing. eslint.config bans it.
 */
import { useEffect, useState } from "react";

interface Question {
	title: string;
	placeholder?: string;
	initial?: string;
	action?: string;
	/** An extra choice, and whether it starts ticked. */
	option?: string;
	optionOn?: boolean;
}
export interface NameAnswer {
	name: string;
	option: boolean;
}
let show: ((q: Question & { done: (a: NameAnswer | null) => void }) => void) | null = null;

/** The typed name (trimmed, never empty), or null when cancelled. */
export function askName(q: Question): Promise<NameAnswer | null> {
	if (!show) throw new Error("askName() needs <AskNameHost /> on the page.");
	const ask = show;
	return new Promise((done) => ask({ ...q, done }));
}

/** Rendered once by the notes app. */
export function AskNameHost() {
	const [q, setQ] = useState<(Question & { done: (a: NameAnswer | null) => void }) | null>(null);
	const [name, setName] = useState("");
	const [option, setOption] = useState(true);
	useEffect(() => {
		show = (next) => {
			setName(next.initial ?? "");
			setOption(next.optionOn ?? true);
			setQ((old) => {
				old?.done(null);
				return next;
			});
		};
		return () => {
			show = null;
		};
	}, []);
	if (!q) return null;
	const finish = (a: NameAnswer | null) => {
		setQ(null);
		q.done(a);
	};
	return (
		<div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[18vh]" onMouseDown={(e) => e.target === e.currentTarget && finish(null)}>
			<form
				role="dialog"
				aria-label={q.title}
				data-testid="ask-name"
				className="flex w-[min(24rem,92vw)] flex-col gap-3 rounded-xl border bg-popover p-4 font-ui text-xs shadow-2xl"
				onKeyDown={(e) => {
					e.stopPropagation();
					if (e.key === "Escape") finish(null);
				}}
				onSubmit={(e) => {
					e.preventDefault();
					if (name.trim()) finish({ name: name.trim(), option });
				}}
			>
				<div className="text-sm font-medium">{q.title}</div>
				<input autoFocus value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.currentTarget.select()} placeholder={q.placeholder} className="rounded-md border bg-background px-3 py-2 text-sm outline-none focus:border-ring" />
				{q.option && (
					<label className="flex items-center gap-2 text-muted-foreground">
						<input type="checkbox" checked={option} onChange={(e) => setOption(e.target.checked)} />
						<span className="truncate">{q.option}</span>
					</label>
				)}
				<div className="flex justify-end gap-2">
					<button type="button" className="rounded-md px-3 py-1.5 text-muted-foreground hover:bg-accent" onClick={() => finish(null)}>Cancel</button>
					<button type="submit" disabled={!name.trim()} className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground disabled:opacity-40">{q.action ?? "Save"}</button>
				</div>
			</form>
		</div>
	);
}
