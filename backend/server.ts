import { randomBytes, randomUUID } from "node:crypto";
import "dotenv/config";
import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import { analyzeText, MAX_REQUEST_LENGTH } from "./analyzer";
import { createBriefRouter } from "./briefRoutes";
import { saveBrief } from "./firestore";

const app = express();
app.use(express.json({ limit: "1mb" }));

const analyzeRequestSchema = z.object({
  text: z.string(),
  redacted: z.boolean(),
}).strict();

app.get("/api/v1/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.post("/api/v1/analyze", async (req, res) => {
  const parsed = analyzeRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: "INVALID_REQUEST",
        message: "Request must contain text and a redacted boolean.",
      },
    });
    return;
  }

  const { text, redacted } = parsed.data;
  if (text.trim().length === 0) {
    res.status(400).json({
      error: { code: "TEXT_EMPTY", message: "Paste a request first." },
    });
    return;
  }
  if (text.length > MAX_REQUEST_LENGTH) {
    res.status(413).json({
      error: { code: "TEXT_TOO_LONG", message: "The request text is too long." },
    });
    return;
  }

  const briefId = randomUUID();
  const accessToken = randomBytes(32).toString("base64url");
  const analysis = await analyzeText(text);
  const response = {
    briefId,
    accessToken,
    version: 1,
    sourceText: text,
    ...analysis,
  };

  try {
    await saveBrief({
      briefId,
      accessToken,
      version: response.version,
      sourceText: text,
      redacted,
      analysis,
    });
  } catch (error) {
    console.error(
      "Failed to save brief to Firestore:",
      error instanceof Error ? error.message : "Unknown error",
    );
    res.status(500).json({
      error: {
        code: "SERVER_ERROR",
        message: "The brief could not be saved. Please try again.",
      },
    });
    return;
  }

  res.status(200).json(response);
});

app.use("/api/v1/briefs", createBriefRouter());

const port = Number(process.env.PORT ?? 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (readErrorField(error, "status") === 413 || readErrorField(error, "type") === "entity.too.large") {
    res.status(413).json({
      error: { code: "TEXT_TOO_LONG", message: "The request body is too large." },
    });
    return;
  }

  if (readErrorField(error, "type") === "entity.parse.failed") {
    res.status(400).json({
      error: { code: "INVALID_REQUEST", message: "Request body must be valid JSON." },
    });
    return;
  }

  console.error(
    "Unhandled request error:",
    error instanceof Error ? error.message : "Unknown error",
  );
  res.status(500).json({
    error: { code: "SERVER_ERROR", message: "An unexpected server error occurred." },
  });
};

app.use(errorHandler);

app.listen(port, () => {
  console.log(`Backend listening on port ${port}`);
});

function readErrorField(error: unknown, field: string): unknown {
  if (typeof error !== "object" || error === null || !(field in error)) {
    return undefined;
  }
  return Reflect.get(error, field);
}
