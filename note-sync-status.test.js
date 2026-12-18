import test from "node:test";
import assert from "node:assert/strict";
import { isNoteDriveSynced, markSharedNotesSynced } from "./note-sync-status.js";

const folders = [
  { id: "shared-root", name: "Shared", parentSyncId: null, syncOverride: true },
  { id: "private-root", name: "Private", parentSyncId: null, syncOverride: false }
];

test("a note is synced only when its exact current revision is acknowledged in a shared folder", () => {
  assert.equal(isNoteDriveSynced({ id: "n1", folderId: "shared-root", updatedAt: 12, driveSyncedAt: 12 }, folders), true);
  assert.equal(isNoteDriveSynced({ id: "n1", folderId: "shared-root", updatedAt: 13, driveSyncedAt: 12 }, folders), false);
  assert.equal(isNoteDriveSynced({ id: "n2", folderId: "private-root", updatedAt: 12, driveSyncedAt: 12 }, folders), false);
  assert.equal(isNoteDriveSynced({ id: "n3", folderId: "shared-root", updatedAt: 12, driveSyncedAt: null }, folders), false);
});

test("only shared notes receive a Drive acknowledgement marker", () => {
  const notes = [
    { id: "shared-note", folderId: "shared-root", updatedAt: 21, driveSyncedAt: 10 },
    { id: "private-note", folderId: "private-root", updatedAt: 22, driveSyncedAt: 11 }
  ];
  const marked = markSharedNotesSynced(notes, folders);
  assert.equal(marked[0].driveSyncedAt, 21);
  assert.equal(marked[1].driveSyncedAt, 11);
  assert.equal(notes[0].driveSyncedAt, 10, "input snapshot is not mutated");
  assert.equal(isNoteDriveSynced(marked[0], folders), true);
  assert.equal(isNoteDriveSynced(marked[1], folders), false);
});
