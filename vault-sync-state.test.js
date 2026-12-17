import test from "node:test";
import assert from "node:assert/strict";
import { applyRemoteNoteSyncChange, cloneNoteSyncState } from "./vault-sync-state.js";
import { noteToSnapshot } from "./vault-snapshot-mapper.js";
import { validateSnapshot } from "./vault-crypto.js";

const folderId = "123e4567-e89b-42d3-a456-426614174000";
const noteId = "123e4567-e89b-42d3-a456-426614174001";
const missingFolderId = "123e4567-e89b-42d3-a456-426614174002";

function snapshotOf(state) {
  return {
    schemaVersion: 1,
    exportedAt: 10,
    folders: state.folders.map(folder => ({
      syncId: folder.id,
      name: folder.name,
      parentSyncId: folder.parentSyncId ?? null,
      createdAt: folder.createdAt,
      updatedAt: folder.updatedAt,
      syncOverride: folder.syncOverride ?? null
    })),
    notes: state.notes.map(note => ({
      ...noteToSnapshot(note),
      syncOverride: note.syncOverride ?? null
    }))
  };
}

test("remote replay changes an isolated copy without mutating visible Notes state", () => {
  const visible = {
    folders: [{ id: folderId, name: "پروژه", parentSyncId: null, createdAt: 1, updatedAt: 1 }],
    notes: [{ id: noteId, title: "قدیمی", content: "", folderId, favorite: false, createdAt: 1, updatedAt: 1 }]
  };
  const working = cloneNoteSyncState(visible);
  applyRemoteNoteSyncChange(working, {
    entityType: "note",
    operation: "upsert",
    entitySyncId: noteId,
    payload: {
      syncId: noteId, title: "جدید", content: "متن", folderSyncId: folderId,
      isFavorite: true, createdAt: 1, updatedAt: 2
    }
  });
  assert.equal(working.notes[0].title, "جدید");
  assert.equal(visible.notes[0].title, "قدیمی");
});

test("folder deletion clears dependent references before snapshot validation", () => {
  const working = cloneNoteSyncState({
    folders: [{ id: folderId, name: "پروژه", parentSyncId: null, createdAt: 1, updatedAt: 1 }],
    notes: [{ id: noteId, title: "یادداشت", content: "", folderId, favorite: false, createdAt: 1, updatedAt: 1 }]
  });
  applyRemoteNoteSyncChange(working, {
    entityType: "folder", operation: "delete", entitySyncId: folderId
  });
  assert.equal(working.notes[0].folderId, null);
  assert.doesNotThrow(() => validateSnapshot(snapshotOf(working)));
});

test("a note referencing a missing folder is rejected without changing visible state", () => {
  const visible = {
    folders: [],
    notes: [{ id: noteId, title: "قدیمی", content: "", folderId: null, favorite: false, createdAt: 1, updatedAt: 1 }]
  };
  const working = cloneNoteSyncState(visible);
  applyRemoteNoteSyncChange(working, {
    entityType: "note",
    operation: "upsert",
    entitySyncId: noteId,
    payload: {
      syncId: noteId, title: "نامعتبر", content: "متن", folderSyncId: missingFolderId,
      isFavorite: false, createdAt: 1, updatedAt: 2
    }
  });
  assert.throws(() => validateSnapshot(snapshotOf(working)), /Invalid note record or unresolved folder reference/);
  assert.equal(visible.notes[0].title, "قدیمی");
  assert.equal(visible.notes[0].folderId, null);
});
