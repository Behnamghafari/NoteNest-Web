// Keep the Google account as a candidate until the vault is actually opened.
// This prevents a failed first attempt from permanently pinning the browser.
export function createDriveAccountBinding(storage, key) {
  let candidateFingerprint = null;

  return {
    stage(fingerprint) {
      if (typeof fingerprint !== "string" || fingerprint.length === 0) {
        throw new TypeError("A valid Google account fingerprint is required.");
      }
      candidateFingerprint = fingerprint;
    },
    commit() {
      if (!candidateFingerprint) return false;
      storage.setItem(key, candidateFingerprint);
      candidateFingerprint = null;
      return true;
    },
    discard() {
      candidateFingerprint = null;
    },
    getBoundFingerprint() {
      return storage.getItem(key);
    }
  };
}
