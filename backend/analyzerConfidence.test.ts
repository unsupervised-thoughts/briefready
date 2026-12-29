import assert from "node:assert/strict";
import test from "node:test";
import { processAnalysis } from "./analyzer";
import { SLOTS, type Analysis } from "./analyzePrompt";

test("keyword rules lower confidence without erasing a verified quote", () => {
  const text = "Build a modern website quickly";
  const items: Analysis["items"] = SLOTS.map((slotKey) =>
    slotKey === "page_count_sitemap"
      ? {
          slotKey,
          status: "CONFIRMED",
          value: "A page count was provided.",
          explanation: null,
          quote: "Build",
        }
      : {
          slotKey,
          status: "MISSING",
          value: "To be confirmed",
          explanation: "No details were provided.",
          quote: null,
        },
  );

  const result = processAnalysis(text, { items, vagueTerms: [], questions: [] }, false);
  const pageCount = result.items.find((item) => item.slotKey === "page_count_sitemap");

  assert.equal(pageCount?.status, "UNCLEAR");
  assert.equal(pageCount?.explanation, "Please check that the quote supports this detail.");
  assert.equal(pageCount?.quote, "Build");
  assert.equal(pageCount?.startChar, 0);
  assert.equal(pageCount?.endChar, 5);
});
