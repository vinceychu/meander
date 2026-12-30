import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { sha256Hex } from "../src/core/sha256.ts";

it("equals node's hash, so stored fingerprints stay valid", () => {
	for (const t of ["", "abc", "老醫生 knows 😀", "lone \ud800 half", "x".repeat(5000)]) assert.equal(sha256Hex(t), createHash("sha256").update(t).digest("hex"));
});
