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
