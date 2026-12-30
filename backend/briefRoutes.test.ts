import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { hashAccessToken } from "./accessToken";
import { createBriefRouter, type BriefRouteDependencies } from "./briefRoutes";
import type { StoredBrief } from "./firestore";
import { SLOTS } from "./analyzePrompt";
import { applyReplyItemUpdates } from "./reconcile";

const briefId = "brief-1";
const token = "local-test-token";

function createDependencies(): {
  dependencies: BriefRouteDependencies;
  getBriefState: () => StoredBrief;
  getSavedReplies: () => Array<{ replyId: string; replyText: string }>;
} {
  let brief: StoredBrief = {
    briefId,
    accessTokenHash: hashAccessToken(token),
    version: 1,
    sourceText: "Build a website.",
    redacted: false,
    items: SLOTS.map((slotKey) => slotKey === "deliverable_type"
      ? {
          id: "item-1",
          slotKey,
          status: "CONFIRMED" as const,
          value: "website",
          explanation: null,
          quote: "website",
          startChar: 8,
          endChar: 15,
          candidateQuote: null,
          evidenceReplyId: null,
        }
      : {
          id: slotKey === "page_count_sitemap" ? "item-page-count" : `item-${slotKey}`,
          slotKey,
          status: "MISSING" as const,
          value: "To be confirmed",
          explanation: "No details were provided.",
          quote: null,
          startChar: null,
          endChar: null,
          candidateQuote: null,
          evidenceReplyId: null,
        }),
    vagueTerms: [],
    readiness: { score: 10, band: "NOT_READY_HIGH_SCOPE_RISK" },
    questions: [
      {
        id: "question-page-count",
        slotKey: "page_count_sitemap",
        text: "How many pages?",
        priorityScore: 10,
      },
      {
        id: "question-1",
        slotKey: "timeline",
        text: "When should it launch?",
        priorityScore: 10,
      },
    ],
    recommendations: [{
      id: "recommendation-1",
      replyId: "00000000-0000-4000-8000-000000000001",
      type: "follow_on_gap",
      quote: "login",
      startChar: 0,
      endChar: 5,
      rationale: "The user role is unclear.",
      status: "pending",
    }],
    degradedMode: false,
  };
  const replies: Array<{ replyId: string; replyText: string }> = [];

  return {
    getBriefState: () => brief,
    getSavedReplies: () => replies,
    dependencies: {
      getBrief: async () => structuredClone(brief),
      patchBrief: async (_id, accessToken, version, edits) => {
        if (accessToken !== token) return { kind: "unauthorized" };
        if (version !== brief.version) return { kind: "version_conflict" };

        const items = brief.items.map((item) => {
          const update = edits.itemUpdates.find((candidate) => candidate.id === item.id);
          return update ? { ...item, value: update.value } : item;
        });
        if (edits.itemUpdates.some((update) => !brief.items.some((item) => item.id === update.id))) {
          return { kind: "not_found" };
        }
        const questions = brief.questions.map((question) => {
          const update = edits.questionUpdates.find((candidate) => candidate.id === question.id);
          return update ? { ...question, text: update.text } : question;
        });
        if (edits.questionUpdates.some((update) => !brief.questions.some((item) => item.id === update.id))) {
          return { kind: "not_found" };
        }
        const recommendations = brief.recommendations.map((recommendation) => {
          const update = edits.recommendationUpdates.find((candidate) => candidate.id === recommendation.id);
          return update ? { ...recommendation, status: update.status } : recommendation;
        });
        if (edits.recommendationUpdates.some((update) => !brief.recommendations.some((item) => item.id === update.id))) {
          return { kind: "not_found" };
        }
        brief = { ...brief, items, questions, recommendations, version: brief.version + 1 };
        return { kind: "ok", brief: structuredClone(brief) };
      },
      analyzeReply: async () => ({
        replyId: "00000000-0000-4000-8000-000000000002",
        itemUpdates: [{
          itemId: "item-page-count",
          status: "CONFIRMED",
          value: "five pages",
          explanation: null,
          quote: "five pages",
          startChar: "We need five pages and no login.".indexOf("five pages"),
          endChar: "We need five pages and no login.".indexOf("five pages") + "five pages".length,
        }, {
          itemId: "item-1",
          status: "CONFIRMED",
          value: "app",
          explanation: null,
          quote: "no login",
          startChar: "We need five pages and no login.".indexOf("no login"),
          endChar: "We need five pages and no login.".indexOf("no login") + "no login".length,
        }],
        recommendations: [{
          id: "00000000-0000-4000-8000-000000000003",
          replyId: "00000000-0000-4000-8000-000000000002",
          type: "contradiction",
          quote: "no login",
          startChar: "We need five pages and no login.".indexOf("no login"),
          endChar: "We need five pages and no login.".indexOf("no login") + "no login".length,
          rationale: "This conflicts with the earlier request.",
          status: "pending",
        }],
        degradedMode: false,
      }),
      saveReconciliation: async (_id, accessToken, version, reply) => {
        if (accessToken !== token) return { kind: "unauthorized" };
        if (version !== brief.version) return { kind: "version_conflict" };
        replies.push({ replyId: reply.replyId, replyText: reply.replyText });
        const refreshed = applyReplyItemUpdates(
          brief.items,
          brief.vagueTerms,
          brief.questions,
          reply.replyId,
          reply.replyText,
          reply.itemUpdates,
        );
        brief = {
          ...brief,
          ...refreshed,
          recommendations: [...brief.recommendations, ...reply.recommendations],
          version: brief.version + 1,
        };
        return { kind: "ok", brief: structuredClone(brief) };
      },
    },
  };
}

async function startServer(dependencies: BriefRouteDependencies): Promise<{
  server: Server;
  baseUrl: string;
}> {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/briefs", createBriefRouter(dependencies));
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind a port");
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function withApi(
  run: (baseUrl: string, fixture: ReturnType<typeof createDependencies>) => Promise<void>,
): Promise<void> {
  const fixture = createDependencies();
  const { server, baseUrl } = await startServer(fixture.dependencies);
  try {
    await run(baseUrl, fixture);
  } finally {
    server.close();
    await once(server, "close");
  }
}

function authHeaders(): HeadersInit {
  return { authorization: `Bearer ${token}` };
}

test("GET brief requires a valid bearer token and omits its stored hash", async () => {
  await withApi(async (baseUrl) => {
    const unauthorized = await fetch(`${baseUrl}/api/v1/briefs/${briefId}`);
    assert.equal(unauthorized.status, 401);

    const response = await fetch(`${baseUrl}/api/v1/briefs/${briefId}`, {
      headers: authHeaders(),
    });
    assert.equal(response.status, 200);
    const body = await response.json() as Record<string, unknown>;
    assert.equal(body.briefId, briefId);
    assert.equal(body.version, 1);
    assert.equal("accessTokenHash" in body, false);
  });
});

test("PATCH applies only supplied edits and rejects stale versions", async () => {
  await withApi(async (baseUrl, fixture) => {
    const response = await fetch(`${baseUrl}/api/v1/briefs/${briefId}`, {
      method: "PATCH",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        itemUpdates: [{ id: "item-1", value: "marketing website" }],
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json() as StoredBrief;
    assert.equal(body.version, 2);
    assert.equal(body.items[0]?.value, "marketing website");
    assert.equal(body.questions.find((question) => question.id === "question-1")?.text, "When should it launch?");

    const conflict = await fetch(`${baseUrl}/api/v1/briefs/${briefId}`, {
      method: "PATCH",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        questionUpdates: [{ id: "question-1", text: "When?" }],
      }),
    });
    assert.equal(conflict.status, 409);
    assert.equal(fixture.getBriefState().version, 2);
  });
});

test("reconcile applies verified answers, refreshes questions, and saves the reply", async () => {
  await withApi(async (baseUrl, fixture) => {
    const response = await fetch(`${baseUrl}/api/v1/briefs/${briefId}/reconcile`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ replyText: "We need five pages and no login." }),
    });
    assert.equal(response.status, 200);
    const body = await response.json() as StoredBrief;
    assert.equal(body.version, 2);
    assert.equal(body.recommendations.length, 2);
    const pageCount = body.items.find((item) => item.id === "item-page-count");
    assert.equal(pageCount?.status, "CONFIRMED");
    assert.equal(pageCount?.value, "five pages");
    assert.equal(pageCount?.quote, "five pages");
    assert.equal(pageCount?.evidenceReplyId, "00000000-0000-4000-8000-000000000002");
    assert.equal(pageCount?.startChar, "We need five pages and no login.".indexOf("five pages"));
    const deliverable = body.items.find((item) => item.id === "item-1");
    assert.equal(deliverable?.status, "CONFIRMED");
    assert.equal(deliverable?.value, "website");
    assert.equal(deliverable?.evidenceReplyId, null);
    assert.equal(body.readiness.score, 30);
    assert.equal(body.questions.some((question) => question.slotKey === "page_count_sitemap"), false);
    assert.equal(body.questions.some((question) => question.slotKey === "timeline"), true);
    assert.equal(fixture.getSavedReplies()[0]?.replyText, "We need five pages and no login.");
  });
});

test("reconcile rejects empty reply text using the shared error shape", async () => {
  await withApi(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/briefs/${briefId}/reconcile`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ replyText: "  " }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: { code: "TEXT_EMPTY", message: "Paste a reply first." },
    });
  });
});
