import test from "node:test";
import assert from "node:assert/strict";
import {
  isFolderShared, isNoteShared, selectSharedEntities,
  isFolderExplicitlyLocalOnly, isNoteExplicitlyLocalOnly,
  sharedParentSyncId
} from "./sync-scope.js";

const folders = [
  { id: "root-private", parentSyncId: null, syncOverride: null },
  { id: "child-inherits-private", parentSyncId: "root-private", syncOverride: null },
  { id: "root-shared", parentSyncId: null, syncOverride: true },
  { id: "child-inherits-shared", parentSyncId: "root-shared", syncOverride: null },
  { id: "child-private", parentSyncId: "root-shared", syncOverride: false },
  { id: "child-reenabled", parentSyncId: "child-private", syncOverride: true }
];

test("root entities are private unless explicitly shared", () => {
  assert.equal(isFolderShared("root-private", folders), false);
  assert.equal(isFolderShared("root-shared", folders), true);
  assert.equal(isNoteShared({ folderId: null, syncOverride: null }, folders), false);
  assert.equal(isNoteShared({ folderId: null, syncOverride: true }, folders), true);
});

test("folder sharing inherits and explicit overrides take precedence", () => {
  assert.equal(isFolderShared("child-inherits-private", folders), false);
  assert.equal(isFolderShared("child-inherits-shared", folders), true);
  assert.equal(isFolderShared("child-private", folders), false);
  assert.equal(isFolderShared("child-reenabled", folders), true);
});

test("note sharing inherits folder scope unless explicitly overridden", () => {
  assert.equal(isNoteShared({ folderId: "child-inherits-shared", syncOverride: null }, folders), true);
  assert.equal(isNoteShared({ folderId: "child-private", syncOverride: null }, folders), false);
  assert.equal(isNoteShared({ folderId: "child-private", syncOverride: true }, folders), true);
  assert.equal(isNoteShared({ folderId: "child-inherits-shared", syncOverride: false }, folders), false);
});

test("explicitly-local-only is distinct from merely root-private", () => {
  assert.equal(isFolderExplicitlyLocalOnly("root-private", folders), false);
  assert.equal(isFolderExplicitlyLocalOnly("child-private", folders), true);
  assert.equal(isFolderExplicitlyLocalOnly("child-reenabled", folders), false);
  assert.equal(isNoteExplicitlyLocalOnly({ folderId: null, syncOverride: null }, folders), false);
  assert.equal(isNoteExplicitlyLocalOnly({ folderId: "child-private", syncOverride: null }, folders), true);
  assert.equal(isNoteExplicitlyLocalOnly({ folderId: "child-private", syncOverride: true }, folders), false);
});

test("shared parent ID is returned only when the parent folder is shared", () => {
  assert.equal(sharedParentSyncId("child-inherits-shared", folders), "child-inherits-shared");
  assert.equal(sharedParentSyncId("child-private", folders), null);
  assert.equal(sharedParentSyncId(null, folders), null);
});

test("missing parents and cycles fail closed as private", () => {
  const broken = [
    { id: "orphan", parentSyncId: "missing", syncOverride: null },
    { id: "cycle-a", parentSyncId: "cycle-b", syncOverride: null },
    { id: "cycle-b", parentSyncId: "cycle-a", syncOverride: null }
  ];
  assert.equal(isFolderShared("orphan", broken), false);
  assert.equal(isFolderShared("cycle-a", broken), false);
});

test("duplicate folder IDs and invalid override types are rejected", () => {
  assert.throws(() => isFolderShared("x", [
    { id: "x", syncOverride: null }, { id: "x", syncOverride: true }
  ]), /duplicate folder identity/i);
  assert.throws(() => isNoteShared({ folderId: null, syncOverride: "yes" }, []), /syncOverride/i);
});


test("shared export excludes private records and detaches shared children from private parents", () => {
  const sourceFolders = [
    { id: "private-root", parentSyncId: null, syncOverride: null, name: "private" },
    { id: "shared-root", parentSyncId: null, syncOverride: true, name: "shared" },
    { id: "shared-child", parentSyncId: "shared-root", syncOverride: null, name: "child" },
    { id: "private-child", parentSyncId: "shared-root", syncOverride: false, name: "private child" },
    { id: "shared-under-private", parentSyncId: "private-root", syncOverride: true, name: "promoted" }
  ];
  const sourceNotes = [
    { id: "private-note", folderId: null, syncOverride: null, title: "private" },
    { id: "inherited-note", folderId: "shared-child", syncOverride: null, title: "shared" },
    { id: "explicit-private-note", folderId: "shared-root", syncOverride: false, title: "private" },
    { id: "explicit-shared-note", folderId: "private-root", syncOverride: true, title: "promoted" }
  ];
  const selected = selectSharedEntities(sourceFolders, sourceNotes);
  assert.deepEqual(selected.folders.map(folder => folder.id), [
    "shared-root", "shared-child", "shared-under-private"
  ]);
  assert.equal(selected.folders.find(folder => folder.id === "shared-under-private").parentSyncId, null);
  assert.deepEqual(selected.notes.map(note => note.id), ["inherited-note", "explicit-shared-note"]);
  assert.equal(selected.notes.find(note => note.id === "explicit-shared-note").folderId, null);
  assert.equal(sourceFolders.find(folder => folder.id === "shared-under-private").parentSyncId, "private-root");
  assert.equal(sourceNotes.find(note => note.id === "explicit-shared-note").folderId, "private-root");
});


test("shared folder projection orders parents before children", () => {
  const unordered = [
    { id: "child", parentSyncId: "parent", syncOverride: null, name: "child" },
    { id: "parent", parentSyncId: null, syncOverride: true, name: "parent" }
  ];
  const selected = selectSharedEntities(unordered, []);
  assert.deepEqual(selected.folders.map(folder => folder.id), ["parent", "child"]);
});
