import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createPasswordManagerMetadata, encryptPasswordManagerSnapshot, decryptPasswordManagerSnapshot } from "./password-manager-crypto.js";
import {
  validatePasswordManagerSnapshot, mergePasswordManagerSnapshots,
  encodePasswordManagerEnvelope, decodePasswordManagerEnvelope,
  synchronizePasswordManagerSnapshot
} from "./password-manager-sync.js";
if (!globalThis.crypto) globalThis.crypto = webcrypto;

const folder = { syncId:"folder-a",parentSyncId:null,encryptedName:"cipher-folder",createdAt:1,updatedAt:10,deletedAt:null };
const entry = { syncId:"entry-a",folderSyncId:"folder-a",encryptedPayload:"cipher-entry",createdAt:2,updatedAt:10,deletedAt:null };
const snap = (folders=[folder],entries=[entry]) => ({version:1,exportedAt:100,folders,entries});

test("Password Manager snapshot validation rejects dangling references and cycles", () => {
  assert.throws(() => validatePasswordManagerSnapshot(snap([folder],[{...entry,folderSyncId:"missing"}])));
  assert.throws(() => validatePasswordManagerSnapshot(snap([
    {...folder,parentSyncId:"folder-b"},{...folder,syncId:"folder-b",parentSyncId:"folder-a"}
  ],[])));
});

test("Password Manager merge follows Android updatedAt and deleted-wins tie break", () => {
  const local=snap([folder],[entry]);
  const remote=snap([folder],[{...entry,encryptedPayload:"newer",updatedAt:20}]);
  assert.equal(mergePasswordManagerSnapshots(local,remote).entries[0].encryptedPayload,"newer");
  const tombstone=snap([folder],[{...entry,deletedAt:10}]);
  assert.equal(mergePasswordManagerSnapshots(local,tombstone).entries[0].deletedAt,10);
  assert.equal(mergePasswordManagerSnapshots(local,snap([folder],[{...entry,encryptedPayload:"tie"}])).entries[0].encryptedPayload,"cipher-entry");
});

test("Password Manager remote envelope authenticates metadata and encrypted payload", async () => {
  const root=new Uint8Array(32).fill(8);
  const {metadata,key}=await createPasswordManagerMetadata(root,"master-pass");
  const plain=new TextEncoder().encode(JSON.stringify(snap()));
  try{
    const encrypted=await encryptPasswordManagerSnapshot(key,plain);
    const bytes=encodePasswordManagerEnvelope(metadata,encrypted);
    const envelope=decodePasswordManagerEnvelope(bytes,metadata);
    const restored=await decryptPasswordManagerSnapshot(key,envelope.encryptedSnapshot);
    try{assert.deepEqual(JSON.parse(new TextDecoder().decode(restored)),snap());}finally{restored.fill(0);}
    assert.throws(()=>decodePasswordManagerEnvelope(bytes,{...metadata,salt:"AAAAAAAAAAAAAAAAAAAAAA"}),/metadata/i);
  }finally{root.fill(0);key.fill(0);plain.fill(0);}
});

test("Password Manager Drive sync merges remote data and uses optimistic modifiedTime", async () => {
  const root=new Uint8Array(32).fill(3);
  const {metadata,key}=await createPasswordManagerMetadata(root,"vault-password");
  const remoteSnapshot=snap([folder],[{...entry,encryptedPayload:"remote-new",updatedAt:30}]);
  const plain=new TextEncoder().encode(JSON.stringify(remoteSnapshot));
  const encrypted=await encryptPasswordManagerSnapshot(key,plain);
  const remoteBytes=encodePasswordManagerEnvelope(metadata,encrypted);
  const calls=[];
  const driveStore={
    async ensurePasswordManagerFolder(token,id){assert.equal(id,"notenest-root");return "psw-folder";},
    async findPasswordManagerSnapshot(token,id){assert.equal(id,"psw-folder");return {id:"remote-file",name:"password-manager-v1.json",modifiedTime:"2026-12-13T10:00:00Z"};},
    async downloadPasswordManagerSnapshot(token,id){assert.equal(id,"remote-file");return remoteBytes.slice();},
    async uploadPasswordManagerSnapshot(token,id,bytes,expected){calls.push({id,expected,envelope:decodePasswordManagerEnvelope(bytes,metadata)});return {id:"remote-file",name:"password-manager-v1.json"};}
  };
  try{
    const result=await synchronizePasswordManagerSnapshot({
      accessToken:"active-token",noteNestFolderId:"notenest-root",driveStore,metadata,passwordManagerKey:key,
      localSnapshot:snap([folder],[entry]),now:200
    });
    assert.equal(result.remoteFound,true);
    assert.equal(result.snapshot.entries[0].encryptedPayload,"remote-new");
    assert.equal(calls.length,1);
    assert.equal(calls[0].id,"psw-folder");
    assert.equal(calls[0].expected,"2026-12-13T10:00:00Z");
  }finally{root.fill(0);key.fill(0);plain.fill(0);}
});

test("Password Manager sync refuses a cloud snapshot with different key metadata", async () => {
  const root=new Uint8Array(32).fill(5);
  const created=await createPasswordManagerMetadata(root,"master-pass");
  const other=await createPasswordManagerMetadata(root,"different-master");
  const plain=new TextEncoder().encode(JSON.stringify(snap()));
  const encrypted=await encryptPasswordManagerSnapshot(created.key,plain);
  const bytes=encodePasswordManagerEnvelope(other.metadata,encrypted);
  let uploaded=false;
  const driveStore={
    async ensurePasswordManagerFolder(){return "psw-folder";},
    async findPasswordManagerSnapshot(){return {id:"remote",modifiedTime:"time"};},
    async downloadPasswordManagerSnapshot(){return bytes.slice();},
    async uploadPasswordManagerSnapshot(){uploaded=true;}
  };
  try{
    await assert.rejects(()=>synchronizePasswordManagerSnapshot({
      accessToken:"active-token",noteNestFolderId:"notenest-root",driveStore,metadata:created.metadata,
      passwordManagerKey:created.key,localSnapshot:snap()
    }),/metadata/i);
    assert.equal(uploaded,false);
  }finally{root.fill(0);created.key.fill(0);other.key.fill(0);plain.fill(0);}
});


test("Password Manager accepts Android Gson snapshots with omitted nullable fields", () => {
  const androidSnapshot = {
    version: 1, exportedAt: 123,
    folders: [{ syncId:"android-folder",encryptedName:"cipher-name",createdAt:1,updatedAt:2 }],
    entries: [{ syncId:"android-entry",encryptedPayload:"cipher-payload",createdAt:1,updatedAt:2 }]
  };
  const normalized = validatePasswordManagerSnapshot(androidSnapshot);
  assert.equal(normalized.folders[0].parentSyncId,null);
  assert.equal(normalized.folders[0].deletedAt,null);
  assert.equal(normalized.entries[0].folderSyncId,null);
  assert.equal(normalized.entries[0].deletedAt,null);
  const merged = mergePasswordManagerSnapshots(normalized,null);
  assert.equal(merged.entries[0].deletedAt,null);
});

test("Password Manager sync does not create backup or upload when remote records are unchanged", async () => {
  const root=new Uint8Array(32).fill(9);
  const {metadata,key}=await createPasswordManagerMetadata(root,"vault-password");
  const plain=new TextEncoder().encode(JSON.stringify(snap()));
  const encrypted=await encryptPasswordManagerSnapshot(key,plain);
  const remoteBytes=encodePasswordManagerEnvelope(metadata,encrypted);
  let downloads=0,uploads=0;
  const driveStore={
    async ensurePasswordManagerFolder(){return "psw-folder";},
    async findPasswordManagerSnapshot(){return {id:"remote-file",name:"password-manager-v1.json",modifiedTime:"same-time"};},
    async downloadPasswordManagerSnapshot(){downloads++;return remoteBytes.slice();},
    async uploadPasswordManagerSnapshot(){uploads++;return {id:"remote-file",name:"password-manager-v1.json"};}
  };
  try{
    const result=await synchronizePasswordManagerSnapshot({
      accessToken:"active-token",noteNestFolderId:"notenest-root",driveStore,metadata,passwordManagerKey:key,
      localSnapshot:snap(),now:999
    });
    assert.equal(result.unchanged,true);
    assert.equal(downloads,1);
    assert.equal(uploads,0);
  }finally{root.fill(0);key.fill(0);plain.fill(0);}
});
