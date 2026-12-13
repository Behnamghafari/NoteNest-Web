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
  randomUUID = () => crypto.randomUUID(), encode = encodeSyncBatch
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
      batchId, deviceId: canonicalDeviceId, encryptedDocument, createdAt: now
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
    const removed = await store.removeOutboxBatch(entry.firstSequence, entry.batchId);
    if (!removed) throw new Error("Drive publication succeeded but the matching outbox entry could not be acknowledged.");
    results.push({ ...result, batchId: entry.batchId, firstSequence: entry.firstSequence });
  }
  return results;
}

/** Build and encrypt one batch directly from acknowledged/current shared snapshots. */
export async function prepareSnapshotOutboxBatch({
  store, deviceId, previousSnapshot, currentSnapshot, vaultKey,
  now = Date.now(), randomUUID = () => crypto.randomUUID(), encode = encodeSyncBatch
}) {
  const changes = buildSnapshotChanges(previousSnapshot, currentSnapshot, { now, randomUUID });
  if (changes.length === 0) return { status: "unchanged", changes: 0, batch: null };
  if (changes.length > MAX_CHANGES_PER_BATCH) {
    throw new RangeError("Shared snapshot has more than 500 changes; split it into ordered batches before enqueueing.");
  }
  const prepared = await prepareEncryptedOutboxBatch({
    store, deviceId, changes, vaultKey, now, randomUUID, encode
  });
  return { status: "queued", changes: changes.length, ...prepared };
}
