import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeText,
  findMissingSlots,
  processAnalysis,
  readEventStreamContent,
} from "./analyzer";
import { SLOTS, type Analysis } from "./analyzePrompt";

function missingItems(): Analysis["items"] {
  return SLOTS.map((slotKey) => ({
    slotKey,
    status: "MISSING",
    value: "To be confirmed",
    explanation: "No details were provided.",
    quote: null,
  }));
}

function analysisWith(items: Analysis["items"]): Analysis {
  return { items, vagueTerms: [], questions: [] };
}

test("verified quotes get source offsets", () => {
  const sourceText = "Build a modern website quickly";
  const items = missingItems().map((item) =>
    item.slotKey === "deliverable_type"
      ? {
          slotKey: item.slotKey,
          status: "CONFIRMED" as const,
          value: "website",
          explanation: null,
          quote: "website",
        }
      : item,
  );

  const result = processAnalysis(sourceText, analysisWith(items), false);
  const deliverable = result.items.find((item) => item.slotKey === "deliverable_type");

  assert.equal(deliverable?.status, "CONFIRMED");
  assert.equal(deliverable?.startChar, 15);
  assert.equal(deliverable?.endChar, 22);
});

test("unverified quotes become NEEDS_REVIEW without highlight offsets", () => {
  const items = missingItems().map((item) =>
    item.slotKey === "deliverable_type"
      ? {
          slotKey: item.slotKey,
          status: "CONFIRMED" as const,
          value: "website",
          explanation: null,
          quote: "web application",
        }
      : item,
  );

  const result = processAnalysis(
    "Build a modern website quickly",
    analysisWith(items),
    false,
  );
  const deliverable = result.items.find((item) => item.slotKey === "deliverable_type");

  assert.equal(deliverable?.status, "NEEDS_REVIEW");
  assert.equal(deliverable?.value, "To be confirmed");
  assert.equal(deliverable?.candidateQuote, "web application");
  assert.equal(deliverable?.quote, null);
  assert.equal(deliverable?.startChar, null);
  assert.equal(deliverable?.endChar, null);
});

test("readiness never reports READY with a missing critical slot", () => {
  const sourceText =
    "Build a five-page website by May 1 for $2,000. Users can book appointments. " +
    "I will provide the copy and photos. Use a minimalist design. " +
    "The definition of done is that booking passes acceptance tests.";
  const items = SLOTS.map((slotKey) =>
    slotKey === "budget_hosting"
      ? {
          slotKey,
          status: "MISSING" as const,
          value: "To be confirmed",
          explanation: "No budget details were provided.",
          quote: null,
        }
      : {
          slotKey,
          status: "CONFIRMED" as const,
          value: "x",
          explanation: null,
          quote: "website",
        },
  );

  const result = processAnalysis(sourceText, analysisWith(items), false);

  assert.equal(result.readiness.score, 90);
  assert.equal(result.readiness.band, "NEEDS_CLARIFICATION_CRITICAL_GAPS");
});

test("deterministic slot check fills missing details during normal analysis", async () => {
  const sourceText = "Build a modern website quickly";
  const items: Analysis["items"] = SLOTS.map((slotKey) => {
    if (slotKey === "deliverable_type") {
      return {
        slotKey,
        status: "CONFIRMED",
        value: "website",
        explanation: null,
        quote: "website",
      };
    }
    if (slotKey === "visual_style") {
      return {
        slotKey,
        status: "UNCLEAR",
        value: "modern",
        explanation: "The intended visual style is not specific.",
        quote: "modern",
      };
    }
    if (slotKey === "timeline") {
      return {
        slotKey,
        status: "UNCLEAR",
        value: "quickly",
        explanation: "No date or duration is given.",
        quote: "quickly",
      };
    }
    return {
      slotKey,
      status: "UNCLEAR",
      value: "details inferred by the model",
      explanation: "This should be caught by the rule-based check.",
      quote: "Build",
    };
  });

  const result = await analyzeText(sourceText, async () => analysisWith(items));
  const resultBySlot = new Map(result.items.map((item) => [item.slotKey, item]));

  assert.deepEqual(findMissingSlots(sourceText), [
    "page_count_sitemap",
    "core_features",
    "content_ownership",
    "budget_hosting",
    "definition_of_done",
  ]);
  for (const slotKey of findMissingSlots(sourceText)) {
    assert.equal(resultBySlot.get(slotKey)?.status, "MISSING");
    assert.equal(resultBySlot.get(slotKey)?.value, "To be confirmed");
    assert.equal(resultBySlot.get(slotKey)?.quote, null);
    assert.equal(resultBySlot.get(slotKey)?.startChar, null);
    assert.equal(resultBySlot.get(slotKey)?.endChar, null);
  }
});

test("deterministic slot check recognizes evidence for all required slots", () => {
  const sourceText =
    "Build a five-page website by May 1 for $2,000. Users can book appointments. " +
    "I will provide the copy and photos. Use a minimalist design. " +
    "The definition of done is that booking passes acceptance tests.";

  assert.deepEqual(findMissingSlots(sourceText), []);
});

test("OpenRouter stream parser joins JSON content across chunks", async () => {
  const firstEvent = `data: ${JSON.stringify({
    choices: [{ delta: { content: '{"items":' } }],
  })}\n\n`;
  const secondEvent = `data: ${JSON.stringify({
    choices: [{ delta: { content: "[]}" } }],
  })}\n\n`;
  const streamText = `${firstEvent}${secondEvent}data: [DONE]\n\n`;
  const chunks = [
    streamText.slice(0, 17),
    streamText.slice(17, 61),
    streamText.slice(61),
  ];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  const response = new Response(stream, {
    headers: { "content-type": "text/event-stream" },
  });

  assert.equal(await readEventStreamContent(response), '{"items":[]}');
});

test("analyzer retries an empty provider response once", async () => {
  let calls = 0;
  const result = await analyzeText("Build a website", async () => {
    calls += 1;
    if (calls === 1) {
      throw new Error("OpenRouter stream did not contain text content");
    }
    return analysisWith(missingItems());
  });

  assert.equal(calls, 2);
  assert.equal(result.degradedMode, false);
});

test("analyzer falls back after the single retry also fails", async () => {
  let calls = 0;
  const result = await analyzeText("Build a website", async () => {
    calls += 1;
    throw new Error("OpenRouter stream did not contain text content");
  });

  assert.equal(calls, 2);
  assert.equal(result.degradedMode, true);
  assert.equal(result.items.length, SLOTS.length);
});
