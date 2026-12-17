import test from "node:test";
import assert from "node:assert/strict";
import { replayRemoteBatches } from "./vault-sync-replay.js";
import { syncNamespaceForAccount } from "./sync-namespace.js";

function batch(deviceId, firstSequence, revisions = []) {
  const changes = revisions.map((revision, index) => ({
    changeId: revision.changeId,
    entitySyncId: revision.entitySyncId,
    entityType: "note",
    operation: revision.operation || "upsert",
    revision: { ...revision, deviceId },
    payload: revision.operation === "delete" ? null : {
      syncId: revision.entitySyncId, updatedAt: revision.updatedAt
    },
    sequence: firstSequence + index
  }));
  return {
    deviceId, batchId: "batch-" + deviceId + "-" + firstSequence,
    firstSequence, lastSequence: firstSequence + changes.length - 1, changes
  };
}

function fakeStore(initial = {}) {
  const cursors = new Map(Object.entries(initial.cursors || {}).map(([k, v]) => [k, v]));
  const applied = new Map();
  const revisions = new Map();
  return {
    async getCursor(deviceId) { return cursors.get(deviceId) || { deviceId, nextSequence: 1 }; },
    async getRevisionRecord(key) { return revisions.get(key) || null; },
    async commitRemoteBatch({ deviceId, batchId, firstSequence, lastSequence, revisions: updates = [] }) {
      if (applied.has(batchId)) return { status: "duplicate", nextSequence: applied.get(batchId) + 1 };
      const expected = (cursors.get(deviceId) || { nextSequence: 1 }).nextSequence;
      assert.equal(firstSequence, expected);
      updates.forEach(item => revisions.set(item.entityKey, item));
      applied.set(batchId, lastSequence);
      cursors.set(deviceId, { deviceId, nextSequence: lastSequence + 1 });
      return { status: "applied", nextSequence: lastSequence + 1 };
    }
  };
}

const uuid = "a1234567-1234-4234-8234-123456789abc";
const rev = (changeId, updatedAt, operation) => ({
  changeId, entitySyncId: uuid, updatedAt, operation
});

test("replay advances durable cursor and skips already consumed batches", async () => {
  const store = fakeStore();
  const seen = [];
  let saves = 0;
  const first = batch("device-a", 1, [rev("change-1", 10)]);
  const result = await replayRemoteBatches({
    batches: [first], store,
    applyChange: async change => seen.push(change.changeId),
    persistState: async () => { saves++; }
  });
  assert.equal(result.appliedBatches, 1);
  assert.deepEqual(seen, ["change-1"]);
  assert.equal(saves, 1);
  const again = await replayRemoteBatches({
    batches: [first], store,
    applyChange: async change => seen.push(change.changeId),
    persistState: async () => { saves++; }
  });
  assert.equal(again.skippedBatches, 1);
  assert.deepEqual(seen, ["change-1"]);
  assert.equal(saves, 1);
});


test("replay applies folders from later device batches before dependent notes", async () => {
  const store = fakeStore();
  const folderId = "b1234567-1234-4234-8234-123456789abc";
  const noteId = "c1234567-1234-4234-8234-123456789abc";
  const folderDevice = "device-z";
  const noteDevice = "device-a";
  const folderChangeId = "d1234567-1234-4234-8234-123456789abc";
  const noteChangeId = "e1234567-1234-4234-8234-123456789abc";
  const folderBatch = {
    deviceId: folderDevice, batchId: "folder-batch", firstSequence: 1, lastSequence: 1,
    changes: [{
      changeId: folderChangeId, sequence: 1, entityType: "folder", entitySyncId: folderId,
      operation: "upsert", revision: { updatedAt: 10, deviceId: folderDevice, changeId: folderChangeId },
      payload: { syncId: folderId, name: "پوشه", parentSyncId: null, createdAt: 1, updatedAt: 10 }
    }]
  };
  const noteBatch = {
    deviceId: noteDevice, batchId: "note-batch", firstSequence: 1, lastSequence: 1,
    changes: [{
      changeId: noteChangeId, sequence: 1, entityType: "note", entitySyncId: noteId,
      operation: "upsert", revision: { updatedAt: 20, deviceId: noteDevice, changeId: noteChangeId },
      payload: { syncId: noteId, title: "یادداشت", content: "", folderSyncId: folderId,
        isFavorite: false, createdAt: 2, updatedAt: 20 }
    }]
  };
  const state = { folders: new Set(), notes: [] };
  let saves = 0;
  const result = await replayRemoteBatches({
    batches: [noteBatch, folderBatch],
    store,
    applyChange: async change => {
      if (change.entityType === "folder") state.folders.add(change.entitySyncId);
      else {
        assert.equal(state.folders.has(change.payload.folderSyncId), true);
        state.notes.push(change.entitySyncId);
      }
    },
    persistState: async () => {
      saves++;
      assert.equal(state.folders.has(folderId), true);
      assert.equal(state.notes.includes(noteId), true);
    }
  });
  assert.equal(result.appliedBatches, 2);
  assert.equal(result.appliedChanges, 2);
  assert.equal(saves, 1);
});

test("replay rejects sequence gaps and overlaps", async () => {
  await assert.rejects(() => replayRemoteBatches({
    batches: [batch("device-a", 2, [rev("change-2", 20)])],
    store: fakeStore(), applyChange: async () => {}, persistState: async () => {}
  }), /Gap/);
  await assert.rejects(() => replayRemoteBatches({
    batches: [batch("device-a", 1, [rev("change-1", 10), rev("change-2", 20)])],
    store: fakeStore({ cursors: { "device-a": { deviceId: "device-a", nextSequence: 2 } } }),
    applyChange: async () => {}, persistState: async () => {}
  }), /Overlapping/);
});

test("replay persists newer revisions and tombstones, ignores stale revisions", async () => {
  const store = fakeStore();
  const seen = [];
  const entityKey = "note:" + uuid;
  await store.commitRemoteBatch({
    deviceId: "device-a", batchId: "old", firstSequence: 1, lastSequence: 1,
    revisions: [{ entityKey, revision: { updatedAt: 20, deviceId: "device-a", changeId: "newer" }, tombstone: true }]
  });
  const result = await replayRemoteBatches({
    batches: [batch("device-b", 1, [rev("older", 10), rev("newer2", 30, "delete")])],
    store,
    applyChange: async change => seen.push(change.changeId),
    persistState: async () => {}
  });
  assert.deepEqual(seen, ["newer2"]);
  assert.equal(result.ignoredChanges, 1);
});

test("failed encrypted snapshot persistence does not advance the remote cursor", async () => {
  const store = fakeStore();
  const first = batch("device-a", 1, [rev("change-1", 10)]);
  await assert.rejects(() => replayRemoteBatches({
    batches: [first],
    store,
    applyChange: async () => {},
    persistState: async () => { throw new Error("storage quota"); }
  }), /storage quota/);
  assert.deepEqual(await store.getCursor("device-a"), { deviceId: "device-a", nextSequence: 1 });
});

test("partial cursor commit keeps all winning revisions durable for retry", async () => {
  const store = fakeStore();
  const originalCommit = store.commitRemoteBatch.bind(store);
  let commitCount = 0;
  store.commitRemoteBatch = async args => {
    commitCount++;
    if (commitCount === 2) throw new Error("simulated second cursor commit failure");
    return originalCommit(args);
  };
  const firstId = "f1234567-1234-4234-8234-123456789abc";
  const secondId = "01234567-1234-4234-8234-123456789abc";
  const first = batch("device-a", 1, [{ ...rev("first", 10), entitySyncId: firstId }]);
  const second = batch("device-b", 1, [{ ...rev("second", 20), entitySyncId: secondId }]);
  const seen = [];
  const persistState = async () => {};
  await assert.rejects(() => replayRemoteBatches({
    batches: [first, second], store,
    applyChange: async change => seen.push(change.changeId),
    persistState
  }), /simulated second cursor commit failure/);

  assert.deepEqual(await store.getCursor("device-a"), { deviceId: "device-a", nextSequence: 2 });
  assert.deepEqual(await store.getCursor("device-b"), { deviceId: "device-b", nextSequence: 1 });
  assert.equal((await store.getRevisionRecord("note:" + firstId))?.revision?.changeId, "first");
  assert.equal((await store.getRevisionRecord("note:" + secondId))?.revision?.changeId, "second");

  const retry = await replayRemoteBatches({
    batches: [first, second], store,
    applyChange: async change => seen.push(change.changeId),
    persistState
  });
  assert.equal(retry.appliedChanges, 0);
  assert.equal(retry.appliedBatches, 1);
  assert.deepEqual(seen, ["first", "second"]);
  assert.deepEqual(await store.getCursor("device-b"), { deviceId: "device-b", nextSequence: 2 });
});

test("incremental batch selection skips local and already-acknowledged files", async () => {
  const { selectPendingBatchFiles } = await import("./vault-sync-replay.js");
  const cursors = new Map([
    ["remote-a", { deviceId:"remote-a", nextSequence:5 }],
    ["remote-b", { deviceId:"remote-b", nextSequence:2 }]
  ]);
  const files = [
    { deviceId:"local", first:1, last:20 },
    { deviceId:"remote-a", first:1, last:4 },
    { deviceId:"remote-a", first:5, last:7 },
    { deviceId:"remote-b", first:1, last:1 },
    { deviceId:"remote-b", first:2, last:2 },
    { deviceId:"new-device", first:1, last:1 }
  ];
  assert.deepEqual(
    selectPendingBatchFiles(files, cursors, "local"),
    [files[2], files[4], files[5]]
  );
});


test("an unowned legacy sync namespace is never claimed by the first connected account", () => {
  assert.equal(syncNamespaceForAccount("account-a", null), "account-a");
  assert.equal(syncNamespaceForAccount("account-b", ""), "account-b");
  assert.equal(syncNamespaceForAccount("account-a", "account-a"), "default");
  assert.equal(syncNamespaceForAccount("account-b", "account-a"), "account-b");
  assert.equal(syncNamespaceForAccount(null, null), "unbound");
});
