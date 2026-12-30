import assert from "node:assert/strict";
import test from "node:test";
import { analyzeReply } from "./reconcile";

const input = { sourceText: "I don't want any login.", items: [], replyText: "Customers should log in to see orders." };
const card = (quote: string) => ({ type: "contradiction", quote, rationale: "Login was excluded earlier." });

test("reply analysis returns only verified updates for unresolved items", async () => {
  const result = await analyzeReply({
    ...input,
    items: [
      { id: "missing-timeline", slotKey: "timeline", status: "MISSING", value: "To be confirmed" },
      { id: "missing-budget", slotKey: "budget_hosting", status: "MISSING", value: "To be confirmed" },
      { id: "confirmed-scope", slotKey: "deliverable_type", status: "CONFIRMED", value: "website" },
    ],
    replyText: "Launch next Friday.",
  }, async () => ({
    itemUpdates: [
      {
        itemId: "missing-timeline",
        status: "CONFIRMED",
        value: "next Friday",
        explanation: null,
        quote: "next Friday",
      },
      {
        itemId: "confirmed-scope",
        status: "CONFIRMED",
        value: "app",
        explanation: null,
        quote: "next Friday",
      },
      {
        itemId: "missing-budget",
        status: "CONFIRMED",
        value: "Friday",
        explanation: null,
        quote: "the following Friday",
      },
    ],
    cards: [],
  }));

  assert.equal(result.degradedMode, false);
  assert.equal(result.itemUpdates.length, 1);
  assert.equal(result.itemUpdates[0]?.itemId, "missing-timeline");
  assert.equal(result.itemUpdates[0]?.startChar, 7);
  assert.equal(result.itemUpdates[0]?.endChar, 18);
});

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
  assert.deepEqual(result.itemUpdates, []);
  assert.deepEqual(result.recommendations, []);
});
