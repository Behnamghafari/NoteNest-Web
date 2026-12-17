import test from "node:test";
import assert from "node:assert/strict";
import { decideNotesSyncDirection } from "./vault-sync-guard.js";

test("publishes local changes only when Drive matches the acknowledged checkpoint", () => {
  assert.deepEqual(decideNotesSyncDirection({
    outboxCount: 0, localChangeCount: 2,
    remoteSnapshotChanged: false, pendingRemoteBatchCount: 0
  }), { action: "publish-local", reason: "local-only-changes" });
});

test("pulls remote changes when the local snapshot has no unacknowledged edits", () => {
  assert.deepEqual(decideNotesSyncDirection({
    outboxCount: 0, localChangeCount: 0,
    remoteSnapshotChanged: true, pendingRemoteBatchCount: 4
  }), { action: "pull-remote", reason: "no-local-changes" });
});

test("stops rather than publishing across a changed remote snapshot or pending remote batches", () => {
  for (const input of [
    { remoteSnapshotChanged: true, pendingRemoteBatchCount: 0 },
    { remoteSnapshotChanged: false, pendingRemoteBatchCount: 1 }
  ]) {
    assert.deepEqual(decideNotesSyncDirection({
      outboxCount: 0, localChangeCount: 1, ...input
    }), { action: "stop", reason: "remote-changes" });
  }
});

test("stops when an old durable outbox entry exists", () => {
  assert.deepEqual(decideNotesSyncDirection({
    outboxCount: 1, localChangeCount: 0,
    remoteSnapshotChanged: false, pendingRemoteBatchCount: 0
  }), { action: "stop", reason: "pending-outbox" });
});

test("rejects malformed readiness counts", () => {
  assert.throws(() => decideNotesSyncDirection({
    outboxCount: -1, localChangeCount: 0,
    remoteSnapshotChanged: false, pendingRemoteBatchCount: 0
  }), /non-negative/);
});
