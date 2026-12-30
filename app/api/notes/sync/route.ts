/** GET /api/notes/sync?since=VERSION: what changed in the vault index since
 *  the version the app holds (src/core/notes-sync.ts). */
import { notesSync } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
	return Response.json(notesSync(new URL(req.url).searchParams.get("since")), { headers: { "Cache-Control": "no-store" } });
}
