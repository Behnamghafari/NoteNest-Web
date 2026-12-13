import test from "node:test";
import assert from "node:assert/strict";
import { GOOGLE_DRIVE_SCOPES } from "./drive-config.js";

test("requests only the limited Drive file scope, not full or read-only Drive access", () => {
  const scopes = new Set(GOOGLE_DRIVE_SCOPES.split(/\s+/));
  assert.equal(scopes.has("https://www.googleapis.com/auth/drive.file"), true);
  assert.equal(scopes.has("https://www.googleapis.com/auth/drive.readonly"), false);
  assert.equal(scopes.has("https://www.googleapis.com/auth/drive"), false);
  assert.equal(scopes.has("openid"), true);
  assert.equal(scopes.has("profile"), true);
  assert.equal(scopes.has("email"), true);
});
