import { decryptSnapshot, encryptSnapshot, mergeSnapshots, validateSnapshot } from "./task-sync.js";
const PREFIX="notenest-task-state-v1-";
const DEVICE_ID=/^[A-Za-z0-9._-]{1,128}$/;
export function createTaskSnapshotFileName(deviceId) {
  if(typeof deviceId!=="string"||!DEVICE_ID.test(deviceId)) throw new TypeError("Invalid Tasks device ID.");
  return PREFIX+deviceId+".json";
}
export function parseTaskSnapshotFileName(fileName) {
  if(typeof fileName!=="string"||!fileName.startsWith(PREFIX)) return null;
  if(!fileName.endsWith(".json")) throw new TypeError("Malformed NoteNest Tasks snapshot filename.");
  const deviceId=fileName.slice(PREFIX.length,-5);
  if(!DEVICE_ID.test(deviceId)) throw new TypeError("Invalid device identity in Tasks snapshot filename.");
  return {deviceId,fileName};
}
const cmp=(a,b)=>a<b?-1:a>b?1:0;
function asBytes(value){
  if(value instanceof Uint8Array)return value;
  if(value instanceof ArrayBuffer)return new Uint8Array(value);
  if(ArrayBuffer.isView(value))return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
  throw new TypeError("Drive returned an invalid encrypted Tasks byte buffer.");
}
function md5(bytes) {
  const bits=bytes.length*8, length=(((bytes.length+8)>>>6)+1)*64, data=new Uint8Array(length);
  data.set(bytes); data[bytes.length]=128;
  const view=new DataView(data.buffer);
  view.setUint32(length-8,bits>>>0,true); view.setUint32(length-4,Math.floor(bits/0x100000000),true);
  const shifts=[7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21];
  const k=Array.from({length:64},(_,i)=>Math.floor(Math.abs(Math.sin(i+1))*0x100000000)>>>0);
  let aa=0x67452301,bb=0xefcdab89,cc=0x98badcfe,dd=0x10325476;
  for(let off=0;off<length;off+=64){
    let a=aa,b=bb,c=cc,d=dd;
    for(let i=0;i<64;i++){
      let f,g,sh;
      if(i<16){f=(b&c)|(~b&d);g=i;sh=shifts[i%4];}
      else if(i<32){f=(d&b)|(~d&c);g=(5*i+1)%16;sh=shifts[4+i%4];}
      else if(i<48){f=b^c^d;g=(3*i+5)%16;sh=shifts[8+i%4];}
      else{f=c^(b|~d);g=(7*i)%16;sh=shifts[12+i%4];}
      const sum=(a+f+k[i]+view.getUint32(off+g*4,true))>>>0;
      const rot=((sum<<sh)|(sum>>>(32-sh)))>>>0, next=(b+rot)>>>0;
      a=d;d=c;c=b;b=next;
    }
    aa=(aa+a)>>>0;bb=(bb+b)>>>0;cc=(cc+c)>>>0;dd=(dd+d)>>>0;
  }
  const out=new Uint8Array(16),v=new DataView(out.buffer);
  [aa,bb,cc,dd].forEach((x,i)=>v.setUint32(i*4,x,true));
  return out;
}
function javaNameUuid(name){
  const b=md5(new TextEncoder().encode(name));b[6]=(b[6]&15)|48;b[8]=(b[8]&63)|128;
  const h=[...b].map(x=>x.toString(16).padStart(2,"0")).join("");
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join("-");
}
function normalize(merged,deviceId,now,randomUUID){
  let lists=merged.lists;
  if(!lists.some(x=>x.deletedAt===null)){
    const seed=lists.map(x=>x.syncId).sort(cmp).join("|");
    const id=javaNameUuid("NoteNest:task-list-recovery:v1:"+seed);
    const createdAt=Math.max(0,...lists.map(x=>x.updatedAt))+1;
    lists=[...lists,{syncId:id,title:"کارهای من",position:0,createdAt,updatedAt:createdAt,deletedAt:null,
      revisionDeviceId:"notenest-recovery",revisionChangeId:javaNameUuid("NoteNest:task-list-recovery-revision:v1:"+id)}];
  }
  const destination=lists.filter(x=>x.deletedAt===null).sort((a,b)=>a.position-b.position||a.createdAt-b.createdAt)[0];
  const active=new Set(lists.filter(x=>x.deletedAt===null).map(x=>x.syncId));
  const tasks=merged.tasks.map(task=>task.deletedAt!==null||active.has(task.listSyncId)?task:{
    ...task,listSyncId:destination.syncId,updatedAt:Math.max(now,task.updatedAt+1),
    revisionDeviceId:deviceId,revisionChangeId:randomUUID()
  });
  return validateSnapshot({...merged,lists,tasks});
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
/** Mirrors Android TaskSyncManager: download/merge all device snapshots and write only this device's file. */
export async function synchronizeTaskSnapshots({accessToken,folderId,vaultKey,deviceId,driveStore,localSnapshot,now=Date.now(),randomUUID=()=>crypto.randomUUID()}){
  if(typeof accessToken!=="string"||!accessToken||typeof folderId!=="string"||!folderId||folderId==="root"||
    !(vaultKey instanceof Uint8Array)||vaultKey.byteLength!==32||typeof deviceId!=="string"||!DEVICE_ID.test(deviceId)||
    !driveStore||typeof driveStore.listEncryptedTaskSnapshots!=="function"||
    typeof driveStore.downloadEncryptedTaskSnapshot!=="function"||typeof driveStore.uploadEncryptedTaskSnapshot!=="function")
    throw new TypeError("Incomplete Tasks synchronization dependencies.");
  validateSnapshot(localSnapshot);
  if(localSnapshot.deviceId!==deviceId) throw new Error("Local Tasks snapshot belongs to another device.");
  const files=await driveStore.listEncryptedTaskSnapshots(accessToken,folderId);
  if(!Array.isArray(files)) throw new TypeError("Drive returned an invalid Tasks file list.");
  const seen=new Set(),snapshots=[localSnapshot];let own=null;
  const parsedFiles=files.map(file=>{
    const parsed=parseTaskSnapshotFileName(file?.name);
    if(!parsed||typeof file.id!=="string"||!file.id) throw new Error("Google Drive returned an unexpected Tasks snapshot file.");
    if(seen.has(parsed.deviceId)) throw new Error("Google Drive contains duplicate Tasks snapshots for one device.");
    seen.add(parsed.deviceId);
    return {file,parsed};
  });
  // Download a few device snapshots concurrently instead of serializing
  // every network round trip. Promise.all preserves file order for deterministic
  // merge tie-breaking; decrypted byte buffers are cleared immediately.
  for(let offset=0;offset<parsedFiles.length;offset+=4){
    const group=parsedFiles.slice(offset,offset+4);
    const decoded=await Promise.all(group.map(async({file,parsed})=>{
      const bytes=asBytes(await driveStore.downloadEncryptedTaskSnapshot(accessToken,file.id));
      try{
        const remote=await decryptSnapshot(bytes,vaultKey);
        if(remote.deviceId!==parsed.deviceId) throw new Error("Encrypted Tasks snapshot identity does not match its Drive filename.");
        return remote;
      }finally{bytes.fill(0);}
    }));
    for(const remote of decoded){
      if(remote.deviceId===deviceId) own=remote;
      snapshots.push(remote);
    }
  }
  const merged=normalize(mergeSnapshots(deviceId,snapshots),deviceId,now,randomUUID);
  const uploaded=!own||!same(own.lists,merged.lists)||!same(own.tasks,merged.tasks);
  const encrypted=await encryptSnapshot(merged,vaultKey);
  try{
    if(uploaded){
      const name=createTaskSnapshotFileName(deviceId);
      const result=await driveStore.uploadEncryptedTaskSnapshot(accessToken,folderId,name,encrypted);
      if(!result||result.name!==name||typeof result.id!=="string"||!result.id)
        throw new Error("Google Drive did not confirm the expected device-owned Tasks snapshot.");
    }
  }finally{encrypted.fill(0);}
  return {snapshot:merged,remoteDevices:[...seen].filter(x=>x!==deviceId).length,
    activeLists:merged.lists.filter(x=>x.deletedAt===null).length,
    activeTasks:merged.tasks.filter(x=>x.deletedAt===null).length,uploaded};
}
