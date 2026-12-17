import { decryptSnapshot, encryptSnapshot, getOrCreateDeviceId, validateSnapshot } from "./task-sync.js";
import { synchronizeTaskSnapshots } from "./task-sync-drive.js";

const STORAGE_PREFIX="notenest.web.tasks.encrypted.account.";
const emptySnapshot=deviceId=>({protocolVersion:1,deviceId,createdAt:Date.now(),lists:[{
  syncId:"00000000-0000-0000-0000-000000000001",title:"کارهای من",position:0,createdAt:1,updatedAt:1,
  deletedAt:null,revisionDeviceId:"notenest-default",revisionChangeId:"notenest-default-list-v1"
}],tasks:[]});
function encodeBytes(bytes){return JSON.stringify(Array.from(bytes));}
function decodeBytes(value){
  const parsed=JSON.parse(value);
  if(!Array.isArray(parsed)||parsed.some(x=>!Number.isInteger(x)||x<0||x>255))throw new TypeError("Invalid encrypted Tasks cache.");
  return new Uint8Array(parsed);
}
function make(tag,attributes={},text=""){
  const node=document.createElement(tag);
  for(const [key,value] of Object.entries(attributes)){
    if(key==="className")node.className=value;
    else if(key==="checked")node.checked=value;
    else if(key==="disabled")node.disabled=value;
    else node.setAttribute(key,value);
  }
  if(text)node.textContent=text;
  return node;
}
export function createTasksController({root,getVaultKey,getFolderId,getAccountFingerprint,googleDrive}){
  let snapshot=null,deviceId=null,selectedListId=null,loaded=false;
  const $=id=>root.querySelector("#"+id);
  function storageKey(){
    const account=getAccountFingerprint();
    if(!account)throw new Error("حساب گوگل برای نگهداری جداگانه کارها مشخص نیست.");
    return STORAGE_PREFIX+account;
  }
  async function persist(){
    if(!snapshot)return;
    const key=getVaultKey();if(!key)throw new Error("خزانه قفل است.");
    const encrypted=await encryptSnapshot(snapshot,key);
    localStorage.setItem(storageKey(),encodeBytes(encrypted));
    encrypted.fill(0);
  }
  async function load(){
    const key=getVaultKey();if(!key)throw new Error("ابتدا خزانه را باز کن.");
    deviceId=getOrCreateDeviceId(localStorage);
    const cached=localStorage.getItem(storageKey());
    if(cached){
      const encrypted=decodeBytes(cached);
      try{snapshot=await decryptSnapshot(encrypted,key);}
      finally{encrypted.fill(0);}
      if(snapshot.deviceId!==deviceId)throw new Error("نسخه محلی کارها متعلق به شناسه دستگاه دیگری است.");
    }else{
      snapshot=emptySnapshot(deviceId);
      await persist();
    }
    loaded=true;render();
    return snapshot;
  }
  function activeLists(){return snapshot?.lists.filter(item=>item.deletedAt===null)||[];}
  function activeTasks(){return snapshot?.tasks.filter(item=>item.deletedAt===null)||[];}
  function stamp(record,changes){
    const now=Date.now();
    Object.assign(record,changes,{updatedAt:now,revisionDeviceId:deviceId,revisionChangeId:crypto.randomUUID()});
  }
  async function saveAndRender(){
    validateSnapshot(snapshot);await persist();render();
  }
  function render(){
    if(!loaded||!snapshot)return;
    const listSelect=$("taskListSelect"),listContainer=$("taskListRows"),taskContainer=$("taskRows");
    const lists=activeLists().sort((a,b)=>a.position-b.position||a.createdAt-b.createdAt);
    if(!lists.some(x=>x.syncId===selectedListId))selectedListId=lists[0]?.syncId||null;
    listSelect.replaceChildren();
    for(const list of lists){
      const option=make("option",{value:list.syncId},list.title);
      option.selected=list.syncId===selectedListId;listSelect.append(option);
    }
    listSelect.disabled=!lists.length;
    listContainer.replaceChildren();
    for(const list of lists){
      const row=make("div",{className:"task-list-row"});
      const name=make("span",{},list.title);
      const rename=make("button",{type:"button",className:"task-quiet"},"تغییر نام");
      rename.addEventListener("click",async()=>{
        const value=window.prompt("نام فهرست",list.title);
        if(value===null)return;
        if(!value.trim()){window.alert("نام فهرست نمی‌تواند خالی باشد.");return;}
        stamp(list,{title:value.trim()});await saveAndRender();
      });
      const remove=make("button",{type:"button",className:"task-quiet task-danger"},"حذف فهرست");
      remove.addEventListener("click",async()=>{
        if(!window.confirm("فهرست حذف شود؟ کارهای آن برای بازیابی حفظ می‌شوند."))return;
        stamp(list,{deletedAt:Date.now()});await saveAndRender();
      });
      row.append(name,rename,remove);listContainer.append(row);
    }
    taskContainer.replaceChildren();
    const tasks=activeTasks().filter(item=>item.listSyncId===selectedListId)
      .sort((a,b)=>a.position-b.position||a.createdAt-b.createdAt);
    for(const task of tasks){
      const row=make("article",{className:"task-row"});
      const checkbox=make("input",{type:"checkbox",checked:task.isCompleted});
      checkbox.addEventListener("change",async()=>{
        const now=Date.now();stamp(task,{isCompleted:checkbox.checked,completedAt:checkbox.checked?now:null});
        await saveAndRender();
      });
      const copy=make("div",{className:"task-copy"});
      copy.append(make("strong",{},task.title));
      if(task.description)copy.append(make("p",{},task.description));
      if(task.dueAt)copy.append(make("small",{},new Intl.DateTimeFormat("fa-IR",{dateStyle:"medium"}).format(new Date(task.dueAt))));
      if(task.isCompleted)row.classList.add("is-complete");
      const edit=make("button",{type:"button",className:"task-quiet"},"ویرایش");
      edit.addEventListener("click",async()=>{
        const title=window.prompt("عنوان کار",task.title);if(title===null)return;
        if(!title.trim()){window.alert("عنوان کار نمی‌تواند خالی باشد.");return;}
        const description=window.prompt("توضیحات",task.description||"");if(description===null)return;
        stamp(task,{title:title.trim(),description:description||null});await saveAndRender();
      });
      const remove=make("button",{type:"button",className:"task-quiet task-danger"},"حذف");
      remove.addEventListener("click",async()=>{
        if(!window.confirm("این کار حذف شود؟"))return;
        stamp(task,{deletedAt:Date.now()});await saveAndRender();
      });
      row.append(checkbox,copy,edit,remove);taskContainer.append(row);
    }
    $("taskCount").textContent=new Intl.NumberFormat("fa-IR").format(tasks.length)+" کار";
    $("taskSyncStatus").textContent="ذخیره رمزگذاری‌شده روی این دستگاه";
    $("taskNewButton").disabled=!selectedListId;
  }
  async function addList(){
    const input=$("taskNewListName"),title=input.value.trim();
    if(!title)return;
    const now=Date.now();
    snapshot.lists.push({syncId:crypto.randomUUID(),title,position:snapshot.lists.length,createdAt:now,updatedAt:now,
      deletedAt:null,revisionDeviceId:deviceId,revisionChangeId:crypto.randomUUID()});
    selectedListId=snapshot.lists.at(-1).syncId;input.value="";await saveAndRender();
  }
  async function addTask(){
    const title=$("taskNewTitle").value.trim();
    if(!title||!selectedListId)return;
    const description=$("taskNewDescription").value;
    const dueValue=$("taskDueAt").value;
    const dueAt=dueValue?new Date(dueValue+"T23:59:59").getTime():null;
    const now=Date.now();
    snapshot.tasks.unshift({
      syncId:crypto.randomUUID(),listSyncId:selectedListId,title,description:description||null,isCompleted:false,
      dueAt,position:snapshot.tasks.length,createdAt:now,updatedAt:now,completedAt:null,deletedAt:null,
      revisionDeviceId:deviceId,revisionChangeId:crypto.randomUUID(),startAt:null,endAt:null
    });
    $("taskNewTitle").value="";$("taskNewDescription").value="";$("taskDueAt").value="";
    await saveAndRender();
  }
  async function sync(){
    if(!loaded)await load();
    const key=getVaultKey(),folderId=getFolderId();
    if(!key||!folderId)throw new Error("خزانه یا پوشه NoteNest آماده نیست.");
    $("taskSyncStatus").textContent="در حال همگام‌سازی با دستگاه‌های دیگر…";
    $("taskSyncButton").disabled=true;
    try{
      const result=await synchronizeTaskSnapshots({
        accessToken:googleDrive.getAccessToken(),folderId,vaultKey:key,deviceId,
        driveStore:googleDrive.createTaskSnapshotDriveStore(),localSnapshot:snapshot
      });
      snapshot=result.snapshot;await persist();render();
      $("taskSyncStatus").textContent="همگام شد · "+result.remoteDevices+" دستگاه دیگر";
      return result;
    }catch(error){
      $("taskSyncStatus").textContent="همگام‌سازی ناموفق · نسخه محلی حفظ شد";
      throw error;
    }finally{$("taskSyncButton").disabled=false;}
  }
  $("taskListSelect").addEventListener("change",event=>{selectedListId=event.target.value||null;render();});
  $("taskAddListButton").addEventListener("click",addList);
  $("taskNewListName").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();addList();}});
  $("taskNewButton").addEventListener("click",addTask);
  $("taskNewTitle").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();addTask();}});
  $("taskSyncButton").addEventListener("click",()=>sync().catch(error=>window.alert(error.message||"همگام‌سازی کارها ناموفق بود.")));
  return {load,sync,render,clear(){snapshot=null;loaded=false;selectedListId=null;deviceId=null;$("taskListSelect").replaceChildren();$("taskListRows").replaceChildren();$("taskRows").replaceChildren();$("taskCount").textContent="۰ کار";$("taskSyncStatus").textContent="اطلاعات حساب انتخاب‌شده هنوز بارگذاری نشده است.";$("taskNewListName").value="";$("taskNewTitle").value="";$("taskNewDescription").value="";$("taskDueAt").value="";$("taskSyncButton").disabled=false;}};
}
