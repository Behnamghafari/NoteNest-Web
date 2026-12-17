import { unlockPasswordManager, encryptPasswordManagerSnapshot, decryptPasswordManagerSnapshot } from "./password-manager-crypto.js";
import { encryptPasswordFolderName, decryptPasswordFolderName, encryptPasswordEntry, decryptPasswordEntry } from "./password-manager-records.js";
import { readPasswordManagerMetadata, synchronizePasswordManagerSnapshot, validatePasswordManagerSnapshot } from "./password-manager-sync.js";

const META_PREFIX="notenest.web.psw.metadata.account.";
const SNAPSHOT_PREFIX="notenest.web.psw.encrypted.account.";
const emptySnapshot=()=>({version:1,exportedAt:Date.now(),folders:[],entries:[]});
function node(tag,attrs={},text=""){
  const el=document.createElement(tag);
  for(const [key,value] of Object.entries(attrs)){
    if(key==="className")el.className=value;
    else if(key==="type")el.type=value;
    else el.setAttribute(key,value);
  }
  if(text)el.textContent=text;
  return el;
}
export function createPasswordManagerController({root,getVaultKey,getFolderId,getAccountFingerprint,googleDrive}){
  let metadata=null,managerKey=null,snapshot=null,selectedFolderId=null,renderVersion=0;
  const $=id=>root.querySelector("#"+id);
  function accountStorageKey(prefix){
    const fingerprint=getAccountFingerprint();
    if(!fingerprint)throw new Error("حساب گوگل برای جداسازی داده‌های گاوصندوق مشخص نیست.");
    return prefix+fingerprint;
  }
  function showLocked(message="برای دسترسی به گاوصندوق، ابتدا اطلاعات امنیتی را دریافت و رمز مستقل آن را وارد کن."){
    $("passwordManagerLocked").hidden=false;$("passwordManagerUnlocked").hidden=true;
    $("pswStatus").textContent=message;
  }
  function showUnlocked(){
    $("passwordManagerLocked").hidden=true;$("passwordManagerUnlocked").hidden=false;
    $("pswStatus").textContent="گاوصندوق باز است · داده‌ها به‌صورت رمزگذاری‌شده ذخیره می‌شوند.";
  }
  async function loadMetadata(){
    $("pswLoadMetadataButton").disabled=true;
    $("pswStatus").textContent="در حال دریافت اطلاعات امنیتی از پوشه NoteNest/PSW…";
    try{
      const remote=await readPasswordManagerMetadata({
        accessToken:googleDrive.getAccessToken(),noteNestFolderId:getFolderId(),
        driveStore:googleDrive.createPasswordManagerDriveStore()
      });
      if(remote){
        metadata=remote;
        localStorage.setItem(accountStorageKey(META_PREFIX),JSON.stringify(metadata));
      }else{
        const cached=localStorage.getItem(accountStorageKey(META_PREFIX));
        metadata=cached?JSON.parse(cached):null;
      }
      if(!metadata)throw new Error("اطلاعات امنیتی گاوصندوق در Drive پیدا نشد. ابتدا گاوصندوق را در برنامه اندروید بساز و حداقل یک بار همگام‌سازی کن.");
      $("pswMasterPassword").disabled=false;
      $("pswUnlockButton").disabled=false;
      $("pswStatus").textContent="اطلاعات امنیتی دریافت شد؛ رمز مستقل گاوصندوق را وارد کن.";
      return metadata;
    }catch(error){
      $("pswStatus").textContent=error?.message||"دریافت اطلاعات امنیتی ناموفق بود.";
      throw error;
    }finally{$("pswLoadMetadataButton").disabled=false;}
  }
  async function loadLocalSnapshot(){
    const cached=localStorage.getItem(accountStorageKey(SNAPSHOT_PREFIX));
    if(!cached)return emptySnapshot();
    const encrypted=JSON.parse(cached);
    const plain=await decryptPasswordManagerSnapshot(managerKey,encrypted);
    try{return validatePasswordManagerSnapshot(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(plain)));}
    finally{plain.fill(0);}
  }
  async function persistLocalSnapshot(){
    if(!managerKey||!snapshot)throw new Error("گاوصندوق قفل است.");
    validatePasswordManagerSnapshot(snapshot);
    const plain=new TextEncoder().encode(JSON.stringify(snapshot));
    try{
      const encrypted=await encryptPasswordManagerSnapshot(managerKey,plain);
      localStorage.setItem(accountStorageKey(SNAPSHOT_PREFIX),JSON.stringify(encrypted));
    }finally{plain.fill(0);}
  }
  async function unlock(){
    const password=$("pswMasterPassword").value;
    $("pswMasterPassword").value="";
    if(!metadata)await loadMetadata();
    if(!password)throw new Error("رمز مستقل گاوصندوق را وارد کن.");
    managerKey=await unlockPasswordManager(getVaultKey(),password,metadata);
    try{
      snapshot=await loadLocalSnapshot();
      selectedFolderId=null;
      showUnlocked();
      await render();
    }catch(error){
      managerKey.fill(0);managerKey=null;snapshot=null;showLocked(error?.message||"بازکردن گاوصندوق ناموفق بود.");
      throw error;
    }
    $("pswStatus").textContent="گاوصندوق باز است · برای همگام‌سازی، دکمهٔ همگام‌سازی را بزن.";
  }
  async function sync(){
    if(!managerKey||!snapshot)throw new Error("ابتدا گاوصندوق را باز کن.");
    $("pswSyncButton").disabled=true;
    $("pswStatus").textContent="در حال همگام‌سازی امن با NoteNest/PSW…";
    try{
      const result=await synchronizePasswordManagerSnapshot({
        accessToken:googleDrive.getAccessToken(),noteNestFolderId:getFolderId(),
        driveStore:googleDrive.createPasswordManagerDriveStore(),metadata,passwordManagerKey:managerKey,
        localSnapshot:snapshot,applySnapshot:next=>{snapshot=next;},captureSnapshot:()=>snapshot
      });
      snapshot=result.snapshot;await persistLocalSnapshot();await render();
      $("pswStatus").textContent="همگام شد · "+snapshot.entries.filter(x=>x.deletedAt===null).length+" حساب";
      return result;
    }catch(error){
      $("pswStatus").textContent="همگام‌سازی ناموفق · نسخه محلی حفظ شد";
      throw error;
    }finally{$("pswSyncButton").disabled=false;}
  }
  async function render(){
    if(!managerKey||!snapshot)return;
    const version=++renderVersion;
    const folderSelect=$("pswFolderSelect"),folderRows=$("pswFolderRows"),entryRows=$("pswEntryRows");
    const folders=[];
    let migratedLegacyRecords=false;
    for(const folder of snapshot.folders.filter(x=>x.deletedAt===null)){
      try{
        folders.push({record:folder,name:await decryptPasswordFolderName(managerKey,folder.syncId,folder.encryptedName)});
      }catch{
        try{
          // Older Web builds incorrectly used the parent vault key for field-level records.
          const legacyName=await decryptPasswordFolderName(getVaultKey(),folder.syncId,folder.encryptedName);
          folder.encryptedName=await encryptPasswordFolderName(managerKey,folder.syncId,legacyName);
          folder.updatedAt=Date.now();migratedLegacyRecords=true;
          folders.push({record:folder,name:legacyName});
        }catch{
          folders.push({record:folder,name:"نام پوشه قابل رمزگشایی نیست"});
        }
      }
    }
    const activeFolders=folders.sort((a,b)=>a.name.localeCompare(b.name));
    if(!activeFolders.some(x=>x.record.syncId===selectedFolderId))selectedFolderId=null;
    folderSelect.replaceChildren(node("option",{value:""},"همه حساب‌ها"));
    for(const item of activeFolders){
      const option=node("option",{value:item.record.syncId},item.name);
      option.selected=item.record.syncId===selectedFolderId;folderSelect.append(option);
    }
    folderRows.replaceChildren();
    for(const item of activeFolders){
      const row=node("div",{className:"psw-folder-row"});
      const name=node("span",{},item.name);
      const rename=node("button",{type:"button",className:"task-quiet"},"تغییر نام");
      rename.addEventListener("click",async()=>{
        const value=window.prompt("نام پوشه",item.name);if(value===null)return;
        if(!value.trim())return window.alert("نام پوشه نمی‌تواند خالی باشد.");
        item.record.encryptedName=await encryptPasswordFolderName(managerKey,item.record.syncId,value.trim());
        item.record.updatedAt=Date.now();await persistLocalSnapshot();await render();
      });
      const remove=node("button",{type:"button",className:"task-quiet task-danger"},"حذف");
      remove.addEventListener("click",async()=>{
        const hasChildren=snapshot.folders.some(x=>x.deletedAt===null&&x.parentSyncId===item.record.syncId);
        const hasEntries=snapshot.entries.some(x=>x.deletedAt===null&&x.folderSyncId===item.record.syncId);
        if(hasChildren||hasEntries)return window.alert("پوشه خالی نیست؛ ابتدا محتویات آن را جابه‌جا یا حذف کن.");
        if(!window.confirm("پوشه حذف شود؟"))return;
        item.record.deletedAt=Date.now();item.record.updatedAt=Date.now();await persistLocalSnapshot();await render();
      });
      row.append(name,rename,remove);folderRows.append(row);
    }
    entryRows.replaceChildren();
    const records=snapshot.entries.filter(x=>x.deletedAt===null&&
      (selectedFolderId===null?x.folderSyncId===null:x.folderSyncId===selectedFolderId));
    for(const record of records){
      let entry;
      try{
        entry=await decryptPasswordEntry(managerKey,record.syncId,record.folderSyncId,record.encryptedPayload);
      }catch{
        try{
          // Migrate records created by older Web builds without changing their plaintext.
          entry=await decryptPasswordEntry(getVaultKey(),record.syncId,record.folderSyncId,record.encryptedPayload);
          record.encryptedPayload=await encryptPasswordEntry(managerKey,entry);
          record.updatedAt=Date.now();migratedLegacyRecords=true;
        }catch{
          const errorRow=node("article",{className:"psw-entry-row"},"محتوای این حساب قابل رمزگشایی نیست.");entryRows.append(errorRow);continue;
        }
      }
      if(version!==renderVersion)return;
      const row=node("article",{className:"psw-entry-row"});
      const info=node("div",{className:"psw-entry-copy"});
      info.append(node("strong",{},entry.title),node("small",{},entry.username||entry.website||"بدون نام کاربری"));
      const password=node("span",{className:"psw-secret"},"••••••••");
      const reveal=node("button",{type:"button",className:"task-quiet"},"نمایش رمز");
      reveal.addEventListener("click",()=>{const visible=password.textContent!==entry.password;password.textContent=visible?entry.password:"••••••••";reveal.textContent=visible?"پنهان‌کردن":"نمایش رمز";});
      const edit=node("button",{type:"button",className:"task-quiet"},"ویرایش");
      edit.addEventListener("click",async()=>{
        const title=window.prompt("عنوان",entry.title);if(title===null)return;
        const username=window.prompt("نام کاربری",entry.username);if(username===null)return;
        const passwordValue=window.prompt("رمز عبور",entry.password);if(passwordValue===null)return;
        const website=window.prompt("وب‌سایت",entry.website);if(website===null)return;
        const notes=window.prompt("یادداشت",entry.notes);if(notes===null)return;
        const updated={...entry,title:title.trim(),username,password:passwordValue,website,notes};
        record.encryptedPayload=await encryptPasswordEntry(managerKey,updated);
        record.folderSyncId=updated.folderSyncId??null;record.updatedAt=Date.now();record.deletedAt=null;
        await persistLocalSnapshot();await render();
      });
      const remove=node("button",{type:"button",className:"task-quiet task-danger"},"حذف");
      remove.addEventListener("click",async()=>{
        if(!window.confirm("این حساب حذف شود؟"))return;
        record.deletedAt=Date.now();record.updatedAt=Date.now();await persistLocalSnapshot();await render();
      });
      row.append(info,password,reveal,edit,remove);entryRows.append(row);
    }
    if(migratedLegacyRecords)await persistLocalSnapshot();
  }
  async function addFolder(){
    const name=$("pswNewFolderName").value.trim();if(!name)return;
    const syncId=crypto.randomUUID(),now=Date.now();
    const encryptedName=await encryptPasswordFolderName(managerKey,syncId,name);
    snapshot.folders.push({syncId,parentSyncId:selectedFolderId,encryptedName,createdAt:now,updatedAt:now,deletedAt:null});
    $("pswNewFolderName").value="";await persistLocalSnapshot();await render();
  }
  async function addEntry(){
    const title=window.prompt("عنوان حساب");if(title===null||!title.trim())return;
    const username=window.prompt("نام کاربری","");if(username===null)return;
    const password=window.prompt("رمز عبور","");if(password===null)return;
    const website=window.prompt("وب‌سایت","");if(website===null)return;
    const notes=window.prompt("یادداشت","");if(notes===null)return;
    const syncId=crypto.randomUUID(),now=Date.now();
    const entry={syncId,folderSyncId:selectedFolderId,title:title.trim(),icon:"key",username,password,otpSecret:null,website,notes,customFields:[]};
    snapshot.entries.push({syncId,folderSyncId:selectedFolderId,encryptedPayload:await encryptPasswordEntry(managerKey,entry),
      createdAt:now,updatedAt:now,deletedAt:null});
    await persistLocalSnapshot();await render();
  }
  function lock(){
    managerKey?.fill(0);managerKey=null;snapshot=null;metadata=null;selectedFolderId=null;renderVersion++;
    $("pswMasterPassword").value="";$("pswNewFolderName").value="";
    $("pswFolderSelect").replaceChildren();$("pswFolderRows").replaceChildren();$("pswEntryRows").replaceChildren();
    $("pswUnlockButton").disabled=true;$("pswLoadMetadataButton").disabled=false;
    showLocked("برای حساب انتخاب‌شده، اطلاعات امنیتی را دریافت و رمز گاوصندوق همان حساب را وارد کن.");
  }
  $("pswLoadMetadataButton").addEventListener("click",()=>loadMetadata().catch(error=>window.alert(error.message||"دریافت اطلاعات گاوصندوق ناموفق بود.")));
  $("pswUnlockButton").addEventListener("click",()=>unlock().catch(error=>window.alert(error.message||"بازکردن گاوصندوق ناموفق بود.")));
  $("pswMasterPassword").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();unlock().catch(error=>window.alert(error.message||"بازکردن گاوصندوق ناموفق بود."));}});
  $("pswSyncButton").addEventListener("click",()=>sync().catch(error=>window.alert(error.message||"همگام‌سازی گاوصندوق ناموفق بود.")));
  $("pswLockButton").addEventListener("click",lock);
  $("pswAddFolderButton").addEventListener("click",()=>addFolder().catch(error=>window.alert(error.message)));
  $("pswNewFolderName").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();addFolder().catch(error=>window.alert(error.message));}});
  $("pswAddEntryButton").addEventListener("click",()=>addEntry().catch(error=>window.alert(error.message)));
  $("pswFolderSelect").addEventListener("change",event=>{selectedFolderId=event.target.value||null;render();});
  showLocked();
  return {loadMetadata,sync,render,lock,isUnlocked:()=>Boolean(managerKey)};
}
