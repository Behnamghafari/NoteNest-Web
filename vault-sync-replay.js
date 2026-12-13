import { compareSyncRevision } from "./vault-sync-batch.js";
import { makeEntityRevisionKey, validateSequenceRange } from "./vault-sync-store.js";

/**
 * Select only immutable remote batches that this browser has not acknowledged.
 * The current device's changes are already present in its local snapshot.
 */
export function selectPendingBatchFiles(entries, cursors, localDeviceId) {
  if (!Array.isArray(entries) || !(cursors instanceof Map) ||
      typeof localDeviceId !== "string" || !localDeviceId) {
    throw new TypeError("Invalid incremental sync selection input.");
  }
  return entries.filter(entry =>
    entry && typeof entry.deviceId === "string" &&
    entry.deviceId !== localDeviceId &&
    Number.isSafeInteger(entry.last) && entry.last > 0 &&
    entry.last >= (cursors.get(entry.deviceId)?.nextSequence ?? 1)
  );
}

function assertBatch(batch) {
  if (!batch || typeof batch.deviceId !== "string" || !batch.deviceId ||
      typeof batch.batchId !== "string" || !batch.batchId) throw new TypeError("Invalid remote batch identity.");
  validateSequenceRange(batch.firstSequence, batch.lastSequence);
  if (!Array.isArray(batch.changes) || batch.changes.length !== batch.lastSequence - batch.firstSequence + 1) {
    throw new TypeError("Remote batch changes do not match its sequence range.");
  }
}

export async function replayRemoteBatches({
  batches,
  store,
  applyChange,
  persistState,
  baselineRevisions = new Map()
}) {
  if (!Array.isArray(batches) || !store || typeof applyChange !== "function" ||
      typeof persistState !== "function") throw new TypeError("Replay dependencies are incomplete.");

  const grouped = new Map();
  for (const batch of batches) {
    assertBatch(batch);
    if (!grouped.has(batch.deviceId)) grouped.set(batch.deviceId, []);
    grouped.get(batch.deviceId).push(batch);
  }

  const summary = { appliedBatches: 0, skippedBatches: 0, appliedChanges: 0, ignoredChanges: 0 };
  const eligible = [];
  for (const [deviceId, deviceBatches] of [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    deviceBatches.sort((a, b) => a.firstSequence - b.firstSequence);
    let cursor = await store.getCursor(deviceId);

    for (const batch of deviceBatches) {
      if (batch.lastSequence < cursor.nextSequence) {
        summary.skippedBatches++;
        continue;
      }
      if (batch.firstSequence < cursor.nextSequence) {
        throw new Error("Overlapping remote batch sequence for device " + deviceId + ".");
      }
      if (batch.firstSequence > cursor.nextSequence) {
        throw new Error("Gap in remote batch sequence for device " + deviceId +
          ": expected " + cursor.nextSequence + ", received " + batch.firstSequence + ".");
      }
      eligible.push({ deviceId, batch });
      cursor = { deviceId, nextSequence: batch.lastSequence + 1 };
    }
  }

  // Resolve cross-batch dependencies before persisting a snapshot. Folder
  // records are applied first, so notes never need to be persisted while
  // their referenced folders are still waiting in another device's batch.
  const staged = new Map();
  for (const entityType of ["folder", "note"]) {
    for (const entry of eligible) {
      for (const change of entry.batch.changes) {
        if (change.entityType !== entityType) continue;
        const entityKey = makeEntityRevisionKey(change.entityType, change.entitySyncId);
        const current = staged.get(entityKey) ?? await store.getRevisionRecord(entityKey);
        const baseline = baselineRevisions.get(entityKey);
        const currentRevision = current?.revision ?? baseline ?? null;
        if (currentRevision && compareSyncRevision(change.revision, currentRevision) <= 0) {
          summary.ignoredChanges++;
          continue;
        }
        await applyChange(change);
        const revisionRecord = {
          entityKey,
          revision: change.revision,
          tombstone: change.operation === "delete"
        };
        staged.set(entityKey, revisionRecord);
        summary.appliedChanges++;
      }
    }
  }

  // Persist the complete dependency-resolved state before advancing any
  // durable cursor. If persistence fails, every remote batch remains replayable.
  if (summary.appliedChanges) await persistState();

  // Store every staged winning revision in the first eligible batch commit.
  // If a later per-device cursor commit fails, already-committed cursors must
  // never get ahead of the revision records needed to resolve future replays.
  // The snapshot is persisted before this point, so a retry can safely skip
  // already-applied changes while advancing the remaining cursors.
  if (eligible.length && staged.size) eligible[0].revisions = [...staged.values()];
  for (const entry of eligible) {
    const committed = await store.commitRemoteBatch({
      deviceId: entry.deviceId,
      batchId: entry.batch.batchId,
      firstSequence: entry.batch.firstSequence,
      lastSequence: entry.batch.lastSequence,
      revisions: entry.revisions || []
    });
    if (committed.status === "duplicate") summary.skippedBatches++;
    else summary.appliedBatches++;
  }
  return summary;
}
