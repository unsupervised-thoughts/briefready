import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { verifyAccessToken } from "./accessToken";
import {
  getBrief,
  patchBrief,
  saveReconciliation,
  type BriefEdits,
  type BriefMutationResult,
  type StoredBrief,
} from "./firestore";
import { analyzeReply } from "./reconcile";

const patchSchema = z.object({
  version: z.number().int().positive(),
  itemUpdates: z.array(z.object({
    id: z.string().min(1),
    value: z.string().min(1),
  }).strict()).max(100).default([]),
  questionUpdates: z.array(z.object({
    id: z.string().min(1),
    text: z.string().min(1),
  }).strict()).max(100).default([]),
  recommendationUpdates: z.array(z.object({
    id: z.string().min(1),
    status: z.enum(["accepted", "dismissed"]),
  }).strict()).max(100).default([]),
}).strict().refine(
  (body) =>
    body.itemUpdates.length + body.questionUpdates.length + body.recommendationUpdates.length > 0,
  "At least one update is required",
).refine((body) =>
  new Set(body.itemUpdates.map((update) => update.id)).size === body.itemUpdates.length &&
  new Set(body.questionUpdates.map((update) => update.id)).size === body.questionUpdates.length &&
  new Set(body.recommendationUpdates.map((update) => update.id)).size === body.recommendationUpdates.length,
  "Update IDs must be unique",
);

const reconcileSchema = z.object({
  replyText: z.string(),
}).strict();

export interface BriefRouteDependencies {
  getBrief: typeof getBrief;
  patchBrief: typeof patchBrief;
  saveReconciliation: typeof saveReconciliation;
  analyzeReply: typeof analyzeReply;
}

const defaultDependencies: BriefRouteDependencies = {
  getBrief,
  patchBrief,
  saveReconciliation,
  analyzeReply,
};

export function createBriefRouter(
  dependencies: BriefRouteDependencies = defaultDependencies,
): Router {
  const router = Router();

  router.get("/:briefId", async (req, res) => {
    const token = getBearerToken(req, res);
    if (!token) return;

    const brief = await dependencies.getBrief(req.params.briefId!);
    if (!brief) {
      sendError(res, 404, "NOT_FOUND", "Brief not found.");
      return;
    }
    if (!verifyBriefToken(token, brief)) {
      sendError(res, 401, "UNAUTHORIZED", "A valid brief access token is required.");
      return;
    }
    res.status(200).json(toPublicBrief(brief));
  });

  router.patch("/:briefId", async (req, res) => {
    const token = getBearerToken(req, res);
    if (!token) return;

    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, "INVALID_REQUEST", "Provide a version and at least one valid update.");
      return;
    }

    const brief = await dependencies.getBrief(req.params.briefId!);
    if (!brief) {
      sendError(res, 404, "NOT_FOUND", "Brief not found.");
      return;
    }
    if (!verifyBriefToken(token, brief)) {
      sendError(res, 401, "UNAUTHORIZED", "A valid brief access token is required.");
      return;
    }
    const edits: BriefEdits = {
      itemUpdates: parsed.data.itemUpdates,
      questionUpdates: parsed.data.questionUpdates,
      recommendationUpdates: parsed.data.recommendationUpdates,
    };
    const result = await dependencies.patchBrief(
      brief.briefId,
      token,
      parsed.data.version,
      edits,
    );
    sendMutationResult(res, result);
  });

  router.post("/:briefId/reconcile", async (req, res) => {
    const token = getBearerToken(req, res);
    if (!token) return;

    const parsed = reconcileSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, "INVALID_REQUEST", "Request must contain replyText.");
      return;
    }
    if (parsed.data.replyText.trim().length === 0) {
      sendError(res, 400, "TEXT_EMPTY", "Paste a reply first.");
      return;
    }
    if (parsed.data.replyText.length > 100_000) {
      sendError(res, 413, "TEXT_TOO_LONG", "The reply text is too long.");
      return;
    }

    const brief = await dependencies.getBrief(req.params.briefId!);
    if (!brief) {
      sendError(res, 404, "NOT_FOUND", "Brief not found.");
      return;
    }
    if (!verifyBriefToken(token, brief)) {
      sendError(res, 401, "UNAUTHORIZED", "A valid brief access token is required.");
      return;
    }

    const analysis = await dependencies.analyzeReply({
      sourceText: brief.sourceText,
      items: brief.items,
      replyText: parsed.data.replyText,
    });
    const result = await dependencies.saveReconciliation(
      brief.briefId,
      token,
      brief.version,
      {
        replyId: analysis.replyId,
        replyText: parsed.data.replyText,
        itemUpdates: analysis.itemUpdates,
        recommendations: analysis.recommendations,
        degradedMode: analysis.degradedMode,
      },
    );
    if (result.kind === "ok") {
      res.status(200).json({
        ...toPublicBrief(result.brief),
        replyDegraded: analysis.degradedMode,
      });
      return;
    }
    sendMutationResult(res, result);
  });

  return router;
}

function getBearerToken(req: Request, res: Response): string | null {
  const authorization = req.header("authorization");
  const match = authorization ? /^Bearer ([^\s]+)$/i.exec(authorization) : null;
  if (!match) {
    sendError(res, 401, "UNAUTHORIZED", "A valid brief access token is required.");
    return null;
  }
  return match[1]!;
}

function verifyBriefToken(token: string, brief: StoredBrief): boolean {
  return verifyAccessToken(token, brief.accessTokenHash);
}

function sendMutationResult(res: Response, result: BriefMutationResult): void {
  if (result.kind === "ok") {
    res.status(200).json(toPublicBrief(result.brief));
  } else if (result.kind === "unauthorized") {
    sendError(res, 401, "UNAUTHORIZED", "A valid brief access token is required.");
  } else if (result.kind === "version_conflict") {
    sendError(res, 409, "VERSION_CONFLICT", "The brief changed. Reload it and try again.");
  } else {
    sendError(res, 404, "NOT_FOUND", "Brief or update target not found.");
  }
}

function toPublicBrief(brief: StoredBrief): Omit<
  StoredBrief,
  "accessTokenHash" | "createdAt" | "updatedAt"
> {
  return {
    briefId: brief.briefId,
    version: brief.version,
    sourceText: brief.sourceText,
    redacted: brief.redacted,
    items: brief.items,
    vagueTerms: brief.vagueTerms,
    readiness: brief.readiness,
    questions: brief.questions,
    recommendations: brief.recommendations,
    degradedMode: brief.degradedMode,
  };
}

function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
): void {
  res.status(status).json({ error: { code, message } });
}
