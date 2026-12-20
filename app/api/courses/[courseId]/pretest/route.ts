/**
 * /api/courses/[courseId]/pretest (2026-12-20) — the learner's pretest.
 *
 *   GET  → the whole pretest record (unitId/questionId → entry)
 *   POST → one update: commit an answer, reveal the model answer, or
 *          self-grade. The commit-then-reveal rule lives in core's
 *          applyPretestUpdate; a refused update is a 409, a malformed
 *          one a 400.
 */
import { getCourse, readPretest, updatePretest } from "@/src/server";
import type { PretestGrade } from "@/src/core";

export const dynamic = "force-dynamic";

const GRADES: PretestGrade[] = ["right", "partial", "wrong"];

export async function GET(_req: Request, ctx: { params: Promise<{ courseId: string }> }) {
	const { courseId } = await ctx.params;
	return Response.json({ record: readPretest(courseId) });
}

export async function POST(req: Request, ctx: { params: Promise<{ courseId: string }> }) {
	const { courseId } = await ctx.params;
	const body = (await req.json().catch(() => null)) as {
		unitId?: unknown;
		questionId?: unknown;
		answer?: unknown;
		reveal?: unknown;
		grade?: unknown;
	} | null;
	const unitId = typeof body?.unitId === "string" ? body.unitId : "";
	const questionId = typeof body?.questionId === "string" ? body.questionId : "";
	if (!unitId || !questionId) return Response.json({ error: "unitId and questionId are required" }, { status: 400 });
	if (body?.answer !== undefined && typeof body.answer !== "string") {
		return Response.json({ error: "answer must be a string" }, { status: 400 });
	}
	if (body?.reveal !== undefined && typeof body.reveal !== "boolean") {
		return Response.json({ error: "reveal must be a boolean" }, { status: 400 });
	}
	if (body?.grade !== undefined && !GRADES.includes(body.grade as PretestGrade)) {
		return Response.json({ error: "grade must be right, partial or wrong" }, { status: 400 });
	}
	const course = getCourse(courseId);
	const question = course?.units.find((u) => u.id === unitId)?.pretest?.find((q) => q.id === questionId);
	if (!question) return Response.json({ error: `no pretest question "${questionId}" in unit "${unitId}"` }, { status: 400 });

	const result = updatePretest(courseId, unitId, questionId, {
		...(typeof body?.answer === "string" ? { answer: body.answer } : {}),
		...(typeof body?.reveal === "boolean" ? { reveal: body.reveal } : {}),
		...(GRADES.includes(body?.grade as PretestGrade) ? { grade: body!.grade as PretestGrade } : {}),
	});
	if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
	return Response.json({ entry: result.entry });
}
