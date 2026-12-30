import assert from "node:assert/strict";
import test from "node:test";
import { applyEdits } from "./applyEdits";
import { SLOTS } from "./analyzePrompt";

const items = SLOTS.map((slotKey) => ({
  id: slotKey, slotKey, status: "CONFIRMED" as const, value: "x", explanation: null,
  quote: "x", startChar: 0, endChar: 1, candidateQuote: null, evidenceReplyId: null,
}));
const card = {
  id: "c1", replyId: "r1", type: "contradiction" as const, slotKey: "core_features" as const,
  itemId: "core_features", quote: "log in", startChar: 0, endChar: 6,
  rationale: "Login was excluded.", status: "pending" as const,
};
const brief = { items, vagueTerms: [], questions: [], recommendations: [card] };
const none = { itemUpdates: [], questionUpdates: [], recommendationUpdates: [] };
const accept = { ...none, recommendationUpdates: [{ id: "c1", status: "accepted" as const }] };

test("accepting a contradiction lowers the score and asks a question, once", () => {
  const first = applyEdits(brief, accept)!;
  assert.equal(first.items.find((i) => i.id === "core_features")?.status, "UNCLEAR");
  assert.equal(first.readiness.score, 90);
  assert.equal(first.questions.length, 1);
  const again = applyEdits({ ...brief, ...first }, accept)!;
  assert.equal(again.questions.length, 1);
});

test("a follow-up gap adds an item without changing the old one", () => {
  const gap = { ...card, type: "follow_on_gap" as const, itemId: null };
  const result = applyEdits({ ...brief, recommendations: [gap] }, accept)!;
  assert.equal(result.items.length, SLOTS.length + 1);
  assert.equal(result.items.find((i) => i.id === "core_features")?.status, "CONFIRMED");
});

test("a manual edit drops the old quote and unknown IDs are rejected", () => {
  const result = applyEdits(brief, { ...none, itemUpdates: [{ id: "timeline", value: "1 May" }] })!;
  assert.equal(result.items.find((i) => i.id === "timeline")?.quote, null);
  assert.equal(applyEdits(brief, { ...none, itemUpdates: [{ id: "nope", value: "y" }] }), null);
});
