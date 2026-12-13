import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createPasswordManagerMetadata } from "./password-manager-crypto.js";
import {
  encryptPasswordFolderName, decryptPasswordFolderName,
  encryptPasswordEntry, decryptPasswordEntry
} from "./password-manager-records.js";
if (!globalThis.crypto) globalThis.crypto = webcrypto;

test("Password Manager folder names use Android folder AAD and remain encrypted", async () => {
  const root = new Uint8Array(32).fill(0x41);
  try {
    const encrypted = await encryptPasswordFolderName(root, "folder-id", "بانک‌ها");
    assert.equal(encrypted.includes("بانک‌ها"), false);
    assert.equal(await decryptPasswordFolderName(root, "folder-id", encrypted), "بانک‌ها");
    await assert.rejects(() => decryptPasswordFolderName(root, "other-folder", encrypted));
  } finally { root.fill(0); }
});

test("Password Manager entries use Android entry AAD and bind folder metadata", async () => {
  const root = new Uint8Array(32).fill(0x52);
  const entry = {
    syncId:"entry-id",folderSyncId:"folder-id",title:"حساب بانکی",icon:"bank",
    username:"user@example.com",password:"secret",otpSecret:null,website:"https://example.com",
    notes:"private note",customFields:[{id:"field-id",label:"کد",value:"123"}]
  };
  try {
    const encrypted = await encryptPasswordEntry(root, entry);
    assert.equal(encrypted.includes("secret"), false);
    assert.deepEqual(await decryptPasswordEntry(root, entry.syncId, entry.folderSyncId, encrypted), entry);
    await assert.rejects(() => decryptPasswordEntry(root, entry.syncId, null, encrypted), /metadata/i);
    await assert.rejects(() => decryptPasswordEntry(new Uint8Array(32).fill(1), entry.syncId, entry.folderSyncId, encrypted));
  } finally { root.fill(0); }
});

test("Password Manager records use the independent manager key, not the root vault key", async () => {
  const rootVaultKey = new Uint8Array(32).fill(0x31);
  const { key: managerKey } = await createPasswordManagerMetadata(rootVaultKey, "manager-secret");
  const folderId = "folder-a", entryId = "entry-a";
  try {
    const encryptedName = await encryptPasswordFolderName(managerKey, folderId, "حساب‌های شخصی");
    assert.equal(await decryptPasswordFolderName(managerKey, folderId, encryptedName), "حساب‌های شخصی");
    await assert.rejects(() => decryptPasswordFolderName(rootVaultKey, folderId, encryptedName));
    const entry = {
      syncId: entryId, folderSyncId: folderId, title: "حساب آزمایشی", icon: "key",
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
