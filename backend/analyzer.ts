import { randomUUID } from "node:crypto";
import {
  analysisSchema,
  buildMessages,
  LLM_SETTINGS,
  SLOTS,
  type Analysis,
} from "./analyzePrompt";

export const MAX_REQUEST_LENGTH = 100_000;

type SlotKey = (typeof SLOTS)[number];
type AnalysisStatus = Analysis["items"][number]["status"] | "NEEDS_REVIEW";

const SLOT_WEIGHTS: Record<SlotKey, number> = {
  deliverable_type: 15,
  page_count_sitemap: 15,
  core_features: 20,
  content_ownership: 10,
  visual_style: 10,
  timeline: 15,
  budget_hosting: 10,
  definition_of_done: 5,
};

const DEFAULT_QUESTIONS: Record<SlotKey, string> = {
  deliverable_type: "What would you like built?",
  page_count_sitemap: "How many pages or sections do you need, and what should each include?",
  core_features: "What should users be able to do?",
  content_ownership: "Who will provide the text, images, and other assets?",
  visual_style: "What visual style or examples should guide the design?",
  timeline: "What launch date or milestone do you have in mind?",
  budget_hosting: "What budget and hosting constraints should we plan around?",
  definition_of_done: "What requirements will determine that the project is complete?",
};

const VAGUE_TERM_RULES = [
  { term: "modern", severity: 2, explanation: "This style can have multiple interpretations." },
  { term: "simple", severity: 2, explanation: "This does not specify the expected scope or complexity." },
  { term: "quickly", severity: 3, explanation: "No date or duration is given." },
  { term: "fast", severity: 2, explanation: "This does not specify a measurable speed or deadline." },
  { term: "seamless", severity: 2, explanation: "This does not define measurable user or system behavior." },
  { term: "scalable", severity: 2, explanation: "Expected scale and performance are not specified." },
  { term: "intuitive", severity: 2, explanation: "This does not specify a measurable usability target." },
  { term: "user-friendly", severity: 2, explanation: "This does not specify a measurable usability target." },
  { term: "clean", severity: 1, explanation: "This style can have multiple interpretations." },
  { term: "cheap", severity: 2, explanation: "No budget amount is given." },
  { term: "soon", severity: 3, explanation: "No date or duration is given." },
  { term: "asap", severity: 3, explanation: "No date or duration is given." },
] as const;

export const SLOT_EVIDENCE_RULES: Record<SlotKey, RegExp[]> = {
  deliverable_type: [
    /\b(?:online store|online shop|web ?store)\b/i,
    /\b(?:website|web site|web app|web application|mobile app|mobile application|ios app|android app|application|app|landing page|e-?commerce site|software|platform)\b/i,
  ],
  page_count_sitemap: [
    /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a few|several)\s*[- ]?(?:pages?|screens?|sections?)\b/i,
    /\b(?:page count|sitemap|site map|home page|about page|pricing page|contact page|product page)\b/i,
  ],
  core_features: [
    /\b(?:features?|functionality|users?\s+can|customers?\s+can|login|sign[\s-]?in|checkout|payments?|booking|search|upload|dashboard|contact form|shopping cart|subscriptions?)\b/i,
  ],
  content_ownership: [
    /\b(?:content|copy|text|images?|photos?|logo|assets?|branding)\b/i,
  ],
  visual_style: [
    /\b(?:visual|style|design|look|feel|modern|simple|minimalist|clean|intuitive|user-friendly|seamless|colors?|colours?|palette|dark mode|light mode)\b/i,
  ],
  timeline: [
    /\b(?:by|before)\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/i,
    /\b(?:today|tomorrow|this week|next week|quickly|soon|asap|deadline|launch date|timeline|by\s+(?:\d|end of|the end)|within\s+\d+|in\s+\d+\s+(?:days?|weeks?|months?))\b/i,
    /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}\b/i,
  ],
  budget_hosting: [
    /₹\s?\d|\b(?:rs\.?|inr)\s?\d|\b(?:spend limit|rupees?|lakhs?)\b/i,
    /[$€£]\s?\d|\b\d[\d,.]*\s?(?:usd|eur|gbp|dollars?|euros?|pounds?)\b/i,
    /\b(?:budget|cost|price|hosting|hosted|domain|server|vercel|aws|firebase)\b/i,
  ],
  definition_of_done: [
    /\b(?:acceptance criteria|success criteria|definition of done|done when|complete when|sign[- ]off|passes? (?:the )?(?:test|tests|qa)|approved by)\b/i,
  ],
};

export interface SourceSpan {
  startChar: number;
  endChar: number;
}

export interface ProcessedItem {
  id: string;
  slotKey: SlotKey;
  status: AnalysisStatus;
  value: string;
  explanation: string | null;
  quote: string | null;
  startChar: number | null;
  endChar: number | null;
  candidateQuote: string | null;
  evidenceReplyId: string | null;
}

export interface ProcessedVagueTerm {
  text: string;
  startChar: number;
  endChar: number;
  severity: number;
  explanation: string;
}

export interface ProcessedQuestion {
  id: string;
  slotKey: SlotKey;
  text: string;
  priorityScore: number;
}

export interface ProcessedAnalysis {
  items: ProcessedItem[];
  vagueTerms: ProcessedVagueTerm[];
  readiness: {
    score: number;
    band:
      | "NOT_READY_HIGH_SCOPE_RISK"
      | "NEEDS_CLARIFICATION"
      | "NEEDS_CLARIFICATION_CRITICAL_GAPS"
      | "READY";
  };
  questions: ProcessedQuestion[];
  recommendations: [];
  degradedMode: boolean;
}

export function findExactSpan(text: string, quote: string): SourceSpan | null {
  const startChar = text.indexOf(quote);
  if (startChar === -1) {
    return null;
  }

  return { startChar, endChar: startChar + quote.length };
}

function detectVagueTerms(text: string): Analysis["vagueTerms"] {
  const terms: Analysis["vagueTerms"] = [];

  for (const rule of VAGUE_TERM_RULES) {
    const escapedTerm = rule.term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matcher = new RegExp(`\\b${escapedTerm}\\b`, "gi");
    for (const match of text.matchAll(matcher)) {
      if (match[0]) {
        terms.push({
          text: match[0],
          severity: rule.severity,
          explanation: rule.explanation,
        });
      }
    }
  }

  return terms;
}

export function findMissingSlots(text: string): SlotKey[] {
  return SLOTS.filter((slotKey) =>
    !SLOT_EVIDENCE_RULES[slotKey].some((pattern) => pattern.test(text)),
  );
}

function buildFallbackAnalysis(text: string): Analysis {
  // Local demo fallback: use the deterministic slot rules and the exact
  // matching phrase as the quote. Unmatched slots stay MISSING.
  const amountPattern = /(?:[$€£₹]|\brs\.?|\binr\b)\s?\d[\d,]*(?:\.\d+)?(?:k\b)?/i;
  const items: Analysis["items"] = SLOTS.map((slotKey) => {
    const patterns = slotKey === "budget_hosting"
      ? [amountPattern, ...SLOT_EVIDENCE_RULES[slotKey]]
      : SLOT_EVIDENCE_RULES[slotKey];
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (!match) continue;
      const quote = match[0].trim();
      let status: "CONFIRMED" | "UNCLEAR" = "CONFIRMED";
      let explanation: string | null = null;

      if (slotKey === "visual_style" && /^(?:modern|simple|clean|minimalist|intuitive|user-friendly|seamless)$/i.test(quote)) {
        status = "UNCLEAR";
        explanation = "This style word is open to interpretation. Ask for references or a clearer visual direction.";
      } else if (slotKey === "timeline" && /^(?:quickly|soon|asap|today|tomorrow|this week|next week)$/i.test(quote)) {
        status = "UNCLEAR";
        explanation = "This timing is relative. Ask for an exact launch date.";
      } else if (slotKey === "budget_hosting" && !/[\d$€£₹]|budget|cost|price/i.test(quote)) {
        status = "UNCLEAR";
        explanation = "Hosting is mentioned, but the budget amount is not clear.";
      }

      return { slotKey, status, value: quote, explanation, quote };
    }

    return {
      slotKey,
      status: "MISSING" as const,
      value: "To be confirmed",
      explanation: "AI analysis was unavailable, so this detail needs human review.",
      quote: null,
    };
  });

  return {
    items,
    vagueTerms: detectVagueTerms(text),
    questions: SLOTS.map((slotKey) => ({
      slotKey,
      text: DEFAULT_QUESTIONS[slotKey],
      scopeImpact: 4,
      dependencyDepth: 4,
    })),
  };
}

function processItems(text: string, analysis: Analysis): ProcessedItem[] {
  const missingSlots = new Set(findMissingSlots(text));

  return analysis.items.map((item) => {
    if (item.status === "MISSING") {
      return {
        id: randomUUID(),
        slotKey: item.slotKey,
        status: "MISSING",
        value: "To be confirmed",
        explanation: item.explanation ?? "No details were provided for this item.",
        quote: null,
        startChar: null,
        endChar: null,
        candidateQuote: null,
        evidenceReplyId: null,
      };
    }

    const span = item.quote === null ? null : findExactSpan(text, item.quote);
    if (span === null) {
      return {
        id: randomUUID(),
        slotKey: item.slotKey,
        status: "NEEDS_REVIEW",
        value: "To be confirmed",
        explanation: "The quote could not be verified against the request text.",
        quote: null,
        startChar: null,
        endChar: null,
        candidateQuote: item.quote,
        evidenceReplyId: null,
      };
    }

    // Keyword rules only lower confidence. They never erase a verified quote.
    const doubtful = item.status === "CONFIRMED" && missingSlots.has(item.slotKey);

    return {
      id: randomUUID(),
      slotKey: item.slotKey,
      status: doubtful ? "UNCLEAR" : item.status,
      value: item.value,
      explanation: doubtful
        ? "Please check that the quote supports this detail."
        : item.explanation,
      quote: item.quote,
      startChar: span.startChar,
      endChar: span.endChar,
      candidateQuote: null,
      evidenceReplyId: null,
    };
  });
}

function processVagueTerms(
  text: string,
  analysis: Analysis,
): ProcessedVagueTerm[] {
  const termsBySpan = new Map<string, ProcessedVagueTerm>();
  const candidates = [
    ...detectVagueTerms(text),
    ...analysis.vagueTerms,
  ];

  for (const term of candidates) {
    const span = findExactSpan(text, term.text);
    if (!span) {
      continue;
    }

    const key = `${span.startChar}:${span.endChar}`;
    const existing = termsBySpan.get(key);
    if (existing) {
      if (term.severity > existing.severity) {
        termsBySpan.set(key, {
          ...existing,
          severity: term.severity,
          explanation: term.explanation,
        });
      }
      continue;
    }

    termsBySpan.set(key, {
      text: term.text,
      startChar: span.startChar,
      endChar: span.endChar,
      severity: term.severity,
      explanation: term.explanation,
    });
  }

  return [...termsBySpan.values()].sort((left, right) => left.startChar - right.startChar);
}

function calculateReadiness(
  items: ProcessedItem[],
  vagueTerms: ProcessedVagueTerm[],
): ProcessedAnalysis["readiness"] {
  const completion: Record<AnalysisStatus, number> = {
    CONFIRMED: 1,
    UNCLEAR: 0.5,
    MISSING: 0,
    NEEDS_REVIEW: 0,
  };

  let weightedCompletion = 0;
  for (const slotKey of SLOTS) {
    const slotItems = items.filter((item) => item.slotKey === slotKey);
    const slotCompletion = Math.min(...slotItems.map((item) => completion[item.status]));
    weightedCompletion += SLOT_WEIGHTS[slotKey] * slotCompletion;
  }

  const vaguePenalty = 2.5 * vagueTerms.reduce((total, term) => total + term.severity, 0);
  const score = Math.max(0, Math.round(weightedCompletion - vaguePenalty));
  const criticalGap = items.some(
    (item) =>
      (item.slotKey === "budget_hosting" || item.slotKey === "definition_of_done") &&
      (item.status === "MISSING" || item.status === "NEEDS_REVIEW"),
  );

  if (score < 40) {
    return { score, band: "NOT_READY_HIGH_SCOPE_RISK" };
  }
  if (score < 75) {
    return { score, band: "NEEDS_CLARIFICATION" };
  }
  if (criticalGap) {
    return { score, band: "NEEDS_CLARIFICATION_CRITICAL_GAPS" };
  }
  return { score, band: "READY" };
}

function processQuestions(
  analysis: Analysis,
  items: ProcessedItem[],
): ProcessedQuestion[] {
  const unresolvedSlots = new Set(
    items
      .filter((item) => item.status !== "CONFIRMED")
      .map((item) => item.slotKey),
  );
  const questions: ProcessedQuestion[] = analysis.questions
    .filter((question) => unresolvedSlots.has(question.slotKey))
    .map((question) => ({
      id: randomUUID(),
      slotKey: question.slotKey,
      text: question.text,
      priorityScore: question.scopeImpact * question.dependencyDepth,
    }));

  for (const slotKey of unresolvedSlots) {
    if (!questions.some((question) => question.slotKey === slotKey)) {
      questions.push({
        id: randomUUID(),
        slotKey,
        text: DEFAULT_QUESTIONS[slotKey],
        priorityScore: 16,
      });
    }
  }

  const slotOrder = new Map(SLOTS.map((slotKey, index) => [slotKey, index]));
  return questions.sort(
    (left, right) =>
      right.priorityScore - left.priorityScore ||
      (slotOrder.get(left.slotKey) ?? 0) - (slotOrder.get(right.slotKey) ?? 0),
  );
}

export function processAnalysis(
  text: string,
  analysis: Analysis,
  degradedMode: boolean,
): ProcessedAnalysis {
  const items = processItems(text, analysis);
  const vagueTerms = processVagueTerms(text, analysis);

  return {
    items,
    vagueTerms,
    readiness: calculateReadiness(items, vagueTerms),
    questions: processQuestions(analysis, items),
    recommendations: [],
    degradedMode,
  };
}

export function refreshReadinessAndQuestions(
  items: ProcessedItem[],
  vagueTerms: ProcessedVagueTerm[],
  questions: ProcessedQuestion[],
): Pick<ProcessedAnalysis, "readiness" | "questions"> {
  const unresolvedSlots = new Set(
    items
      .filter((item) => item.status !== "CONFIRMED")
      .map((item) => item.slotKey),
  );

  return {
    readiness: calculateReadiness(items, vagueTerms),
    questions: questions.filter((question) => unresolvedSlots.has(question.slotKey)),
  };
}

async function requestOpenRouterAnalysis(text: string): Promise<unknown> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  const model = process.env.OPENROUTER_MODEL;
  if (!apiKey || !model) {
    throw new Error("OpenRouter is not configured");
  }

  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      stream: false,
      max_tokens: 4_000,
      response_format: { type: "json_object" },
      messages: buildMessages(text),
      ...LLM_SETTINGS,
    }),
    signal: AbortSignal.timeout(60_000),
  });

  if (!response.ok) {
    throw new Error(`OpenRouter returned HTTP ${response.status}`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const content = contentType.includes("text/event-stream")
    ? await readEventStreamContent(response)
    : await readJsonContent(response);
  const result: unknown = JSON.parse(content);
  return analysisSchema.parse(result);
}

async function readJsonContent(response: Response): Promise<string> {
  const payload: unknown = await response.json();
  if (!isRecord(payload) || !Array.isArray(payload.choices)) {
    throw new Error("OpenRouter returned an invalid response");
  }

  const firstChoice: unknown = payload.choices[0];
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
    throw new Error("OpenRouter response did not contain a message");
  }

  return extractMessageText(firstChoice.message.content);
}

export async function readEventStreamContent(response: Response): Promise<string> {
  if (!response.body) {
    throw new Error("OpenRouter response did not contain a stream");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";

  const consumeLine = (line: string): boolean => {
    if (!line.startsWith("data:")) {
      return false;
    }

    const data = line.slice(5).trim();
    if (data.length === 0) {
      return false;
    }
    if (data === "[DONE]") {
      return true;
    }

    const payload: unknown = JSON.parse(data);
    if (!isRecord(payload) || !Array.isArray(payload.choices)) {
      throw new Error("OpenRouter returned an invalid stream event");
    }

    const firstChoice: unknown = payload.choices[0];
    if (!isRecord(firstChoice) || !isRecord(firstChoice.delta)) {
      return false;
    }

    const deltaContent = firstChoice.delta.content;
    if (typeof deltaContent === "string") {
      content += deltaContent;
    } else if (Array.isArray(deltaContent)) {
      content += extractMessageText(deltaContent);
    }
    return false;
  };

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (consumeLine(line)) {
        if (content.length > 0) {
          await reader.cancel();
          return content;
        }
        await reader.cancel();
        throw new Error("OpenRouter stream did not contain text content");
      }
    }

    if (done) {
      break;
    }
  }

  if (buffer.length > 0) {
    consumeLine(buffer);
  }
  if (content.length === 0) {
    throw new Error("OpenRouter stream did not contain text content");
  }
  return content;
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const textParts: string[] = [];
    for (const part of content) {
      if (isRecord(part) && typeof part.text === "string") {
        textParts.push(part.text);
      }
    }
    if (textParts.length > 0) {
      return textParts.join("");
    }
  }
  throw new Error("OpenRouter response did not contain text content");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeFailureReason(error: unknown): string {
  if (!(error instanceof Error)) {
    return "unknown failure";
  }
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return "request timed out";
  }
  if (error.name === "ZodError") {
    return "model response failed schema validation";
  }
  if (error instanceof SyntaxError) {
    return "model response was not valid JSON";
  }
  if (error.message === "OpenRouter is not configured") {
    return error.message;
  }
  if (
    error.message === "OpenRouter returned an invalid response" ||
    error.message === "OpenRouter response did not contain a message" ||
    error.message === "OpenRouter response did not contain text content" ||
    error.message === "OpenRouter response did not contain a stream" ||
    error.message === "OpenRouter returned an invalid stream event" ||
    error.message === "OpenRouter stream did not contain text content"
  ) {
    return error.message;
  }

  const httpFailure = /^OpenRouter returned HTTP (\d{3})$/.exec(error.message);
  if (httpFailure) {
    return `OpenRouter returned HTTP ${httpFailure[1]}`;
  }
  if (error.name === "TypeError") {
    return "network request failed";
  }
  return error.name;
}

function isRetryableFailure(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    error.name === "SyntaxError" ||
    error.name === "ZodError" ||
    error.name === "TypeError"
  ) {
    return true;
  }
  if (
    error.message === "OpenRouter stream did not contain text content" ||
    error.message === "OpenRouter response did not contain text content" ||
    error.message === "OpenRouter returned an invalid stream event"
  ) {
    return true;
  }

  const httpFailure = /^OpenRouter returned HTTP (\d{3})$/.exec(error.message);
  if (!httpFailure) {
    return false;
  }

  const status = Number(httpFailure[1]);
  return status === 408 || status === 429 || status === 499 || status >= 500;
}

export async function analyzeText(
  text: string,
  modelCall: (input: string) => Promise<unknown> = requestOpenRouterAnalysis,
): Promise<ProcessedAnalysis> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const analysis = analysisSchema.parse(await modelCall(text));
      return processAnalysis(text, analysis, false);
    } catch (error) {
      const reason = safeFailureReason(error);
      if (attempt === 0 && isRetryableFailure(error)) {
        console.warn(`AI analysis failed (${reason}); retrying once.`);
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }

      console.error(`AI analysis failed; using deterministic fallback (${reason}).`);
      return processAnalysis(text, buildFallbackAnalysis(text), true);
    }
  }

  throw new Error("Analyzer retry loop exited unexpectedly");
}
