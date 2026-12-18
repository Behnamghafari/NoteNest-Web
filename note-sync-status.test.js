import test from "node:test";
import assert from "node:assert/strict";
import { isNoteDriveSynced, markSharedNotesSynced, markAcknowledgedNotesSynced, markNotesMatchingRemoteSnapshot } from "./note-sync-status.js";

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

test("only note revisions in a successfully published batch are marked green", () => {
  const notes = [
    { id: "published", folderId: "shared-root", updatedAt: 31, driveSyncedAt: 10 },
    { id: "older-pending", folderId: "shared-root", updatedAt: 32, driveSyncedAt: null },
    { id: "private", folderId: "private-root", updatedAt: 33, driveSyncedAt: null }
  ];
  const marked = markAcknowledgedNotesSynced(notes, folders, ["published"]);
  assert.equal(isNoteDriveSynced(marked[0], folders), true);
  assert.equal(isNoteDriveSynced(marked[1], folders), false);
  assert.equal(isNoteDriveSynced(marked[2], folders), false);
});

test("cached notes turn green only when their exact revision exists in the Drive snapshot", () => {
  const localNotes = [
    { id: "same-revision", folderId: "shared-root", updatedAt: 41, driveSyncedAt: null },
    { id: "newer-local-edit", folderId: "shared-root", updatedAt: 43, driveSyncedAt: 42 },
    { id: "not-on-drive", folderId: "shared-root", updatedAt: 44, driveSyncedAt: 44 },
    { id: "private-note", folderId: "private-root", updatedAt: 45, driveSyncedAt: null }
  ];
  const remoteNotes = [
    { syncId: "same-revision", updatedAt: 41 },
    { syncId: "newer-local-edit", updatedAt: 42 },
    { syncId: "private-note", updatedAt: 45 }
  ];
  const reconciled = markNotesMatchingRemoteSnapshot(localNotes, folders, remoteNotes);
  assert.equal(isNoteDriveSynced(reconciled[0], folders), true);
  assert.equal(isNoteDriveSynced(reconciled[1], folders), false, "newer local edit must stay red");
  assert.equal(isNoteDriveSynced(reconciled[2], folders), false, "missing Drive record must stay red");
  assert.equal(isNoteDriveSynced(reconciled[3], folders), false, "private note must stay red");
  assert.equal(localNotes[0].driveSyncedAt, null, "input snapshot is not mutated");
});
