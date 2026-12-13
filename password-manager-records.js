// Field-level Password Manager records use the independent Password Manager key, matching Android's PasswordManagerSession.
const encoder=new TextEncoder(),decoder=new TextDecoder("utf-8",{fatal:true});
const CIPHER="AES-256-GCM";
function assertKey(key){if(!(key instanceof Uint8Array)||key.length!==32)throw new TypeError("Invalid NoteNest root vault key.");}
function b64(bytes){let s="";for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");}
function unb64(value){
 if(typeof value!=="string"||! /^[A-Za-z0-9_-]+$/.test(value))throw new TypeError("Invalid encrypted record Base64URL.");
 const raw=atob(value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4));
 const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));if(b64(bytes)!==value)throw new TypeError("Non-canonical encrypted record Base64URL.");return bytes;
}
async function encryptRecord(passwordManagerKey,plaintext,aad){
 assertKey(passwordManagerKey);const nonce=crypto.getRandomValues(new Uint8Array(12));
 const key=await crypto.subtle.importKey("raw",passwordManagerKey,{name:"AES-GCM"},false,["encrypt"]);
 const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:encoder.encode(aad),tagLength:128},key,plaintext));
 return {version:1,cipher:CIPHER,nonce:b64(nonce),ciphertext:b64(ciphertext)};
}
async function decryptRecord(passwordManagerKey,payload,aad){
 assertKey(passwordManagerKey);
 if(!payload||payload.version!==1||payload.cipher!==CIPHER)throw new TypeError("Unsupported encrypted Password Manager record.");
 const nonce=unb64(payload.nonce),ciphertext=unb64(payload.ciphertext);
 if(nonce.length!==12||ciphertext.length<16)throw new TypeError("Invalid encrypted Password Manager record.");
 const key=await crypto.subtle.importKey("raw",passwordManagerKey,{name:"AES-GCM"},false,["decrypt"]);
 return new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv:nonce,additionalData:encoder.encode(aad),tagLength:128},key,ciphertext));
}
function recordAad(type,syncId){
 if(typeof syncId!=="string"||!syncId)throw new TypeError("Password Manager record syncId is required.");
 return type==="folder"?"NoteNest:PSW:Folder:v1:"+syncId:"NoteNest:PSW:Entry:v1:"+syncId;
}
export async function encryptPasswordFolderName(passwordManagerKey,syncId,name){
 if(typeof name!=="string"||!name.trim())throw new TypeError("Folder name cannot be empty.");
 const plain=encoder.encode(name);
 try{return JSON.stringify(await encryptRecord(passwordManagerKey,plain,recordAad("folder",syncId)));}
 finally{plain.fill(0);}
}
export async function decryptPasswordFolderName(passwordManagerKey,syncId,encryptedName){
 const payload=JSON.parse(encryptedName),plain=await decryptRecord(passwordManagerKey,payload,recordAad("folder",syncId));
 try{return decoder.decode(plain);}finally{plain.fill(0);}
}
export async function encryptPasswordEntry(passwordManagerKey,entry){
 if(!entry||typeof entry.syncId!=="string"||!entry.syncId||typeof entry.title!=="string"||!entry.title.trim())
  throw new TypeError("Password Manager entry requires a syncId and title.");
 const record={
  syncId:entry.syncId,folderSyncId:entry.folderSyncId??null,title:entry.title,icon:entry.icon??"key",
  username:entry.username??"",password:entry.password??"",otpSecret:entry.otpSecret??null,
  website:entry.website??"",notes:entry.notes??"",customFields:Array.isArray(entry.customFields)?entry.customFields:[]
 };
 const plain=encoder.encode(JSON.stringify(record));
 try{return JSON.stringify(await encryptRecord(passwordManagerKey,plain,recordAad("entry",entry.syncId)));}
 finally{plain.fill(0);}
}
export async function decryptPasswordEntry(passwordManagerKey,syncId,folderSyncId,encryptedPayload){
 const payload=JSON.parse(encryptedPayload),plain=await decryptRecord(passwordManagerKey,payload,recordAad("entry",syncId));
 try{
  const entry=JSON.parse(decoder.decode(plain));
  if(entry.syncId!==syncId||(entry.folderSyncId??null)!==(folderSyncId??null))
   throw new Error("Password Manager entry metadata does not match its encrypted payload.");
  if(typeof entry.title!=="string"||!Array.isArray(entry.customFields))throw new TypeError("Invalid decrypted Password Manager entry.");
  return entry;
 }finally{plain.fill(0);}
}
