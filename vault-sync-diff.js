// Produces Android-compatible incremental changes from two shared snapshots.
// Callers must pass selectSharedEntities() projections; private records must never enter.
const ENTITY_ORDER = ["folder", "note"];
function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
}
function indexRecords(records, type) {
  if (!Array.isArray(records)) throw new TypeError(type + " records must be an array.");
  const map = new Map();
  for (const record of records) {
    if (!record || typeof record.syncId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(record.syncId) ||
        map.has(record.syncId)) throw new TypeError("Invalid or duplicate " + type + " sync ID.");
    map.set(record.syncId, record);
  }
  return map;
}
function makeChange({ type, operation, id, payload, updatedAt, randomUUID }) {
  const changeId = randomUUID();
  return {
    entityType: type, operation, entitySyncId: id, changeId,
    revision: { updatedAt, changeId },
    payload
  };
}
/**
 * Compare the last acknowledged shared projection with the current shared
 * projection. Deletes are emitted as tombstones; no source record is mutated.
 */
export function buildSnapshotChanges(previous, current, {
  now = Date.now(), randomUUID = () => crypto.randomUUID()
} = {}) {
  if (!previous || !current || !Number.isSafeInteger(now) || now < 0 ||
      typeof randomUUID !== "function") throw new TypeError("Invalid snapshot diff input.");
  const before = {
    folder: indexRecords(previous.folders || [], "folder"),
    note: indexRecords(previous.notes || [], "note")
  };
  const after = {
    folder: indexRecords(current.folders || [], "folder"),
    note: indexRecords(current.notes || [], "note")
  };
  const upserts = [], deletes = [];
  for (const type of ENTITY_ORDER) {
    for (const [id, record] of after[type]) {
      const old = before[type].get(id);
      if (!old || canonical(old) !== canonical(record)) {
        upserts.push(makeChange({
          type, operation: "upsert", id, payload: record,
          updatedAt: record.updatedAt, randomUUID
        }));
      }
    }
  }
  // Delete notes before folders so a folder tombstone cannot orphan a later note operation.
  for (const type of ["note", "folder"]) {
    for (const id of before[type].keys()) {
      if (!after[type].has(id)) {
        deletes.push(makeChange({
          type, operation: "delete", id, payload: null, updatedAt: now, randomUUID
        }));
      }
    }
  }
  return [...upserts, ...deletes];
}
