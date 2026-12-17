import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { decryptSnapshot, encryptSnapshot, mergeSnapshots } from "./task-sync.js";
import { createTaskSnapshotFileName, parseTaskSnapshotFileName, synchronizeTaskSnapshots } from "./task-sync-drive.js";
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


test("Tasks tie-break matches Android Gson null omission and HTML-safe JSON", () => {
  const withNullDescription = snapshot("device-a", [list], [{
    ...task, description: null, updatedAt: 50,
    revisionDeviceId: "same-device", revisionChangeId: "same-change"
  }]);
  const withDescription = snapshot("device-b", [list], [{
    ...task, description: "A", updatedAt: 50,
    revisionDeviceId: "same-device", revisionChangeId: "same-change"
  }]);
  const merged = mergeSnapshots("device-web", [withNullDescription, withDescription]);
  // Android Gson() omits the null description, so the next serialized field
  // ("isCompleted") sorts after "description" and the null record wins.
  assert.equal(merged.tasks[0].description, null);

  // Field insertion order in JavaScript objects must not change Android's
  // Gson tie-break result; Kotlin serializes fields in declaration order.
  const reorderedNull = Object.fromEntries(Object.entries({
    ...task, description: null, updatedAt: 50,
    revisionDeviceId: "same-device", revisionChangeId: "same-change"
  }).reverse());
  const reorderedNonNull = Object.fromEntries(Object.entries({
    ...task, description: "A", updatedAt: 50,
    revisionDeviceId: "same-device", revisionChangeId: "same-change"
  }).reverse());
  const reordered = mergeSnapshots("device-web", [
    snapshot("device-a", [list], [reorderedNull]),
    snapshot("device-b", [list], [reorderedNonNull])
  ]);
  assert.equal(reordered.tasks[0].description, null);

  const htmlSafe = snapshot("device-a", [list], [{
    ...task, title: "<x>", updatedAt: 60,
    revisionDeviceId: "same-device", revisionChangeId: "same-change"
  }]);
  const plain = snapshot("device-b", [list], [{
    ...task, title: "A", updatedAt: 60,
    revisionDeviceId: "same-device", revisionChangeId: "same-change"
  }]);
  assert.equal(mergeSnapshots("device-web", [htmlSafe, plain]).tasks[0].title, "<x>");
});


test("Tasks Drive filenames preserve the Android device-owned naming contract", () => {
  const name = createTaskSnapshotFileName("device.web-1");
  assert.equal(name, "notenest-task-state-v1-device.web-1.json");
  assert.deepEqual(parseTaskSnapshotFileName(name), { deviceId: "device.web-1", fileName: name });
  assert.equal(parseTaskSnapshotFileName("unrelated.json"), null);
  assert.throws(() => parseTaskSnapshotFileName("notenest-task-state-v1-../bad.json"));
});

test("Tasks Drive sync merges remote devices and uploads only the current device snapshot", async () => {
  const key = new Uint8Array(32).fill(0x31);
  const remote = snapshot("android-device", [list], [{
    ...task, title: "از اندروید", updatedAt: 25,
    revisionDeviceId: "android-device", revisionChangeId: "android-change"
  }]);
  const remoteBytes = await encryptSnapshot(remote, key);
  const files = [{ id: "android-file", name: "notenest-task-state-v1-android-device.json" }];
  const uploads = [];
  const driveStore = {
    async listEncryptedTaskSnapshots(token, folderId) {
      assert.equal(token, "active-token"); assert.equal(folderId, "notenest-folder"); return files;
    },
    async downloadEncryptedTaskSnapshot(token, fileId) {
      assert.equal(fileId, "android-file"); return remoteBytes.slice().buffer;
    },
    async uploadEncryptedTaskSnapshot(token, folderId, fileName, bytes) {
      uploads.push({ token, folderId, fileName, snapshot: await decryptSnapshot(bytes, key) });
      return { id: "web-file", name: fileName };
    }
  };
  const local = snapshot("web-device", [list], [task]);
  const result = await synchronizeTaskSnapshots({
    accessToken: "active-token", folderId: "notenest-folder", vaultKey: key,
    deviceId: "web-device", driveStore, localSnapshot: local, now: 100,
    randomUUID: () => "00000000-0000-4000-8000-000000000001"
  });
  assert.equal(result.remoteDevices, 1);
  assert.equal(result.uploaded, true);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].fileName, "notenest-task-state-v1-web-device.json");
  assert.equal(uploads[0].snapshot.tasks[0].title, "از اندروید");
  assert.equal(files[0].id, "android-file");
});

test("Tasks Drive sync rejects duplicate device snapshots before uploading", async () => {
  const key = new Uint8Array(32).fill(0x22);
  let uploaded = false;
  const driveStore = {
    async listEncryptedTaskSnapshots() {
      return [
        { id: "one", name: "notenest-task-state-v1-android-device.json" },
        { id: "two", name: "notenest-task-state-v1-android-device.json" }
      ];
    },
    async downloadEncryptedTaskSnapshot() { throw new Error("Should not download duplicates."); },
    async uploadEncryptedTaskSnapshot() { uploaded = true; }
  };
  await assert.rejects(() => synchronizeTaskSnapshots({
    accessToken: "active-token", folderId: "notenest-folder", vaultKey: key,
    deviceId: "web-device", driveStore, localSnapshot: snapshot("web-device")
  }), /duplicate Tasks snapshots/i);
  assert.equal(uploaded, false);
});
