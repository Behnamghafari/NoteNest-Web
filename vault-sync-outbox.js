import { encodeSyncBatch, decodeSyncBatch } from "./vault-sync-batch.js";
import { publishEncryptedSyncBatch } from "./vault-sync-drive.js";
import { buildSnapshotChanges } from "./vault-sync-diff.js";

const MAX_CHANGES_PER_BATCH = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireUuid(value, label) {
  if (typeof value !== "string" || !UUID.test(value)) throw new TypeError("Invalid " + label + " UUID.");
  return value.toLowerCase();
}

/**
 * Converts a prepared list of shared entity changes into one durable,
 * encrypted outbox batch. Sequence reservation and outbox insertion are
 * separate transactions; a failed encode can leave a harmless sequence gap,
 * so callers must not continue publishing later ranges until repaired.
 */
export async function prepareEncryptedOutboxBatch({
  store, deviceId, changes, vaultKey, now = Date.now(),
  randomUUID = () => crypto.randomUUID(), encode = encodeSyncBatch, checkpointAfter = null
}) {
  if (!store || typeof store.reserveOutboxSequences !== "function" ||
      typeof store.enqueueOutboxBatch !== "function") throw new TypeError("A durable sync store is required.");
  const canonicalDeviceId = requireUuid(deviceId, "device");
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > MAX_CHANGES_PER_BATCH) {
    throw new TypeError("A sync batch must contain between 1 and 500 changes.");
  }
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid batch timestamp.");

  const batchId = requireUuid(randomUUID(), "batch");
  const changeIds = changes.map(item => requireUuid(item?.changeId || randomUUID(), "change"));
  const range = await store.reserveOutboxSequences(changes.length);
  try {
    const normalizedChanges = changes.map((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new TypeError("Invalid pending sync change.");
      const updatedAt = item.revision?.updatedAt ?? (item.operation === "upsert" ? item.payload?.updatedAt : now);
      if (!Number.isSafeInteger(updatedAt) || updatedAt < 0) throw new TypeError("Invalid change revision timestamp.");
      return {
        ...item,
        changeId: changeIds[index],
        sequence: range.firstSequence + index,
        revision: { updatedAt, deviceId: canonicalDeviceId, changeId: changeIds[index] }
      };
    });
    const batch = {
      protocolVersion: 1, batchId, deviceId: canonicalDeviceId,
      firstSequence: range.firstSequence, lastSequence: range.lastSequence,
      createdAt: now, changes: normalizedChanges
    };
    const encryptedDocument = await encode(batch, vaultKey);
    await store.enqueueOutboxBatch({
      firstSequence: batch.firstSequence, lastSequence: batch.lastSequence,
      batchId, deviceId: canonicalDeviceId, encryptedDocument, checkpointAfter, createdAt: now
    });
    return { batch, encryptedDocument };
  } catch (error) {
    if (typeof store.rollbackOutboxSequences === "function") {
      const rolledBack = await store.rollbackOutboxSequences(range);
      if (!rolledBack) {
        throw new Error("Batch preparation failed and its reserved sequence range could not be rolled back safely: " + error.message);
      }
    }
    throw error;
  }
}

/**
 * Publishes durable outbox entries in sequence order. A batch is removed only
 * after Drive confirms publication or an identical immutable retry is found.
 */
export async function publishPendingOutbox({
  store, folderId, vaultKey, driveStore, getAccessToken, decode = decodeSyncBatch
}) {
  if (!store || typeof store.listOutboxBatches !== "function" ||
      typeof store.removeOutboxBatch !== "function" || !driveStore || typeof getAccessToken !== "function") {
    throw new TypeError("Outbox publication dependencies are incomplete.");
  }
  const pending = await store.listOutboxBatches();
  const results = [];
  for (const entry of pending) {
    const batch = await decode(entry.encryptedDocument, vaultKey);
    if (batch.deviceId !== entry.deviceId ||
        batch.batchId !== entry.batchId ||
        batch.firstSequence !== entry.firstSequence ||
        batch.lastSequence !== entry.lastSequence) {
      throw new Error("Encrypted outbox metadata does not match its durable index; refusing publication.");
    }
    const accessToken = getAccessToken();
    if (typeof accessToken !== "string" || !accessToken) throw new Error("An active Google Drive session is required.");
    const result = await publishEncryptedSyncBatch({
      accessToken,
      folderId,
      batch,
      encryptedDocument: entry.encryptedDocument,
      decodeSyncBatch: document => decode(document, vaultKey),
      driveStore
    });
    if (entry.checkpointAfter) {
      if (typeof store.setMetaValue !== "function") {
        throw new Error("The sync store cannot persist an acknowledged encrypted checkpoint.");
      }
      await store.setMetaValue("acknowledgedSnapshot", entry.checkpointAfter);
    }
    const removed = await store.removeOutboxBatch(entry.firstSequence, entry.batchId);
    if (!removed) throw new Error("Drive publication succeeded but the matching outbox entry could not be acknowledged.");
    results.push({ ...result, batchId: entry.batchId, firstSequence: entry.firstSequence });
  }
  return results;
}

/** Build and encrypt one batch directly from acknowledged/current shared snapshots. */
export async function prepareSnapshotOutboxBatch({
  store, deviceId, previousSnapshot, currentSnapshot, vaultKey,
  now = Date.now(), randomUUID = () => crypto.randomUUID(), encode = encodeSyncBatch, checkpointAfter = null
}) {
  const changes = buildSnapshotChanges(previousSnapshot, currentSnapshot, { now, randomUUID });
  if (changes.length === 0) return { status: "unchanged", changes: 0, batch: null };
  if (changes.length > MAX_CHANGES_PER_BATCH) {
    throw new RangeError("Shared snapshot has more than 500 changes; split it into ordered batches before enqueueing.");
  }
  const prepared = await prepareEncryptedOutboxBatch({
    store, deviceId, changes, vaultKey, now, randomUUID, encode, checkpointAfter
  });
  return { status: "queued", changes: changes.length, ...prepared };
}


function applyChangeToSnapshot(snapshot, change) {
  const collection = change.entityType === "folder" ? snapshot.folders :
    change.entityType === "note" ? snapshot.notes : null;
  if (!collection) throw new TypeError("Unsupported entity type in checkpoint changes.");
  if (change.operation === "upsert") {
    if (!change.payload || change.payload.syncId !== change.entitySyncId) {
      throw new TypeError("Checkpoint upsert payload identity mismatch.");
    }
    const index = collection.findIndex(item => item.syncId === change.entitySyncId);
    if (index < 0) collection.push(structuredClone(change.payload));
    else collection[index] = structuredClone(change.payload);
  } else if (change.operation === "delete") {
    const index = collection.findIndex(item => item.syncId === change.entitySyncId);
    if (index >= 0) collection.splice(index, 1);
  } else {
    throw new TypeError("Unsupported checkpoint operation.");
  }
}

/** Splits large diffs into ordered <=500-change batches with encrypted per-batch checkpoints. */
export async function prepareSnapshotOutboxBatches({
  store, deviceId, previousSnapshot, currentSnapshot, vaultKey, encryptCheckpoint,
  now = Date.now(), randomUUID = () => crypto.randomUUID(), encode = encodeSyncBatch
}) {
  if (typeof encryptCheckpoint !== "function") throw new TypeError("An encrypted checkpoint factory is required.");
  const changes = buildSnapshotChanges(previousSnapshot, currentSnapshot, { now, randomUUID });
  if (!changes.length) return { status: "unchanged", changes: 0, batches: [] };
  const working = {
    ...previousSnapshot, exportedAt: now,
    folders: (previousSnapshot.folders || []).map(item => ({ ...item })),
    notes: (previousSnapshot.notes || []).map(item => ({ ...item }))
  };
  const prepared = [];
  for (let offset = 0; offset < changes.length; offset += MAX_CHANGES_PER_BATCH) {
    const chunk = changes.slice(offset, offset + MAX_CHANGES_PER_BATCH);
    for (const change of chunk) applyChangeToSnapshot(working, change);
    working.exportedAt = now;
    const checkpointAfter = await encryptCheckpoint({
      ...working,
      folders: working.folders.map(item => ({ ...item })),
      notes: working.notes.map(item => ({ ...item }))
    });
    if (!(checkpointAfter instanceof Uint8Array) || checkpointAfter.byteLength === 0) {
      throw new TypeError("Checkpoint factory must return an encrypted Uint8Array.");
    }
    prepared.push(await prepareEncryptedOutboxBatch({
      store, deviceId, changes: chunk, vaultKey, now, randomUUID, encode, checkpointAfter
    }));
  }
  return { status: "queued", changes: changes.length, batches: prepared };
}
