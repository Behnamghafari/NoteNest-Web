import test from "node:test";
import assert from "node:assert/strict";
import { clearNoteNestLocalData, LOCAL_REBUILD_PENDING_KEY } from "./local-reset.js";

function makeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    entries() { return [...values.entries()]; }
  };
}

function makeIndexedDB(names, blockedName = null) {
  const deleted = [];
  return {
    deleted,
    async databases() { return names.map(name => ({ name })); },
    deleteDatabase(name) {
      const request = {};
      queueMicrotask(() => {
        if (name === blockedName) request.onblocked?.();
        else {
          deleted.push(name);
          request.onsuccess?.();
        }
      });
      return request;
    }
  };
}

test("clears every NoteNest IndexedDB, local history, sessions and app caches while preserving account binding", async () => {
  const localStorage = makeStorage({
    "notenest.web.drive-account.v1": "account-fingerprint",
    "notenest.web.drive-account-info.v1": "{\"email\":\"user@example.com\"}",
    "notenest.web.prefs.v1": "{\"dark\":true}",
    "notenest.web.note-font-size.v1": "18",
    "notenest.web.vault.account.old": "encrypted-local-snapshot",
    "notenest.web.drive-snapshot-modified.account.old": "timestamp",
    "notenest.web.sync.legacy-owner.v1": "account-fingerprint",
    "notenest.web.local.v1": "old-notes"
  });
  const sessionStorage = makeStorage({
    "notenest.web.session-id.v1": "old-session",
    "notenest.web.drive-token.v1": "{\\"accessToken\\":\\"valid-oauth-token\\",\\"expiresAt\\":9999999999999}",
    "notenest.web.drive-scope-upgrade-required.v1": "true",
    "other-app.session": "keep"
  });
  const indexedDB = makeIndexedDB([
    "notenest.web.sync.v1.account-a",
    "notenest.web.sync.v1.account-b",
    "notenest.web.local-vault.v1",
    "notenest-session-v1",
    "another-app-db"
  ]);
  const cacheNames = ["notenest-behnam-v37", "notenest-web-old", "another-app-cache"];
  const caches = {
    async keys() { return [...cacheNames]; },
    async delete(name) {
      const index = cacheNames.indexOf(name);
      if (index < 0) return false;
      cacheNames.splice(index, 1);
      return true;
    }
  };

  const result = await clearNoteNestLocalData({ indexedDBImpl: indexedDB, localStorageImpl: localStorage, sessionStorageImpl: sessionStorage, cacheStorageImpl: caches });

  assert.deepEqual(indexedDB.deleted, [
    "notenest.web.sync.v1.account-a",
    "notenest.web.sync.v1.account-b",
    "notenest.web.local-vault.v1",
    "notenest-session-v1"
  ]);
  assert.equal(localStorage.getItem("notenest.web.drive-account.v1"), "account-fingerprint");
  assert.equal(localStorage.getItem("notenest.web.drive-account-info.v1"), "{\"email\":\"user@example.com\"}");
  assert.equal(localStorage.getItem("notenest.web.prefs.v1"), "{\"dark\":true}");
  assert.equal(localStorage.getItem("notenest.web.note-font-size.v1"), "18");
  assert.equal(localStorage.getItem("notenest.web.sync.legacy-owner.v1"), "account-fingerprint");
  assert.equal(localStorage.getItem("notenest.web.vault.account.old"), null);
  assert.equal(localStorage.getItem("notenest.web.local.v1"), null);
  assert.equal(localStorage.getItem(LOCAL_REBUILD_PENDING_KEY), "1");
  assert.equal(sessionStorage.getItem("notenest.web.session-id.v1"), null);
  assert.equal(sessionStorage.getItem("notenest.web.drive-token.v1"), "{\\"accessToken\\":\\"valid-oauth-token\\",\\"expiresAt\\":9999999999999}");
  assert.equal(sessionStorage.getItem("notenest.web.drive-scope-upgrade-required.v1"), "true");
  assert.equal(sessionStorage.getItem("other-app.session"), "keep");
  assert.deepEqual(cacheNames, ["another-app-cache"]);
  assert.equal(result.deletedDatabases, 4);
  assert.equal(result.deletedCaches, 2);
});

test("does not clear local snapshots when an IndexedDB connection blocks deletion", async () => {
  const localStorage = makeStorage({ "notenest.web.vault.v1": "keep-until-retry" });
  const indexedDB = makeIndexedDB(["notenest.web.local-vault.v1"], "notenest.web.local-vault.v1");
  await assert.rejects(
    clearNoteNestLocalData({ indexedDBImpl: indexedDB, localStorageImpl: localStorage }),
    /Close other NoteNest tabs/
  );
  assert.equal(localStorage.getItem("notenest.web.vault.v1"), "keep-until-retry");
  assert.equal(localStorage.getItem(LOCAL_REBUILD_PENDING_KEY), null);
});
