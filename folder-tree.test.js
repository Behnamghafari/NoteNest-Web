import test from "node:test";
import assert from "node:assert/strict";
import { buildFolderTree, getFolderPath } from "./folder-tree.js";

const folders = [
  { id: "child", name: "فرزند", parentSyncId: "root" },
  { id: "root", name: "ریشه", parentSyncId: null },
  { id: "grandchild", name: "نوه", parentSyncId: "child" },
  { id: "other", name: "دیگر", parentSyncId: null }
];

test("folder tree preserves parent-child order and depth", () => {
  assert.deepEqual(buildFolderTree(folders).map(x => [x.folder.id, x.depth]), [
    ["other", 0], ["root", 0], ["child", 1], ["grandchild", 2]
  ]);
  assert.equal(getFolderPath("grandchild", folders), "ریشه / فرزند / نوه");
});

test("folder tree safely renders orphaned and cyclic legacy records", () => {
  const malformed = [
    { id: "a", name: "الف", parentSyncId: "b" },
    { id: "b", name: "ب", parentSyncId: "a" },
    { id: "orphan", name: "یتیم", parentSyncId: "missing" }
  ];
  const tree = buildFolderTree(malformed);
  assert.equal(tree.length, 3);
  assert.equal(new Set(tree.map(x => x.folder.id)).size, 3);
  assert.equal(getFolderPath("a", malformed), "ب / الف");
});
