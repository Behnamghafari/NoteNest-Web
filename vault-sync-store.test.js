import test from "node:test";
import assert from "node:assert/strict";
import { makeEntityRevisionKey, validateSequenceRange, syncDatabaseName } from "./vault-sync-store.js";

test("sequence ranges are positive, ordered and inclusive", () => {
  assert.equal(validateSequenceRange(1, 1), 1);
  assert.equal(validateSequenceRange(4, 8), 5);
  assert.throws(() => validateSequenceRange(0, 1), /positive/);
  assert.throws(() => validateSequenceRange(5, 4), /range/);
  assert.throws(() => validateSequenceRange(1, Number.MAX_SAFE_INTEGER + 1), /positive/);
});

test("revision keys are stable and type-scoped", () => {
  const id = "A1234567-1234-4234-8234-123456789abc";
  assert.equal(makeEntityRevisionKey("note", id), "note:a1234567-1234-4234-8234-123456789abc");
  assert.notEqual(makeEntityRevisionKey("note", id), makeEntityRevisionKey("folder", id));
  assert.throws(() => makeEntityRevisionKey("task", id), /Unsupported/);
  assert.throws(() => makeEntityRevisionKey("note", "bad-id"), /Invalid/);
});


test("sync database names are isolated by account namespace", () => {
  assert.notEqual(syncDatabaseName("account-a"), syncDatabaseName("account-b"));
  assert.equal(syncDatabaseName("ABC123"), "notenest.web.sync.v1.abc123");
  assert.throws(() => syncDatabaseName("../shared"), /namespace/);
});
