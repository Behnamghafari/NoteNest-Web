// NoteNest Android-compatible Tasks snapshot protocol v1.
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const AAD = "NoteNest:TaskSnapshot:v1";
const CIPHER = "AES-256-GCM";
const MAX_RECORDS = 10_000;
const MAX_ENVELOPE_BYTES = 8 * 1024 * 1024;
const DEVICE_ID_KEY = "notenest.web.tasks.device-id.v1";

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("Invalid Base64URL value.");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  if (toBase64Url(bytes) !== value) throw new TypeError("Non-canonical Base64URL value.");
  return bytes;
}
function assertKey(key) {
  if (!(key instanceof Uint8Array) || key.byteLength !== 32) throw new TypeError("Tasks require the 32-byte NoteNest vault key.");
}
function validateSnapshot(snapshot) {
  if (!snapshot || snapshot.protocolVersion !== 1 ||
      typeof snapshot.deviceId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(snapshot.deviceId) ||
      !Number.isSafeInteger(snapshot.createdAt) || snapshot.createdAt <= 0 ||
      !Array.isArray(snapshot.lists) || !Array.isArray(snapshot.tasks) ||
      snapshot.lists.length > MAX_RECORDS || snapshot.tasks.length > MAX_RECORDS) {
    throw new TypeError("Invalid or unsupported Tasks snapshot.");
  }
  const unique = (items, label) => {
    const ids = items.map(x => x?.syncId);
    if (ids.some(x => typeof x !== "string" || !x) || new Set(ids).size !== ids.length) {
      throw new TypeError("Invalid or duplicate " + label + " syncId.");
    }
  };
  unique(snapshot.lists, "list"); unique(snapshot.tasks, "task");
  const listIds = new Set(snapshot.lists.map(x => x.syncId));
  for (const list of snapshot.lists) {
    if (typeof list.title !== "string" || !list.title.trim() || list.title.length > 120 ||
        !Number.isSafeInteger(list.position) || !Number.isSafeInteger(list.createdAt) || list.createdAt <= 0 ||
        !Number.isSafeInteger(list.updatedAt) || list.updatedAt <= 0 ||
        !(list.deletedAt === null || (Number.isSafeInteger(list.deletedAt) && list.deletedAt > 0)) ||
        typeof list.revisionDeviceId !== "string" || !list.revisionDeviceId ||
        typeof list.revisionChangeId !== "string" || !list.revisionChangeId) {
      throw new TypeError("Invalid task-list record.");
    }
  }
  for (const task of snapshot.tasks) {
    if (!listIds.has(task.listSyncId) || typeof task.title !== "string" || !task.title.trim() ||
        task.title.length > 500 || !(task.description === null || typeof task.description === "string") ||
        (task.description?.length || 0) > 20_000 || typeof task.isCompleted !== "boolean" ||
        !Number.isSafeInteger(task.position) || !Number.isSafeInteger(task.createdAt) || task.createdAt <= 0 ||
        !Number.isSafeInteger(task.updatedAt) || task.updatedAt <= 0 ||
        !(task.completedAt === null || Number.isSafeInteger(task.completedAt)) ||
        !(task.dueAt === null || Number.isSafeInteger(task.dueAt)) ||
        !(task.startAt === null || Number.isSafeInteger(task.startAt)) ||
        !(task.endAt === null || Number.isSafeInteger(task.endAt)) ||
        !(task.deletedAt === null || (Number.isSafeInteger(task.deletedAt) && task.deletedAt > 0)) ||
        typeof task.revisionDeviceId !== "string" || !task.revisionDeviceId ||
        typeof task.revisionChangeId !== "string" || !task.revisionChangeId) {
      throw new TypeError("Invalid task record.");
    }
  }
  return snapshot;
}
async function encryptSnapshot(snapshot, vaultKey) {
  assertKey(vaultKey); validateSnapshot(snapshot);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", vaultKey, { name: "AES-GCM" }, false, ["encrypt"]);
  const plaintext = encoder.encode(JSON.stringify(snapshot));
  try {
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: encoder.encode(AAD), tagLength: 128 }, key, plaintext
    ));
    const envelope = { protocolVersion: 1, payload: { version: 1, cipher: CIPHER, nonce: toBase64Url(nonce), ciphertext: toBase64Url(ciphertext) } };
    const bytes = encoder.encode(JSON.stringify(envelope));
    if (bytes.byteLength > MAX_ENVELOPE_BYTES) throw new TypeError("Encrypted Tasks snapshot is too large.");
    return bytes;
  } finally { plaintext.fill(0); }
}
async function decryptSnapshot(documentBytes, vaultKey) {
  assertKey(vaultKey);
  const bytes = documentBytes instanceof Uint8Array ? documentBytes : new Uint8Array(documentBytes);
  if (!bytes.byteLength || bytes.byteLength > MAX_ENVELOPE_BYTES) throw new TypeError("Encrypted Tasks snapshot is empty or too large.");
  const envelope = JSON.parse(decoder.decode(bytes));
  if (!envelope || envelope.protocolVersion !== 1 || envelope.payload?.version !== 1 || envelope.payload?.cipher !== CIPHER) {
    throw new TypeError("Unsupported encrypted Tasks snapshot.");
  }
  const nonce = fromBase64Url(envelope.payload.nonce), ciphertext = fromBase64Url(envelope.payload.ciphertext);
  if (nonce.byteLength !== 12 || ciphertext.byteLength < 16) throw new TypeError("Invalid Tasks AES-GCM payload.");
  const key = await crypto.subtle.importKey("raw", vaultKey, { name: "AES-GCM" }, false, ["decrypt"]);
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: nonce, additionalData: encoder.encode(AAD), tagLength: 128 }, key, ciphertext
  ));
  try { return validateSnapshot(JSON.parse(decoder.decode(plaintext))); }
  finally { plaintext.fill(0); }
}
function compareText(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

// TaskSnapshotMerger uses Gson() (without serializeNulls and with HTML-safe
// escaping) for its final deterministic tie-break. Mirror that representation
// so simultaneous equal revisions resolve identically on Android and Web.
function androidGsonJson(record) {
  // Kotlin data-class declaration order is the field order Gson serializes.
  // Build that order explicitly instead of trusting arbitrary JS insertion
  // order from UI forms, imports, or merged records.
  const fields = record && Object.hasOwn(record, "listSyncId")
    ? ["syncId", "listSyncId", "title", "description", "isCompleted", "dueAt",
       "position", "createdAt", "updatedAt", "completedAt", "deletedAt",
       "revisionDeviceId", "revisionChangeId", "startAt", "endAt"]
    : ["syncId", "title", "position", "createdAt", "updatedAt", "deletedAt",
       "revisionDeviceId", "revisionChangeId"];
  const ordered = {};
  for (const field of fields) {
    if (record[field] !== null && record[field] !== undefined) ordered[field] = record[field];
  }
  return JSON.stringify(ordered).replace(/[<>&='\\u2028\\u2029]/g, character => ({
    "<": "\\u003c", ">": "\\u003e", "&": "\\u0026",
    "=": "\\u003d", "'": "\\u0027",
    "\\u2028": "\\u2028", "\\u2029": "\\u2029"
  })[character]);
}
function compareRecords(a, b, isList) {
  return a.updatedAt - b.updatedAt ||
    compareText(a.revisionDeviceId, b.revisionDeviceId) ||
    compareText(a.revisionChangeId, b.revisionChangeId) ||
    (isList ? Number(a.deletedAt !== null) - Number(b.deletedAt !== null) : 0) ||
    compareText(androidGsonJson(a), androidGsonJson(b));
}
function mergeSnapshots(deviceId, snapshots) {
  if (typeof deviceId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(deviceId) || !Array.isArray(snapshots) || !snapshots.length) {
    throw new TypeError("Invalid Tasks merge input.");
  }
  snapshots.forEach(validateSnapshot);
  const listRecords = snapshots.flatMap(s => s.lists);
  const taskRecords = snapshots.flatMap(s => s.tasks);
  const merge = (records, isList) => {
    const grouped = new Map();
    for (const record of records) {
      const current = grouped.get(record.syncId);
      if (!current || compareRecords(current, record, isList) < 0) grouped.set(record.syncId, record);
    }
    return [...grouped.values()].sort((a,b) => compareText(a.syncId,b.syncId));
  };
  return validateSnapshot({
    protocolVersion: 1, deviceId, createdAt: Date.now(),
    lists: merge(listRecords, true), tasks: merge(taskRecords, false)
  });
}
function getOrCreateDeviceId(storage = localStorage) {
  let id = storage.getItem(DEVICE_ID_KEY);
  if (!id) { id = crypto.randomUUID(); storage.setItem(DEVICE_ID_KEY, id); }
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new TypeError("Invalid local Tasks device identity.");
  return id;
}
export { validateSnapshot, encryptSnapshot, decryptSnapshot, mergeSnapshots, getOrCreateDeviceId };
