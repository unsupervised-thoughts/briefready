import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import "dotenv/config";
import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import { analyzeText, MAX_REQUEST_LENGTH } from "./analyzer";
import {
  getSessionToken,
  getSessionUser,
  getUserByToken,
  loginUser,
  logoutToken,
  registerUser,
} from "./auth";
import { createBriefRouter } from "./briefRoutes";
import { SAMPLE_TASKS } from "./dashboard";
import { saveBrief } from "./firestore";

const app = express();
app.use(express.json({ limit: "1mb" }));

// Allow the local static frontend on another port to call this API.
app.use((req, res, next) => {
  const origin = req.header("origin");
  if (origin && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
  }
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

const analyzeRequestSchema = z.object({
  text: z.string(),
  redacted: z.boolean(),
}).strict();

const registerSchema = z.object({
  name: z.string().trim().min(2, "Enter your name.").max(80),
  email: z.string().trim().email("Enter a valid email address.").max(254),
  password: z.string().min(8, "Use at least 8 characters for the password.").max(200),
}).strict();

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
}).strict();

app.get("/api/v1/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.post("/api/v1/auth/register", (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    sendApiError(res, 400, "INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Check the account details.");
    return;
  }
  const result = registerUser(parsed.data.name, parsed.data.email, parsed.data.password);
  if (!result.ok) {
    sendApiError(res, 409, result.code, "An account with this email already exists. Sign in instead.");
    return;
  }
  res.status(201).json({ token: result.token, user: result.user });
});

app.post("/api/v1/auth/login", (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    sendApiError(res, 400, "INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Check the sign-in details.");
    return;
  }
  const result = loginUser(parsed.data.email, parsed.data.password);
  if (!result.ok) {
    sendApiError(res, 401, result.code, "Email or password is not correct.");
    return;
  }
  res.json({ token: result.token, user: result.user });
});

app.get("/api/v1/auth/me", (req, res) => {
  const token = getSessionToken(req);
  const user = token ? getUserByToken(token) : null;
  if (!user) {
    sendApiError(res, 401, "UNAUTHORIZED", "Sign in to continue.");
    return;
  }
  res.json({ user });
});

app.post("/api/v1/auth/logout", (req, res) => {
  const token = getSessionToken(req);
  if (token) logoutToken(token);
  res.json({ ok: true });
});

app.get("/api/v1/dashboard", (req, res) => {
  const user = getSessionUser(req);
  if (!user) {
    sendApiError(res, 401, "UNAUTHORIZED", "Sign in to open the dashboard.");
    return;
  }
  res.json({ user, tasks: SAMPLE_TASKS });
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
    redacted,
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

// Serve the single-file frontend from the same server in local development.
const frontendDir = [
  path.resolve(process.cwd(), "../frontend"),
  path.resolve(process.cwd(), "frontend"),
  path.resolve(__dirname, "../frontend"),
  path.resolve(__dirname, "../../frontend"),
].find((candidate) => existsSync(path.join(candidate, "briefready.html")));

if (frontendDir) {
  app.use(express.static(frontendDir));
  app.get("/", (_req, res) => {
    res.sendFile("briefready.html", { root: path.resolve(frontendDir) }, (error) => {
      if (error) {
        console.error("Failed to serve frontend:", error);
        if (!res.headersSent) res.status(500).end();
      }
    });
  });
}

const port = Number(process.env.PORT || 3001);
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

app.listen(port, "127.0.0.1", () => {
  const storageMode = process.env.FIRESTORE_PROJECT_ID || process.env.FIRESTORE_EMULATOR_HOST
    ? "Firestore"
    : "in-memory demo store";
  console.log(`Backend listening on http://127.0.0.1:${port} (${storageMode})`);
});

function sendApiError(res: express.Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

function readErrorField(error: unknown, field: string): unknown {
  if (typeof error !== "object" || error === null || !(field in error)) {
    return undefined;
  }
  return Reflect.get(error, field);
}
