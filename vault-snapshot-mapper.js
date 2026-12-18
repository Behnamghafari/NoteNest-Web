// Lossless mapping between Android v1 records and the browser's in-memory model.
// Keep note-lock credentials and editor preferences opaque: the Web client must
// preserve them even before it implements note-lock editing.
const DEFAULT_LOCK_ITERATIONS = 600_000;

export function noteFromSnapshot(record) {
  return {
    id: record.syncId,
    title: record.title,
    content: record.content,
    folderId: record.folderSyncId ?? null,
    favorite: record.isFavorite,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lockMetadataVersion: record.lockMetadataVersion ?? null,
    lockSalt: record.lockSalt ?? null,
    lockHash: record.lockHash ?? null,
    lockIterations: record.lockIterations ?? DEFAULT_LOCK_ITERATIONS,
    fontSize: record.fontSize ?? null,
    syncOverride: Object.prototype.hasOwnProperty.call(record, "syncOverride") ? record.syncOverride : true,
    driveSyncedAt: Number.isSafeInteger(record.driveSyncedAt) ? record.driveSyncedAt : null
  };
}

export function noteToSnapshot(note) {
  return {
    syncId: note.id,
    title: note.title,
    content: note.content,
    folderSyncId: note.folderId ?? null,
    isFavorite: note.favorite === true,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    lockMetadataVersion: note.lockMetadataVersion ?? null,
    lockSalt: note.lockSalt ?? null,
    lockHash: note.lockHash ?? null,
    lockIterations: note.lockIterations ?? DEFAULT_LOCK_ITERATIONS,
    fontSize: note.fontSize ?? null
  };
}

export function noteFromSyncPayload(payload) {
  return noteFromSnapshot(payload);
}
