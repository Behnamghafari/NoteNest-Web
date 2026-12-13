// Hierarchical presentation helpers for NoteNest note folders.
function compareFolders(a, b) {
  return String(a.name || "").localeCompare(String(b.name || ""), "fa") ||
    String(a.id).localeCompare(String(b.id));
}

export function buildFolderTree(folders) {
  if (!Array.isArray(folders)) throw new TypeError("Folders must be an array.");
  const byId = new Map(folders.filter(folder => folder && typeof folder.id === "string").map(folder => [folder.id, folder]));
  const children = new Map();
  const roots = [];
  for (const folder of byId.values()) {
    const parentId = folder.parentSyncId ?? null;
    if (parentId && parentId !== folder.id && byId.has(parentId)) {
      if (!children.has(parentId)) children.set(parentId, []);
      children.get(parentId).push(folder);
    } else {
      roots.push(folder);
    }
  }
  roots.sort(compareFolders);
  for (const items of children.values()) items.sort(compareFolders);
  const result = [];
  const visited = new Set();
  function visit(folder, depth) {
    if (visited.has(folder.id)) return;
    visited.add(folder.id);
    result.push({ folder, depth });
    for (const child of children.get(folder.id) || []) visit(child, depth + 1);
  }
  for (const root of roots) visit(root, 0);
  // Malformed or cyclic legacy data is still displayed, but cannot recurse forever.
  for (const folder of [...byId.values()].sort(compareFolders)) visit(folder, 0);
  return result;
}

export function getFolderPath(folderId, folders) {
  if (typeof folderId !== "string" || !Array.isArray(folders)) return "";
  const byId = new Map(folders.filter(folder => folder && typeof folder.id === "string").map(folder => [folder.id, folder]));
  const parts = [];
  const visited = new Set();
  let current = byId.get(folderId);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    parts.unshift(String(current.name || "پوشه"));
    current = current.parentSyncId ? byId.get(current.parentSyncId) : null;
  }
  return parts.join(" / ");
}
