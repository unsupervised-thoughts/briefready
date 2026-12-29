import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore, type Firestore } from "firebase-admin/firestore";
import { hashAccessToken } from "./accessToken";
import type { ProcessedAnalysis } from "./analyzer";

interface BriefToSave {
  briefId: string;
  accessToken: string;
  version: number;
  sourceText: string;
  redacted: boolean;
  analysis: ProcessedAnalysis;
}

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
