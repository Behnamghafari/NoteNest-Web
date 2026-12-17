// Android-compatible Password Manager snapshot envelope, validation and merge.
import { decryptPasswordManagerSnapshot, encryptPasswordManagerSnapshot, decodePasswordManagerText, encodePasswordManagerText } from "./password-manager-crypto.js";
const MAX_BYTES=32*1024*1024;
const MAX_FOLDERS=5000,MAX_ENTRIES=20000;
function asBytes(value){
  if(value instanceof Uint8Array)return value;
  if(value instanceof ArrayBuffer)return new Uint8Array(value);
  if(ArrayBuffer.isView(value))return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
  throw new TypeError("Drive returned an invalid encrypted Password Manager byte buffer.");
}

export function validatePasswordManagerSnapshot(snapshot){
  if(!snapshot||snapshot.version!==1||!Number.isSafeInteger(snapshot.exportedAt)||
    !Array.isArray(snapshot.folders)||!Array.isArray(snapshot.entries)||
    snapshot.folders.length>MAX_FOLDERS||snapshot.entries.length>MAX_ENTRIES)
    throw new TypeError("Invalid or oversized Password Manager snapshot.");
  // Android Gson omits nullable fields by default; normalize missing nulls before validation/merge.
  const folders=snapshot.folders.map(item=>({...item,parentSyncId:item?.parentSyncId??null,deletedAt:item?.deletedAt??null}));
  const entries=snapshot.entries.map(item=>({...item,folderSyncId:item?.folderSyncId??null,deletedAt:item?.deletedAt??null}));
  const folderIds=folders.map(x=>x?.syncId),entryIds=entries.map(x=>x?.syncId);
  const folderSet=new Set(folderIds);
  if(folderIds.some(x=>typeof x!=="string"||!x)||folderSet.size!==folderIds.length||
    entryIds.some(x=>typeof x!=="string"||!x)||new Set(entryIds).size!==entryIds.length)
    throw new TypeError("Password Manager snapshot contains duplicate or invalid IDs.");
  for(const folder of folders){
    if(typeof folder.encryptedName!=="string"||!folder.encryptedName||
      !(folder.parentSyncId===null||typeof folder.parentSyncId==="string"&&folderSet.has(folder.parentSyncId)))
      throw new TypeError("Invalid Password Manager folder reference.");
  }
  for(const entry of entries){
    if(typeof entry.encryptedPayload!=="string"||!entry.encryptedPayload||
      !(entry.folderSyncId===null||typeof entry.folderSyncId==="string"&&folderSet.has(entry.folderSyncId)))
      throw new TypeError("Invalid Password Manager entry reference.");
  }
  const byId=new Map(folders.map(folder=>[folder.syncId,folder]));
  for(const folder of folders){
    const visited=new Set();let parent=folder.parentSyncId;
    while(parent!==null){
      if(parent===folder.syncId||visited.has(parent)) throw new TypeError("Password Manager folder hierarchy contains a cycle.");
      visited.add(parent);parent=byId.get(parent)?.parentSyncId??null;
    }
  }
  return {...snapshot,folders,entries};
}

function chooseLatest(local,remote){
  const groups=new Map();
  for(const item of [...local,...remote]){
    const current=groups.get(item.syncId);
    if(!current||item.updatedAt>current.updatedAt||
      item.updatedAt===current.updatedAt&&Number(item.deletedAt!=null)>Number(current.deletedAt!=null))
      groups.set(item.syncId,item);
  }
  return [...groups.values()];
}

/** Matches Android mergeByRevision: updatedAt, then deleted wins; local wins exact ties. */
export function mergePasswordManagerSnapshots(localSnapshot,remoteSnapshot,{now=Date.now()}={}){
  validatePasswordManagerSnapshot(localSnapshot);
  if(remoteSnapshot) validatePasswordManagerSnapshot(remoteSnapshot);
  return validatePasswordManagerSnapshot({
    version:1,exportedAt:now,
    folders:chooseLatest(localSnapshot.folders,remoteSnapshot?.folders||[]),
    entries:chooseLatest(localSnapshot.entries,remoteSnapshot?.entries||[])
  });
}

function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ":" + stableJson(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

function sameRecords(left, right) {
  if (!left || !right) return false;
  const canonical = records => stableJson([...records]
    .sort((a, b) => a.syncId.localeCompare(b.syncId)));
  return canonical(left.folders) === canonical(right.folders) &&
    canonical(left.entries) === canonical(right.entries);
}

function canonicalMetadata(metadata){
  const v=metadata?.verification;
  return JSON.stringify({
    version:metadata?.version,kdf:metadata?.kdf,iterations:metadata?.iterations,salt:metadata?.salt,
    verification:v?{version:v.version,cipher:v.cipher,nonce:v.nonce,ciphertext:v.ciphertext}:null
  });
}
export function encodePasswordManagerEnvelope(metadata,encryptedSnapshot){
  if(!metadata||!encryptedSnapshot||encryptedSnapshot.version!==1||encryptedSnapshot.cipher!=="AES-256-GCM")
    throw new TypeError("Invalid Password Manager envelope input.");
  return encodePasswordManagerText(JSON.stringify({version:1,keyMetadata:metadata,encryptedSnapshot}));
}
export function decodePasswordManagerEnvelope(bytes,expectedMetadata=null){
  if(!(bytes instanceof Uint8Array)||bytes.length<1||bytes.length>MAX_BYTES)
    throw new TypeError("Password Manager file is empty or too large.");
  const envelope=JSON.parse(decodePasswordManagerText(bytes));
  if(!envelope||envelope.version!==1||!envelope.keyMetadata||!envelope.encryptedSnapshot)
    throw new TypeError("Unsupported Password Manager remote envelope.");
  if(expectedMetadata&&canonicalMetadata(envelope.keyMetadata)!==canonicalMetadata(expectedMetadata))
    throw new Error("Cloud Password Manager key metadata does not match this vault; refusing to overwrite data.");
  if(envelope.encryptedSnapshot.version!==1||envelope.encryptedSnapshot.cipher!=="AES-256-GCM")
    throw new TypeError("Unsupported Password Manager encrypted snapshot.");
  return envelope;
}

/**
 * Synchronizes one encrypted PSW snapshot using Android's optimistic modifiedTime
 * guard. Plaintext snapshot data and the Password Manager key stay in this browser.
 */
export async function synchronizePasswordManagerSnapshot({
  accessToken,noteNestFolderId,driveStore,metadata,passwordManagerKey,localSnapshot,
  now=Date.now(),applySnapshot=async()=>{},captureSnapshot=null
}){
  if(typeof accessToken!=="string"||!accessToken||typeof noteNestFolderId!=="string"||!noteNestFolderId||
    noteNestFolderId==="root"||!driveStore||
    typeof driveStore.ensurePasswordManagerFolder!=="function"||
    typeof driveStore.findPasswordManagerSnapshot!=="function"||
    typeof driveStore.downloadPasswordManagerSnapshot!=="function"||
    typeof driveStore.uploadPasswordManagerSnapshot!=="function")
    throw new TypeError("Incomplete Password Manager Drive dependencies.");
  if(!(passwordManagerKey instanceof Uint8Array)||passwordManagerKey.length!==32)
    throw new TypeError("Password Manager must be unlocked before synchronization.");
  const pswFolderId=await driveStore.ensurePasswordManagerFolder(accessToken,noteNestFolderId);
  if(typeof pswFolderId!=="string"||!pswFolderId||pswFolderId==="root")
    throw new Error("Password Manager folder could not be verified.");
  const remote=await driveStore.findPasswordManagerSnapshot(accessToken,pswFolderId);
  const local=validatePasswordManagerSnapshot(localSnapshot);
  let remoteSnapshot=null,remoteMetadata=null;
  if(remote){
    const bytes=asBytes(await driveStore.downloadPasswordManagerSnapshot(accessToken,remote.id));
    try{
      const envelope=decodePasswordManagerEnvelope(bytes,metadata);
      remoteMetadata=envelope.keyMetadata;
      const plain=await decryptPasswordManagerSnapshot(passwordManagerKey,envelope.encryptedSnapshot);
      try{remoteSnapshot=validatePasswordManagerSnapshot(JSON.parse(decodePasswordManagerText(plain)));}
      finally{plain.fill(0);}
    }finally{bytes.fill(0);}
  }
  const merged=mergePasswordManagerSnapshots(local,remoteSnapshot,{now});
  await applySnapshot(merged);
  const finalSnapshot=captureSnapshot?validatePasswordManagerSnapshot(await captureSnapshot()):merged;

  // Avoid rewriting an unchanged cloud snapshot. The previous implementation
  // created a full backup and uploaded the same encrypted payload on every
  // refresh, even when no Password Manager record had changed.
  if (remoteSnapshot && sameRecords(finalSnapshot, remoteSnapshot)) {
    return {folderId:pswFolderId,remoteFound:true,snapshot:finalSnapshot,uploaded:null,unchanged:true};
  }

  const plain=encodePasswordManagerText(JSON.stringify(finalSnapshot));
  let encrypted;
  try{encrypted=await encryptPasswordManagerSnapshot(passwordManagerKey,plain);}
  finally{plain.fill(0);}
  const encoded=encodePasswordManagerEnvelope(remoteMetadata||metadata,encrypted);
  try{
    const uploaded=await driveStore.uploadPasswordManagerSnapshot(
      accessToken,pswFolderId,encoded,remote?.modifiedTime??null
    );
    if(!uploaded||uploaded.name!=="password-manager-v1.json"||typeof uploaded.id!=="string"||!uploaded.id)
      throw new Error("Google Drive did not confirm the Password Manager snapshot.");
    return {folderId:pswFolderId,remoteFound:Boolean(remote),snapshot:finalSnapshot,uploaded};
  }finally{encoded.fill(0);}
}

export async function readPasswordManagerMetadata({accessToken,noteNestFolderId,driveStore}){
  const folderId=await driveStore.ensurePasswordManagerFolder(accessToken,noteNestFolderId);
  const remote=await driveStore.findPasswordManagerSnapshot(accessToken,folderId);
  if(!remote) return null;
  const bytes=asBytes(await driveStore.downloadPasswordManagerSnapshot(accessToken,remote.id));
  try{return decodePasswordManagerEnvelope(bytes).keyMetadata;}
  finally{bytes.fill(0);}
}
