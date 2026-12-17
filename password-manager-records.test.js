import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createPasswordManagerMetadata } from "./password-manager-crypto.js";
import {
  encryptPasswordFolderName, decryptPasswordFolderName,
  encryptPasswordEntry, decryptPasswordEntry
} from "./password-manager-records.js";
if (!globalThis.crypto) globalThis.crypto = webcrypto;

async function createKeys(){
  const rootVaultKey=new Uint8Array(32).fill(0x41);
  const created=await createPasswordManagerMetadata(rootVaultKey,"independent-password");
  return {rootVaultKey,managerKey:created.key};
}

test("Password Manager folder names use Android session key and folder AAD", async () => {
  const {rootVaultKey,managerKey}=await createKeys();
  try {
    const encrypted=await encryptPasswordFolderName(managerKey,"folder-id","بانک‌ها");
    assert.equal(encrypted.includes("بانک‌ها"),false);
    assert.equal(await decryptPasswordFolderName(managerKey,"folder-id",encrypted),"بانک‌ها");
    await assert.rejects(()=>decryptPasswordFolderName(managerKey,"other-folder",encrypted));
    await assert.rejects(()=>decryptPasswordFolderName(rootVaultKey,"folder-id",encrypted));
  } finally { rootVaultKey.fill(0);managerKey.fill(0); }
});

test("Password Manager entries use Android session key, entry AAD and bind folder metadata", async () => {
  const {rootVaultKey,managerKey}=await createKeys();
  const entry={
    syncId:"entry-id",folderSyncId:"folder-id",title:"حساب بانکی",icon:"bank",
    username:"user@example.com",password:"secret",otpSecret:null,website:"https://example.com",
    notes:"private note",customFields:[{id:"field-id",label:"کد",value:"123"}]
  };
  try {
    const encrypted=await encryptPasswordEntry(managerKey,entry);
    assert.equal(encrypted.includes("secret"),false);
    assert.deepEqual(await decryptPasswordEntry(managerKey,entry.syncId,entry.folderSyncId,encrypted),entry);
    await assert.rejects(()=>decryptPasswordEntry(managerKey,entry.syncId,null,encrypted),/metadata/i);
    await assert.rejects(()=>decryptPasswordEntry(rootVaultKey,entry.syncId,entry.folderSyncId,encrypted));
  } finally { rootVaultKey.fill(0);managerKey.fill(0); }
});
