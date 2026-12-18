import { isNoteShared, selectSharedEntities } from "./sync-scope.js";

/** A note is green only when its current revision was acknowledged by Drive. */
export function isNoteDriveSynced(note, folders) {
  return Boolean(note && Number.isSafeInteger(note.updatedAt) &&
    Number.isSafeInteger(note.driveSyncedAt) && note.driveSyncedAt === note.updatedAt &&
    isNoteShared(note, folders));
}

/** Mark only records in the shared projection as Drive-acknowledged. */
export function markSharedNotesSynced(notes, folders) {
  if (!Array.isArray(notes) || !Array.isArray(folders)) {
    throw new TypeError("notes and folders must be arrays.");
  }
  const sharedIds = new Set(selectSharedEntities(folders, notes).notes.map(note => note.id));
  return notes.map(note => sharedIds.has(note.id) && Number.isSafeInteger(note.updatedAt)
    ? { ...note, driveSyncedAt: note.updatedAt }
    : note);
}

/** Mark only note upserts included in the successfully published outbox. */
export function markAcknowledgedNotesSynced(notes, folders, acknowledgedNoteIds) {
  if (!Array.isArray(notes) || !Array.isArray(folders) || !Array.isArray(acknowledgedNoteIds)) {
    throw new TypeError("notes, folders and acknowledgedNoteIds must be arrays.");
  }
  const sharedIds = new Set(selectSharedEntities(folders, notes).notes.map(note => note.id));
  const acknowledgedIds = new Set(acknowledgedNoteIds);
  return notes.map(note => sharedIds.has(note.id) && acknowledgedIds.has(note.id) && Number.isSafeInteger(note.updatedAt)
    ? { ...note, driveSyncedAt: note.updatedAt }
    : note);
}

/**
 * A cached browser snapshot can be newer than the Drive snapshot overall.
 * A note is acknowledged only if the exact current revision is present in
 * the authenticated Drive snapshot; a newer local edit stays red.
 */
export function markNotesMatchingRemoteSnapshot(notes, folders, remoteNotes) {
  if (!Array.isArray(notes) || !Array.isArray(folders) || !Array.isArray(remoteNotes)) {
    throw new TypeError("notes, folders and remoteNotes must be arrays.");
  }
  const sharedIds = new Set(selectSharedEntities(folders, notes).notes.map(note => note.id));
  const remoteRevisions = new Map(
    remoteNotes
      .filter(record => record && typeof record.syncId === "string" && Number.isSafeInteger(record.updatedAt))
      .map(record => [record.syncId, record.updatedAt])
  );
  return notes.map(note => {
    const remoteUpdatedAt = remoteRevisions.get(note.id);
    const isAcknowledged = sharedIds.has(note.id) &&
      Number.isSafeInteger(note.updatedAt) &&
      remoteUpdatedAt === note.updatedAt;
    return { ...note, driveSyncedAt: isAcknowledged ? note.updatedAt : null };
  });
}
