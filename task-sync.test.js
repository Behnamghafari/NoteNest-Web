import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { decryptSnapshot, encryptSnapshot, mergeSnapshots } from "./task-sync.js";
if (!globalThis.crypto) globalThis.crypto = webcrypto;

const list = {
  syncId: "list-a", title: "کارهای من", position: 0, createdAt: 10, updatedAt: 10,
  deletedAt: null, revisionDeviceId: "device-a", revisionChangeId: "change-list-a"
};
const task = {
  syncId: "task-a", listSyncId: "list-a", title: "تست همگام‌سازی", description: null,
  isCompleted: false, dueAt: null, position: 0, createdAt: 11, updatedAt: 11,
  completedAt: null, deletedAt: null, revisionDeviceId: "device-a",
  revisionChangeId: "change-task-a", startAt: null, endAt: null
};
const snapshot = (deviceId, lists = [list], tasks = [task]) =>
  ({ protocolVersion: 1, deviceId, createdAt: 100, lists, tasks });

test("Android Tasks v1 snapshot encrypts and decrypts with the shared vault key", async () => {
  const key = new Uint8Array(32).fill(0x5a);
  const original = snapshot("device-a");
  const encrypted = await encryptSnapshot(original, key);
  assert.equal(new TextDecoder().decode(encrypted).includes("تست همگام‌سازی"), false);
  assert.deepEqual(await decryptSnapshot(encrypted, key), original);
  await assert.rejects(() => decryptSnapshot(encrypted, new Uint8Array(32).fill(0x2a)));
});

test("Tasks merger keeps the deterministic latest revision and tombstones", () => {
  const older = snapshot("device-a");
  const newer = snapshot("device-b", [list], [{
    ...task, title: "ویرایش وب", updatedAt: 20,
    revisionDeviceId: "device-b", revisionChangeId: "change-task-b"
  }]);
  const deleted = snapshot("device-c", [list], [{
    ...task, updatedAt: 30, deletedAt: 30,
    revisionDeviceId: "device-c", revisionChangeId: "change-task-c"
  }]);
  const left = mergeSnapshots("device-web", [older, newer, deleted]);
  const right = mergeSnapshots("device-web", [deleted, older, newer]);
  assert.deepEqual(left.tasks, right.tasks);
  assert.equal(left.tasks[0].deletedAt, 30);
});

test("Tasks merger rejects malformed snapshots and missing list references", () => {
  assert.throws(() => mergeSnapshots("device-web", [snapshot("device-a", [], [task])]));
});
