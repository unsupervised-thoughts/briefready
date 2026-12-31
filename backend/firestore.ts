import { applicationDefault, cert, getApps, initializeApp } from "firebase-admin/app";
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
import { applyEdits } from "./applyEdits";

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
const memoryBriefs = new Map<string, StoredBrief>();

// Local demo mode keeps briefs in memory when Firestore is not configured.
// Configure FIRESTORE_PROJECT_ID (or the emulator host) to use Firestore.
function useMemoryStore(): boolean {
  return !process.env.FIRESTORE_PROJECT_ID && !process.env.FIRESTORE_EMULATOR_HOST;
}

function getDatabase(): Firestore {
  if (!database) {
    const projectId = process.env.FIRESTORE_PROJECT_ID;
    const app = getApps()[0] ?? initializeApp({
      credential: process.env.FIREBASE_SERVICE_ACCOUNT
        ? cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT))
        : applicationDefault(),
      ...(projectId ? { projectId } : {}),
    });
    database = getFirestore(app);
  }

  return database;
}

export async function saveBrief(brief: BriefToSave): Promise<void> {
  const { accessToken, analysis, ...fields } = brief;
  if (useMemoryStore()) {
    memoryBriefs.set(brief.briefId, {
      ...fields,
      ...analysis,
      accessTokenHash: hashAccessToken(accessToken),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return;
  }
  await getDatabase().collection("briefs").doc(brief.briefId).create({
    ...fields,
    ...analysis,
    accessTokenHash: hashAccessToken(accessToken),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

export async function getBrief(briefId: string): Promise<StoredBrief | null> {
  if (useMemoryStore()) {
    const brief = memoryBriefs.get(briefId);
    return brief ? structuredClone(brief) : null;
  }
  const snapshot = await getDatabase().collection("briefs").doc(briefId).get();
  return snapshot.exists ? toStoredBrief(snapshot.data(), briefId) : null;
}

export async function patchBrief(
  briefId: string,
  accessToken: string,
  expectedVersion: number,
  edits: BriefEdits,
): Promise<BriefMutationResult> {
  if (useMemoryStore()) {
    const current = memoryBriefs.get(briefId);
    if (!current) return { kind: "not_found" };
    if (!verifyAccessToken(accessToken, current.accessTokenHash)) {
      return { kind: "unauthorized" };
    }
    if (current.version !== expectedVersion) {
      return { kind: "version_conflict" };
    }
    const changed = applyEdits(current, edits);
    if (!changed) return { kind: "not_found" };
    const brief: StoredBrief = {
      ...current,
      ...changed,
      version: current.version + 1,
      updatedAt: new Date(),
    };
    memoryBriefs.set(briefId, brief);
    return { kind: "ok", brief: structuredClone(brief) };
  }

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

    const changed = applyEdits(current, edits);
    if (!changed) return { kind: "not_found" };

    const brief: StoredBrief = { ...current, ...changed, version: current.version + 1 };
    transaction.update(briefRef, {
      ...changed,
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
  if (useMemoryStore()) {
    const current = memoryBriefs.get(briefId);
    if (!current) return { kind: "not_found" };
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
      updatedAt: new Date(),
    };
    memoryBriefs.set(briefId, brief);
    return { kind: "ok", brief: structuredClone(brief) };
  }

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
    };
    transaction.update(briefRef, {
      items: brief.items,
      readiness: brief.readiness,
      questions: brief.questions,
      recommendations: brief.recommendations,
      version: brief.version,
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
