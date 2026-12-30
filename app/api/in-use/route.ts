/** GET /api/in-use: true while a window is open or a turn is running
 *  (src/server/in-use.ts). Serve mode reads it before installing an update. */
import { serverInUse } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return Response.json({ inUse: serverInUse() }, { headers: { "Cache-Control": "no-store" } });
}
