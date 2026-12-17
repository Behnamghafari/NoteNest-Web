/** Resolve account-scoped sync storage without claiming an unowned legacy store. */
export function syncNamespaceForAccount(fingerprint, legacyOwner) {
  if (typeof fingerprint !== "string" || !fingerprint) return "unbound";
  // The legacy default namespace may contain another Google account's cursors,
  // revisions, or outbox. Missing ownership is ambiguous, so fail closed and
  // use an isolated namespace instead of assigning that data to this account.
  return legacyOwner === fingerprint ? "default" : fingerprint;
}
