import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { encodeSyncBatch, decodeSyncBatch } from "./vault-sync-batch.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const deviceId = "123e4567-e89b-42d3-a456-426614174000";
const folderId = "123e4567-e89b-42d3-a456-426614174001";
const noteId = "123e4567-e89b-42d3-a456-426614174002";
const folderChangeId = "123e4567-e89b-42d3-a456-426614174003";
const noteChangeId = "123e4567-e89b-42d3-a456-426614174004";

test("Android v1 encrypted batch fixture decodes with folder-before-note dependencies", async () => {
  const batch = {
    protocolVersion: 1,
    batchId: "123e4567-e89b-42d3-a456-426614174005",
    deviceId,
    firstSequence: 1,
    lastSequence: 2,
    createdAt: 100,
    changes: [
      {
        changeId: folderChangeId, sequence: 1, entityType: "folder",
        entitySyncId: folderId, operation: "upsert",
        revision: { updatedAt: 10, deviceId, changeId: folderChangeId },
        payload: { syncId: folderId, name: "پروژه‌ها", parentSyncId: null, createdAt: 1, updatedAt: 10 }
      },
      {
        changeId: noteChangeId, sequence: 2, entityType: "note",
        entitySyncId: noteId, operation: "upsert",
        revision: { updatedAt: 20, deviceId, changeId: noteChangeId },
        payload: {
          syncId: noteId, title: "یادداشت اندروید", content: "Android → Web",
          folderSyncId: folderId, isFavorite: true, createdAt: 2, updatedAt: 20,
          lockMetadataVersion: 1, lockSalt: null, lockHash: null,
          lockIterations: 600000, fontSize: 18
        }
      }
    ]
  };
  const key = new Uint8Array(32).fill(0x5a);
  const encrypted = await encodeSyncBatch(batch, key);
  assert.equal(new TextDecoder().decode(encrypted).includes("یادداشت اندروید"), false);
  assert.deepEqual(await decodeSyncBatch(encrypted, key), batch);
  await assert.rejects(() => decodeSyncBatch(encrypted, new Uint8Array(32).fill(0x2a)));
});
