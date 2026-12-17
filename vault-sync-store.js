// Durable metadata and immutable outbox storage for NoteNest Web sync.
// This module is intentionally not wired to Drive writes yet.
const DB_NAME = "notenest.web.sync.v1";
const DB_VERSION = 1;
const STORES = {
  meta: "meta",
  cursors: "cursors",
  applied: "appliedBatches",
  revisions: "revisions",
  outbox: "outbox"
};

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction aborted."));
    transaction.onerror = () => reject(transaction.error || new Error("IndexedDB transaction failed."));
  });
}

function validatePositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(label + " must be a positive safe integer.");
  }
}

export function validateSequenceRange(firstSequence, lastSequence) {
  validatePositiveInteger(firstSequence, "firstSequence");
  validatePositiveInteger(lastSequence, "lastSequence");
  if (lastSequence < firstSequence) throw new TypeError("Invalid sequence range.");
  return lastSequence - firstSequence + 1;
}

export function makeEntityRevisionKey(entityType, syncId) {
  if (entityType !== "note" && entityType !== "folder") throw new TypeError("Unsupported entity type.");
  if (typeof syncId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(syncId)) {
    throw new TypeError("Invalid entity sync ID.");
  }
  return entityType + ":" + syncId.toLowerCase();
}

export function syncDatabaseName(namespace = "default") {
  if (typeof namespace !== "string" || !/^[a-z0-9-]{1,128}$/i.test(namespace)) {
    throw new TypeError("Invalid sync database namespace.");
  }
  return DB_NAME + "." + namespace.toLowerCase();
}

export async function openSyncStore({
  indexedDBImpl = globalThis.indexedDB,
  cryptoImpl = globalThis.crypto,
  namespace = "default"
} = {}) {
  if (!indexedDBImpl) throw new Error("IndexedDB is unavailable in this browser.");
  if (!cryptoImpl?.randomUUID) throw new Error("Secure UUID generation is unavailable.");

  const openRequest = indexedDBImpl.open(syncDatabaseName(namespace), DB_VERSION);
  openRequest.onupgradeneeded = () => {
    const db = openRequest.result;
    if (!db.objectStoreNames.contains(STORES.meta)) db.createObjectStore(STORES.meta, { keyPath: "key" });
    if (!db.objectStoreNames.contains(STORES.cursors)) db.createObjectStore(STORES.cursors, { keyPath: "deviceId" });
    if (!db.objectStoreNames.contains(STORES.applied)) db.createObjectStore(STORES.applied, { keyPath: "batchId" });
    if (!db.objectStoreNames.contains(STORES.revisions)) db.createObjectStore(STORES.revisions, { keyPath: "entityKey" });
    if (!db.objectStoreNames.contains(STORES.outbox)) {
      const outbox = db.createObjectStore(STORES.outbox, { keyPath: "firstSequence" });
      outbox.createIndex("byCreatedAt", "createdAt");
    }
  };
  const db = await requestResult(openRequest);

  function transaction(storeNames, mode = "readonly") {
    return db.transaction(storeNames, mode);
  }

  return {
    close() { db.close(); },

    async getMetaValue(key) {
      if (typeof key !== "string" || !key) throw new TypeError("Metadata key is required.");
      const tx = transaction([STORES.meta]);
      const done = transactionDone(tx);
      const row = await requestResult(tx.objectStore(STORES.meta).get(key));
      await done;
      return row?.value ?? null;
    },

    async setMetaValue(key, value) {
      if (typeof key !== "string" || !key) throw new TypeError("Metadata key is required.");
      const tx = transaction([STORES.meta], "readwrite");
      const done = transactionDone(tx);
      tx.objectStore(STORES.meta).put({ key, value, updatedAt: Date.now() });
      await done;
    },

    async getOrCreateDeviceId() {
      const tx = transaction([STORES.meta], "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORES.meta);
      const existing = await requestResult(store.get("deviceId"));
      if (existing?.value) {
        await done;
        return existing.value;
      }
      const deviceId = cryptoImpl.randomUUID().toLowerCase();
      store.put({ key: "deviceId", value: deviceId });
      await done;
      return deviceId;
    },

    async reserveOutboxSequences(count) {
      validatePositiveInteger(count, "count");
      const tx = transaction([STORES.meta], "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORES.meta);
      const counter = await requestResult(store.get("nextOutboxSequence"));
      const firstSequence = counter?.value ?? 1;
      validatePositiveInteger(firstSequence, "nextOutboxSequence");
      const lastSequence = firstSequence + count - 1;
      if (!Number.isSafeInteger(lastSequence + 1)) throw new RangeError("Outbox sequence limit reached.");
      store.put({ key: "nextOutboxSequence", value: lastSequence + 1 });
      await done;
      return { firstSequence, lastSequence };
    },

    async getCursor(deviceId) {
      const tx = transaction([STORES.cursors]);
      const done = transactionDone(tx);
      const row = await requestResult(tx.objectStore(STORES.cursors).get(deviceId));
      await done;
      return row || { deviceId, nextSequence: 1 };
    },

    async rollbackOutboxSequences({ firstSequence, lastSequence }) {
      validateSequenceRange(firstSequence, lastSequence);
      const tx = transaction([STORES.meta, STORES.outbox], "readwrite");
      const done = transactionDone(tx);
      const meta = tx.objectStore(STORES.meta);
      const counter = await requestResult(meta.get("nextOutboxSequence"));
      const rows = await requestResult(tx.objectStore(STORES.outbox).getAll());
      const canRollback = counter?.value === lastSequence + 1 &&
        !rows.some(row => row.firstSequence >= firstSequence);
      if (canRollback) meta.put({ key: "nextOutboxSequence", value: firstSequence });
      await done;
      return canRollback;
    },

    async commitRemoteBatch({ deviceId, batchId, firstSequence, lastSequence, revisions = [], appliedAt = Date.now() }) {
      if (typeof deviceId !== "string" || !deviceId) throw new TypeError("deviceId is required.");
      if (typeof batchId !== "string" || !batchId) throw new TypeError("batchId is required.");
      validateSequenceRange(firstSequence, lastSequence);
      if (!Array.isArray(revisions)) throw new TypeError("revisions must be an array.");
      revisions.forEach(item => {
        if (!item || typeof item.entityKey !== "string" || !item.entityKey ||
            !item.revision || typeof item.revision !== "object" || typeof item.tombstone !== "boolean") {
          throw new TypeError("Invalid revision update.");
        }
      });
      const tx = transaction([STORES.cursors, STORES.applied, STORES.revisions], "readwrite");
      const done = transactionDone(tx);
      const cursors = tx.objectStore(STORES.cursors);
      const applied = tx.objectStore(STORES.applied);
      const prior = await requestResult(applied.get(batchId));
      if (prior) {
        if (prior.deviceId !== deviceId || prior.firstSequence !== firstSequence || prior.lastSequence !== lastSequence) {
          tx.abort();
          try { await done; } catch {}
          throw new Error("Batch ID collision: stored batch metadata does not match.");
        }
        await done;
        return { status: "duplicate", nextSequence: prior.lastSequence + 1 };
      }
      const cursor = await requestResult(cursors.get(deviceId));
      const expected = cursor?.nextSequence ?? 1;
      if (firstSequence !== expected) {
        tx.abort();
        try { await done; } catch {}
        throw new Error(firstSequence < expected ? "Overlapping remote batch." : "Gap in remote batch sequence.");
      }
      applied.put({ batchId, deviceId, firstSequence, lastSequence, appliedAt });
      cursors.put({ deviceId, nextSequence: lastSequence + 1, updatedAt: appliedAt });
      const revisionStore = tx.objectStore(STORES.revisions);
      revisions.forEach(item => revisionStore.put({
        entityKey: item.entityKey, revision: item.revision, tombstone: item.tombstone, updatedAt: appliedAt
      }));
      await done;
      return { status: "applied", nextSequence: lastSequence + 1 };
    },

    async listRevisionRecords() {
      const tx = transaction([STORES.revisions]);
      const done = transactionDone(tx);
      const rows = await requestResult(tx.objectStore(STORES.revisions).getAll());
      await done;
      return rows;
    },

    async getRevisionRecord(entityKey) {
      const tx = transaction([STORES.revisions]);
      const done = transactionDone(tx);
      const row = await requestResult(tx.objectStore(STORES.revisions).get(entityKey));
      await done;
      return row || null;
    },

    async getRevision(entityKey) {
      const row = await this.getRevisionRecord(entityKey);
      return row?.revision ?? null;
    },

    async putRevision(entityKey, revision, { tombstone = false } = {}) {
      if (typeof entityKey !== "string" || !entityKey) throw new TypeError("entityKey is required.");
      if (!revision || typeof revision !== "object") throw new TypeError("revision is required.");
      const tx = transaction([STORES.revisions], "readwrite");
      const done = transactionDone(tx);
      tx.objectStore(STORES.revisions).put({ entityKey, revision, tombstone, updatedAt: Date.now() });
      await done;
    },

    async enqueueOutboxBatch({ firstSequence, lastSequence, batchId, deviceId, encryptedDocument, checkpointAfter = null, createdAt = Date.now() }) {
      validateSequenceRange(firstSequence, lastSequence);
      if (typeof batchId !== "string" || !batchId || typeof deviceId !== "string" || !deviceId) {
        throw new TypeError("batchId and deviceId are required.");
      }
      if (!(encryptedDocument instanceof Uint8Array) || encryptedDocument.byteLength === 0) {
        throw new TypeError("Outbox must contain an encrypted Uint8Array document.");
      }
      if (checkpointAfter !== null && (!(checkpointAfter instanceof Uint8Array) || checkpointAfter.byteLength === 0)) {
        throw new TypeError("Outbox checkpoint must be an encrypted Uint8Array document.");
      }
      const tx = transaction([STORES.outbox], "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORES.outbox);
      const existing = await requestResult(store.get(firstSequence));
      if (existing) {
        const oldBytes = existing.encryptedDocument;
        const sameBytes = oldBytes instanceof Uint8Array && oldBytes.byteLength === encryptedDocument.byteLength &&
          oldBytes.every((value, index) => value === encryptedDocument[index]);
        const oldCheckpoint = existing.checkpointAfter;
        const sameCheckpoint = checkpointAfter === null ? oldCheckpoint == null :
          oldCheckpoint instanceof Uint8Array && oldCheckpoint.byteLength === checkpointAfter.byteLength &&
          oldCheckpoint.every((value, index) => value === checkpointAfter[index]);
        const identical = existing.batchId === batchId && existing.deviceId === deviceId &&
          existing.lastSequence === lastSequence && sameBytes && sameCheckpoint;
        if (!identical) {
          tx.abort();
          try { await done; } catch {}
          throw new Error("Outbox sequence range is immutable and already occupied.");
        }
        await done;
        return;
      }
      store.put({ firstSequence, lastSequence, batchId, deviceId, encryptedDocument, checkpointAfter, createdAt });
      await done;
    },

    async listOutboxBatches() {
      const tx = transaction([STORES.outbox]);
      const done = transactionDone(tx);
      const rows = await requestResult(tx.objectStore(STORES.outbox).getAll());
      await done;
      return rows.sort((a, b) => a.firstSequence - b.firstSequence);
    },

    async removeOutboxBatch(firstSequence, expectedBatchId) {
      validatePositiveInteger(firstSequence, "firstSequence");
      const tx = transaction([STORES.outbox], "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORES.outbox);
      const existing = await requestResult(store.get(firstSequence));
      if (existing?.batchId === expectedBatchId) store.delete(firstSequence);
      await done;
      return existing?.batchId === expectedBatchId;
    }
  };
}
