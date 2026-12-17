const GOOGLE_IDENTITY_SCRIPT = "https://accounts.google.com/gsi/client";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const USERINFO_API = "https://openidconnect.googleapis.com/v1/userinfo";
const FOLDER_MIME = "application/vnd.google-apps.folder";
let tokenClient;
let activeToken = null;
let activeScopes = [];
let tokenExpiresAt = 0;
let scriptPromise = null;

/*
 * Load GIS ahead of the actual OAuth click. If the first network request fails,
 * a later explicit retry creates a fresh script element instead of rechecking
 * the same failed page state forever.
 */
function loadGoogleIdentity() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  const selector = 'script[data-notenest-google-identity="true"]';
  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    let timeoutId;
    const finish = error => {
      if (timeoutId) window.clearTimeout(timeoutId);
      if (error) reject(error);
      else resolve();
    };
    script.src = GOOGLE_IDENTITY_SCRIPT;
    script.async = true;
    script.dataset.notenestGoogleIdentity = "true";
    script.addEventListener("load", () => {
      if (window.google?.accounts?.oauth2) finish();
      else finish(new Error("کتابخانه ورود گوگل بارگذاری شد اما سرویس OAuth در دسترس نیست."));
    }, { once: true });
    script.addEventListener("error", () => {
      finish(new Error("بارگذاری سرویس ورود گوگل ناموفق بود. اتصال اینترنت و دسترسی به accounts.google.com را بررسی و دوباره تلاش کن."));
    }, { once: true });
    timeoutId = window.setTimeout(() => {
      script.remove();
      finish(new Error("بارگذاری سرویس ورود گوگل بیش از ۱۵ ثانیه طول کشید. اتصال اینترنت یا VPN را بررسی و دوباره تلاش کن."));
    }, 15000);
    document.head.append(script);
  }).catch(error => {
    scriptPromise = null;
    document.querySelector(selector)?.remove();
    throw error;
  });
  return scriptPromise;
}

export function prepareGoogleIdentity() { return loadGoogleIdentity(); }

function base64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function accountDetails(user, expiresAt, reused = false) {
  if (!user?.sub) throw new Error("شناسه حساب گوگل دریافت نشد.");
  return {
    accountFingerprint: await sha256Hex(user.sub),
    email: user.email_verified === true && typeof user.email === "string" ? user.email : null,
    name: typeof user.name === "string" ? user.name : null,
    expiresAt,
    reused
  };
}

async function readJsonResponse(response, stage) {
  const contentType = response.headers.get("content-type") || "نامشخص";
  const body = await response.text();
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(stage + ": پاسخ سرویس JSON معتبر نبود (HTTP " +
      response.status + "، Content-Type: " + contentType + ").");
  }
}

async function request(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) }
  });
  if (!response.ok) {
    let detail = "";
    try { detail = (await response.json()).error?.message || ""; } catch {}
    if (response.status === 401) { activeToken = null; tokenExpiresAt = 0; }
    throw new Error(`Google Drive: HTTP ${response.status}${detail ? " — " + detail : ""}`);
  }
  return response;
}

const SESSION_TOKEN_KEY = "notenest.web.drive-token.v1";
const SCOPE_UPGRADE_REQUIRED_KEY = "notenest.web.drive-scope-upgrade-required.v1";

function restoreSessionToken(requiredScopes = []) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION_TOKEN_KEY) || "null");
    if (!saved || typeof saved.accessToken !== "string" ||
        !Number.isFinite(saved.expiresAt) || saved.expiresAt <= Date.now()) {
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
      return false;
    }
    const savedScopes = Array.isArray(saved.scopes) ? saved.scopes : [];
    if (requiredScopes.some(scope => !savedScopes.includes(scope))) {
      sessionStorage.setItem(SCOPE_UPGRADE_REQUIRED_KEY, "true");
      clearSessionToken();
      return "scope-upgrade-required";
    }
    activeToken = saved.accessToken;
    activeScopes = savedScopes;
    tokenExpiresAt = saved.expiresAt;
    return true;
  } catch {
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
    return false;
  }
}

function clearSessionToken() {
  sessionStorage.removeItem(SESSION_TOKEN_KEY);
  activeToken = null;
  activeScopes = [];
  tokenExpiresAt = 0;
}

export async function connectGoogleDrive(clientId, scopes, {
  prompt = "",
  reuseSession = true,
  allowInteractive = true
} = {}) {
  if (!clientId || !clientId.endsWith(".apps.googleusercontent.com")) {
    throw new Error("شناسه OAuth وب معتبر نیست. Client ID را در drive-config.js تنظیم کن.");
  }
  // The connect button is enabled only after bootstrap has loaded Google Identity.
  // Avoid even awaiting an already-resolved Promise here: requestAccessToken must
  // run synchronously inside the user's click gesture or browsers may block its popup.
  if (!window.google?.accounts?.oauth2) await loadGoogleIdentity();
  const requestedScopes = String(scopes || "").split(/\s+/).filter(Boolean);
  const requiredDriveScope = "https://www.googleapis.com/auth/drive.file";
  if (!requestedScopes.includes(requiredDriveScope)) {
    throw new Error("مجوز درخواستی باید دقیقاً شامل دسترسی محدود drive.file باشد.");
  }
  let requireConsent = sessionStorage.getItem(SCOPE_UPGRADE_REQUIRED_KEY) === "true";
  if (reuseSession) {
    const restored = restoreSessionToken([requiredDriveScope]);
    if (restored === "scope-upgrade-required") requireConsent = true;
    if (restored === true) {
      try {
        const user = await readJsonResponse(await request(USERINFO_API, activeToken), "اطلاعات حساب گوگل");
        if (user.email_verified === true && typeof user.email === "string") {
          return accountDetails(user, tokenExpiresAt, true);
        }
      } catch {
        // Fall through to an explicit second click after clearing the stale token.
      }
      clearSessionToken();
      if (!allowInteractive) {
        throw new Error("نشست اتصال گوگل منقضی شده؛ برای اتصال دوباره دکمه را بزن.");
      }
      // The user-info request above is asynchronous. Do not try to open the
      // OAuth popup now: browser user activation may have expired. Ask for a
      // fresh click; the next call has no stale session to restore and opens
      // the token popup synchronously.
      throw new Error("نشست قبلی گوگل قابل بازیابی نبود؛ یک بار دیگر دکمه اتصال را بزن تا انتخاب حساب باز شود.");
    }
  }
  if (!allowInteractive) {
    throw new Error("برای اتصال دوباره به گوگل، دکمهٔ اتصال را بزن.");
  }
  return new Promise((resolve, reject) => {
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: scopes,
      callback: async response => {
        if (response.error) return reject(new Error(response.error_description || response.error));
        const grantedScopes = String(response.scope || "").split(/\s+/).filter(Boolean);
        if (typeof response.access_token !== "string" || !response.access_token) {
          clearSessionToken();
          return reject(new Error("گوگل توکن دسترسی معتبری برنگرداند."));
        }
        if (!grantedScopes.includes(requiredDriveScope)) {
          clearSessionToken();
          return reject(new Error("گوگل دسترسی محدود Drive را تأیید نکرد. اتصال را دوباره انجام بده و مجوز فایل‌های NoteNest را بپذیر."));
        }
        activeToken = response.access_token;
        activeScopes = grantedScopes;
        sessionStorage.removeItem(SCOPE_UPGRADE_REQUIRED_KEY);
        tokenExpiresAt = Date.now() + Math.max(0, Number(response.expires_in || 0) - 60) * 1000;
        try {
          sessionStorage.setItem(SESSION_TOKEN_KEY, JSON.stringify({
            accessToken: activeToken,
            expiresAt: tokenExpiresAt,
            scopes: activeScopes
          }));
        } catch {}
        try {
          const user = await readJsonResponse(await request(USERINFO_API, activeToken), "اطلاعات حساب گوگل");
          resolve(await accountDetails(user, tokenExpiresAt, false));
        } catch (error) {
          clearSessionToken();
          reject(error);
        }
      },
      error_callback: error => reject(new Error(error.message || "ورود گوگل لغو شد."))
    });
    tokenClient.requestAccessToken({ prompt: requireConsent ? "consent" : prompt });
  });
}

export function getAccessToken() {
  if (!activeToken || Date.now() >= tokenExpiresAt) throw new Error("نشست گوگل منقضی شده؛ دوباره متصل شو.");
  return activeToken;
}

export function disconnectGoogleDrive() {
  if (activeToken && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(activeToken, () => {});
  }
  clearSessionToken();
  tokenClient = null;
}

export async function findNoteNestFolder() {
  const token = getAccessToken();
  const q = encodeURIComponent("name = 'NoteNest' and mimeType = '" + FOLDER_MIME + "' and 'root' in parents and trashed = false");
  const found = await readJsonResponse(await request(`${DRIVE_API}/files?q=${q}&spaces=drive&fields=files(id,name,mimeType)&pageSize=100`, token), "فهرست پوشه‌های Google Drive");
  if (found.files?.length) return found.files[0];
  return null;
}

export async function listNoteNestFiles(folderId) {
  const token = getAccessToken();
  const q = encodeURIComponent("'" + folderId.replace(/'/g, "\\'") + "' in parents and trashed = false");
  const files = [];
  let pageToken = "";
  do {
    const suffix = pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "";
    const page = await readJsonResponse(await request(`${DRIVE_API}/files?q=${q}&spaces=drive&fields=nextPageToken,files(id,name,mimeType,modifiedTime,size)&pageSize=1000${suffix}`, token), "فهرست فایل‌های پوشه NoteNest");
    files.push(...(page.files || []));
    pageToken = page.nextPageToken || "";
  } while (pageToken);
  return files;
}

export async function downloadEncryptedFile(fileId) {
  const token = getAccessToken();
  return request(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, token).then(r => r.arrayBuffer());
}

export async function listEncryptedSyncBatches(folderId) {
  if (typeof folderId !== "string" || !folderId) throw new TypeError("NoteNest folder ID is required.");
  const token = getAccessToken();
  const q = "'" + folderId.replace(/\\/g, "\\\\").replace(/'/g, "\\'") +
    "' in parents and name contains 'notenest-sync-v1-' and trashed = false";
  const files = [];
  let pageToken = "";
  do {
    const suffix = pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "";
    const page = await readJsonResponse(await request(
      `${DRIVE_API}/files?q=${encodeURIComponent(q)}&spaces=drive&fields=nextPageToken,files(id,name,modifiedTime)&pageSize=1000${suffix}`,
      token
    ), "فهرست بسته‌های همگام‌سازی NoteNest");
    files.push(...(page.files || []));
    pageToken = page.nextPageToken || "";
  } while (pageToken);
  return files.filter(file => file.name?.startsWith("notenest-sync-v1-")).sort((a, b) => a.name.localeCompare(b.name));
}

export async function findEncryptedSyncBatch(folderId, fileName) {
  if (typeof folderId !== "string" || !folderId ||
      typeof fileName !== "string" || !/^notenest-sync-v1-[0-9a-f-]{36}-[1-9][0-9]*-[1-9][0-9]*\.json$/i.test(fileName)) {
    throw new TypeError("Invalid NoteNest sync batch lookup.");
  }
  const token = getAccessToken();
  const escapedName = fileName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const escapedFolder = folderId.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const q = "'" + escapedFolder + "' in parents and name = '" + escapedName + "' and trashed = false";
  const result = await readJsonResponse(await request(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&spaces=drive&fields=files(id,name,modifiedTime)&pageSize=100`,
    token
  ), "بررسی وجود بسته همگام‌سازی");
  return result.files || [];
}

export async function downloadEncryptedSyncBatch(fileId) {
  return downloadEncryptedFile(fileId);
}

/** Creates an immutable NoteNest batch file. Existing names are never patched. */
export async function uploadEncryptedSyncBatch(folderId, fileName, encryptedDocument) {
  if (typeof folderId !== "string" || !folderId ||
      typeof fileName !== "string" || !/^notenest-sync-v1-[0-9a-f-]{36}-[1-9][0-9]*-[1-9][0-9]*\.json$/i.test(fileName) ||
      !(encryptedDocument instanceof Uint8Array) || encryptedDocument.byteLength === 0) {
    throw new TypeError("Invalid encrypted NoteNest sync batch upload.");
  }
  const existing = await findEncryptedSyncBatch(folderId, fileName);
  if (existing.length) throw new Error("A NoteNest sync batch with this filename already exists; refusing to overwrite it.");

  const token = getAccessToken();
  const boundary = "notenest-" + crypto.randomUUID();
  const metadata = JSON.stringify({
    name: fileName,
    mimeType: "application/json",
    parents: [folderId]
  });
  const body = new Blob([
    "--" + boundary + "\r\n",
    "Content-Type: application/json; charset=UTF-8\r\n\r\n",
    metadata,
    "\r\n--" + boundary + "\r\n",
    "Content-Type: application/json\r\n\r\n",
    encryptedDocument,
    "\r\n--" + boundary + "--"
  ], { type: "multipart/related; boundary=" + boundary });
  const created = await readJsonResponse(await request(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,parents",
    token,
    { method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + boundary }, body }
  ), "آپلود بسته همگام‌سازی NoteNest");
  if (created.name !== fileName || typeof created.id !== "string" ||
      !Array.isArray(created.parents) || !created.parents.includes(folderId)) {
    throw new Error("Google Drive did not confirm the expected NoteNest batch file and parent folder.");
  }
  return created;
}

export function getReadOnlyAccessToken() { return getAccessToken(); }
/**
 * Adapter for immutable sync-batch transport. Tokens are obtained from the
 * current in-memory Google session and revalidated for every operation.
 */
export function createEncryptedSyncDriveStore() {
  function requireActiveToken(token) {
    if (typeof token !== "string" || !token || token !== getAccessToken()) {
      throw new Error("Google Drive session changed or expired; refusing sync operation.");
    }
  }
  return Object.freeze({
    async findEncryptedSyncBatch(token, folderId, fileName) {
      requireActiveToken(token);
      return findEncryptedSyncBatch(folderId, fileName);
    },
    async downloadEncryptedSyncBatch(token, fileId) {
      requireActiveToken(token);
      return downloadEncryptedSyncBatch(fileId);
    },
    async uploadEncryptedSyncBatch(token, folderId, fileName, encryptedDocument) {
      requireActiveToken(token);
      return uploadEncryptedSyncBatch(folderId, fileName, encryptedDocument);
    }
  });
}


const TASK_SNAPSHOT_PREFIX = "notenest-task-state-v1-";
function escapeDriveQueryValue(value) { return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'"); }

export async function listEncryptedTaskSnapshots(folderId) {
  if(typeof folderId!=="string"||!folderId||folderId==="root") throw new TypeError("NoteNest folder ID is required.");
  const token=getAccessToken(), q="'"+escapeDriveQueryValue(folderId)+"' in parents and name contains '"+TASK_SNAPSHOT_PREFIX+"' and trashed = false";
  const files=[]; let pageToken="";
  do {
    const suffix=pageToken?"&pageToken="+encodeURIComponent(pageToken):"";
    const page=await readJsonResponse(await request(DRIVE_API+"/files?q="+encodeURIComponent(q)+"&spaces=drive&fields=nextPageToken,files(id,name,modifiedTime)&pageSize=1000"+suffix,token),"فهرست Snapshotهای Tasks");
    files.push(...(page.files||[])); pageToken=page.nextPageToken||"";
  } while(pageToken);
  return files.filter(file=>file.name?.startsWith(TASK_SNAPSHOT_PREFIX)).sort((a,b)=>a.name.localeCompare(b.name));
}

export async function findEncryptedTaskSnapshot(folderId,fileName) {
  if(typeof folderId!=="string"||!folderId||folderId==="root"||typeof fileName!=="string"||
    !/^notenest-task-state-v1-[A-Za-z0-9._-]{1,128}\.json$/.test(fileName)) throw new TypeError("Invalid Tasks snapshot lookup.");
  const token=getAccessToken(), q="'"+escapeDriveQueryValue(folderId)+"' in parents and name = '"+escapeDriveQueryValue(fileName)+"' and trashed = false";
  const result=await readJsonResponse(await request(DRIVE_API+"/files?q="+encodeURIComponent(q)+"&spaces=drive&fields=files(id,name,modifiedTime)&pageSize=100",token),"بررسی Snapshot دستگاه Tasks");
  return result.files||[];
}

export async function downloadEncryptedTaskSnapshot(fileId) { return downloadEncryptedFile(fileId); }

/** Updates only the current device's own snapshot, matching Android's Drive store. */
export async function uploadEncryptedTaskSnapshot(folderId,fileName,encryptedSnapshot) {
  if(typeof folderId!=="string"||!folderId||folderId==="root"||
    typeof fileName!=="string"||!/^notenest-task-state-v1-[A-Za-z0-9._-]{1,128}\.json$/.test(fileName)||
    !(encryptedSnapshot instanceof Uint8Array)||!encryptedSnapshot.byteLength) throw new TypeError("Invalid encrypted Tasks snapshot upload.");
  const existing=await findEncryptedTaskSnapshot(folderId,fileName);
  if(existing.length>1) throw new Error("Multiple Tasks snapshots use the same device filename.");
  const token=getAccessToken(), boundary="notenest-tasks-"+crypto.randomUUID();
  const metadata={name:fileName};
  let method="POST",url="https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,parents";
  if(existing.length===1){method="PATCH";url="https://www.googleapis.com/upload/drive/v3/files/"+encodeURIComponent(existing[0].id)+"?uploadType=multipart&fields=id,name,modifiedTime,parents";}
  else{metadata.mimeType="application/json";metadata.parents=[folderId];}
  const body=new Blob([
    "--"+boundary+"\r\n","Content-Type: application/json; charset=UTF-8\r\n\r\n",JSON.stringify(metadata),
    "\r\n--"+boundary+"\r\n","Content-Type: application/json\r\n\r\n",encryptedSnapshot,"\r\n--"+boundary+"--"
  ],{type:"multipart/related; boundary="+boundary});
  const result=await readJsonResponse(await request(url,token,{method,headers:{"Content-Type":"multipart/related; boundary="+boundary},body}),"ذخیره Snapshot رمزگذاری‌شده Tasks");
  if(result.name!==fileName||typeof result.id!=="string"||!result.id) throw new Error("Google Drive did not confirm the expected Tasks snapshot.");
  if(existing.length===0&&(!Array.isArray(result.parents)||!result.parents.includes(folderId))) throw new Error("Google Drive did not confirm the Tasks snapshot parent folder.");
  if(existing.length===1&&result.id!==existing[0].id) throw new Error("Google Drive updated an unexpected Tasks snapshot file.");
  return result;
}

export function createTaskSnapshotDriveStore() {
  function requireActiveToken(token){if(typeof token!=="string"||!token||token!==getAccessToken())throw new Error("Google Drive session changed or expired; refusing Tasks sync operation.");}
  return Object.freeze({
    async listEncryptedTaskSnapshots(token,folderId){requireActiveToken(token);return listEncryptedTaskSnapshots(folderId);},
    async downloadEncryptedTaskSnapshot(token,fileId){requireActiveToken(token);return downloadEncryptedTaskSnapshot(fileId);},
    async uploadEncryptedTaskSnapshot(token,folderId,fileName,bytes){requireActiveToken(token);return uploadEncryptedTaskSnapshot(folderId,fileName,bytes);}
  });
}


const PASSWORD_MANAGER_FOLDER="PSW";
const PASSWORD_MANAGER_FILE="password-manager-v1.json";
const PASSWORD_MANAGER_MAX_BYTES=32*1024*1024;

export async function ensurePasswordManagerFolder(noteNestFolderId) {
  if(typeof noteNestFolderId!=="string"||!noteNestFolderId||noteNestFolderId==="root") throw new TypeError("NoteNest folder ID is required.");
  const token=getAccessToken();
  const q="'"+escapeDriveQueryValue(noteNestFolderId)+"' in parents and name = '"+PASSWORD_MANAGER_FOLDER+"' and mimeType = '"+FOLDER_MIME+"' and trashed = false";
  const found=await readJsonResponse(await request(DRIVE_API+"/files?q="+encodeURIComponent(q)+"&spaces=drive&fields=files(id,name,mimeType,parents)&pageSize=20",token),"پیدا کردن پوشه گاوصندوق");
  const folders=found.files||[];
  if(folders.length>1) throw new Error("چند پوشه PSW در NoteNest پیدا شد؛ برای جلوگیری از انتخاب مسیر اشتباه، همگام‌سازی متوقف شد.");
  if(folders.length===1) return folders[0].id;
  const metadata={name:PASSWORD_MANAGER_FOLDER,mimeType:FOLDER_MIME,parents:[noteNestFolderId]};
  const created=await readJsonResponse(await request(DRIVE_API+"/files?fields=id,name,mimeType,parents",token,{
    method:"POST",headers:{"Content-Type":"application/json; charset=utf-8"},body:JSON.stringify(metadata)
  }),"ساخت پوشه گاوصندوق");
  if(created.name!==PASSWORD_MANAGER_FOLDER||created.mimeType!==FOLDER_MIME||
    !Array.isArray(created.parents)||!created.parents.includes(noteNestFolderId))
    throw new Error("Google Drive نتوانست پوشه PSW را در مسیر اختصاصی NoteNest تأیید کند.");
  return created.id;
}

export async function findPasswordManagerSnapshot(passwordManagerFolderId) {
  if(typeof passwordManagerFolderId!=="string"||!passwordManagerFolderId||passwordManagerFolderId==="root")
    throw new TypeError("Password Manager folder ID is required.");
  const token=getAccessToken();
  const q="'"+escapeDriveQueryValue(passwordManagerFolderId)+"' in parents and name = '"+PASSWORD_MANAGER_FILE+"' and trashed = false";
  const found=await readJsonResponse(await request(DRIVE_API+"/files?q="+encodeURIComponent(q)+"&spaces=drive&fields=files(id,name,modifiedTime,parents)&pageSize=10",token),"پیدا کردن فایل گاوصندوق");
  const files=found.files||[];
  if(files.length>1) throw new Error("چند فایل اصلی گاوصندوق پیدا شد؛ برای جلوگیری از بازنویسی داده‌ها، همگام‌سازی متوقف شد.");
  return files[0]||null;
}

export async function downloadPasswordManagerSnapshot(fileId) { return downloadEncryptedFile(fileId); }

export async function uploadPasswordManagerSnapshot(passwordManagerFolderId,encryptedSnapshot,expectedModifiedTime=null) {
  if(typeof passwordManagerFolderId!=="string"||!passwordManagerFolderId||passwordManagerFolderId==="root"||
    !(encryptedSnapshot instanceof Uint8Array)||encryptedSnapshot.length<1||encryptedSnapshot.length>PASSWORD_MANAGER_MAX_BYTES)
    throw new TypeError("Invalid encrypted Password Manager snapshot.");
  const existing=await findPasswordManagerSnapshot(passwordManagerFolderId);
  if(!existing){
    if(expectedModifiedTime!==null) throw new Error("Remote Password Manager snapshot disappeared; refusing to overwrite or recreate it.");
  }else{
    if(!expectedModifiedTime||expectedModifiedTime!==existing.modifiedTime)
      throw new Error("Remote Password Manager data changed since the last download. Sync again before uploading.");
  }
  const token=getAccessToken();
  if(existing){
    const backupName="password-manager-backup-"+Date.now()+".json";
    const copied=await readJsonResponse(await request(DRIVE_API+"/files/"+encodeURIComponent(existing.id)+"/copy?fields=id,name,parents",token,{
      method:"POST",headers:{"Content-Type":"application/json; charset=utf-8"},
      body:JSON.stringify({name:backupName,parents:[passwordManagerFolderId]})
    }),"پشتیبان‌گیری از فایل گاوصندوق");
    if(typeof copied.id!=="string"||!copied.id||!Array.isArray(copied.parents)||!copied.parents.includes(passwordManagerFolderId))
      throw new Error("پشتیبان فایل گاوصندوق در پوشه اختصاصی تأیید نشد؛ فایل اصلی بدون تغییر باقی ماند.");
  }
  const boundary="notenest-psw-"+crypto.randomUUID();
  const metadata=existing?{name:PASSWORD_MANAGER_FILE}:{name:PASSWORD_MANAGER_FILE,mimeType:"application/json",parents:[passwordManagerFolderId]};
  const body=new Blob([
    "--"+boundary+"\r\n","Content-Type: application/json; charset=UTF-8\r\n\r\n",JSON.stringify(metadata),
    "\r\n--"+boundary+"\r\n","Content-Type: application/json\r\n\r\n",encryptedSnapshot,"\r\n--"+boundary+"--"
  ],{type:"multipart/related; boundary="+boundary});
  const method=existing?"PATCH":"POST";
  const url=existing
    ?"https://www.googleapis.com/upload/drive/v3/files/"+encodeURIComponent(existing.id)+"?uploadType=multipart&fields=id,name,modifiedTime,parents"
    :"https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,parents";
  const uploaded=await readJsonResponse(await request(url,token,{method,headers:{"Content-Type":"multipart/related; boundary="+boundary},body}),"ذخیره گاوصندوق رمزگذاری‌شده");
  if(uploaded.name!==PASSWORD_MANAGER_FILE||typeof uploaded.id!=="string"||!uploaded.id)
    throw new Error("Google Drive did not confirm the Password Manager snapshot.");
  if(existing&&uploaded.id!==existing.id) throw new Error("Google Drive returned an unexpected Password Manager file ID.");
  if(!Array.isArray(uploaded.parents)||!uploaded.parents.includes(passwordManagerFolderId))
    throw new Error("Google Drive did not confirm the Password Manager folder parent.");
  return uploaded;
}

export function createPasswordManagerDriveStore() {
  function requireActiveToken(token){if(typeof token!=="string"||!token||token!==getAccessToken())throw new Error("Google Drive session changed or expired; refusing Password Manager sync operation.");}
  return Object.freeze({
    async ensurePasswordManagerFolder(token,noteNestFolderId){requireActiveToken(token);return ensurePasswordManagerFolder(noteNestFolderId);},
    async findPasswordManagerSnapshot(token,folderId){requireActiveToken(token);return findPasswordManagerSnapshot(folderId);},
    async downloadPasswordManagerSnapshot(token,fileId){requireActiveToken(token);return downloadPasswordManagerSnapshot(fileId);},
    async uploadPasswordManagerSnapshot(token,folderId,bytes,expectedModifiedTime){requireActiveToken(token);return uploadPasswordManagerSnapshot(folderId,bytes,expectedModifiedTime);}
  });
}
