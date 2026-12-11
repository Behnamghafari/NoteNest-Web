# Android ↔ Web compatibility audit and implementation plan

Status: audit baseline for `feat/web-cross-device-sync`. This document records observed repository behavior; it does not claim that bidirectional sync is implemented.

## Verified Android contracts

The Android `main` branch defines a versioned vault document in:

- `VaultCrypto.kt`: AES-256-GCM, 96-bit nonce, 128-bit tag, PBKDF2-HMAC-SHA256, 600,000 iterations, UTF-8 password bytes, Base64URL without padding, and explicit AAD strings.
- `VaultSnapshotCodec.kt`: snapshot schema v1; stable UUID `syncId` references rather than Room numeric IDs.
- `VaultSyncBatchCodec.kt`: encrypted incremental batch protocol v1 with AAD `NoteNest:SyncBatch:v1`.
- `VaultSyncManager.kt`: immutable encrypted Drive batch files, per-device sequence streams, outbox publication, remote cursors, revision/tombstone handling, and snapshot bootstrap/recovery.
- `SyncScopeResolver.kt` and `docs/local-and-shared-data-model.md`: only explicitly shared entities enter Drive. Local-only records must remain local; private descendants must not leak through a shared folder.

Snapshot note records include `lockMetadataVersion`, `lockSalt`, `lockHash`, `lockIterations`, and `fontSize`. Folder records include `parentSyncId`.

## Verified Web implementation today

The existing Web client already has compatible primitive implementations and tests for the Android vault envelope and encrypted batch wire format. It can connect to Drive using a Web OAuth client ID and requests read-only Drive access.

However, this is currently a read-only viewer/prototype, not a bidirectional client:

1. `google-drive.js` only downloads/list files; it has no upload/create/update API.
2. `app.js` sets `readOnlyMode = true`, hides creation/edit controls, and does not create a durable device identity, outbox, per-device sequence, or remote cursor.
3. `toSnapshot()` currently serializes only basic note/folder fields. It omits Android note-lock metadata and font size.
4. `applyRemoteBatches()` currently maps note payloads to title/content/folder/favorite/timestamps and drops note-lock metadata and font size.
5. The current browser state is not a faithful implementation of Android's Room-backed shared/local scope rules.
6. The current batch reader checks a sequence stream from sequence 1 but does not persist per-device cursors or an applied-batch ledger across sessions. It must not be treated as a production conflict-safe sync engine.
7. Android's tasks and password-manager data use separate sync/crypto flows. They are not covered by the notes/folders batch codec.

## Non-negotiable safety rules

- Do not change Android's OAuth client IDs or Android signing/configuration while implementing Web.
- The Web OAuth client ID is public and may live in `drive-config.js`; never put a client secret or service-account credential in browser code.
- Keep the existing Android vault key and byte-level crypto contract. Do not silently create a second independent vault for the same user.
- Do not upload or publish local-only notes/folders. Web must model explicit sharing scope and inherited folder scope before any write capability is enabled.
- Preserve note-lock metadata, font size, stable sync IDs, folder hierarchy, tombstones, and revision data end-to-end.
- Never overwrite a Drive snapshot/batch based only on a client-side modified-time check. Follow Android's immutable-batch and stale-write protections.
- Until bidirectional sync passes interoperability and privacy tests, the Web UI remains read-only.

## Implementation sequence

### Phase 1 — Contract parity (current first milestone)
- Add fixture-based interoperability tests using data produced by Android codecs.
- Make Web snapshot validation and mapping preserve every Android v1 field, including nullable note-lock metadata and font size.
- Add tests proving unknown/unsupported versions and malformed lock metadata are rejected.
- Verify Android-generated vault document and batch fixtures can be decrypted by Web, and Web-generated fixtures can be decrypted by Android tests.

### Phase 2 — Durable browser sync engine
- Persist a Web device UUID, next outbox sequence, per-device remote cursors, applied batch IDs, revision ledger, and tombstones in IndexedDB.
- Implement Android-equivalent deterministic conflict ordering and contiguous stream validation.
- Implement explicit local/shared scope behavior and ensure private records never enter outbox payloads.
- Keep snapshot bootstrap/recovery separate from routine incremental batches.

### Phase 3 — Controlled Drive writes
- Add narrowly scoped Drive write operations only after Phase 1 and Phase 2 tests pass.
- Prefer the existing NoteNest folder and immutable batch filenames/protocol.
- Handle duplicate/retry cases and stale remote state without overwriting existing files.
- Test with a disposable vault before enabling writes for a real account.

### Phase 4 — Other data domains
- Implement Tasks and Password Manager only against their own Android wire formats and sync managers.
- Do not assume the notes/folders protocol can carry those domains.

## Release gate

No production bidirectional sync or writable UI until:
- Android ↔ Web crypto fixtures pass in both directions;
- snapshot round-trip preserves all v1 fields;
- outbox privacy tests prove local-only data is excluded;
- duplicate, gap, overlap, tombstone, and concurrent-edit tests pass;
- Drive retry/stale-state tests pass;
- existing Android data is unchanged by the Web client.


## Phase 2 implementation progress

The Web branch now contains an isolated IndexedDB persistence module (`vault-sync-store.js`) with stores for a stable browser device ID, atomic outbox sequence allocation, per-device remote cursors, applied-batch deduplication, entity revision/tombstone records, and immutable encrypted outbox documents. Pure validation tests cover sequence-range and revision-key invariants.

This is persistence infrastructure only: the current read-only UI does not yet call the store, does not create outbound batches, and does not publish to Google Drive. Browser-level IndexedDB transaction tests and integration with the batch replay engine remain required before this milestone can be considered complete.


## Phase 2 replay integration progress

The Web client now routes downloaded Android-compatible encrypted batches through a cursor-aware replay engine. It resumes each device from its durable next-sequence cursor, skips already-consumed batches, rejects gaps and overlaps, compares per-entity revisions, and retains delete tombstones. For each batch, it writes the encrypted browser snapshot before atomically committing the applied-batch ledger, revision updates, and remote cursor in IndexedDB. A crash between snapshot persistence and cursor commit therefore causes a safe idempotent replay rather than a skipped batch.

Replay is serialized across tabs with the Web Locks API. When batches exist and the browser lacks this capability, replay fails closed instead of risking competing snapshot writes. The latest regression suite covers deduplication, gaps, overlaps, stale revisions, tombstones, and the rule that a failed encrypted snapshot write must not advance the cursor.

Remaining release gates: browser-native IndexedDB transaction tests, real Android-produced encrypted fixtures, conflict/recovery tests under multiple tabs and storage failures, and explicit local/shared scope privacy verification. Drive writes remain disabled.
