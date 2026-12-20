"use client";

/**
 * THE PRETEST (2026-12-20) — cold questions before the lesson.
 *
 * The learner commits an answer, only then may they reveal the model
 * answer, then they self-grade (right / partial / wrong). The answer
 * locks at the reveal; the misses become the lesson's targets. The draft
 * autosaves (debounced) while it is still editable — it never reveals.
 */

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { MessageResponse } from "@/components/ai-elements/message";
import { cn } from "@/lib/utils";
import { pretestKey, pretestSummary, type CourseUnit, type PretestEntry, type PretestGrade, type PretestRecord } from "@/src/core";

const GRADES: Array<{ grade: PretestGrade; label: string }> = [
	{ grade: "right", label: "Right" },
	{ grade: "partial", label: "Partial" },
	{ grade: "wrong", label: "Wrong" },
];

export function CoursePretest({
	courseId,
	unit,
	record,
	onEntry,
}: {
	courseId: string;
	unit: CourseUnit;
	record: PretestRecord;
	/** Merge one saved entry into the course view's record. */
	onEntry: (key: string, entry: PretestEntry) => void;
}) {
	const questions = unit.pretest ?? [];
	const summary = pretestSummary(unit, record);
	// The unsaved draft per question (keyed by question id).
	const [drafts, setDrafts] = useState<Record<string, string>>({});
	const [errors, setErrors] = useState<Record<string, string>>({});
	// The latest record, for the debounced autosave (it must not go stale).
	const recordRef = useRef(record);
	recordRef.current = record;
	const draftsRef = useRef(drafts);
	draftsRef.current = drafts;

	const post = async (questionId: string, body: { answer?: string; reveal?: boolean; grade?: PretestGrade }) => {
		try {
			const res = await fetch(`/api/courses/${courseId}/pretest`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ unitId: unit.id, questionId, ...body }),
			});
			const data = (await res.json().catch(() => ({}))) as { entry?: PretestEntry; error?: string };
			if (!res.ok || !data.entry) {
				setErrors((prev) => ({ ...prev, [questionId]: data.error ?? "The pretest could not be saved." }));
				return null;
			}
			setErrors((prev) => {
				if (!(questionId in prev)) return prev;
				const next = { ...prev };
				delete next[questionId];
				return next;
			});
			onEntry(pretestKey(unit.id, questionId), data.entry);
			return data.entry;
		} catch {
			setErrors((prev) => ({ ...prev, [questionId]: "The pretest could not be saved." }));
			return null;
		}
	};

	// Autosave the drafts — debounced, and only while the answer is not
	// revealed (the reveal is always the learner's own click).
	useEffect(() => {
		const timer = setTimeout(() => {
			const current = recordRef.current;
			for (const question of questions) {
				const entry = current[pretestKey(unit.id, question.id)];
				if (entry?.revealedAt) continue;
				const draft = (draftsRef.current[question.id] ?? entry?.answer ?? "").trim();
				if (draft && draft !== (entry?.answer ?? "")) void post(question.id, { answer: draft });
			}
		}, 800);
		return () => clearTimeout(timer);
	}, [drafts, record]);

	return (
		<div className="mb-4">
			<h3 className="mb-1.5 font-ui text-[11px] uppercase tracking-widest text-muted-foreground">
				Pretest: answer cold before the lesson
			</h3>
			<p className="mb-2 font-ui text-xs text-muted-foreground">
				{summary.answered}/{summary.total} answered · {summary.misses.length} to target
			</p>
			<ul className="space-y-2">
				{questions.map((question, index) => {
					const entry = record[pretestKey(unit.id, question.id)];
					const revealed = Boolean(entry?.revealedAt);
					const savedAnswer = entry?.answer ?? "";
					const draft = drafts[question.id] ?? savedAnswer;
					const canReveal = savedAnswer.trim().length > 0;
					return (
						<li key={question.id} className="rounded-md border bg-background px-2.5 py-2">
							<div className="mb-2 text-sm font-medium">
								<span className="mr-1 text-muted-foreground">{index + 1}.</span>
								<MessageResponse>{question.question}</MessageResponse>
							</div>
							<textarea
								id={`pretest-${unit.id}-${question.id}`}
								value={revealed ? savedAnswer : draft}
								onChange={(e) => setDrafts((prev) => ({ ...prev, [question.id]: e.target.value }))}
								readOnly={revealed}
								rows={3}
								placeholder="Your answer, cold — before the lesson."
								className={cn(
									"w-full rounded-md border bg-background px-2.5 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
									revealed && "text-muted-foreground",
								)}
							/>
							{errors[question.id] && (
								<p role="alert" className="mt-1 text-xs text-destructive">
									{errors[question.id]}
								</p>
							)}
							<div className="mt-2 flex flex-wrap items-center gap-1.5">
								{!revealed && (
									<>
										<Button
											size="sm"
											variant="outline"
											disabled={!draft.trim()}
											onClick={() => void post(question.id, { answer: draft.trim() })}
										>
											Save answer
										</Button>
										<Button
											size="sm"
											variant="outline"
											disabled={!canReveal}
											onClick={() => void post(question.id, { reveal: true })}
										>
											Reveal answer
										</Button>
									</>
								)}
								{revealed &&
									GRADES.map(({ grade, label }) => (
										<Button
											key={grade}
											size="sm"
											variant={entry?.grade === grade ? "default" : "outline"}
											aria-pressed={entry?.grade === grade}
											onClick={() => void post(question.id, { grade })}
										>
											{label}
										</Button>
									))}
							</div>
							{revealed && (
								<div className="mt-2 rounded-md border bg-muted/50 px-2.5 py-2">
									<MessageResponse>{question.answer}</MessageResponse>
								</div>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}
