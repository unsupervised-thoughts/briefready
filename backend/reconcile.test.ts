import assert from "node:assert/strict";
import test from "node:test";
import { analyzeReply } from "./reconcile";

const input = { sourceText: "I don't want any login.", items: [], replyText: "Customers should log in to see orders." };
const card = (quote: string) => ({ type: "contradiction", quote, rationale: "Login was excluded earlier." });

test("keeps only cards whose quote is in the reply", async () => {
  const result = await analyzeReply(input, async () => ({ cards: [card("log in"), card("user accounts")] }));
  assert.equal(result.recommendations.length, 1);
  assert.equal(result.recommendations[0]?.startChar, 17);
  assert.equal(result.recommendations[0]?.endChar, 23);
  assert.equal(result.recommendations[0]?.status, "pending");
});

test("marks the result degraded when the model keeps failing", async () => {
  const result = await analyzeReply(input, async () => { throw new Error("down"); });
  assert.equal(result.degradedMode, true);
  assert.deepEqual(result.recommendations, []);
});
