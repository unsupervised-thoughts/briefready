import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore, type Firestore } from "firebase-admin/firestore";
import { hashAccessToken, verifyAccessToken } from "./accessToken";
import type {
  ProcessedAnalysis,
  ProcessedItem,
  ProcessedQuestion,
  ProcessedVagueTerm,
} from "./analyzer";
import {
  applyReplyItemUpdates,
  type RecommendationCard,
  type ReplyItemUpdate,
} from "./reconcile";

interface BriefToSave {
  briefId: string;
  accessToken: string;
  version: number;
  sourceText: string;
  redacted: boolean;
  analysis: ProcessedAnalysis;
}

export interface StoredBrief {
  briefId: string;
  accessTokenHash: string;
  version: number;
  sourceText: string;
  redacted: boolean;
  items: ProcessedItem[];
  vagueTerms: ProcessedVagueTerm[];
  readiness: ProcessedAnalysis["readiness"];
  questions: ProcessedQuestion[];
  recommendations: RecommendationCard[];
  degradedMode: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface BriefEdits {
  itemUpdates: Array<{ id: string; value: string }>;
  questionUpdates: Array<{ id: string; text: string }>;
  recommendationUpdates: Array<{
    id: string;
    status: "accepted" | "dismissed";
  }>;
}

export type BriefMutationResult =
  | { kind: "ok"; brief: StoredBrief }
  | { kind: "not_found" | "unauthorized" | "version_conflict" };

let database: Firestore | undefined;

function getDatabase(): Firestore {
  if (!database) {
    const projectId = process.env.FIRESTORE_PROJECT_ID;
    const app = getApps()[0] ?? initializeApp({
      credential: applicationDefault(),
      ...(projectId ? { projectId } : {}),
    });
    database = getFirestore(app);
  }

  return database;
}

export async function saveBrief(brief: BriefToSave): Promise<void> {
  const { accessToken, analysis, ...fields } = brief;
  await getDatabase().collection("briefs").doc(brief.briefId).create({
    ...fields,
    ...analysis,
    accessTokenHash: hashAccessToken(accessToken),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

export async function getBrief(briefId: string): Promise<StoredBrief | null> {
  const snapshot = await getDatabase().collection("briefs").doc(briefId).get();
  return snapshot.exists ? toStoredBrief(snapshot.data(), briefId) : null;
}

export async function patchBrief(
  briefId: string,
  accessToken: string,
  expectedVersion: number,
  edits: BriefEdits,
): Promise<BriefMutationResult> {
  const database = getDatabase();
  const briefRef = database.collection("briefs").doc(briefId);

  return database.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(briefRef);
    if (!snapshot.exists) return { kind: "not_found" };
    const current = toStoredBrief(snapshot.data(), briefId);
    if (!verifyAccessToken(accessToken, current.accessTokenHash)) {
      return { kind: "unauthorized" };
    }
    if (current.version !== expectedVersion) {
      return { kind: "version_conflict" };
    }

    const items = [...current.items];
    const questions = [...current.questions];
    const recommendations = [...current.recommendations];

    for (const update of edits.itemUpdates) {
      const index = items.findIndex((item) => item.id === update.id);
      if (index === -1) return { kind: "not_found" };
      items[index] = { ...items[index]!, value: update.value };
    }
    for (const update of edits.questionUpdates) {
      const index = questions.findIndex((question) => question.id === update.id);
      if (index === -1) return { kind: "not_found" };
      questions[index] = { ...questions[index]!, text: update.text };
    }
    for (const update of edits.recommendationUpdates) {
      const index = recommendations.findIndex((recommendation) => recommendation.id === update.id);
      if (index === -1) return { kind: "not_found" };
      recommendations[index] = { ...recommendations[index]!, status: update.status };
    }

    const brief: StoredBrief = {
      ...current,
      items,
      questions,
      recommendations,
      version: current.version + 1,
    };
    transaction.update(briefRef, {
      items,
      questions,
      recommendations,
      version: brief.version,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { kind: "ok", brief };
  });
}

export interface SavedReply {
  replyId: string;
  replyText: string;
  itemUpdates: ReplyItemUpdate[];
  recommendations: RecommendationCard[];
  degradedMode: boolean;
}

export async function saveReconciliation(
  briefId: string,
  accessToken: string,
  expectedVersion: number,
  reply: SavedReply,
): Promise<BriefMutationResult> {
  const database = getDatabase();
  const briefRef = database.collection("briefs").doc(briefId);

  return database.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(briefRef);
    if (!snapshot.exists) return { kind: "not_found" };
    const current = toStoredBrief(snapshot.data(), briefId);
    if (!verifyAccessToken(accessToken, current.accessTokenHash)) {
      return { kind: "unauthorized" };
    }
    if (current.version !== expectedVersion) {
      return { kind: "version_conflict" };
    }

    const refreshed = applyReplyItemUpdates(
      current.items,
      current.vagueTerms,
      current.questions,
      reply.replyId,
      reply.replyText,
      reply.itemUpdates,
    );
    const brief: StoredBrief = {
      ...current,
      ...refreshed,
      recommendations: [...current.recommendations, ...reply.recommendations],
      version: current.version + 1,
      degradedMode: current.degradedMode || reply.degradedMode,
    };
    transaction.update(briefRef, {
      items: brief.items,
      readiness: brief.readiness,
      questions: brief.questions,
      recommendations: brief.recommendations,
      version: brief.version,
      degradedMode: brief.degradedMode,
      updatedAt: FieldValue.serverTimestamp(),
    });
    const replyRef = briefRef.collection("replies").doc(reply.replyId);
    transaction.create(replyRef, {
      replyId: reply.replyId,
      replyText: reply.replyText,
      itemUpdates: reply.itemUpdates,
      recommendations: reply.recommendations,
      degradedMode: reply.degradedMode,
      createdAt: FieldValue.serverTimestamp(),
    });
    return { kind: "ok", brief };
  });
}

function toStoredBrief(data: FirebaseFirestore.DocumentData | undefined, briefId: string): StoredBrief {
  if (!data || typeof data.accessTokenHash !== "string" || !Number.isInteger(data.version)) {
    throw new Error(`Stored brief ${briefId} is malformed`);
  }

  const brief = { ...data, briefId } as StoredBrief;
  return {
    ...brief,
    items: brief.items.map((item) => ({
      ...item,
      evidenceReplyId: item.evidenceReplyId ?? null,
    })),
  };
}
