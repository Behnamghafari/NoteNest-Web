// Immutable Google Drive publication contract for Android-compatible Notes batches.
// This module is deliberately transport-agnostic: callers must provide a Drive
// store and the Android-compatible batch decoder. It never mutates an existing file.
const PREFIX = "notenest-sync-v1-";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CHANGES_PER_BATCH = 500;

function canonicalUuid(value, label) {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new TypeError("Invalid " + label + " UUID.");
  }
  return value.toLowerCase();
}

export function createSyncBatchFileName(deviceId, firstSequence, lastSequence) {
  const device = canonicalUuid(deviceId, "device");
  if (!Number.isSafeInteger(firstSequence) || firstSequence <= 0 ||
      !Number.isSafeInteger(lastSequence) || lastSequence < firstSequence ||
      lastSequence >= Number.MAX_SAFE_INTEGER ||
      lastSequence - firstSequence >= MAX_CHANGES_PER_BATCH) {
    throw new TypeError("Invalid sync batch sequence range.");
  }
  return PREFIX + device + "-" + firstSequence + "-" + lastSequence + ".json";
}

export function selectValidSyncBatchFiles(files) {
  if (!Array.isArray(files)) throw new TypeError("Drive sync file list must be an array.");
  const validFiles = [];
  let ignoredFiles = 0;
  for (const file of files) {
    if (typeof file?.name !== "string" || !file.name.startsWith(PREFIX)) continue;
    try {
      const parsed = parseSyncBatchFileName(file.name);
      if (parsed && typeof file.id === "string" && file.id) {
        validFiles.push({ file, deviceId: parsed.deviceId, first: parsed.firstSequence, last: parsed.lastSequence });
      } else {
        ignoredFiles++;
      }
    } catch {
      // Unrelated or legacy files that merely share the prefix must not block
      // valid Notes batches from being replayed.
      ignoredFiles++;
    }
  }
  validFiles.sort((a, b) => a.deviceId.localeCompare(b.deviceId) || a.first - b.first);
  return { validFiles, ignoredFiles };
}

export function parseSyncBatchFileName(fileName) {
  if (typeof fileName !== "string" || !fileName.startsWith(PREFIX)) return null;
  const match = /^(notenest-sync-v1-)([0-9a-fA-F-]{36})-([1-9][0-9]*)-([1-9][0-9]*)\.json$/.exec(fileName);
  if (!match) throw new TypeError("Malformed NoteNest sync batch filename.");
  const deviceId = canonicalUuid(match[2], "device");
  const firstSequence = Number(match[3]);
  const lastSequence = Number(match[4]);
  if (!Number.isSafeInteger(firstSequence) || !Number.isSafeInteger(lastSequence) ||
      lastSequence < firstSequence || lastSequence >= Number.MAX_SAFE_INTEGER ||
      lastSequence - firstSequence >= MAX_CHANGES_PER_BATCH) {
    throw new TypeError("Invalid sync batch sequence range.");
  }
  return { deviceId, firstSequence, lastSequence };
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ":" + canonicalJson(value[key])
  ).join(",") + "}";
}

/**
 * Publish one already-encrypted batch as an immutable Drive file.
 *
 * A retry first discovers the deterministic filename. If it exists, the file
 * is decrypted and compared with the exact pending batch. Conflicts and
 * duplicate filenames fail closed; this function never PATCHes a batch.
 */
export async function publishEncryptedSyncBatch({
  accessToken, folderId, batch, encryptedDocument, decodeSyncBatch, driveStore
}) {
  if (typeof accessToken !== "string" || !accessToken ||
      typeof folderId !== "string" || !folderId ||
      !batch || typeof batch !== "object" ||
      !(encryptedDocument instanceof Uint8Array) || encryptedDocument.byteLength === 0 ||
      typeof decodeSyncBatch !== "function" || !driveStore) {
    throw new TypeError("Incomplete encrypted sync batch publication request.");
  }
  const fileName = createSyncBatchFileName(batch.deviceId, batch.firstSequence, batch.lastSequence);
  if (!Array.isArray(batch.changes) || batch.changes.length !== batch.lastSequence - batch.firstSequence + 1 ||
      batch.changes.length === 0 || batch.changes.length > MAX_CHANGES_PER_BATCH) {
    throw new TypeError("Batch changes do not match the filename sequence range.");
  }

  const existing = await driveStore.findEncryptedSyncBatch(accessToken, folderId, fileName);
  if (!Array.isArray(existing)) throw new TypeError("Drive lookup returned an invalid result.");
  if (existing.length > 1) {
    throw new Error("Multiple Drive files use the same sync batch filename; manual recovery is required.");
  }
  if (existing.length === 1) {
    const remoteBytes = await driveStore.downloadEncryptedSyncBatch(accessToken, existing[0].id);
    const remoteBatch = await decodeSyncBatch(remoteBytes);
    if (canonicalJson(remoteBatch) !== canonicalJson(batch)) {
      throw new Error("An existing immutable sync batch filename contains different data; refusing to overwrite it.");
    }
    return { status: "already-published", file: existing[0], fileName };
  }

  const created = await driveStore.uploadEncryptedSyncBatch(
    accessToken, folderId, fileName, encryptedDocument
  );
  if (!created || created.name !== fileName || typeof created.id !== "string" || !created.id) {
    throw new Error("Google Drive did not confirm the expected immutable sync batch file.");
  }
  return { status: "published", file: created, fileName };
}

export { PREFIX as SYNC_BATCH_FILE_PREFIX };
