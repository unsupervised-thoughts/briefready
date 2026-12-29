import assert from "node:assert/strict";
import test from "node:test";
import { hashAccessToken } from "./accessToken";

test("anonymous access tokens are represented by one-way hashes", () => {
  const token = "sample-anonymous-token";
  const hash = hashAccessToken(token);

  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, token);
  assert.equal(hashAccessToken(token), hash);
});
