import test from "node:test";
import assert from "node:assert/strict";
import { noteFromSnapshot, noteToSnapshot, noteFromSyncPayload } from "./vault-snapshot-mapper.js";

const androidNote = {
  syncId: "123e4567-e89b-42d3-a456-426614174001",
  title: "یادداشت قفل‌شده",
  content: "متن فارسی و English",
  folderSyncId: null,
  isFavorite: true,
  createdAt: 10,
  updatedAt: 20,
  lockMetadataVersion: 1,
  lockSalt: "AAECAwQFBgcICQoLDA0ODw",
  lockHash: "AQIDBAUGBwgJCgsMDQ4PEA",
  lockIterations: 600000,
  fontSize: 19
};

test("Android snapshot note fields survive browser model round-trip", () => {
  assert.deepEqual(noteToSnapshot(noteFromSnapshot(androidNote)), androidNote);
});

test("incremental sync note payload keeps lock metadata and font size", () => {
  assert.deepEqual(noteFromSyncPayload(androidNote), {
    id: androidNote.syncId,
    title: androidNote.title,
    content: androidNote.content,
    folderId: null,
    favorite: true,
    createdAt: 10,
    updatedAt: 20,
    lockMetadataVersion: 1,
    lockSalt: androidNote.lockSalt,
    lockHash: androidNote.lockHash,
    lockIterations: 600000,
    fontSize: 19,
    syncOverride: true,
    driveSyncedAt: null
  });
});

test("legacy Android notes receive compatible unlocked defaults", () => {
  const legacy = { ...androidNote };
  delete legacy.lockMetadataVersion;
  delete legacy.lockSalt;
  delete legacy.lockHash;
  delete legacy.lockIterations;
  delete legacy.fontSize;
  const restored = noteFromSnapshot(legacy);
  assert.equal(restored.lockMetadataVersion, null);
  assert.equal(restored.lockSalt, null);
  assert.equal(restored.lockHash, null);
  assert.equal(restored.lockIterations, 600000);
  assert.equal(restored.fontSize, null);
});


test("snapshot mapping preserves browser sync scope and treats Android snapshot records as shared", () => {
  const androidRecord = {
    syncId: "123e4567-e89b-42d3-a456-426614174001", title: "Android", content: "shared",
    folderSyncId: null, isFavorite: false, createdAt: 1, updatedAt: 2
  };
  assert.equal(noteFromSnapshot(androidRecord).syncOverride, true);
  const browserRecord = { ...androidRecord, syncOverride: false };
  assert.equal(noteFromSnapshot(browserRecord).syncOverride, false);
  assert.equal(noteFromSnapshot(browserRecord).syncOverride, false);
  assert.equal(Object.prototype.hasOwnProperty.call(noteToSnapshot(noteFromSnapshot(browserRecord)), "syncOverride"), false);
});
