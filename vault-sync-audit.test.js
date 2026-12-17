import test from "node:test";
import assert from "node:assert/strict";
import { auditSnapshotAgainstRevisions } from "./vault-sync-audit.js";

const noteId = "a1234567-1234-4234-8234-123456789abc";
const folderId = "b1234567-1234-4234-8234-123456789abc";

test("snapshot audit accepts entities at or beyond their durable revisions", () => {
  const result = auditSnapshotAgainstRevisions({
    notes: [{ id: noteId, updatedAt: 20 }],
    folders: [{ id: folderId, updatedAt: 30 }]
  }, [
    { entityKey: "note:" + noteId, revision: { updatedAt: 20 }, tombstone: false },
    { entityKey: "folder:" + folderId, revision: { updatedAt: 25 }, tombstone: false }
  ]);
  assert.equal(result.consistent, true);
  assert.equal(result.checked, 2);
  assert.deepEqual(result.mismatches, []);
});

test("snapshot audit detects a missing or older entity after its cursor was acknowledged", () => {
  const result = auditSnapshotAgainstRevisions({
    notes: [{ id: noteId, updatedAt: 10 }],
    folders: []
  }, [
    { entityKey: "note:" + noteId, revision: { updatedAt: 20 }, tombstone: false },
    { entityKey: "folder:" + folderId, revision: { updatedAt: 15 }, tombstone: false }
  ]);
  assert.equal(result.consistent, false);
  assert.deepEqual(result.mismatches.map(item => item.reason), [
    "snapshot-revision-behind", "entity-missing"
  ]);
});

test("snapshot audit validates tombstones without rejecting a newer recreation", () => {
  const result = auditSnapshotAgainstRevisions({
    notes: [{ id: noteId, updatedAt: 30 }], folders: []
  }, [
    { entityKey: "note:" + noteId, revision: { updatedAt: 20 }, tombstone: true }
  ]);
  assert.equal(result.consistent, true);
  const stale = auditSnapshotAgainstRevisions({
    notes: [{ id: noteId, updatedAt: 20 }], folders: []
  }, [
    { entityKey: "note:" + noteId, revision: { updatedAt: 20 }, tombstone: true }
  ]);
  assert.equal(stale.consistent, false);
  assert.equal(stale.mismatches[0].reason, "tombstone-not-reflected");
});
