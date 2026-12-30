/** An open window or a running turn marks the server as in use, so serve
 *  mode holds updates back (src/server/in-use.ts). */
import assert from "node:assert/strict";
import { it } from "node:test";
import { eventsResponse } from "../src/server/events-stream.ts";
import { serverInUse } from "../src/server/in-use.ts";
import { beginTurn, endTurn } from "../src/server/turn-liveness.ts";

it("is in use while a window is connected", async () => {
	assert.equal(serverInUse(), false);
	const a = eventsResponse();
	const b = eventsResponse();
	await a.body!.cancel();
	assert.equal(serverInUse(), true);
	await b.body!.cancel();
	assert.equal(serverInUse(), false);
});

it("is in use while a turn runs", () => {
	beginTurn("chat_x");
	assert.equal(serverInUse(), true);
	endTurn("chat_x");
	assert.equal(serverInUse(), false);
});
