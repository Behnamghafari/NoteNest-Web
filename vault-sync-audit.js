/**
 * Read-only consistency check between the decrypted local snapshot and the
 * durable winning revisions recorded by incremental replay.
 *
 * A mismatch means the snapshot may have been replaced or lost after its
 * cursor was advanced. Never repair cursors automatically from this result.
 */
export function auditSnapshotAgainstRevisions(snapshot, revisionRecords) {
  if (!snapshot || !Array.isArray(snapshot.notes) || !Array.isArray(snapshot.folders) ||
      !Array.isArray(revisionRecords)) {
    throw new TypeError("Invalid snapshot revision audit input.");
  }

  const entities = new Map();
  snapshot.notes.forEach(note => entities.set("note:" + String(note.id).toLowerCase(), note));
  snapshot.folders.forEach(folder => entities.set("folder:" + String(folder.id).toLowerCase(), folder));

  const mismatches = [];
  for (const record of revisionRecords) {
    if (!record || typeof record.entityKey !== "string" ||
        !record.revision || !Number.isSafeInteger(record.revision.updatedAt) ||
        typeof record.tombstone !== "boolean") {
      mismatches.push({ entityKey: record?.entityKey ?? "unknown", reason: "invalid-revision-record" });
      continue;
    }
    const entity = entities.get(record.entityKey.toLowerCase());
    if (record.tombstone) {
      if (entity && Number(entity.updatedAt) <= record.revision.updatedAt) {
        mismatches.push({ entityKey: record.entityKey, reason: "tombstone-not-reflected" });
      }
      continue;
    }
    if (!entity) {
      mismatches.push({ entityKey: record.entityKey, reason: "entity-missing" });
      continue;
    }
    if (!Number.isSafeInteger(entity.updatedAt) || entity.updatedAt < record.revision.updatedAt) {
      mismatches.push({ entityKey: record.entityKey, reason: "snapshot-revision-behind" });
    }
  }
  return { consistent: mismatches.length === 0, checked: revisionRecords.length, mismatches };
}
