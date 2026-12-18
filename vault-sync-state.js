import { noteFromSyncPayload } from "./vault-snapshot-mapper.js";
import { isFolderExplicitlyLocalOnly, isNoteExplicitlyLocalOnly } from "./sync-scope.js";

/**
 * Create an isolated working copy for remote replay. The visible in-memory
 * state must not be mutated until its encrypted snapshot has been persisted.
 */
export function cloneNoteSyncState(state) {
  if (!state || !Array.isArray(state.notes) || !Array.isArray(state.folders)) {
    throw new TypeError("Invalid Notes state for sync replay.");
  }
  return {
    folders: state.folders.map(folder => ({ ...folder })),
    notes: state.notes.map(note => ({ ...note }))
  };
}

/** Apply one validated Android-compatible change to an isolated working copy. */
export function applyRemoteNoteSyncChange(state, change) {
  if (!state || !Array.isArray(state.notes) || !Array.isArray(state.folders) ||
      !change || (change.entityType !== "note" && change.entityType !== "folder") ||
      typeof change.entitySyncId !== "string" ||
      (change.operation !== "upsert" && change.operation !== "delete")) {
    throw new TypeError("Invalid remote Notes change.");
  }

  if (change.operation === "delete") {
    const revisionTime = Number.isSafeInteger(change.revision?.updatedAt)
      ? change.revision.updatedAt : 0;
    if (change.entityType === "note") {
      const existing = state.notes.find(note => note.id === change.entitySyncId);
      if (existing && isNoteExplicitlyLocalOnly(existing, state.folders)) {
        // Match Android: a remote tombstone removes the shared copy, not an
        // explicitly local-only copy retained on this device.
        existing.updatedAt = Math.max(existing.updatedAt || 0, revisionTime);
      } else {
        state.notes = state.notes.filter(note => note.id !== change.entitySyncId);
      }
    } else {
      const existing = state.folders.find(folder => folder.id === change.entitySyncId);
      if (existing && isFolderExplicitlyLocalOnly(existing, state.folders)) {
        // Keep the private folder and advance its revision floor, as Android does.
        existing.updatedAt = Math.max(existing.updatedAt || 0, revisionTime);
      } else {
        state.folders = state.folders.filter(folder => folder.id !== change.entitySyncId);
        state.notes.forEach(note => {
          if (note.folderId === change.entitySyncId) note.folderId = null;
        });
        state.folders.forEach(folder => {
          if (folder.parentSyncId === change.entitySyncId) folder.parentSyncId = null;
        });
      }
    }
    return;
  }

  const payload = change.payload;
  if (!payload || payload.syncId !== change.entitySyncId) {
    throw new TypeError("Remote Notes change payload identity mismatch.");
  }

  if (change.entityType === "note") {
    const item = { ...noteFromSyncPayload(payload), driveSyncedAt: payload.updatedAt };
    const index = state.notes.findIndex(note => note.id === item.id);
    if (index < 0) state.notes.push(item);
    else state.notes[index] = item;
    return;
  }

  const item = {
    id: payload.syncId,
    name: payload.name,
    parentSyncId: payload.parentSyncId ?? null,
    createdAt: payload.createdAt,
    updatedAt: payload.updatedAt,
    syncOverride: true
  };
  const index = state.folders.findIndex(folder => folder.id === item.id);
  if (index < 0) state.folders.push(item);
  else state.folders[index] = item;
}
