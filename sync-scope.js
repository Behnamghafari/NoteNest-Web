// Mirrors Android SyncScopeResolver semantics for NoteNest Web.
// A null override inherits from the parent; root items are private by default.
function indexFolders(folders) {
  if (!Array.isArray(folders)) throw new TypeError("folders must be an array.");
  const byId = new Map();
  for (const folder of folders) {
    if (!folder || typeof folder.id !== "string" || !folder.id || byId.has(folder.id)) {
      throw new TypeError("Invalid or duplicate folder identity.");
    }
    if (folder.syncOverride !== null && folder.syncOverride !== undefined && typeof folder.syncOverride !== "boolean") {
      throw new TypeError("Folder syncOverride must be boolean or null.");
    }
    byId.set(folder.id, folder);
  }
  return byId;
}

function isFolderSharedById(folderId, byId, visiting = new Set()) {
  if (folderId == null) return false;
  const folder = byId.get(folderId);
  if (!folder) return false;
  if (typeof folder.syncOverride === "boolean") return folder.syncOverride;
  if (visiting.has(folderId)) return false;
  visiting.add(folderId);
  const result = folder.parentSyncId == null
    ? false
    : isFolderSharedById(folder.parentSyncId, byId, visiting);
  visiting.delete(folderId);
  return result;
}

function isFolderExplicitlyLocalById(folderId, byId, visiting = new Set()) {
  if (folderId == null) return false;
  const folder = byId.get(folderId);
  if (!folder) return false;
  if (typeof folder.syncOverride === "boolean") return folder.syncOverride === false;
  if (visiting.has(folderId)) return false;
  visiting.add(folderId);
  const result = folder.parentSyncId == null
    ? false
    : isFolderExplicitlyLocalById(folder.parentSyncId, byId, visiting);
  visiting.delete(folderId);
  return result;
}

export function isFolderShared(folderOrId, folders) {
  const byId = indexFolders(folders);
  const folderId = typeof folderOrId === "string" ? folderOrId : folderOrId?.id;
  return isFolderSharedById(folderId, byId);
}

export function isNoteShared(note, folders) {
  if (!note || typeof note !== "object") throw new TypeError("note is required.");
  if (note.syncOverride !== null && note.syncOverride !== undefined) {
    if (typeof note.syncOverride !== "boolean") throw new TypeError("Note syncOverride must be boolean or null.");
    return note.syncOverride;
  }
  const byId = indexFolders(folders);
  return isFolderSharedById(note.folderId ?? null, byId);
}

export function isFolderExplicitlyLocalOnly(folderOrId, folders) {
  const byId = indexFolders(folders);
  const folderId = typeof folderOrId === "string" ? folderOrId : folderOrId?.id;
  return isFolderExplicitlyLocalById(folderId, byId);
}

export function isNoteExplicitlyLocalOnly(note, folders) {
  if (!note || typeof note !== "object") throw new TypeError("note is required.");
  if (note.syncOverride !== null && note.syncOverride !== undefined) {
    if (typeof note.syncOverride !== "boolean") throw new TypeError("Note syncOverride must be boolean or null.");
    return note.syncOverride === false;
  }
  const byId = indexFolders(folders);
  return note.folderId == null ? false : isFolderExplicitlyLocalById(note.folderId, byId);
}

export function sharedParentSyncId(folderId, folders) {
  if (folderId == null) return null;
  const byId = indexFolders(folders);
  const folder = byId.get(folderId);
  return folder && isFolderSharedById(folderId, byId) ? folder.id : null;
}


// Produces a detached, Android-compatible view containing only shared records.
// A shared child of a private folder is promoted to the shared root, matching
// Android's sharedParentSyncId behavior.
export function selectSharedEntities(folders, notes) {
  const byId = indexFolders(folders);
  if (!Array.isArray(notes)) throw new TypeError("notes must be an array.");
  const sharedFolders = folders.filter(folder => isFolderSharedById(folder.id, byId));
  const sharedIds = new Set(sharedFolders.map(folder => folder.id));
  const orderedFolders = [];
  const visited = new Set();
  const visiting = new Set();
  function visitSharedFolder(folder) {
    if (visited.has(folder.id)) return;
    if (visiting.has(folder.id)) throw new TypeError("Shared folder hierarchy contains a cycle.");
    visiting.add(folder.id);
    if (folder.parentSyncId != null && sharedIds.has(folder.parentSyncId)) {
      visitSharedFolder(byId.get(folder.parentSyncId));
    }
    visiting.delete(folder.id);
    visited.add(folder.id);
    orderedFolders.push(folder);
  }
  sharedFolders.forEach(visitSharedFolder);
  const selectedFolders = orderedFolders.map(folder => ({
    ...folder,
    parentSyncId: folder.parentSyncId != null && sharedIds.has(folder.parentSyncId)
      ? folder.parentSyncId : null
  }));
  const selectedNotes = notes.filter(note => isNoteShared(note, folders)).map(note => ({
    ...note,
    folderId: note.folderId != null && sharedIds.has(note.folderId) ? note.folderId : null
  }));
  return { folders: selectedFolders, notes: selectedNotes };
}
