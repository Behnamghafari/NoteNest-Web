import test from "node:test";
import assert from "node:assert/strict";
import {
  createSyncBatchFileName, parseSyncBatchFileName, selectValidSyncBatchFiles, publishEncryptedSyncBatch
} from "./vault-sync-drive.js";

const deviceId = "123e4567-e89b-42d3-a456-426614174000";
const batch = {
  protocolVersion: 1, batchId: "123e4567-e89b-42d3-a456-426614174001",
  deviceId, firstSequence: 4, lastSequence: 5, createdAt: 100,
  changes: [{ sequence: 4 }, { sequence: 5 }]
};
const bytes = new Uint8Array([1, 2, 3]);
const decode = async value => value.batch || batch;

test("uses Android's deterministic immutable batch filename", () => {
  const name = "notenest-sync-v1-" + deviceId + "-4-5.json";
  assert.equal(createSyncBatchFileName(deviceId.toUpperCase(), 4, 5), name);
  assert.deepEqual(parseSyncBatchFileName(name), {
    deviceId, firstSequence: 4, lastSequence: 5
  });
  assert.equal(parseSyncBatchFileName("other-file.json"), null);
});

test("keeps valid Notes batches and ignores unrelated or malformed prefix files", () => {
  const validName = createSyncBatchFileName(deviceId, 4, 5);
  const result = selectValidSyncBatchFiles([
    { id: "valid", name: validName },
    { id: "bad", name: "notenest-sync-v1-not-a-valid-batch.json" },
    { id: "unrelated", name: "notes-export.json" },
    { id: "", name: validName }
  ]);
  assert.equal(result.validFiles.length, 1);
  assert.equal(result.validFiles[0].file.id, "valid");
  assert.equal(result.validFiles[0].deviceId, deviceId);
  assert.equal(result.ignoredFiles, 2);
});

test("rejects malformed or oversized filename ranges", () => {
  assert.throws(() => createSyncBatchFileName("not-a-uuid", 1, 1));
  assert.throws(() => createSyncBatchFileName(deviceId, 0, 1));
  assert.throws(() => createSyncBatchFileName(deviceId, 1, 502));
  assert.throws(() => parseSyncBatchFileName("notenest-sync-v1-bad-1-2.json"));
});

test("publishes a new batch exactly once without updating existing files", async () => {
  const calls = [];
  const driveStore = {
    async findEncryptedSyncBatch(...args) { calls.push(["find", ...args]); return []; },
    async uploadEncryptedSyncBatch(...args) {
      calls.push(["upload", ...args]);
      return { id: "drive-file-1", name: args[2] };
    }
  };
  const result = await publishEncryptedSyncBatch({
    accessToken: "token", folderId: "folder", batch, encryptedDocument: bytes,
    decodeSyncBatch: decode, driveStore
  });
  assert.equal(result.status, "published");
  assert.equal(calls.filter(call => call[0] === "upload").length, 1);
});

test("retry accepts an identical existing batch and never uploads it again", async () => {
  const calls = [];
  const driveStore = {
    async findEncryptedSyncBatch() { return [{ id: "existing", name: "expected" }]; },
    async downloadEncryptedSyncBatch() { return { batch }; },
    async uploadEncryptedSyncBatch() { calls.push("upload"); throw new Error("must not upload"); }
  };
  const result = await publishEncryptedSyncBatch({
    accessToken: "token", folderId: "folder", batch, encryptedDocument: bytes,
    decodeSyncBatch: decode, driveStore
  });
  assert.equal(result.status, "already-published");
  assert.deepEqual(calls, []);
});

test("refuses duplicate filenames and mismatched existing content", async () => {
  const duplicateStore = {
    async findEncryptedSyncBatch() { return [{ id: "a" }, { id: "b" }]; }
  };
  await assert.rejects(() => publishEncryptedSyncBatch({
    accessToken: "token", folderId: "folder", batch, encryptedDocument: bytes,
    decodeSyncBatch: decode, driveStore: duplicateStore
  }), /Multiple Drive files/);

  const conflictStore = {
    async findEncryptedSyncBatch() { return [{ id: "existing" }]; },
    async downloadEncryptedSyncBatch() {
      return { batch: { ...batch, changes: [{ sequence: 4 }, { sequence: 999 }] } };
    },
    async uploadEncryptedSyncBatch() { throw new Error("must not overwrite"); }
  };
  await assert.rejects(() => publishEncryptedSyncBatch({
    accessToken: "token", folderId: "folder", batch, encryptedDocument: bytes,
    decodeSyncBatch: decode, driveStore: conflictStore
  }), /refusing to overwrite/);
});
