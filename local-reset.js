export const LOCAL_REBUILD_PENDING_KEY = "notenest.web.reset-from-drive.pending.v1";

const APP_STORAGE_PREFIX = "notenest.web.";
const LOCAL_VAULT_DATABASE = "notenest.web.local-vault.v1";
const SESSION_DATABASE = "notenest-session-v1";
const SYNC_DATABASE_PREFIX = "notenest.web.sync.v1.";
const PRESERVED_SESSION_KEYS = new Set([
  // Keep the live OAuth access token so cache cleanup does not disconnect Drive.
  "notenest.web.drive-token.v1",
  "notenest.web.drive-scope-upgrade-required.v1"
]);
const PRESERVED_LOCAL_KEYS = new Set([
  "notenest.web.drive-account.v1",
  "notenest.web.drive-account-info.v1",
  "notenest.web.prefs.v1",
  "notenest.web.note-font-size.v1",
  "notenest.web.sync.legacy-owner.v1",
  LOCAL_REBUILD_PENDING_KEY
]);

function deleteDatabase(indexedDBImpl, name) {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDBImpl.deleteDatabase(name);
    } catch (error) {
      reject(error);
      return;
    }
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("IndexedDB database deletion failed: " + name));
    request.onblocked = () => reject(new Error(
      "IndexedDB is still open in another NoteNest tab (" + name + "). Close other NoteNest tabs and retry."
    ));
  });
}

/**
 * Removes NoteNest's browser-local data only. Remote Google Drive files are
 * never touched. Account binding, the active OAuth session token, and display
 * preferences survive so the same Google account remains connected.
 */
export async function clearNoteNestLocalData({
  indexedDBImpl = globalThis.indexedDB,
  localStorageImpl = globalThis.localStorage,
  sessionStorageImpl = globalThis.sessionStorage,
  cacheStorageImpl = globalThis.caches,
  additionalDatabaseNames = []
} = {}) {
  if (!indexedDBImpl || typeof indexedDBImpl.deleteDatabase !== "function") {
    throw new Error("IndexedDB is unavailable; local data was not cleared.");
  }
  if (!localStorageImpl) throw new Error("Local storage is unavailable; local data was not cleared.");

  const names = new Set([LOCAL_VAULT_DATABASE, SESSION_DATABASE, ...additionalDatabaseNames]);
  if (typeof indexedDBImpl.databases === "function") {
    const databases = await indexedDBImpl.databases();
    for (const database of databases || []) {
      const name = database?.name;
      if (name === LOCAL_VAULT_DATABASE || name === SESSION_DATABASE ||
          (typeof name === "string" && name.startsWith(SYNC_DATABASE_PREFIX))) {
        names.add(name);
      }
    }
  }

  const orderedNames = [...names].filter(name => typeof name === "string" && name).sort((a, b) => {
    const rank = name => name.startsWith(SYNC_DATABASE_PREFIX) ? 0 :
      name === LOCAL_VAULT_DATABASE ? 1 : name === SESSION_DATABASE ? 2 : 3;
    return rank(a) - rank(b) || a.localeCompare(b);
  });
  for (const name of orderedNames) await deleteDatabase(indexedDBImpl, name);

  let deletedCaches = 0;
  if (cacheStorageImpl && typeof cacheStorageImpl.keys === "function") {
    const cacheNames = await cacheStorageImpl.keys();
    for (const name of cacheNames) {
      if (name.startsWith("notenest-web-") || name.startsWith("notenest-behnam-")) {
        if (await cacheStorageImpl.delete(name)) deletedCaches++;
      }
    }
  }

  const localKeys = [];
  for (let index = 0; index < localStorageImpl.length; index++) {
    const key = localStorageImpl.key(index);
    if (key && key.startsWith(APP_STORAGE_PREFIX) && !PRESERVED_LOCAL_KEYS.has(key)) {
      localKeys.push(key);
    }
  }
  localKeys.forEach(key => localStorageImpl.removeItem(key));

  if (sessionStorageImpl) {
    const sessionKeys = [];
    for (let index = 0; index < sessionStorageImpl.length; index++) {
      const key = sessionStorageImpl.key(index);
      if (key && key.startsWith(APP_STORAGE_PREFIX) && !PRESERVED_SESSION_KEYS.has(key)) sessionKeys.push(key);
    }
    sessionKeys.forEach(key => sessionStorageImpl.removeItem(key));
  }

  localStorageImpl.setItem(LOCAL_REBUILD_PENDING_KEY, "1");
  return { deletedDatabases: orderedNames.length, deletedCaches, removedLocalKeys: localKeys.length };
}
