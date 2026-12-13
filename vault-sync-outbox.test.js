import test from "node:test";
import assert from "node:assert/strict";
import { prepareEncryptedOutboxBatch, prepareSnapshotOutboxBatch, prepareSnapshotOutboxBatches, publishPendingOutbox } from "./vault-sync-outbox.js";

const deviceId = "123e4567-e89b-42d3-a456-426614174000";
const key = new Uint8Array(32);
const makeStore = () => {
  let next = 1;
  const rows = [];
  const meta = new Map();
  return {
    rows, meta,
    async setMetaValue(key, value) { meta.set(key, value); },
    async getMetaValue(key) { return meta.get(key) ?? null; },
    async reserveOutboxSequences(count) {
      const firstSequence = next; next += count;
      return { firstSequence, lastSequence: next - 1 };
    },
    async enqueueOutboxBatch(row) { rows.push(row); },
    async rollbackOutboxSequences({ firstSequence, lastSequence }) {
      if (next !== lastSequence + 1 || rows.some(row => row.firstSequence >= firstSequence)) return false;
      next = firstSequence; return true;
    },
    async listOutboxBatches() { return [...rows].sort((a,b)=>a.firstSequence-b.firstSequence); },
    async removeOutboxBatch(first, id) {
      const index = rows.findIndex(row => row.firstSequence === first && row.batchId === id);
      if (index < 0) return false;
      rows.splice(index, 1); return true;
    }
  };
};
const change = {
  entityType: "note", operation: "upsert",
  entitySyncId: "123e4567-e89b-42d3-a456-426614174001",
  payload: { syncId: "123e4567-e89b-42d3-a456-426614174001", title: "Shared", content: "Body",
    isFavorite: false, folderSyncId: null, createdAt: 10, updatedAt: 20 }
};
const ids = [
 "123e4567-e89b-42d3-a456-426614174010",
 "123e4567-e89b-42d3-a456-426614174011",
 "123e4567-e89b-42d3-a456-426614174012"
];

test("prepares a contiguous encrypted outbox batch with device-owned revisions", async () => {
  const store = makeStore();
  let encoded;
  const result = await prepareEncryptedOutboxBatch({
    store, deviceId, changes: [change], vaultKey: key, now: 50,
    randomUUID: () => ids.shift(),
    encode: async (batch, passedKey) => { encoded = batch; assert.equal(passedKey, key); return new Uint8Array([9,8,7]); }
  });
  assert.equal(encoded.firstSequence, 1);
  assert.equal(encoded.lastSequence, 1);
  assert.equal(encoded.changes[0].revision.deviceId, deviceId);
  assert.equal(store.rows.length, 1);
  assert.deepEqual(result.encryptedDocument, new Uint8Array([9,8,7]));
});

test("rejects empty or oversized changes before reserving sequences", async () => {
  const store = makeStore();
  await assert.rejects(() => prepareEncryptedOutboxBatch({
    store, deviceId, changes: [], vaultKey: key
  }), /between 1 and 500/);
  assert.equal(store.rows.length, 0);
});

test("publishes in sequence order and removes only acknowledged batches", async () => {
  const store = makeStore();
  const batch = {
    protocolVersion: 1, batchId: ids[1], deviceId, firstSequence: 1, lastSequence: 1,
    createdAt: 50, changes: [{ ...change, changeId: ids[2], sequence: 1,
      revision: { updatedAt: 20, deviceId, changeId: ids[2] } }]
  };
  store.rows.push({ firstSequence: 1, lastSequence: 1, batchId: batch.batchId,
    deviceId, encryptedDocument: new Uint8Array([1]), createdAt: 50 });
  const calls = [];
  const results = await publishPendingOutbox({
    store, folderId: "folder", vaultKey: key, getAccessToken: () => "test-active-token",
    decode: async () => batch,
    driveStore: {
      async findEncryptedSyncBatch(token, folder, name) { calls.push(["find", folder, name]); return []; },
      async uploadEncryptedSyncBatch(token, folder, name, bytes) {
        calls.push(["upload", folder, name, bytes.byteLength]); return { id: "remote", name };
      }
    }
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "published");
  assert.equal(store.rows.length, 0);
  assert.equal(calls.length, 2);
});

test("keeps the outbox entry when Drive publication fails", async () => {
  const store = makeStore();
  const batch = {
    protocolVersion: 1, batchId: ids[1], deviceId, firstSequence: 1, lastSequence: 1,
    createdAt: 50, changes: [{ ...change, changeId: ids[2], sequence: 1,
      revision: { updatedAt: 20, deviceId, changeId: ids[2] } }]
  };
  store.rows.push({ firstSequence: 1, lastSequence: 1, batchId: batch.batchId,
    deviceId, encryptedDocument: new Uint8Array([1]), createdAt: 50 });
  await assert.rejects(() => publishPendingOutbox({
    store, folderId: "folder", vaultKey: key, getAccessToken: () => "test-active-token", decode: async () => batch,
    driveStore: { async findEncryptedSyncBatch() { throw new Error("offline"); } }
  }), /offline/);
  assert.equal(store.rows.length, 1);
});

test("rolls back a reserved sequence range when encryption fails", async () => {
  const store = makeStore();
  await assert.rejects(() => prepareEncryptedOutboxBatch({
    store, deviceId, changes: [change], vaultKey: key, now: 50,
    randomUUID: (() => { const values = ["123e4567-e89b-42d3-a456-426614174020", "123e4567-e89b-42d3-a456-426614174021"]; let index = 0; return () => values[index++]; })(),
    encode: async () => { throw new Error("crypto failed"); }
  }), /crypto failed/);
  const next = await store.reserveOutboxSequences(1);
  assert.deepEqual(next, { firstSequence: 1, lastSequence: 1 });
  assert.equal(store.rows.length, 0);
});

test("refuses publication when no active Google session provider is supplied", async () => {
  const store = makeStore();
  await assert.rejects(() => publishPendingOutbox({
    store, folderId: "folder", vaultKey: key,
    driveStore: {}
  }), /dependencies are incomplete/);
});

test("builds and encrypts a batch from shared snapshot differences", async () => {
  const store = makeStore();
  const previous = { folders: [], notes: [] };
  const current = { folders: [], notes: [{
    syncId: change.entitySyncId, title: "Shared", content: "Body",
    folderSyncId: null, isFavorite: false, createdAt: 10, updatedAt: 20
  }] };
  const generated = [
    "123e4567-e89b-42d3-a456-426614174030",
    "123e4567-e89b-42d3-a456-426614174031"
  ];
  let encoded;
  const result = await prepareSnapshotOutboxBatch({
    store, deviceId, previousSnapshot: previous, currentSnapshot: current,
    vaultKey: key, now: 50,
    randomUUID: (() => { let i=0; return () => generated[i++]; })(),
    encode: async (batch, passedKey) => {
      encoded = batch; assert.equal(passedKey, key); return new Uint8Array([5,4,3]);
    }
  });
  assert.equal(result.status, "queued");
  assert.equal(result.changes, 1);
  assert.equal(encoded.changes[0].entitySyncId, change.entitySyncId);
  assert.equal(encoded.changes[0].revision.deviceId, deviceId);
  assert.equal(store.rows.length, 1);
});

test("does not reserve sequences when shared snapshots are unchanged", async () => {
  const store = makeStore();
  const snapshot = { folders: [], notes: [] };
  const result = await prepareSnapshotOutboxBatch({
    store, deviceId, previousSnapshot: snapshot, currentSnapshot: snapshot,
    vaultKey: key
  });
  assert.equal(result.status, "unchanged");
  assert.equal(store.rows.length, 0);
});


test("acknowledged encrypted checkpoint is persisted before its outbox row is removed", async () => {
  const store = makeStore();
  const checkpointAfter = new Uint8Array([7, 7, 7]);
  const batch = {
    protocolVersion: 1, batchId: ids[1], deviceId, firstSequence: 1, lastSequence: 1,
    createdAt: 50, changes: [{ ...change, changeId: ids[2], sequence: 1,
      revision: { updatedAt: 20, deviceId, changeId: ids[2] } }]
  };
  store.rows.push({ firstSequence: 1, lastSequence: 1, batchId: batch.batchId,
    deviceId, encryptedDocument: new Uint8Array([1]), checkpointAfter, createdAt: 50 });
  await publishPendingOutbox({
    store, folderId: "folder", vaultKey: key, getAccessToken: () => "test-active-token",
    decode: async () => batch,
    driveStore: {
      async findEncryptedSyncBatch() { return []; },
      async uploadEncryptedSyncBatch(token, folder, name) { return { id: "remote", name }; }
    }
  });
  assert.deepEqual(await store.getMetaValue("acknowledgedSnapshot"), checkpointAfter);
  assert.equal(store.rows.length, 0);
});

test("large shared diffs split into ordered batches with intermediate checkpoints", async () => {
  const store = makeStore();
  const uuidFor = n => "123e4567-e89b-42d3-a456-" + String(n).padStart(12, "0");
  const notes = Array.from({length:501},(_,i)=>({
    syncId:uuidFor(i+1000),title:"Note "+i,content:"Body",folderSyncId:null,
    isFavorite:false,createdAt:1,updatedAt:2
  }));
  let idIndex=1, checkpointCount=0;
  const result = await prepareSnapshotOutboxBatches({
    store,deviceId,previousSnapshot:{schemaVersion:1,exportedAt:1,folders:[],notes:[]},
    currentSnapshot:{schemaVersion:1,exportedAt:2,folders:[],notes},vaultKey:key,now:50,
    randomUUID:()=>uuidFor(idIndex++),
    encryptCheckpoint:async snapshot=>{checkpointCount++;return new TextEncoder().encode(String(snapshot.notes.length));},
    encode:async()=>new Uint8Array([9])
  });
  assert.equal(result.status,"queued");
  assert.equal(result.changes,501);
  assert.equal(result.batches.length,2);
  assert.deepEqual(store.rows.map(row=>[row.firstSequence,row.lastSequence]),[[1,500],[501,501]]);
  assert.deepEqual(store.rows.map(row=>new TextDecoder().decode(row.checkpointAfter)),["500","501"]);
  assert.equal(checkpointCount,2);
});
