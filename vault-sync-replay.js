import { compareSyncRevision } from "./vault-sync-batch.js";
import { makeEntityRevisionKey, validateSequenceRange } from "./vault-sync-store.js";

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

      const staged = new Map();
      let changedState = false;
      for (const change of batch.changes) {
        const entityKey = makeEntityRevisionKey(change.entityType, change.entitySyncId);
        const stagedRecord = staged.get(entityKey);
        const storedRecord = stagedRecord ?? await store.getRevisionRecord(entityKey);
        const baseline = baselineRevisions.get(entityKey);
        const currentRevision = storedRecord?.revision ?? baseline ?? null;
        if (currentRevision && compareSyncRevision(change.revision, currentRevision) <= 0) {
          summary.ignoredChanges++;
          continue;
        }
        await applyChange(change);
        changedState = true;
        staged.set(entityKey, {
          entityKey,
          revision: change.revision,
          tombstone: change.operation === "delete"
        });
        summary.appliedChanges++;
      }

      // Persist the encrypted snapshot before advancing the cursor. If the tab
      // crashes between these steps, replay is safe and idempotent.
      if (changedState) await persistState();
      const committed = await store.commitRemoteBatch({
        deviceId,
        batchId: batch.batchId,
        firstSequence: batch.firstSequence,
        lastSequence: batch.lastSequence,
        revisions: [...staged.values()]
      });
      cursor = { deviceId, nextSequence: committed.nextSequence };
      if (committed.status === "duplicate") summary.skippedBatches++;
      else summary.appliedBatches++;
    }
  }
  return summary;
}
