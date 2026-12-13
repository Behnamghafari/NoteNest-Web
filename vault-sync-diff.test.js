import test from "node:test";
import assert from "node:assert/strict";
import { buildSnapshotChanges } from "./vault-sync-diff.js";
const folderId="123e4567-e89b-42d3-a456-426614174001";
const noteId="123e4567-e89b-42d3-a456-426614174002";
const ids=["123e4567-e89b-42d3-a456-426614174010","123e4567-e89b-42d3-a456-426614174011","123e4567-e89b-42d3-a456-426614174012","123e4567-e89b-42d3-a456-426614174013"];
const folder={syncId:folderId,name:"Shared",parentSyncId:null,createdAt:1,updatedAt:2};
const note={syncId:noteId,title:"A",content:"Body",folderSyncId:folderId,isFavorite:false,createdAt:1,updatedAt:2};
const uuidSource=()=>{let i=0;return()=>ids[i++];};

test("emits no changes for identical shared snapshots",()=>{
 assert.deepEqual(buildSnapshotChanges({folders:[folder],notes:[note]},{folders:[folder],notes:[note]}),[]);
});
test("emits folder upsert before note upsert and preserves Android payloads",()=>{
 const changedFolder={...folder,name:"Renamed",updatedAt:3};
 const changedNote={...note,title:"Updated",updatedAt:4};
 const changes=buildSnapshotChanges({folders:[],notes:[]},{folders:[changedFolder],notes:[changedNote]},{randomUUID:uuidSource()});
 assert.deepEqual(changes.map(x=>x.entityType),["folder","note"]);
 assert.equal(changes[0].payload.syncId,folderId);
 assert.equal(changes[0].revision.updatedAt,3);
 assert.equal(changes[1].payload.syncId,noteId);
});
test("emits note tombstones before folder tombstones",()=>{
 const changes=buildSnapshotChanges({folders:[folder],notes:[note]},{folders:[],notes:[]},{now:99,randomUUID:uuidSource()});
 assert.deepEqual(changes.map(x=>[x.entityType,x.operation]),[["note","delete"],["folder","delete"]]);
 assert.equal(changes[0].payload,null);
 assert.equal(changes[0].revision.updatedAt,99);
});
test("rejects duplicate IDs instead of silently losing records",()=>{
 assert.throws(()=>buildSnapshotChanges({folders:[folder,folder],notes:[]},{folders:[],notes:[]}),/duplicate folder/);
});
