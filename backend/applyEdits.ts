// What accepted cards and manual edits do to a brief
import { randomUUID } from "node:crypto";
import {
  refreshReadinessAndQuestions,
  type ProcessedItem,
  type ProcessedQuestion,
  type ProcessedVagueTerm,
} from "./analyzer";
import type { RecommendationCard } from "./reconcile";

type Item = ProcessedItem & { editedByUser?: boolean };

interface Brief {
  items: ProcessedItem[];
  vagueTerms: ProcessedVagueTerm[];
  questions: ProcessedQuestion[];
  recommendations: RecommendationCard[];
}

export interface Edits {
  itemUpdates: Array<{ id: string; value: string }>;
  questionUpdates: Array<{ id: string; text: string }>;
  recommendationUpdates: Array<{ id: string; status: "accepted" | "dismissed" }>;
}

// Returns null when an ID does not exist
export function applyEdits(brief: Brief, edits: Edits) {
  let items: Item[] = [...brief.items];
  const questions = [...brief.questions];
  const recommendations = [...brief.recommendations];

  for (const { id, value } of edits.itemUpdates) {
    const index = items.findIndex((item) => item.id === id);
    if (index === -1) return null;
    if (items[index]!.value === value) continue;
    const missing = value === "To be confirmed";
    items[index] = {
      ...items[index]!,
      value,
      status: missing ? "MISSING" : "CONFIRMED",
      explanation: null,
      quote: null, // the client's old quote may not support the new value
      startChar: null,
      endChar: null,
      candidateQuote: null,
      evidenceReplyId: null,
      editedByUser: true,
    };
  }

  for (const { id, status } of edits.recommendationUpdates) {
    const index = recommendations.findIndex((card) => card.id === id);
    if (index === -1) return null;
    const card = recommendations[index]!;
    if (card.status !== "pending") continue; // a card takes effect only once
    recommendations[index] = { ...card, status };
    if (status !== "accepted") continue;

    const target = items.find((item) => item.id === card.itemId);
    const slotKey = target?.slotKey ?? card.slotKey;
    if (!slotKey) continue;

    if (card.type === "contradiction") {
      // Keep the old answer, but it now needs the client to confirm
      items = items.map((item) =>
        (target ? item.id === target.id : item.slotKey === slotKey)
          ? { ...item, status: "UNCLEAR", explanation: card.rationale }
          : item,
      );
    } else {
      items.push({
        id: randomUUID(),
        slotKey,
        status: "UNCLEAR",
        value: card.quote,
        explanation: card.rationale,
        quote: card.quote,
        startChar: card.startChar, // position in the reply, not the request
        endChar: card.endChar,
        candidateQuote: null,
        evidenceReplyId: card.replyId,
      });
    }
    questions.push({
      id: randomUUID(),
      slotKey,
      text: card.type === "contradiction"
        ? `You wrote "${card.quote}". Does this replace what you said earlier?`
        : `You mentioned "${card.quote}". Can you give more detail?`,
      priorityScore: 16,
    });
  }

  for (const { id, text } of edits.questionUpdates) {
    const index = questions.findIndex((question) => question.id === id);
    if (index === -1) return null;
    questions[index] = { ...questions[index]!, text };
  }

  return {
    items,
    recommendations,
    ...refreshReadinessAndQuestions(items, brief.vagueTerms, questions),
  };
}
