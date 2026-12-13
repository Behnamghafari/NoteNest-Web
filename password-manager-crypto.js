// Android-compatible NoteNest Password Manager key derivation and payload crypto.
const KDF="PBKDF2-HMAC-SHA256";
const CIPHER="AES-256-GCM";
const ITERATIONS=600000;
const VERIFY_AAD="NoteNest:PSW:KeyCheck:v1";
const PAYLOAD_AAD="NoteNest:PSW:Payload:v1";
const HKDF_SALT="NoteNest:PSW:HKDF-Salt:v1";
const HKDF_INFO="NoteNest:PSW:AES-256-GCM:v1";
const CHECK_TEXT="NoteNest Password Manager key check";
const encoder=new TextEncoder();
const decoder=new TextDecoder("utf-8",{fatal:true});

function toBase64Url(bytes){
  let binary="";
  for(let i=0;i<bytes.length;i+=0x8000) binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
}
function fromBase64Url(value){
  if(typeof value!=="string"||! /^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("Invalid Password Manager Base64URL value.");
  const base64=value.replace(/-/g,"+").replace(/_/g,"/");
  const binary=atob(base64+"=".repeat((4-base64.length%4)%4));
  const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
  if(toBase64Url(bytes)!==value) throw new TypeError("Non-canonical Password Manager Base64URL value.");
  return bytes;
}
function assertKey(key){
  if(!(key instanceof Uint8Array)||key.byteLength!==32) throw new TypeError("Password Manager AES-256 keys must contain exactly 32 bytes.");
}
async function hmacSha256(keyBytes,data){
  const key=await crypto.subtle.importKey("raw",keyBytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC",key,data));
}
async function derivePasswordKey(password,salt,iterations){
  if(typeof password!=="string"||password.length===0) throw new TypeError("Master password must not be empty.");
  if(!(salt instanceof Uint8Array)||salt.length!==16) throw new TypeError("Invalid Password Manager salt.");
  if(!Number.isInteger(iterations)||iterations<100000||iterations>2000000) throw new TypeError("Invalid Password Manager KDF parameters.");
  const bytes=encoder.encode(password);
  try{
    const material=await crypto.subtle.importKey("raw",bytes,"PBKDF2",false,["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt,iterations},material,256));
  }finally{bytes.fill(0);}
}
async function deriveKey(rootVaultKey,password,salt,iterations){
  assertKey(rootVaultKey);
  const passwordKey=await derivePasswordKey(password,salt,iterations);
  const ikm=new Uint8Array(64);ikm.set(rootVaultKey);ikm.set(passwordKey,32);
  const saltBytes=encoder.encode(HKDF_SALT);
  const info=encoder.encode(HKDF_INFO);
  const infoBlock=new Uint8Array(info.length+1);infoBlock.set(info);infoBlock[info.length]=1;
  let prk;
  try{
    prk=await hmacSha256(saltBytes,ikm);
    return await hmacSha256(prk,infoBlock);
  }finally{
    passwordKey.fill(0);ikm.fill(0);saltBytes.fill(0);info.fill(0);infoBlock.fill(0);prk?.fill(0);
  }
}
async function encryptBytes(keyBytes,plaintext,aad){
  assertKey(keyBytes);
  const nonce=crypto.getRandomValues(new Uint8Array(12));
  const key=await crypto.subtle.importKey("raw",keyBytes,{name:"AES-GCM"},false,["encrypt"]);
  const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:encoder.encode(aad),tagLength:128},key,plaintext));
  return {version:1,cipher:CIPHER,nonce:toBase64Url(nonce),ciphertext:toBase64Url(ciphertext)};
}
async function decryptBytes(keyBytes,payload,aad){
  assertKey(keyBytes);
  if(!payload||payload.version!==1||payload.cipher!==CIPHER) throw new TypeError("Unsupported Password Manager encrypted payload.");
  const nonce=fromBase64Url(payload.nonce),ciphertext=fromBase64Url(payload.ciphertext);
  if(nonce.length!==12||ciphertext.length<16) throw new TypeError("Invalid Password Manager AES-GCM payload.");
  const key=await crypto.subtle.importKey("raw",keyBytes,{name:"AES-GCM"},false,["decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv:nonce,additionalData:encoder.encode(aad),tagLength:128},key,ciphertext));
}
function equalBytes(a,b){
  if(a.length!==b.length) return false;
  let diff=0;for(let i=0;i<a.length;i++) diff|=a[i]^b[i];
  return diff===0;
}
export async function createPasswordManagerMetadata(rootVaultKey,masterPassword,{iterations=ITERATIONS}={}){
  assertKey(rootVaultKey);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const key=await deriveKey(rootVaultKey,masterPassword,salt,iterations);
  try{
    const proof=encoder.encode(CHECK_TEXT);
    try{
      const verification=await encryptBytes(key,proof,VERIFY_AAD);
      return {metadata:{version:1,kdf:KDF,iterations,salt:toBase64Url(salt),verification},key};
    }catch(error){key.fill(0);throw error;}
    finally{proof.fill(0);}
  }finally{salt.fill(0);}
}
export async function unlockPasswordManager(rootVaultKey,masterPassword,metadata){
  assertKey(rootVaultKey);
  if(!metadata||metadata.version!==1||metadata.kdf!==KDF||!Number.isInteger(metadata.iterations)||
    metadata.iterations<100000||metadata.iterations>2000000) throw new TypeError("Unsupported Password Manager key metadata.");
  const salt=fromBase64Url(metadata.salt);
  if(salt.length!==16) throw new TypeError("Invalid Password Manager salt.");
  const key=await deriveKey(rootVaultKey,masterPassword,salt,metadata.iterations);
  salt.fill(0);
  try{
    const proof=await decryptBytes(key,metadata.verification,VERIFY_AAD);
    const expected=encoder.encode(CHECK_TEXT);
    try{
      if(!equalBytes(proof,expected)) throw new Error("Password Manager authentication failed.");
      return key;
    }finally{proof.fill(0);expected.fill(0);}
  }catch(error){key.fill(0);throw error;}
}
export async function encryptPasswordManagerSnapshot(key,plaintext){
  const bytes=plaintext instanceof Uint8Array?plaintext:encoder.encode(String(plaintext));
  try{return await encryptBytes(key,bytes,PAYLOAD_AAD);}
  finally{if(!(plaintext instanceof Uint8Array)) bytes.fill(0);}
}
export async function decryptPasswordManagerSnapshot(key,payload){
  const bytes=await decryptBytes(key,payload,PAYLOAD_AAD);
  return bytes;
}
export function encodePasswordManagerText(value){return encoder.encode(value);}
export function decodePasswordManagerText(bytes){return decoder.decode(bytes);}
export function passwordManagerConstants(){return {kdf:KDF,cipher:CIPHER,iterations:ITERATIONS};}
