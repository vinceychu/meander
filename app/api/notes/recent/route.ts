/** GET /api/notes/recent?folder=Brain/notes/&limit=4: newest notes there. */
import { notesRecent } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
	const q = new URL(req.url).searchParams;
	const limit = Math.min(50, Math.max(1, Number(q.get("limit")) || 10));
	return Response.json({ notes: notesRecent(q.get("folder") ?? "", limit) }, { headers: { "Cache-Control": "no-store" } });
}
