/**
 * Fail-closed direction gate for Notes synchronization.
 * Local writes are published only when Drive is still at the acknowledged
 * checkpoint and there are no unapplied remote batches or legacy outbox rows.
 */
export function decideNotesSyncDirection({
  outboxCount,
  localChangeCount,
  remoteSnapshotChanged,
  pendingRemoteBatchCount
}) {
  for (const [name, value] of Object.entries({
    outboxCount, localChangeCount, pendingRemoteBatchCount
  })) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(name + " must be a non-negative safe integer.");
    }
  }
  if (typeof remoteSnapshotChanged !== "boolean") {
    throw new TypeError("remoteSnapshotChanged must be boolean.");
  }
  if (outboxCount > 0) return { action: "stop", reason: "pending-outbox" };
  if (localChangeCount > 0) {
    if (remoteSnapshotChanged || pendingRemoteBatchCount > 0) {
      return { action: "stop", reason: "remote-changes" };
    }
    return { action: "publish-local", reason: "local-only-changes" };
  }
  return { action: "pull-remote", reason: "no-local-changes" };
}
