// Account-scoped encrypted vault snapshots. Plaintext notes and raw vault keys
// are never written to this database.
const DB_NAME = "notenest.web.local-vault.v1";
const DB_VERSION = 1;
const STORE_NAME = "vaults";
const FINGERPRINT = /^[0-9a-f]{64}$/i;

function requireFingerprint(value) {
  if (typeof value !== "string" || !FINGERPRINT.test(value)) {
    throw new TypeError("A valid Google account fingerprint is required.");
  }
  return value.toLowerCase();
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "accountFingerprint" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Local vault database could not be opened."));
  });
}

async function transact(mode, action) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      let result;
      let request;
      try { request = action(tx.objectStore(STORE_NAME)); }
      catch (error) { tx.abort(); reject(error); return; }
      if (request) {
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => reject(request.error || new Error("Local vault database request failed."));
      }
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || new Error("Local vault database transaction aborted."));
      tx.onerror = () => reject(tx.error || new Error("Local vault database transaction failed."));
    });
  } finally {
    db.close();
  }
}

export async function getEncryptedVault(accountFingerprint) {
  const fingerprint = requireFingerprint(accountFingerprint);
  const record = await transact("readonly", store => store.get(fingerprint));
  if (!record) return null;
  if (record.accountFingerprint !== fingerprint ||
      typeof record.encryptedDocument !== "string" || !record.encryptedDocument) {
    throw new Error("Local encrypted vault record is invalid; the original data was preserved.");
  }
  return record.encryptedDocument;
}

export async function putEncryptedVault(accountFingerprint, encryptedDocument) {
  const fingerprint = requireFingerprint(accountFingerprint);
  if (typeof encryptedDocument !== "string" || !encryptedDocument.trim()) {
    throw new TypeError("An encrypted vault document is required.");
  }
  // Reject malformed JSON before replacing a previously valid local snapshot.
  const parsed = JSON.parse(encryptedDocument);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("Encrypted vault document must be a JSON object.");
  }
  await transact("readwrite", store => store.put({
    accountFingerprint: fingerprint,
    encryptedDocument,
    updatedAt: Date.now(),
    version: 1
  }));
}

export async function removeEncryptedVault(accountFingerprint) {
  const fingerprint = requireFingerprint(accountFingerprint);
  await transact("readwrite", store => store.delete(fingerprint));
}
