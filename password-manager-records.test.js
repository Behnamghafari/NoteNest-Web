import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createPasswordManagerMetadata } from "./password-manager-crypto.js";
import {
  encryptPasswordFolderName, decryptPasswordFolderName,
  encryptPasswordEntry, decryptPasswordEntry
} from "./password-manager-records.js";
if (!globalThis.crypto) globalThis.crypto = webcrypto;

test("Password Manager folder and entry records use the independent manager key", async () => {
  const rootVaultKey = new Uint8Array(32).fill(0x31);
  const { key: managerKey } = await createPasswordManagerMetadata(rootVaultKey, "manager-secret");
  const folderId = "folder-a", entryId = "entry-a";
  try {
    const encryptedName = await encryptPasswordFolderName(managerKey, folderId, "حساب‌های شخصی");
    assert.equal(await decryptPasswordFolderName(managerKey, folderId, encryptedName), "حساب‌های شخصی");
    await assert.rejects(() => decryptPasswordFolderName(rootVaultKey, folderId, encryptedName));

    const entry = {
      syncId: entryId, folderSyncId: folderId, title: "حساب آزمایشی",
      username: "user", password: "secret", otpSecret: null, website: "example.test",
      notes: "", customFields: []
    };
    const encryptedPayload = await encryptPasswordEntry(managerKey, entry);
    assert.deepEqual(await decryptPasswordEntry(managerKey, entryId, folderId, encryptedPayload), entry);
    await assert.rejects(() => decryptPasswordEntry(rootVaultKey, entryId, folderId, encryptedPayload));
  } finally {
    managerKey.fill(0);
    rootVaultKey.fill(0);
  }
});
