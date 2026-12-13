const DB_NAME = "notenest-session-v1";
const STORE_NAME = "keys";
const LEGACY_SESSION_ID_KEY = "notenest.web.session-id.v1";
const LEGACY_ENCRYPTED_KEY_KEY = "notenest.web.session-vault-key.v1";
const FINGERPRINT = /^[0-9a-f]{64}$/i;

function requireFingerprint(value) {
  if (typeof value !== "string" || !FINGERPRINT.test(value)) {
    throw new TypeError("A valid Google account fingerprint is required for device unlock.");
  }
  return value.toLowerCase();
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Session key storage failed."));
  });
}

async function withStore(mode, action) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const store = tx.objectStore(STORE_NAME);
      let result;
      let request;
      try { request = action(store); }
      catch (error) { tx.abort(); reject(error); return; }
      if (request) {
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => reject(request.error || new Error("Session key storage failed."));
      }
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || new Error("Session key transaction aborted."));
      tx.onerror = () => reject(tx.error || new Error("Session key transaction failed."));
    });
  } finally {
    db.close();
  }
}

/**
 * Persist a device-local, non-extractable wrapping key and an AES-GCM-wrapped
 * vault key. The record is scoped to the authenticated Google account and
 * survives browser restarts; no raw vault key is written to storage.
 */
async function clearLegacySessionRecord() {
  const legacyId = sessionStorage.getItem(LEGACY_SESSION_ID_KEY);
  if (legacyId) {
    try { await withStore("readwrite", store => store.delete(legacyId)); } catch {}
  }
  sessionStorage.removeItem(LEGACY_ENCRYPTED_KEY_KEY);
  sessionStorage.removeItem(LEGACY_SESSION_ID_KEY);
}

export async function storeSessionVaultKey(rawKey, accountFingerprint) {
  const fingerprint = requireFingerprint(accountFingerprint);
  if (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32) {
    throw new TypeError("Invalid vault key.");
  }
  const wrappingKey = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, tagLength: 128 }, wrappingKey, rawKey
  ));
  await withStore("readwrite", store => store.put({
    version: 2,
    accountFingerprint: fingerprint,
    wrappingKey,
    nonce: Array.from(nonce),
    ciphertext: Array.from(ciphertext),
    updatedAt: Date.now()
  }, "account:" + fingerprint));
  await clearLegacySessionRecord();
}

async function restoreLegacySessionVaultKey(fingerprint) {
  const encoded = sessionStorage.getItem(LEGACY_ENCRYPTED_KEY_KEY);
  const legacyId = sessionStorage.getItem(LEGACY_SESSION_ID_KEY);
  if (!encoded || !legacyId) return null;
  try {
    const legacy = JSON.parse(encoded);
    if (legacy.sessionId !== legacyId || !Array.isArray(legacy.nonce) ||
        legacy.nonce.length !== 12 || !Array.isArray(legacy.ciphertext) ||
        legacy.ciphertext.length < 16) {
      await clearLegacySessionRecord();
      return null;
    }
    const wrappingKey = await withStore("readonly", store => store.get(legacyId));
    if (!wrappingKey) {
      await clearLegacySessionRecord();
      return null;
    }
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(legacy.nonce), tagLength: 128 },
      wrappingKey, new Uint8Array(legacy.ciphertext)
    );
    const key = new Uint8Array(raw);
    if (key.byteLength !== 32) {
      key.fill(0);
      await clearLegacySessionRecord();
      return null;
    }
    await storeSessionVaultKey(key, fingerprint);
    return key;
  } catch {
    await clearLegacySessionRecord();
    return null;
  }
}

export async function restoreSessionVaultKey(accountFingerprint) {
  const fingerprint = requireFingerprint(accountFingerprint);
  const record = await withStore("readonly", store => store.get("account:" + fingerprint));
  if (!record) return restoreLegacySessionVaultKey(fingerprint);
  if (record.version !== 2 || record.accountFingerprint !== fingerprint ||
      !record.wrappingKey || !Array.isArray(record.nonce) || record.nonce.length !== 12 ||
      !Array.isArray(record.ciphertext) || record.ciphertext.length < 16) {
    await clearSessionVaultKey(fingerprint);
    return null;
  }
  try {
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(record.nonce), tagLength: 128 },
      record.wrappingKey,
      new Uint8Array(record.ciphertext)
    );
    const key = new Uint8Array(raw);
    if (key.byteLength !== 32) {
      key.fill(0);
      await clearSessionVaultKey(fingerprint);
      throw new Error("Invalid restored vault key.");
    }
    return key;
  } catch (error) {
    await clearSessionVaultKey(fingerprint);
    throw new Error("نشست امن این حساب قابل بازیابی نیست؛ خزانه را دوباره با رمز آن باز کن.", { cause: error });
  }
}

export async function clearSessionVaultKey(accountFingerprint) {
  if (accountFingerprint) {
    const fingerprint = requireFingerprint(accountFingerprint);
    await withStore("readwrite", store => store.delete("account:" + fingerprint));
  }
  await clearLegacySessionRecord();
}
