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
