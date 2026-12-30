import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { Request } from "express";

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
}

const usersByEmail = new Map<string, AuthUser>();
const sessions = new Map<string, string>();

const DEMO_EMAIL = "demo@briefready.app";
const DEMO_PASSWORD = "demo1234";

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function hashPassword(password: string, salt = randomBytes(16).toString("hex")): string {
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function toPublicUser(user: AuthUser): PublicUser {
  return { id: user.id, name: user.name, email: user.email };
}

function seedDemoUser(): void {
  if (usersByEmail.has(DEMO_EMAIL)) return;
  const demo: AuthUser = {
    id: "user-demo",
    name: "Demo User",
    email: DEMO_EMAIL,
    passwordHash: hashPassword(DEMO_PASSWORD),
    createdAt: new Date().toISOString(),
  };
  usersByEmail.set(DEMO_EMAIL, demo);
}

seedDemoUser();

function createSession(userId: string): string {
  const token = randomBytes(32).toString("base64url");
  sessions.set(token, userId);
  return token;
}

export type AuthResult =
  | { ok: true; token: string; user: PublicUser }
  | { ok: false; code: "EMAIL_TAKEN" | "INVALID_CREDENTIALS" };

export function registerUser(name: string, email: string, password: string): AuthResult {
  const normalized = normalizeEmail(email);
  if (usersByEmail.has(normalized)) {
    return { ok: false, code: "EMAIL_TAKEN" };
  }
  const user: AuthUser = {
    id: `user-${randomUUID()}`,
    name: name.trim(),
    email: normalized,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
  };
  usersByEmail.set(normalized, user);
  return { ok: true, token: createSession(user.id), user: toPublicUser(user) };
}

export function loginUser(email: string, password: string): AuthResult {
  const user = usersByEmail.get(normalizeEmail(email));
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return { ok: false, code: "INVALID_CREDENTIALS" };
  }
  return { ok: true, token: createSession(user.id), user: toPublicUser(user) };
}

export function logoutToken(token: string): void {
  sessions.delete(token);
}

export function getSessionToken(req: Request): string | null {
  const authorization = req.header("authorization");
  const match = authorization ? /^Bearer ([^\s]+)$/i.exec(authorization) : null;
  return match ? match[1]! : null;
}

export function getUserByToken(token: string): PublicUser | null {
  const userId = sessions.get(token);
  if (!userId) return null;
  const user = [...usersByEmail.values()].find((candidate) => candidate.id === userId);
  return user ? toPublicUser(user) : null;
}

export function getSessionUser(req: Request): PublicUser | null {
  const token = getSessionToken(req);
  return token ? getUserByToken(token) : null;
}
