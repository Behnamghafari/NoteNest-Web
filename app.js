import * as VaultCrypto from "./vault-crypto.js";
import { createDriveAccountBinding } from "./drive-account-binding.js";
import { formatPersianDateTime } from "./persian-date.js?v=persian-date-1";
import { GOOGLE_CLIENT_ID, GOOGLE_DRIVE_SCOPES } from "./drive-config.js";
import * as GoogleDrive from "./google-drive-module.js?v=google-retry-3";
import * as SyncBatch from "./vault-sync-batch.js";
import { selectValidSyncBatchFiles } from "./vault-sync-drive.js";
import * as SessionVault from "./session-vault.js?v=session-vault-2";
import * as VaultLocalStore from "./vault-local-store.js";
import { noteFromSnapshot, noteToSnapshot } from "./vault-snapshot-mapper.js";
import { cloneNoteSyncState, applyRemoteNoteSyncChange } from "./vault-sync-state.js";
import { makeEntityRevisionKey, openSyncStore, syncDatabaseName } from "./vault-sync-store.js";
import { auditSnapshotAgainstRevisions } from "./vault-sync-audit.js";
import { replayRemoteBatches, selectPendingBatchFiles } from "./vault-sync-replay.js";
import { selectSharedEntities } from "./sync-scope.js";
import { syncNamespaceForAccount as resolveSyncNamespace } from "./sync-namespace.js";
import { prepareSnapshotOutboxBatches, publishPendingOutbox } from "./vault-sync-outbox.js";
import { buildSnapshotChanges } from "./vault-sync-diff.js";
import { decideNotesSyncDirection } from "./vault-sync-guard.js";
import { isNoteDriveSynced, markSharedNotesSynced, markAcknowledgedNotesSynced, markNotesMatchingRemoteSnapshot } from "./note-sync-status.js?v=note-sync-status-2";
import { createTasksController } from "./tasks-ui.js";
import { createPasswordManagerController } from "./password-manager-ui.js";
import { buildFolderTree, getFolderPath } from "./folder-tree.js?v=note-folders-1";
import { renderMarkdown } from "./markdown-renderer.js?v=note-markdown-2";
import { createAppLockRecord, isValidAppLockPassword, verifyAppLockPassword } from "./app-lock.js?v=app-lock-1";
import { clearNoteNestLocalData, LOCAL_REBUILD_PENDING_KEY } from "./local-reset.js?v=local-reset-2";

(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const LEGACY_STORAGE_KEY = "notenest.web.local.v1";
  const VAULT_STORAGE_KEY = "notenest.web.vault.v1";
  const PREFS_STORAGE_KEY = "notenest.web.prefs.v1";
  const NOTE_FONT_SIZE_KEY = "notenest.web.note-font-size.v1";
  let noteFontSize = 14;
  const DRIVE_ACCOUNT_INFO_KEY = "notenest.web.drive-account-info.v1";
  const DRIVE_SNAPSHOT_MODIFIED_KEY = "notenest.web.drive-snapshot-modified.v1";
  const APP_LOCK_PREFIX = "notenest.web.app-lock.account.";
  const state = { notes: [], folders: [], filter: "all", activeModule: "notes", folderId: null, activeId: null, dirty: false, dark: false };
  let vaultKey = null, passwordWrappedKey = null, recoveryWrappedKey = null, saveQueue = Promise.resolve();
  let pendingSetup = null, unlockUsesRecovery = false, readOnlyMode = true, driveFiles = [], tasksController = null, passwordManagerController = null;
  let activeDriveAccount = null, driveSnapshotModifiedTime = null, pendingSnapshotDocumentText = null;
  const fa = new Intl.NumberFormat("fa-IR");
  let toastTimer = null, editorMode = "write", isViewingNote = false;
  let editorDraft = null, editorIsNew = false, pendingFolderParentId = null;
  const expandedFolderIds = new Set();

  function loadPreferences() {
    try { state.dark = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) || "{}").dark === true; } catch { state.dark = false; }
    document.body.classList.toggle("dark", state.dark);
    const savedFontSize = Number(localStorage.getItem(NOTE_FONT_SIZE_KEY));
    noteFontSize = Number.isFinite(savedFontSize) && savedFontSize >= 12 && savedFontSize <= 28 ? savedFontSize : 14;
    applyNoteFontSize();
  }
  function applyNoteFontSize() {
    document.documentElement.style.setProperty("--note-content-font-size", `${noteFontSize}px`);
    const sizeLabel = $("noteFontSizeValue");
    if (sizeLabel) sizeLabel.textContent = "";
    const decrease = $("decreaseNoteFont");
    const increase = $("increaseNoteFont");
    if (decrease) decrease.disabled = noteFontSize <= 12;
    if (increase) increase.disabled = noteFontSize >= 28;
  }
  function changeNoteFontSize(delta) {
    noteFontSize = Math.max(12, Math.min(28, noteFontSize + delta));
    localStorage.setItem(NOTE_FONT_SIZE_KEY, String(noteFontSize));
    applyNoteFontSize();
  }
  function toSnapshot(sourceState = state) {
    return { schemaVersion: 1, exportedAt: Date.now(),
      folders: sourceState.folders.map(f => ({ syncId:f.id, name:f.name, parentSyncId:f.parentSyncId ?? null, createdAt:f.createdAt, updatedAt:f.updatedAt, syncOverride:f.syncOverride ?? null })),
      notes: sourceState.notes.map(note => ({ ...noteToSnapshot(note), driveSyncedAt: note.driveSyncedAt ?? null, syncOverride: note.syncOverride ?? null })) };
  }
  function toSharedSyncProjection(sourceState = state) {
    const selected = selectSharedEntities(sourceState.folders, sourceState.notes);
    const snapshot = {
      schemaVersion: 1,
      exportedAt: Date.now(),
      folders: selected.folders.map(folder => ({ syncId: folder.id, name: folder.name,
        parentSyncId: folder.parentSyncId ?? null, createdAt: folder.createdAt, updatedAt: folder.updatedAt })),
      notes: selected.notes.map(noteToSnapshot)
    };
    VaultCrypto.validateSnapshot(snapshot);
    return snapshot;
  }
  function applySnapshot(s) {
    state.folders=s.folders.map(f=>({id:f.syncId,name:f.name,parentSyncId:f.parentSyncId??null,createdAt:f.createdAt,updatedAt:f.updatedAt,syncOverride:Object.prototype.hasOwnProperty.call(f,"syncOverride")?f.syncOverride:true}));
    state.notes=s.notes.map(noteFromSnapshot);
  }
  function importLegacyData() {
    try {
      const old=JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY)||"{}");
      const folders=Array.isArray(old.folders)?old.folders:[], notes=Array.isArray(old.notes)?old.notes:[];
      const ids=new Map(folders.map(f=>[f.id,crypto.randomUUID()]));
      state.folders=folders.map(f=>({id:ids.get(f.id),name:String(f.name||"پوشه"),parentSyncId:null,createdAt:Number(f.createdAt)||Date.now(),updatedAt:Number(f.updatedAt)||Date.now()}));
      state.notes=notes.map(n=>({id:crypto.randomUUID(),title:String(n.title||""),content:String(n.content||""),folderId:ids.get(n.folderId)||null,favorite:n.favorite===true,createdAt:Number(n.createdAt)||Date.now(),updatedAt:Number(n.updatedAt)||Date.now()}));
    } catch { state.notes=[];state.folders=[]; }
  }
  async function writeEncryptedVault(sourceState = state) {
    // Validate the shared projection before persisting local state; private records
    // remain in the browser snapshot but must never enter a Drive sync payload.
    toSharedSyncProjection(sourceState);
    if(!vaultKey) throw new Error("خزانه هنوز باز نشده است.");
    const bytes=await VaultCrypto.encryptSnapshotDocument(vaultKey,passwordWrappedKey,recoveryWrappedKey,toSnapshot(sourceState));
    const encryptedDocument=new TextDecoder().decode(bytes);
    await storeLocalVaultDocument(encryptedDocument, driveAccountFingerprint || driveAccountBinding.getBoundFingerprint());
  }
  function persist() {
    if(!vaultKey)return;
    $("saveState").textContent="در حال رمزگذاری…";
    saveQueue=saveQueue.then(async()=>{await writeEncryptedVault();$("saveState").textContent="رمزگذاری و ذخیره شد";state.dirty=false;return true;})
      .catch(error=>{$("saveState").textContent="خطا در ذخیره";showToast("ذخیره امن انجام نشد: "+(error?.message||"خطا"));return false;});
    return saveQueue;
  }
  function appLockStorageKey(){
    const fingerprint=driveAccountFingerprint || driveAccountBinding.getBoundFingerprint();
    if(!fingerprint) throw new Error("حساب گوگل برای تنظیم قفل برنامه مشخص نیست.");
    return APP_LOCK_PREFIX+fingerprint;
  }
  function appLockError(message){
    $("appLockError").textContent=message;
    $("appLockError").hidden=false;
  }
  function showAppLockGate(){
    const shell=document.querySelector(".app-shell");
    shell.inert=true;
    $("appLockGate").hidden=false;
    $("appLockError").hidden=true;
    $("appLockSetupForm").reset();
    $("appLockUnlockForm").reset();
    let record=null;
    try{record=JSON.parse(localStorage.getItem(appLockStorageKey())||"null");}
    catch{appLockError("تنظیم قفل برنامه قابل خواندن نیست؛ با رمز خزانه وارد شو و قفل را دوباره تنظیم کن.");}
    const needsSetup=!record;
    $("appLockSetupForm").hidden=!needsSetup;
    $("appLockUnlockForm").hidden=needsSetup;
    $("appLockTitle").textContent=needsSetup?"تنظیم قفل برنامه":"قفل برنامه فعال است";
    $("appLockDescription").textContent=needsSetup
      ?"برای ادامه، یک رمز ۴ تا ۸ کاراکتری شامل حروف انگلیسی و عدد تعیین کن. این رمز فقط روی همین مرورگر و برای همین حساب ذخیره می‌شود."
      :"برای دسترسی به NoteNest رمز قفل برنامه را وارد کن.";
    $("appLockButton").setAttribute("aria-label","قفل برنامه");
    requestAnimationFrame(()=>$(needsSetup?"appLockPassword":"appLockUnlockPassword").focus());
  }
  function hideAppLockGate(){
    $("appLockGate").hidden=true;
    document.querySelector(".app-shell").inert=false;
    $("appLockPassword").value="";
    $("appLockPasswordConfirm").value="";
    $("appLockUnlockPassword").value="";
  }
  function revealApp(){
    $("vaultGate").hidden=true;
    const shell=document.querySelector(".app-shell");
    shell.hidden=false;
    for(const idName of ["newNote","topNewNote","emptyNewNote","addFolder","addFolderInline","favoriteNote","deleteNote"]) $(idName).hidden=readOnlyMode;
    $("noteTitle").readOnly=readOnlyMode;
    $("noteContent").readOnly=readOnlyMode;
    $("noteFolder").disabled=readOnlyMode;
    setActiveModule("notes");updateDriveAccountDisplay(null,"نشست امن مرورگر");
    showAppLockGate();
  }
  function gateError(message){$("vaultError").textContent=message;$("vaultError").hidden=false;}
  function showSetup(){ $("vaultSetupForm").hidden=true;$("vaultUnlockForm").hidden=true;$("vaultRecoveryStep").hidden=true;$("vaultGateTitle").textContent="خزانه آماده نیست";$("vaultGateDescription").textContent="ساخت کلید و خزانه فقط از طریق برنامهٔ اندروید NoteNest انجام می‌شود. پس از ساخت خزانه در اندروید، با همان حساب گوگل دوباره متصل شو."; }
  function showUnlock(){
    $("appLockGate").hidden=true;
    document.querySelector(".app-shell").inert=false;
    document.querySelector(".app-shell").hidden=true;
    $("sidebarBackdrop").hidden=true;
    $("sidebar").classList.remove("open");
    $("mobileMenu").setAttribute("aria-expanded","false");
    $("editorBackdrop").hidden=true;
    document.body.classList.remove("editor-open");
    $("vaultGate").hidden=false;
    unlockUsesRecovery=false;
    $("vaultSecret").hidden=false;
    $("vaultRecoverySecret").hidden=true;
    $("vaultSecret").required=true;
    $("vaultRecoverySecret").required=false;
    $("toggleRecoveryUnlock").textContent="ورود با کلید بازیابی";
    $("vaultSetupForm").hidden=true;
    $("vaultUnlockForm").hidden=false;
    $("vaultGateTitle").textContent="باز کردن خزانه";
    $("vaultGateDescription").textContent="برای دسترسی به یادداشت‌ها، رمز عبور یا کلید بازیابی را وارد کن.";
    requestAnimationFrame(()=>{if(!$("vaultSecret").hidden)$("vaultSecret").focus();});
  }
  async function bootstrap(){
    loadPreferences();
    $("vaultSetupForm").hidden=true;
    $("vaultUnlockForm").hidden=true;
    $("vaultRecoveryStep").hidden=true;
    $("vaultGateTitle").textContent="اتصال به دفترچهٔ گوگل‌درایو";
    $("vaultGateDescription").textContent="در حال بازیابی نشست قبلی…";
    $("driveConnect").hidden=false;
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
        .then(registration => registration.update())
        .catch(() => {});
    }
    updateDriveButton();
    const connectButton = $("driveConnect");
    // Preload Google Identity in the background. Never leave the primary
    // action disabled while a third-party script is still downloading.
    GoogleDrive.prepareGoogleIdentity().then(() => {
      if (!connectButton.disabled) updateDriveButton();
      $("vaultError").hidden = true;
    }).catch(error => {
      if (!connectButton.disabled) connectButton.textContent = "تلاش دوباره برای بارگذاری ورود گوگل";
      gateError(error?.message || "آماده‌سازی ورود گوگل ناموفق بود.");
    });
    updateDriveAccountDisplay(null, "در حال بازیابی نشست امن…");

    // Restore the encrypted local copy before OAuth. An expired Drive token
    // must not send a previously unlocked user back to the login gate.
    if (localStorage.getItem(DRIVE_ACCOUNT_KEY)) {
      try {
        if (await restoreLocalVaultSession()) {
          $("driveConnect").hidden = true;
          updateDriveAccountDisplay(null, "نسخهٔ محلی آماده است · همگام‌سازی فقط با کلیک شما");
          return;
        }
      } catch (error) {
        showToast("بازیابی نسخهٔ محلی انجام نشد؛ اتصال ابری دوباره بررسی می‌شود.");
      }

      $("driveConnect").disabled = true;
      $("driveConnect").textContent = "در حال اتصال دوباره…";
      try {
        await loadDriveVault({ silent: true });
      } catch (error) {
        $("driveConnect").hidden = false;
        $("driveConnect").disabled = false;
        $("driveConnect").textContent = "اتصال دوباره به گوگل‌درایو";
        $("vaultGateDescription").textContent = "برای ادامه، اتصال گوگل را دوباره تأیید کن.";
        showToast(error?.message || "بازیابی اتصال گوگل انجام نشد.");
      }
    }
  }
  async function applyBestAvailableSnapshot(remoteEnvelope, remoteBytes, key, remoteModifiedTime = null) {
    const remoteSnapshot = await VaultCrypto.decryptSnapshotDocument(remoteBytes, key);
    let selectedSnapshot = remoteSnapshot;
    const localCopy = await readLocalVaultDocument(driveAccountFingerprint);
    if (localCopy) {
      try {
        const localSnapshot = await VaultCrypto.decryptSnapshotDocument(
          new TextEncoder().encode(localCopy), key
        );
        const savedModifiedTime = localStorage.getItem(DRIVE_SNAPSHOT_MODIFIED_KEY);
        const remoteCheckpointChanged = Boolean(
          savedModifiedTime && remoteModifiedTime && savedModifiedTime !== remoteModifiedTime
        );
        if (!remoteCheckpointChanged && localSnapshot.exportedAt > remoteSnapshot.exportedAt) {
          selectedSnapshot = localSnapshot;
        }
      } catch {
        // Ignore an invalid/stale local cache and use the authenticated Drive snapshot.
      }
    }
    applySnapshot(selectedSnapshot);
    // A cached local snapshot may be newer overall while still containing
    // individual note revisions that exactly match the authenticated Drive
    // snapshot. Mark only those exact revisions as Drive-acknowledged.
    state.notes = markNotesMatchingRemoteSnapshot(state.notes, state.folders, remoteSnapshot.notes);
    return selectedSnapshot;
  }

  async function openVaultWithKey(key) {
    const e = pendingSetup;
    let stage = "رمزگشایی Snapshot رمزگذاری‌شده";
    try {
      const snapshotBytes = new TextEncoder().encode(pendingSnapshotDocumentText || JSON.stringify(e));
      await applyBestAvailableSnapshot(e, snapshotBytes, key, driveSnapshotModifiedTime);
      vaultKey = key;
      passwordWrappedKey = e.passwordWrappedKey;
      recoveryWrappedKey = e.recoveryWrappedKey;
      // Opening the vault restores its encrypted snapshot only. Sync batches
      // are deliberately replayed only after an explicit Sync button click.
      stage = "ذخیره نسخه رمزگذاری‌شده در مرورگر";
      await writeEncryptedVault();
      await seedAcknowledgedNotesCheckpoint();
      await tasksController.load();
      if (driveSnapshotModifiedTime) {
        localStorage.setItem(DRIVE_SNAPSHOT_MODIFIED_KEY, driveSnapshotModifiedTime);
        if(driveAccountFingerprint) localStorage.setItem(ACCOUNT_MODIFIED_PREFIX+driveAccountFingerprint,driveSnapshotModifiedTime);
      }
      // The vault itself is cryptographically unlocked even when a remote
      // batch needs repair; account binding is safe after the snapshot is saved.
      driveAccountBinding.commit();
      try {
        await SessionVault.storeSessionVaultKey(key, driveAccountFingerprint);
      } catch {
        showToast("این مرورگر امکان نگهداری نشست را نداد؛ ممکن است پس از رفرش دوباره رمز بخواهد.");
      }
      $("vaultSecret").value = "";
      $("vaultRecoverySecret").value = "";
      readOnlyMode = false;
      revealApp();
      updateDriveAccountDisplay(null, "خزانه باز است · همگام‌سازی فقط با کلیک شما");
      await completePendingRemoteRebuild();
      return { replayError: null };
    } catch (error) {
      key.fill(0);
      if (vaultKey === key) vaultKey = null;
      passwordWrappedKey = null;
      recoveryWrappedKey = null;
      const detail = error?.message || "خطای نامشخص";
      throw new Error("بازکردن کلید موفق بود، اما مرحلهٔ «" + stage + "» ناموفق شد: " + detail);
    }
  }
  async function restoreLocalVaultSession() {
    const fingerprint = driveAccountBinding.getBoundFingerprint();
    if (!fingerprint) return false;
    driveAccountFingerprint = fingerprint;
    const localDocument = await readLocalVaultDocument(fingerprint);
    if (!localDocument) return false;
    const key = await SessionVault.restoreSessionVaultKey(fingerprint);
    if (!key) return false;
    try {
      const envelope = JSON.parse(localDocument);
      VaultCrypto.validateEnvelope(envelope);
      const snapshot = await VaultCrypto.decryptSnapshotDocument(
        new TextEncoder().encode(localDocument), key
      );
      applySnapshot(snapshot);
      pendingSetup = envelope;
      pendingSnapshotDocumentText = localDocument;
      vaultKey = key;
      passwordWrappedKey = envelope.passwordWrappedKey;
      recoveryWrappedKey = envelope.recoveryWrappedKey;
      if(!driveAccountFingerprint) throw new Error("حساب گوگل قبلی برای این نسخه رمزگذاری‌شده مشخص نیست؛ برای جلوگیری از اختلاط حساب‌ها، نشست بازیابی نشد.");
      await seedAcknowledgedNotesCheckpoint();
      await tasksController.load();
      readOnlyMode = false;
      revealApp();
      await completePendingRemoteRebuild();
      return true;
    } catch (error) {
      key.fill(0);
      throw error;
    }
  }

  async function unlockVault(secret) {
    const e = pendingSetup;
    let key;
    try {
      key = unlockUsesRecovery
        ? await VaultCrypto.unwrapVaultKeyWithRecoveryKey(e.recoveryWrappedKey, secret)
        : await VaultCrypto.unwrapVaultKeyWithPassword(e.passwordWrappedKey, secret);
    } catch {
      throw new Error(unlockUsesRecovery
        ? "کلید بازیابی با اطلاعات رمزگذاری‌شدهٔ این خزانه مطابقت ندارد؛ یا فرادادهٔ کلید معتبر نیست."
        : "رمز واردشده نتوانست کلید این خزانه را باز کند؛ ممکن است رمز متفاوت باشد یا فرادادهٔ کلید ناسازگار باشد.");
    }
    return openVaultWithKey(key);
  }
  function id() { return crypto.randomUUID(); }
  function createNoteTimestamp(label, timestamp) {
    const time=document.createElement("time");
    time.className="note-date";
    const date=new Date(Number(timestamp));
    if(Number.isFinite(date.getTime()))time.dateTime=date.toISOString();
    time.textContent=label+": "+formatPersianDateTime(timestamp);
    return time;
  }
  function showToast(message) {
    $("toast").textContent = message; $("toast").classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").classList.remove("show"), 2800);
  }

  async function completePendingRemoteRebuild() {
    if (localStorage.getItem(LOCAL_REBUILD_PENDING_KEY) !== "1") return;
    try {
      await refreshDriveData({ silent: true, quiet: true });
      if (localStorage.getItem(LOCAL_REBUILD_PENDING_KEY) !== "1") {
        showToast("دریافت کامل شد؛ یادداشت‌ها و سوابق همگام‌سازی از Google Drive بازسازی شدند.");
      } else {
        showToast("خزانه باز شد؛ برای تکمیل دریافت، دکمهٔ تازه‌سازی را بزن.");
      }
    } catch (error) {
      showToast("خزانه باز شد، اما دریافت مجدد کامل نشد؛ پس از اتصال گوگل، تازه‌سازی را بزن. " +
        (error?.message || ""));
    }
  }

  async function clearAppCache() {
    const controls = [...document.querySelectorAll("[data-clear-app-cache]")];
    if (controls.some(control => control.dataset.busy === "true")) return;
    if (!window.confirm(
      "تمام داده‌های محلی NoteNest وب پاک می‌شود؛ از جمله نسخه‌های محلی یادداشت‌ها، تاریخچه و ایندکس همگام‌سازی، صف‌های محلی و نشست امن این دستگاه. پس از پاک‌سازی باید رمز خزانه را وارد کنی تا اطلاعات دوباره از Google Drive دریافت شود. هیچ فایلی از Google Drive حذف یا تغییر نمی‌کند. ادامه می‌دهی؟"
    )) return;
    controls.forEach(control => { control.dataset.busy = "true"; control.disabled = true; });
    try {
      await saveQueue;
      const fingerprint = driveAccountFingerprint || driveAccountBinding.getBoundFingerprint();
      const namespaces = fingerprint
        ? [syncNamespaceForAccount(fingerprint), "default"]
        : ["default", "unbound"];
      const result = await clearNoteNestLocalData({
        additionalDatabaseNames: [...new Set(namespaces)].map(syncDatabaseName)
      });
      showToast("داده‌های محلی و تاریخچه پاک شد؛ پس از ورود رمز، اطلاعات از Google Drive دریافت می‌شود.");
      setTimeout(() => location.reload(), 500);
      return result;
    } catch (error) {
      controls.forEach(control => { control.dataset.busy = "false"; control.disabled = false; });
      showToast("پاک‌سازی کامل نشد: " + (error?.message || "خطای نامشخص") +
        " اگر تب دیگری از NoteNest باز است، آن را ببند و دوباره تلاش کن.");
    }
  }

  document.querySelectorAll("[data-clear-app-cache]").forEach(button => {
    button.addEventListener("click", () => clearAppCache());
  });
  function readSavedDriveAccount() {
    try {
      const value = JSON.parse(localStorage.getItem(DRIVE_ACCOUNT_INFO_KEY) || "null");
      return value && typeof value === "object" ? value : null;
    } catch { return null; }
  }
  function updateDriveAccountDisplay(account = activeDriveAccount, status = "اتصال آماده است") {
    if (account) {
      activeDriveAccount = account;
      try {
        localStorage.setItem(DRIVE_ACCOUNT_INFO_KEY, JSON.stringify({
          email: account.email || null,
          name: account.name || null
        }));
      } catch {}
    }
    const saved = account || readSavedDriveAccount();
    $("driveAccountEmail").textContent = saved?.email || saved?.name || "حساب گوگل متصل";
    $("driveSyncStatus").textContent = status;
  }
  function setDriveSyncStatus(status) {
    $("driveSyncStatus").textContent = status;
  }
  function folderName(folderId) { return folderId ? (getFolderPath(folderId,state.folders) || "بدون پوشه") : "بدون پوشه"; }
  function updateEditorFolderPath(folderId) {
    const container=$("editorFolderLabel");
    container.replaceChildren();
    const byId=new Map(state.folders.map(folder=>[folder.id,folder]));
    const chain=[],seen=new Set();
    let current=folderId?byId.get(folderId):null;
    while(current&&!seen.has(current.id)){
      seen.add(current.id);
      chain.unshift(current);
      current=current.parentSyncId?byId.get(current.parentSyncId):null;
    }
    if(!chain.length){
      const empty=document.createElement("span");
      empty.className="note-folder-empty";
      empty.textContent=folderId?"پوشه در دسترس نیست":"بدون پوشه";
      container.append(empty);
      return;
    }
    const icon=document.createElement("span");
    icon.className="note-folder-icon";
    icon.textContent="▱";
    icon.setAttribute("aria-hidden","true");
    container.append(icon);
    chain.forEach((folder,index)=>{
      if(index){
        const separator=document.createElement("span");
        separator.className="note-folder-separator";
        separator.textContent="‹";
        separator.setAttribute("aria-hidden","true");
        container.append(separator);
      }
      const segment=document.createElement("span");
      segment.className="note-folder-segment";
      segment.textContent=folder.name;
      container.append(segment);
    });
    container.setAttribute("aria-label","مسیر پوشه: "+chain.map(folder=>folder.name).join("، "));
  }
  function visibleNotes() {
    let notes = [...state.notes];
    if (state.filter === "favorite") notes = notes.filter(n => n.favorite);
    if (state.filter === "folder") notes = notes.filter(n => n.folderId === state.folderId);
    const q = $("searchInput").value.trim().toLocaleLowerCase();
    if (q) notes = notes.filter(n => (n.title + " " + n.content).toLocaleLowerCase().includes(q));
    const sort = $("sortSelect").value;
    notes.sort((a,b) => sort === "title" ? a.title.localeCompare(b.title, "fa") : sort === "created" ? a.createdAt-b.createdAt : b.updatedAt-a.updatedAt);
    return notes;
  }
  function renderFolderNavigation(container) {
    if(!container)return;
    container.replaceChildren();
    const folderTree=buildFolderTree(state.folders);
    const foldersById=new Map(state.folders.map(folder=>[folder.id,folder]));
    const childCounts=new Map();
    for(const folder of state.folders){
      const parentId=folder.parentSyncId??null;
      if(parentId&&foldersById.has(parentId))childCounts.set(parentId,(childCounts.get(parentId)||0)+1);
    }
    for(const {folder,depth} of folderTree){
      let visible=true,parentId=folder.parentSyncId??null,guard=0;
      while(parentId&&guard++<=state.folders.length){
        if(!expandedFolderIds.has(parentId)){visible=false;break;}
        parentId=foldersById.get(parentId)?.parentSyncId??null;
      }
      if(!visible)continue;
      const row=document.createElement("div");row.className="folder-row";row.dataset.depth=String(depth);
      const hasChildren=(childCounts.get(folder.id)||0)>0;
      const toggle=document.createElement("button");
      toggle.type="button";toggle.className="folder-toggle";
      toggle.textContent=hasChildren?(expandedFolderIds.has(folder.id)?"▾":"▸"):"";
      toggle.disabled=!hasChildren;
      toggle.setAttribute("aria-label",(expandedFolderIds.has(folder.id)?"بستن ":"باز کردن ")+folder.name);
      toggle.setAttribute("aria-expanded",String(expandedFolderIds.has(folder.id)));
      if(hasChildren)toggle.addEventListener("click",()=>{
        if(expandedFolderIds.has(folder.id))expandedFolderIds.delete(folder.id);
        else expandedFolderIds.add(folder.id);
        render();
      });
      const b=document.createElement("button");
      b.type="button";
      b.className="folder-item"+(state.filter==="folder"&&state.folderId===folder.id?" active":"");
      b.setAttribute("aria-level",String(depth+1));
      const icon=document.createElement("span");icon.className="folder-symbol";icon.textContent=depth?"↳":"▱";
      const copy=document.createElement("span");copy.className="folder-copy";
      const name=document.createElement("span");name.className="folder-name";name.textContent=folder.name;
      const path=document.createElement("small");path.className="folder-path";
      path.textContent=folder.parentSyncId?getFolderPath(folder.parentSyncId,state.folders):"پوشهٔ اصلی";
      const count=document.createElement("small");count.className="folder-count";count.textContent=fa.format(state.notes.filter(n=>n.folderId===folder.id).length);
      copy.append(name,path);b.append(icon,copy,count);
      b.addEventListener("click",()=>{state.filter="folder";state.folderId=folder.id;setHeading();render();closeSidebar();});
      const addChild=document.createElement("button");
      addChild.type="button";addChild.className="folder-add-child";addChild.textContent="＋";
      addChild.title="ساخت زیرپوشه در "+getFolderPath(folder.id,state.folders);
      addChild.setAttribute("aria-label",addChild.title);
      addChild.hidden=readOnlyMode;
      addChild.addEventListener("click",event=>{event.stopPropagation();addFolder(folder.id);});
      row.append(toggle,b,addChild);container.append(row);
    }
  }
  function render() {
    $("allCount").textContent = fa.format(state.notes.length);
    $("favoriteCount").textContent = fa.format(state.notes.filter(n=>n.favorite).length);
    renderFolderNavigation($("folderList"));
    renderFolderNavigation($("notesFolderList"));
    const notes = visibleNotes(); $("notesGrid").replaceChildren();
    $("resultCount").textContent = fa.format(notes.length) + " یادداشت";
    $("emptyState").hidden = state.activeModule !== "notes" || notes.length > 0;
    notes.forEach(note => {
      const card=document.createElement("article");card.className="note-card";card.tabIndex=0;card.setAttribute("role","button");card.setAttribute("aria-label","مشاهدهٔ "+(note.title||"یادداشت بدون عنوان"));
      const titleRow=document.createElement("div");titleRow.className="note-title-row";
      const synced=isNoteDriveSynced(note,state.folders);
      const statusDot=document.createElement("span");statusDot.className="note-sync-dot"+(synced?" is-synced":"");
      statusDot.setAttribute("role","img");
      statusDot.setAttribute("aria-label",synced?"ذخیره‌شده در وب و Google Drive":"فقط در وب یا منتظر تأیید Google Drive");
      statusDot.title=synced?"ذخیره‌شده در وب و Google Drive":"فقط در وب یا منتظر تأیید Google Drive";
      const title=document.createElement("h3");title.textContent=note.title||"بدون عنوان";
      titleRow.append(statusDot,title);
      const preview=document.createElement("p");preview.className="note-preview";preview.textContent=note.content||"یادداشتی بدون متن";
      const noteDates=document.createElement("div");noteDates.className="note-dates";
      noteDates.append(
        createNoteTimestamp("ایجاد",note.createdAt),
        createNoteTimestamp("ویرایش",note.updatedAt)
      );
      const footer=document.createElement("footer");const folder=document.createElement("span");folder.className="note-folder";folder.textContent=folderName(note.folderId);
      const fav=document.createElement("span");fav.textContent=note.favorite?"★":"";
      footer.append(folder,fav);card.append(titleRow,preview,noteDates,footer);
      card.addEventListener("click",()=>openEditor(note.id));card.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openEditor(note.id);}});
      $("notesGrid").append(card);
    });
  }
  function setHeading() {
    if(state.activeModule==="tasks" || state.activeModule==="passwords"){
      const tasks=state.activeModule==="tasks";
      $("pageTitle").textContent=tasks?"کارها":"گاوصندوق";
      $("pageSubtitle").textContent=tasks?"فهرست‌ها و کارها بین دستگاه‌ها همگام می‌شوند.":"مدیریت رمزگذاری‌شده حساب‌ها و گذرواژه‌ها.";
      document.querySelectorAll("[data-filter]").forEach(b=>b.classList.remove("active"));
      document.querySelectorAll("[data-module]").forEach(b=>b.classList.toggle("active",b.dataset.module===state.activeModule));
      return;
    }
    const folder=state.folders.find(f=>f.id===state.folderId);
    $("pageTitle").textContent=state.filter==="favorite"?"علاقه‌مندی‌ها":state.filter==="folder"?(getFolderPath(folder?.id,state.folders)||"پوشه"):"همه یادداشت‌ها";
    $("pageSubtitle").textContent=state.filter==="favorite"?"یادداشت‌هایی که نشان‌دار کرده‌ای.":"فکرهایت را اینجا نگه دار.";
    document.querySelectorAll("[data-filter]").forEach(b=>b.classList.toggle("active",b.dataset.filter===state.filter));
    document.querySelectorAll("[data-module]").forEach(b=>b.classList.toggle("active",b.dataset.module==="notes"));
  }
  function setActiveModule(module) {
    state.activeModule=module==="tasks"?"tasks":module==="passwords"?"passwords":"notes";
    const notes=state.activeModule==="notes";
    $("notesFolderBrowser").hidden=!notes;
    $("notesToolbar").hidden=!notes;
    $("notesGrid").hidden=!notes;
    $("emptyState").hidden=!notes||state.notes.length>0;
    $("tasksPanel").hidden=state.activeModule!=="tasks";
    $("passwordManagerPanel").hidden=state.activeModule!=="passwords";
    setHeading();
    if(notes)render();
    else if(state.activeModule==="tasks")tasksController?.render();
    else passwordManagerController?.render();
  }
  function renderFolderOptions(selected="") {
    const select=$("noteFolder");select.replaceChildren();
    const none=document.createElement("option");none.value="";none.textContent="انتخاب پوشه";select.append(none);
    for(const {folder,depth} of buildFolderTree(state.folders)){const o=document.createElement("option");o.value=folder.id;o.textContent="　".repeat(depth)+folder.name;select.append(o);}
    select.value=selected||"";
  }
  function renderFolderPicker() {
    const tree=$("folderPickerTree");tree.replaceChildren();
    if(!state.folders.length){
      const empty=document.createElement("p");empty.className="folder-picker-empty";
      empty.textContent="هنوز پوشه‌ای نساخته‌ای. ابتدا یک پوشهٔ اصلی بساز.";
      tree.append(empty);return;
    }
    for(const {folder,depth} of buildFolderTree(state.folders)){
      const row=document.createElement("div");row.className="folder-picker-row";
      row.style.paddingInlineStart=`${depth*14}px`;
      const choose=document.createElement("button");choose.type="button";choose.className="folder-picker-choice";
      const name=document.createElement("strong");name.textContent=folder.name;
      const path=document.createElement("small");path.textContent=getFolderPath(folder.id,state.folders);
      choose.append(name,path);choose.addEventListener("click",()=>chooseNoteFolder(folder.id));
      const add=document.createElement("button");add.type="button";add.className="folder-picker-add-child";
      add.textContent="＋";add.title="ساخت زیرپوشه در "+path.textContent;add.hidden=readOnlyMode;
      add.addEventListener("click",()=>addFolder(folder.id));
      row.append(choose,add);tree.append(row);
    }
  }
  function openFolderPicker() {
    if(readOnlyMode||isViewingNote)return;
    renderFolderPicker();
    $("folderPickerDialog").showModal();
  }
  function chooseNoteFolder(folderId) {
    if(readOnlyMode||isViewingNote||!state.folders.some(folder=>folder.id===folderId))return;
    $("noteFolder").value=folderId;
    $("folderPickerDialog").close();
    scheduleSave();
  }
  function openEditor(noteId=null) {
    let note=state.notes.find(n=>n.id===noteId);
    editorIsNew=!note;
    if(!note){
      if(readOnlyMode)return;
      const now=Date.now();
      note={id:id(),title:"",content:"",folderId:state.filter==="folder"?state.folderId:null,favorite:false,createdAt:now,updatedAt:now};
    }
    editorDraft={...note};
    state.activeId=editorDraft.id;
    state.dirty=false;
    isViewingNote=!editorIsNew;
    $("noteTitle").value=editorDraft.title;$("noteContent").value=editorDraft.content;
    $("noteTitle").readOnly=readOnlyMode||isViewingNote;
    $("noteContent").readOnly=readOnlyMode||isViewingNote;
    $("noteFolder").disabled=readOnlyMode||isViewingNote;
    renderFolderOptions(editorDraft.folderId);$("favoriteNote").textContent=editorDraft.favorite?"★":"☆";
    $("deleteNote").style.visibility=!editorIsNew&&(editorDraft.title||editorDraft.content)?"visible":"hidden";
    updateEditorFolderPath(editorDraft.folderId);
    const timestamps=$("noteTimestamps");
    timestamps.replaceChildren();
    if(!editorIsNew){
      timestamps.append(
        createNoteTimestamp("تاریخ ایجاد",editorDraft.createdAt),
        createNoteTimestamp("آخرین ویرایش",editorDraft.updatedAt)
      );
      timestamps.hidden=false;
    }else{
      timestamps.hidden=true;
    }
    $("chooseNoteFolder").hidden=readOnlyMode||isViewingNote;
    $("chooseNoteFolder").disabled=readOnlyMode||isViewingNote;
    $("editorBackdrop").hidden=false;
    document.body.classList.add("editor-open");
    $("editNote").hidden=!isViewingNote||readOnlyMode;
    $("editor-mode-switch").hidden=isViewingNote;
    $("saveNote").hidden=readOnlyMode||isViewingNote;
    setEditorMode(isViewingNote?"preview":"write");
    updateSaveButtonState();
    $("saveState").textContent="ذخیره‌شده";updateWordCount();
    if(!isViewingNote)setTimeout(()=>$("noteTitle").focus(),30);
  }
  function beginEditingNote() {
    if(readOnlyMode||!isViewingNote)return;
    isViewingNote=false;
    $("noteTitle").readOnly=false;$("noteContent").readOnly=false;$("noteFolder").disabled=false;
    $("editNote").hidden=true;$("editor-mode-switch").hidden=false;
    $("chooseNoteFolder").hidden=false;$("chooseNoteFolder").disabled=false;
    setEditorMode("write");
    updateSaveButtonState();
    $("noteTitle").focus();
  }
  function setEditorMode(mode) {
    editorMode=mode==="preview"?"preview":"write";
    const preview=editorMode==="preview";
    $("noteContent").hidden=preview;$("markdownPreview").hidden=!preview;
    $("editorWriteMode").classList.toggle("active",!preview);$("editorPreviewMode").classList.toggle("active",preview);
    $("editorWriteMode").setAttribute("aria-selected",String(!preview));$("editorPreviewMode").setAttribute("aria-selected",String(preview));
    if(preview)renderMarkdown($("noteContent").value,$("markdownPreview"));else $("noteContent").focus();
  }
  function closeEditor() {
    if(!readOnlyMode&&!isViewingNote&&state.dirty){
      if(!window.confirm("تغییرات ذخیره نشده‌اند. بدون ذخیره خارج می‌شوی؟"))return false;
    }
    $("editorBackdrop").hidden=true;document.body.classList.remove("editor-open");
    state.activeId=null;editorDraft=null;editorIsNew=false;state.dirty=false;isViewingNote=false;
    render();
    return true;
  }
  function validateEditorDraft() {
    if(readOnlyMode||isViewingNote||!editorDraft)return false;
    const title=$("noteTitle").value.trim();
    const content=$("noteContent").value.trim();
    const folderId=$("noteFolder").value;
    if(!folderId || !state.folders.some(folder=>folder.id===folderId)){
      showToast("ابتدا پوشهٔ یادداشت را انتخاب کن.");$("chooseNoteFolder").focus();return false;
    }
    if(!title){showToast("عنوان یادداشت را وارد کن.");$("noteTitle").focus();return false;}
    if(!content){showToast("متن یادداشت را وارد کن.");$("noteContent").focus();return false;}
    return true;
  }
  async function commitEditor() {
    if(!validateEditorDraft())return false;
    const title=$("noteTitle").value.trim();
    const folderId=$("noteFolder").value;
    editorDraft.title=title;
    editorDraft.content=$("noteContent").value;
    editorDraft.folderId=folderId;
    editorDraft.updatedAt=Math.max(Date.now(),Number(editorDraft.updatedAt||0)+1);
    const existingIndex=state.notes.findIndex(note=>note.id===editorDraft.id);
    const previousNote=existingIndex>=0?{...state.notes[existingIndex]}:null;
    if(existingIndex<0)state.notes.unshift({...editorDraft});
    else state.notes[existingIndex]={...editorDraft};
    $("saveState").textContent="در حال ذخیرهٔ امن…";
    updateEditorFolderPath(folderId);
    $("deleteNote").style.visibility="visible";
    const saved=await persist();
    if(!saved){
      if(existingIndex<0)state.notes=state.notes.filter(note=>note.id!==editorDraft.id);
      else state.notes[existingIndex]=previousNote;
      return false;
    }
    state.dirty=false;
    $("saveState").textContent="ذخیره شد";
    return true;
  }
  function scheduleSave() {
    if(readOnlyMode||isViewingNote||!editorDraft)return;
    state.dirty=true;
    $("saveState").textContent="تغییرات ذخیره‌نشده";
    editorDraft.title=$("noteTitle").value;
    editorDraft.content=$("noteContent").value;
    editorDraft.folderId=$("noteFolder").value||null;
    updateEditorFolderPath(editorDraft.folderId);
    $("deleteNote").style.visibility=!editorIsNew&&(editorDraft.title||editorDraft.content)?"visible":"hidden";
    updateWordCount();
    updateSaveButtonState();
  }
  function updateSaveButtonState(){
    const folderId=$("noteFolder").value;
    const folderSelected=Boolean(folderId)&&state.folders.some(folder=>folder.id===folderId);
    const titleFilled=Boolean($("noteTitle").value.trim());
    const contentFilled=Boolean($("noteContent").value.trim());
    $("saveNote").disabled=readOnlyMode||isViewingNote||!folderSelected||!titleFilled||!contentFilled;
  }
  function updateWordCount(){const text=$("noteContent").value.trim();$("wordCount").textContent=fa.format(text?text.split(/\s+/u).length:0)+" کلمه";}
  function askDialog(title,message,placeholder="") {
    $("dialogTitle").textContent=title;$("dialogMessage").textContent=message;
    $("dialogInput").value="";$("dialogInput").placeholder=placeholder;
    $("dialogInput").hidden=!placeholder;
    $("actionDialog").showModal();
    if(placeholder)setTimeout(()=>$("dialogInput").focus(),20);
  }
  function addFolder(parentId=(state.filter==="folder"?state.folderId:null)) {
    if(readOnlyMode)return;
    pendingFolderParentId=parentId&&state.folders.some(folder=>folder.id===parentId)?parentId:null;
    const parentPath=pendingFolderParentId?getFolderPath(pendingFolderParentId,state.folders):"";
    askDialog(pendingFolderParentId?"ساخت زیرپوشه":"ساخت پوشهٔ اصلی",
      pendingFolderParentId?"پوشهٔ جدید داخل «"+parentPath+"» ساخته می‌شود.":"یک پوشهٔ اصلی جدید بساز.",
      "نام پوشه");
  }
  function deleteActive() {
    if(readOnlyMode)return;
    const note=state.notes.find(n=>n.id===state.activeId);if(!note)return;
    askDialog("حذف یادداشت","آیا از حذف این یادداشت مطمئنی؟");
  }
  function closeSidebar(){ $("sidebar").classList.remove("open"); $("sidebarBackdrop").hidden=true; $("mobileMenu").setAttribute("aria-expanded","false"); $("mobileMenu").setAttribute("aria-label","باز کردن منو"); }
  document.querySelectorAll("[data-filter]").forEach(b=>b.addEventListener("click",()=>{state.activeModule="notes";state.filter=b.dataset.filter;state.folderId=null;setActiveModule("notes");closeSidebar();}));
  document.querySelectorAll("[data-module]").forEach(b=>b.addEventListener("click",()=>{setActiveModule(b.dataset.module);closeSidebar();}));
  ["newNote","topNewNote","emptyNewNote"].forEach(idName=>$(idName).addEventListener("click",()=>{if(!readOnlyMode)openEditor();}));
  $("mobileNewNote").addEventListener("click",()=>{if(!readOnlyMode)openEditor();});
  $("addFolder").addEventListener("click",()=>addFolder());
  $("addFolderInline").addEventListener("click",()=>addFolder(null));
  $("folderPickerAddRoot").addEventListener("click",()=>addFolder(null));
  $("chooseNoteFolder").addEventListener("click",openFolderPicker);
  $("closeFolderPicker").addEventListener("click",()=>$("folderPickerDialog").close());
  $("actionForm").addEventListener("submit",async e=>{
    e.preventDefault();const action=e.submitter?.value;$("actionDialog").close();
    if(action!=="confirm"){pendingFolderParentId=null;return;}
    if($("dialogInput").hidden){
      const note=state.notes.find(n=>n.id===state.activeId);if(!note)return;
      const previousNotes=state.notes;
      state.notes=state.notes.filter(n=>n.id!==note.id);
      const saved=await persist();
      if(!saved){
        state.notes=previousNotes;
        render();
        showToast("حذف یادداشت ذخیره نشد؛ یادداشت قبلی حفظ شد.");
        return;
      }
      $("editorBackdrop").hidden=true;document.body.classList.remove("editor-open");
      state.activeId=null;editorDraft=null;editorIsNew=false;isViewingNote=false;
      setHeading();render();showToast("یادداشت حذف شد.");
    }else{
      const name=$("dialogInput").value.trim();if(!name)return;
      const parentSyncId=pendingFolderParentId&&state.folders.some(folder=>folder.id===pendingFolderParentId)?pendingFolderParentId:null;
      pendingFolderParentId=null;
      if(state.folders.some(f=>f.name.trim()===name&&(f.parentSyncId??null)===parentSyncId)){showToast("پوشه‌ای با این نام در این مسیر وجود دارد.");return;}
      const now=Date.now(),folderId=id();
      state.folders.push({id:folderId,name,parentSyncId,createdAt:now,updatedAt:now,syncOverride:parentSyncId?null:true});
      if(parentSyncId)expandedFolderIds.add(parentSyncId);
      const saved=await persist();
      if(!saved){
        state.folders=state.folders.filter(folder=>folder.id!==folderId);
        setHeading();render();
        showToast("ساخت پوشه ذخیره نشد؛ اطلاعات قبلی حفظ شد.");
        return;
      }
      setHeading();render();
      if(!$("folderPickerDialog").open)showToast(parentSyncId?"زیرپوشه ساخته شد.":"پوشه ساخته شد.");
      else renderFolderPicker();
    }
  });
  $("closeEditor").addEventListener("click",closeEditor);
   $("decreaseNoteFont").addEventListener("click",()=>changeNoteFontSize(-2));
   $("increaseNoteFont").addEventListener("click",()=>changeNoteFontSize(2));
  $("saveNote").addEventListener("click",async()=>{
    const button=$("saveNote");
    if(!validateEditorDraft())return;
    button.disabled=true;
    // Start OAuth while the click still has browser user activation. The local
    // encrypted draft is committed first as a recovery point; green is shown
    // only after Drive confirms the matching shared revision.
    const authResultPromise=GoogleDrive.connectGoogleDrive(
      GOOGLE_CLIENT_ID,GOOGLE_DRIVE_SCOPES,{prompt:"",reuseSession:true,allowInteractive:true}
    ).then(account=>({account}),error=>({error}));
    try{
      if(await commitEditor()){
        const noteId=editorDraft.id;
        $("saveState").textContent="در حال تأیید در Google Drive…";
        let syncError=null;
        try{
          const authResult=await authResultPromise;
          if(authResult.error)throw authResult.error;
          const bound=driveAccountBinding.getBoundFingerprint();
          if(bound&&bound!==authResult.account.accountFingerprint){
            throw new Error("حساب گوگل با حساب این خزانه یکسان نیست؛ یادداشت فقط در وب باقی ماند.");
          }
          const noteSharedBeforeSync=selectSharedEntities(state.folders,state.notes).notes.some(note=>note.id===noteId);
          if(!noteSharedBeforeSync){
            throw new Error("پوشهٔ انتخاب‌شده در محدودهٔ همگام‌سازی Drive نیست؛ یادداشت فقط در وب باقی ماند.");
          }
          await refreshDriveData({silent:true,quiet:true});
        }catch(error){syncError=error;}
        const savedNote=state.notes.find(note=>note.id===noteId);
        const isShared=selectSharedEntities(state.folders,state.notes).notes.some(note=>note.id===noteId);
        if(!isShared&&!syncError)syncError=new Error("پوشهٔ انتخاب‌شده در محدودهٔ همگام‌سازی Drive نیست؛ یادداشت فقط در وب باقی ماند.");
        const synced=Boolean(isShared&&savedNote&&isNoteDriveSynced(savedNote,state.folders));
        $("editorBackdrop").hidden=true;document.body.classList.remove("editor-open");
        state.activeId=null;editorDraft=null;editorIsNew=false;isViewingNote=false;
        setHeading();render();
        if(synced)showToast("یادداشت در وب و Google Drive ذخیره شد.");
        else{
          setDriveSyncStatus("یادداشت در وب ذخیره شد · تأیید Drive در انتظار است");
          showToast("یادداشت روی وب ذخیره شد؛ Drive هنوز تأیید نکرده است."+(syncError?.message?" "+syncError.message:""));
        }
      }
    }catch(error){showToast("ذخیرهٔ یادداشت ناموفق بود: "+(error?.message||"خطای نامشخص"));}
    finally{updateSaveButtonState();}
  });
  $("editNote").addEventListener("click",beginEditingNote);
  $("editorBackdrop").addEventListener("click",e=>{if(e.target===$("editorBackdrop"))return;});
  $("noteTitle").addEventListener("input",scheduleSave);$("noteContent").addEventListener("input",scheduleSave);
  $("editorWriteMode").addEventListener("click",()=>setEditorMode("write"));$("editorPreviewMode").addEventListener("click",()=>setEditorMode("preview"));
  $("noteFolder").addEventListener("change",scheduleSave);
  $("folderPickerDialog").addEventListener("click",event=>{
    if(event.target===$("folderPickerDialog"))$("folderPickerDialog").close();
  });
  $("favoriteNote").addEventListener("click",async()=>{
    if(readOnlyMode)return;
    if(isViewingNote){
      const note=state.notes.find(item=>item.id===state.activeId);if(!note)return;
      const previousFavorite=note.favorite;
      const previousUpdatedAt=note.updatedAt;
      const button=$("favoriteNote");
      button.disabled=true;
      note.favorite=!note.favorite;
      note.updatedAt=Math.max(Date.now(),Number(note.updatedAt||0)+1);
      button.textContent=note.favorite?"★":"☆";
      const saved=await persist();
      if(!saved){
        note.favorite=previousFavorite;
        note.updatedAt=previousUpdatedAt;
        button.textContent=note.favorite?"★":"☆";
        render();
        showToast("تغییر علاقه‌مندی ذخیره نشد؛ وضعیت قبلی حفظ شد.");
      }else{
        render();
      }
      button.disabled=false;
      return;
    }
    if(!editorDraft)return;
    editorDraft.favorite=!editorDraft.favorite;
    $("favoriteNote").textContent=editorDraft.favorite?"★":"☆";
    state.dirty=true;$("saveState").textContent="تغییرات ذخیره‌نشده";
  });
  $("deleteNote").addEventListener("click",deleteActive);
  $("searchInput").addEventListener("input",render);$("sortSelect").addEventListener("change",render);
  $("mobileMenu").addEventListener("click",()=>{ const opening=!$("sidebar").classList.contains("open"); if(opening){ $("sidebar").classList.add("open"); $("sidebarBackdrop").hidden=false; $("mobileMenu").setAttribute("aria-expanded","true"); $("mobileMenu").setAttribute("aria-label","بستن منو"); } else closeSidebar(); });
  $("sidebarBackdrop").addEventListener("click",closeSidebar);
  document.addEventListener("keydown",event=>{ if(event.key==="Escape" && $("sidebar").classList.contains("open")) closeSidebar(); });
  document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!$("editorBackdrop").hidden)closeEditor();if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="n"){e.preventDefault();openEditor();}});
  $("vaultSetupForm").addEventListener("submit",async e=>{if(readOnlyMode){e.preventDefault();return;}
    e.preventDefault();$("vaultError").hidden=true;
    const password=$("vaultPassword").value,confirm=$("vaultPasswordConfirm").value;
    if(password.length<10)return gateError("رمز عبور باید دست‌کم ۱۰ نویسه باشد.");
    if(password!==confirm)return gateError("تکرار رمز عبور یکسان نیست.");
    $("vaultSetupButton").disabled=true;
    try{
      const key=VaultCrypto.createVaultKey(),recovery=VaultCrypto.createRecoveryKey();
      pendingSetup={key,recovery,wrappedPassword:await VaultCrypto.wrapVaultKeyWithPassword(key,password),
        wrappedRecovery:await VaultCrypto.wrapVaultKeyWithRecoveryKey(key,recovery)};
      $("vaultPassword").value="";$("vaultPasswordConfirm").value="";
      $("recoveryCode").textContent=recovery;$("recoveryHint").textContent="برای تأیید، ۶ نویسهٔ پایانی را وارد کن: "+recovery.slice(-6);
      $("vaultSetupForm").hidden=true;$("vaultRecoveryStep").hidden=false;
      $("vaultGateTitle").textContent="کلید بازیابی را نگه دار";
      $("vaultGateDescription").textContent="این کلید فقط یک‌بار نمایش داده می‌شود؛ آن را در جای امنی خارج از این دستگاه نگه دار.";
    }catch(error){gateError("ساخت خزانه ناموفق بود: "+error.message);}
    finally{$("vaultSetupButton").disabled=false;}
  });
  $("confirmRecoveryForm").addEventListener("submit",async e=>{if(readOnlyMode){e.preventDefault();return;}
    e.preventDefault();$("vaultError").hidden=true;
    if($("recoveryConfirmation").value.trim()!==pendingSetup.recovery.slice(-6))return gateError("۶ نویسهٔ پایانی کلید بازیابی درست نیست.");
    $("confirmRecoveryButton").disabled=true;
    try{
      vaultKey=pendingSetup.key;passwordWrappedKey=pendingSetup.wrappedPassword;recoveryWrappedKey=pendingSetup.wrappedRecovery;
      await writeEncryptedVault();pendingSetup=JSON.parse(localStorage.getItem(VAULT_STORAGE_KEY));localStorage.removeItem(LEGACY_STORAGE_KEY);
      $("vaultRecoveryStep").hidden=true;revealApp();showToast("خزانهٔ امن ساخته شد.");
    }catch(error){vaultKey=null;gateError("ذخیرهٔ خزانه انجام نشد: "+error.message);}
    finally{$("confirmRecoveryButton").disabled=false;}
  });
  $("vaultUnlockForm").addEventListener("submit",async e=>{
    e.preventDefault();$("vaultError").hidden=true;
    const secret=unlockUsesRecovery?$("vaultRecoverySecret").value.trim():$("vaultSecret").value;
    if(!secret)return gateError("اطلاعات ورود را وارد کن.");
    $("vaultUnlockButton").disabled=true;
    try{await unlockVault(secret);showToast("خزانه باز شد.");}
    catch(error){gateError(error?.message || "بازکردن خزانه ناموفق بود؛ نسخهٔ رمزگذاری‌شده دست‌نخورده باقی مانده است.");}
    finally{$("vaultUnlockButton").disabled=false;}
  });
  $("toggleRecoveryUnlock").addEventListener("click",()=>{
    unlockUsesRecovery=!unlockUsesRecovery;$("vaultSecret").hidden=unlockUsesRecovery;$("vaultRecoverySecret").hidden=!unlockUsesRecovery;
    $("toggleRecoveryUnlock").textContent=unlockUsesRecovery?"ورود با رمز عبور":"ورود با کلید بازیابی";
    $("vaultSecret").required=!unlockUsesRecovery;$("vaultRecoverySecret").required=unlockUsesRecovery;
  });
  $("copyRecoveryCode").addEventListener("click",async()=>{
    try{await navigator.clipboard.writeText(pendingSetup.recovery);showToast("کلید بازیابی کپی شد.");}
    catch{gateError("کپی خودکار ممکن نیست؛ کلید را دستی انتخاب و کپی کن.");}
  });
  $("themeToggle").addEventListener("click",()=>{state.dark=!state.dark;document.body.classList.toggle("dark",state.dark);localStorage.setItem(PREFS_STORAGE_KEY,JSON.stringify({dark:state.dark}));});
  $("appLockButton").addEventListener("click",()=>{
    if(!$("editorBackdrop").hidden&&!closeEditor())return;
    showAppLockGate();
  });
  $("appLockSetupForm").addEventListener("submit",async event=>{
    event.preventDefault();
    $("appLockError").hidden=true;
    const password=$("appLockPassword").value;
    const confirmation=$("appLockPasswordConfirm").value;
    if(!isValidAppLockPassword(password))return appLockError("رمز قفل باید ۴ تا ۸ کاراکتر و فقط شامل حروف انگلیسی یا عدد باشد.");
    if(password!==confirmation)return appLockError("تکرار رمز قفل یکسان نیست.");
    const button=$("appLockSetupButton");button.disabled=true;
    try{
      const record=await createAppLockRecord(password);
      localStorage.setItem(appLockStorageKey(),JSON.stringify(record));
      hideAppLockGate();
      showToast("قفل برنامه تنظیم شد.");
    }catch(error){appLockError(error?.message||"تنظیم قفل برنامه ناموفق بود.");}
    finally{button.disabled=false;}
  });
  $("appLockUnlockForm").addEventListener("submit",async event=>{
    event.preventDefault();
    $("appLockError").hidden=true;
    const password=$("appLockUnlockPassword").value;
    const button=$("appLockUnlockButton");button.disabled=true;
    try{
      const record=JSON.parse(localStorage.getItem(appLockStorageKey())||"null");
      if(!record || !(await verifyAppLockPassword(password,record))){
        $("appLockUnlockPassword").value="";
        return appLockError("رمز قفل برنامه درست نیست.");
      }
      hideAppLockGate();
      showToast("قفل برنامه باز شد.");
    }catch(error){appLockError(error?.message||"بررسی رمز قفل ناموفق بود.");}
    finally{button.disabled=false;}
  });
  $("resetAppLockWithVault").addEventListener("click",async()=>{
    const fingerprint=driveAccountFingerprint || driveAccountBinding.getBoundFingerprint();
    if(!fingerprint)return appLockError("حساب گوگل مشخص نیست؛ امکان بازیابی قفل وجود ندارد.");
    if(!window.confirm("برای تنظیم دوباره قفل، باید رمز اصلی خزانه را وارد کنی. ادامه می‌دهی؟"))return;
    try{
      localStorage.removeItem(APP_LOCK_PREFIX+fingerprint);
      await SessionVault.clearSessionVaultKey(fingerprint);
      vaultKey?.fill(0);vaultKey=null;
      passwordWrappedKey=null;recoveryWrappedKey=null;
      state.notes=[];state.folders=[];state.activeId=null;state.folderId=null;
      tasksController?.clear();passwordManagerController?.lock();
      $("appLockGate").hidden=true;
      document.querySelector(".app-shell").inert=false;
      document.querySelector(".app-shell").hidden=true;
      showUnlock();
      $("vaultSecret").value="";
      showToast("برای تنظیم قفل جدید، رمز اصلی خزانه را وارد کن.");
    }catch(error){appLockError(error?.message||"بازنشانی قفل برنامه انجام نشد.");}
  });
  $("lockVault").addEventListener("click",async()=>{
    if(!$("editorBackdrop").hidden&&!closeEditor())return;
    await saveQueue;
    readOnlyMode=true;
    vaultKey?.fill(0);vaultKey=null;state.notes=[];state.folders=[];
    tasksController?.clear();
    passwordManagerController?.lock();
    await SessionVault.clearSessionVaultKey(driveAccountFingerprint || driveAccountBinding.getBoundFingerprint());
    document.querySelector(".app-shell").hidden=true;
    document.querySelector(".app-shell").inert=false;
    $("appLockGate").hidden=true;
    $("vaultGate").hidden=false;showUnlock();
    $("vaultSecret").value="";$("vaultRecoverySecret").value="";
  });

  const DRIVE_ACCOUNT_KEY = "notenest.web.drive-account.v1";
  const ACCOUNT_VAULT_PREFIX = "notenest.web.vault.account.";
  const ACCOUNT_MODIFIED_PREFIX = "notenest.web.drive-snapshot-modified.account.";
  const LEGACY_SYNC_OWNER_KEY = "notenest.web.sync.legacy-owner.v1";
  const driveAccountBinding = createDriveAccountBinding(localStorage, DRIVE_ACCOUNT_KEY);
  let driveAccountFingerprint = null;
  let driveFolderId = null;
  async function readLocalVaultDocument(fingerprint = driveAccountFingerprint || driveAccountBinding.getBoundFingerprint()) {
    if (!fingerprint) return localStorage.getItem(VAULT_STORAGE_KEY);
    const indexedDocument = await VaultLocalStore.getEncryptedVault(fingerprint);
    if (indexedDocument) {
      localStorage.setItem(VAULT_STORAGE_KEY, indexedDocument);
      localStorage.setItem(ACCOUNT_VAULT_PREFIX + fingerprint, indexedDocument);
      return indexedDocument;
    }
    const legacyDocument = localStorage.getItem(ACCOUNT_VAULT_PREFIX + fingerprint) ||
      localStorage.getItem(VAULT_STORAGE_KEY);
    if (legacyDocument) {
      // Migrate only ciphertext; retain the old copy until the IDB write succeeds.
      await VaultLocalStore.putEncryptedVault(fingerprint, legacyDocument);
      localStorage.setItem(ACCOUNT_VAULT_PREFIX + fingerprint, legacyDocument);
      return legacyDocument;
    }
    return null;
  }

  async function storeLocalVaultDocument(encryptedDocument, fingerprint = driveAccountFingerprint || driveAccountBinding.getBoundFingerprint()) {
    if (fingerprint) {
      await VaultLocalStore.putEncryptedVault(fingerprint, encryptedDocument);
      localStorage.setItem(ACCOUNT_VAULT_PREFIX + fingerprint, encryptedDocument);
    }
    // Keep a compatibility mirror during the migration; IndexedDB is authoritative.
    localStorage.setItem(VAULT_STORAGE_KEY, encryptedDocument);
  }
  tasksController = createTasksController({
    root:$("tasksPanel"),
    getVaultKey:()=>vaultKey,
    getFolderId:()=>driveFolderId,
    getAccountFingerprint:()=>driveAccountFingerprint,
    googleDrive:GoogleDrive
  });
  passwordManagerController = createPasswordManagerController({
    root:$("passwordManagerPanel"),
    getVaultKey:()=>vaultKey,
    getFolderId:()=>driveFolderId,
    getAccountFingerprint:()=>driveAccountFingerprint,
    googleDrive:GoogleDrive
  });
  function syncNamespaceForAccount(fingerprint) {
    const legacyOwner=localStorage.getItem(LEGACY_SYNC_OWNER_KEY);
    return resolveSyncNamespace(fingerprint,legacyOwner);
  }
  async function seedAcknowledgedNotesCheckpoint() {
    if(!driveAccountFingerprint || !vaultKey) throw new Error("حساب و خزانه برای ثبت نقطه همگام‌سازی آماده نیستند.");
    const store=await openSyncStore({namespace:syncNamespaceForAccount(driveAccountFingerprint)});
    try {
      const existing=await store.getMetaValue("acknowledgedSnapshot");
      if(existing) return false;
      const encrypted=await VaultCrypto.encryptSnapshotDocument(vaultKey,passwordWrappedKey,recoveryWrappedKey,toSharedSyncProjection());
      await store.setMetaValue("acknowledgedSnapshot",encrypted);
      return true;
    } finally { store.close(); }
  }

  async function publishLocalNotesChanges() {
    if(!vaultKey || !driveFolderId || !driveAccountFingerprint) throw new Error("نشست همگام‌سازی یادداشت‌ها آماده نیست.");
    if(!navigator.locks?.request) throw new Error("برای ارسال امن، مرورگر باید از قفل چندتبّه پشتیبانی کند.");
    return navigator.locks.request("notenest-vault-sync-outbox",{mode:"exclusive"},async()=>{
      const store=await openSyncStore({namespace:syncNamespaceForAccount(driveAccountFingerprint)});
      try {
        const existingOutbox=await store.listOutboxBatches();
        if(existingOutbox.length) {
          throw new Error("صف ارسال قدیمی شامل " + fa.format(existingOutbox.length) +
            " بسته است؛ برای جلوگیری از انتشار دادهٔ قدیمی، ارسال متوقف شد.");
        }
        const deviceId=await store.getOrCreateDeviceId();
        let checkpoint=await store.getMetaValue("acknowledgedSnapshot");
        if(!checkpoint) {
          if((await store.listOutboxBatches()).length) throw new Error("صف ارسال قدیمی بدون نقطه تأییدشده پیدا شد؛ برای جلوگیری از ارسال تکراری، همگام‌سازی متوقف شد.");
          checkpoint=await VaultCrypto.encryptSnapshotDocument(vaultKey,passwordWrappedKey,recoveryWrappedKey,toSharedSyncProjection());
          await store.setMetaValue("acknowledgedSnapshot",checkpoint);
        }
        const driveStore=GoogleDrive.createEncryptedSyncDriveStore();
        const getAccessToken=()=>GoogleDrive.getAccessToken();
        const firstPublished=await publishPendingOutbox({
          store,folderId:driveFolderId,vaultKey,driveStore,getAccessToken
        });
        checkpoint=await store.getMetaValue("acknowledgedSnapshot");
        const previous=await VaultCrypto.decryptSnapshotDocument(checkpoint,vaultKey);
        const current=toSharedSyncProjection();
        const acknowledgedNoteIds=[...new Set(buildSnapshotChanges(previous,current)
          .filter(change=>change.entityType==="note"&&change.operation==="upsert")
          .map(change=>change.entitySyncId))];
        const prepared=await prepareSnapshotOutboxBatches({
          store,deviceId,previousSnapshot:previous,currentSnapshot:current,vaultKey,
          encryptCheckpoint:snapshot=>VaultCrypto.encryptSnapshotDocument(vaultKey,passwordWrappedKey,recoveryWrappedKey,snapshot)
        });
        const secondPublished=await publishPendingOutbox({
          store,folderId:driveFolderId,vaultKey,driveStore,getAccessToken
        });
        return {
          changes:prepared.changes||0,
          publishedBatches:firstPublished.length+secondPublished.length,
          queuedBatches:prepared.batches?.length||0,
          acknowledgedNoteIds
        };
      } finally { store.close(); }
    });
  }

  async function persistDriveAcknowledgedNoteStatus(acknowledgedNoteIds) {
    const previousNotes=state.notes;
    state.notes=markAcknowledgedNotesSynced(state.notes,state.folders,acknowledgedNoteIds);
    try { await writeEncryptedVault(); }
    catch(error) { state.notes=previousNotes; throw error; }
  }

  async function saveAcknowledgedNotesCheckpoint() {
    if(!driveAccountFingerprint || !vaultKey) throw new Error("حساب و خزانه برای ثبت نقطه همگام‌سازی آماده نیستند.");
    const store=await openSyncStore({namespace:syncNamespaceForAccount(driveAccountFingerprint)});
    try {
      if((await store.listOutboxBatches()).length) throw new Error("صف ارسال هنوز خالی نشده؛ نقطه همگام‌سازی به‌روزرسانی نشد.");
      const encrypted=await VaultCrypto.encryptSnapshotDocument(vaultKey,passwordWrappedKey,recoveryWrappedKey,toSharedSyncProjection());
      await store.setMetaValue("acknowledgedSnapshot",encrypted);
    } finally { store.close(); }
  }

  async function applyRemoteBatches(key) {
    const { validFiles: batchFiles, ignoredFiles: ignoredNoteSyncFiles } =
      selectValidSyncBatchFiles(driveFiles);
    if (ignoredNoteSyncFiles) {
      console.warn("[NoteNest notes sync] Ignored malformed or unrelated sync-prefixed Drive files:", ignoredNoteSyncFiles);
    }

    const store = await openSyncStore({ namespace: syncNamespaceForAccount(driveAccountFingerprint) });
    try {
      const localDeviceId = await store.getOrCreateDeviceId();
      const cursors = new Map();
      for (const entry of batchFiles) {
        if (!cursors.has(entry.deviceId)) {
          cursors.set(entry.deviceId, await store.getCursor(entry.deviceId));
        }
      }

      // Never download or decrypt immutable batches already acknowledged locally.
      const pendingFiles = selectPendingBatchFiles(batchFiles, cursors, localDeviceId);
      const localDeviceFiles = batchFiles.filter(entry => entry.deviceId === localDeviceId).length;
      const acknowledgedFiles = batchFiles.filter(entry =>
        entry.deviceId !== localDeviceId &&
        entry.last < (cursors.get(entry.deviceId)?.nextSequence ?? 1)
      ).length;
      const batches = [];
      if (pendingFiles.length) {
        setDriveSyncStatus("دریافت " + fa.format(pendingFiles.length) +
          " بستهٔ جدید از " + fa.format(batchFiles.length) + " بسته…");
      }
      // A small bounded pool avoids hundreds of serial HTTP round trips while
      // keeping Drive and browser crypto workloads under control.
      for (let offset = 0; offset < pendingFiles.length; offset += 4) {
        const group = pendingFiles.slice(offset, offset + 4);
        const decoded = await Promise.all(group.map(async entry => {
          const bytes = new Uint8Array(await GoogleDrive.downloadEncryptedFile(entry.file.id));
          try {
            const batch = await SyncBatch.decodeSyncBatch(bytes, key);
            if (batch.deviceId.toLowerCase() !== entry.deviceId ||
                batch.firstSequence !== entry.first || batch.lastSequence !== entry.last) {
              throw new Error("مشخصات بسته با نام فایل همخوانی ندارد.");
            }
            return batch;
          } finally {
            bytes.fill(0);
          }
        }));
        batches.push(...decoded);
      }

      if (!batches.length) {
        return { appliedBatches: 0, skippedBatches: 0, appliedChanges: 0, ignoredChanges: 0, knownBatches: batchFiles.length, ignoredMalformedNoteSyncFiles: ignoredNoteSyncFiles, downloadedBatches: 0, pendingBatches: pendingFiles.length, localDeviceBatches: localDeviceFiles, acknowledgedBatches: acknowledgedFiles };
      }

      const runReplay = async () => {
        const baselineRevisions = new Map();
        for (const note of state.notes) {
          baselineRevisions.set(makeEntityRevisionKey("note", note.id), {
            updatedAt: note.updatedAt, deviceId: "", changeId: ""
          });
        }
        for (const folder of state.folders) {
          baselineRevisions.set(makeEntityRevisionKey("folder", folder.id), {
            updatedAt: folder.updatedAt, deviceId: "", changeId: ""
          });
        }

        // All remote changes are staged against a detached copy. A malformed
        // reference or failed encrypted write leaves the visible state intact.
        const workingState = cloneNoteSyncState(state);
        return replayRemoteBatches({
          batches,
          store,
          baselineRevisions,
          applyChange: async change => applyRemoteNoteSyncChange(workingState, change),
          persistState: async () => {
            await writeEncryptedVault(workingState);
            state.folders = workingState.folders;
            state.notes = workingState.notes;
          }
        });
      };

      if (!navigator.locks?.request) {
        throw new Error("برای همگام‌سازی امن، مرورگر باید از قفل چندتبّه پشتیبانی کند؛ تب‌های دیگر را ببند و دوباره تلاش کن.");
      }
      const summary = await navigator.locks.request("notenest-vault-sync-replay", { mode: "exclusive" }, runReplay);
      if (summary.appliedBatches || summary.skippedBatches) {
        showToast(fa.format(summary.appliedBatches) + " بستهٔ جدید اعمال شد.");
      }
      return { ...summary, knownBatches: batchFiles.length, ignoredMalformedNoteSyncFiles: ignoredNoteSyncFiles, downloadedBatches: pendingFiles.length, pendingBatches: pendingFiles.length, localDeviceBatches: localDeviceFiles, acknowledgedBatches: acknowledgedFiles };
    } finally {
      store.close();
    }
  }
  async function refreshDriveData({ silent = false, quiet = false } = {}) {
    if (!vaultKey) throw new Error("خزانه باز نیست؛ ابتدا آن را باز کن.");
    const syncStartedAt = performance.now();
    const stageTimes = {};
    let stageStartedAt = syncStartedAt;
    const finishStage = name => {
      stageTimes[name] = Math.round(performance.now() - stageStartedAt);
      stageStartedAt = performance.now();
    };
    const account = await GoogleDrive.connectGoogleDrive(
      GOOGLE_CLIENT_ID,
      GOOGLE_DRIVE_SCOPES,
      { prompt: "", reuseSession: true, allowInteractive: !silent }
    );
    const boundFingerprint = driveAccountBinding.getBoundFingerprint();
    if (boundFingerprint && boundFingerprint !== account.accountFingerprint) {
      throw new Error("حساب گوگل فعال با حسابی که این خزانه را باز کرده متفاوت است؛ برای محافظت از داده‌ها، تازه‌سازی متوقف شد.");
    }
    driveAccountFingerprint = account.accountFingerprint;

    updateDriveAccountDisplay(account, "اتصال برقرار · دریافت تغییرات…");
    finishStage("accountCheck");
    const rootFolder = await GoogleDrive.findNoteNestFolder();
    if (!rootFolder) throw new Error("پوشهٔ NoteNest در Google Drive پیدا نشد.");
    finishStage("findFolder");
    driveFolderId = rootFolder.id;

    // Check the currently decrypted local snapshot before a changed Drive
    // snapshot is allowed to replace it. A cursor/revision mismatch is a
    // recovery condition, not permission to reset cursors or overwrite data.
    const auditStore = await openSyncStore({ namespace: syncNamespaceForAccount(driveAccountFingerprint) });
    let snapshotAudit;
    let syncReadiness;
    try {
      snapshotAudit = auditSnapshotAgainstRevisions(
        { notes: state.notes, folders: state.folders },
        await auditStore.listRevisionRecords()
      );
      const outbox = await auditStore.listOutboxBatches();
      const acknowledged = await auditStore.getMetaValue("acknowledgedSnapshot");
      if (!acknowledged) {
        throw new Error("نقطهٔ تأییدشدهٔ همگام‌سازی پیدا نشد؛ برای جلوگیری از ارسال اشتباه، ابتدا وضعیت محلی باید بررسی شود.");
      }
      const previousSnapshot = await VaultCrypto.decryptSnapshotDocument(acknowledged, vaultKey);
      const localChanges = buildSnapshotChanges(previousSnapshot, toSharedSyncProjection()).length;
      syncReadiness = { outboxCount: outbox.length, localChangeCount: localChanges };
    } finally {
      auditStore.close();
    }
    if (!snapshotAudit.consistent) {
      console.error("[NoteNest sync] Local snapshot/revision mismatch:", snapshotAudit);
      throw new Error("همگام‌سازی برای محافظت از داده‌ها متوقف شد: نسخهٔ محلی با " +
        fa.format(snapshotAudit.mismatches.length) +
        " سابقهٔ همگام‌سازی ناسازگار است. هیچ cursor یا فایل Drive تغییر نکرد.");
    }
    if (syncReadiness.outboxCount) {
      throw new Error("ارسال متوقف شد: " + fa.format(syncReadiness.outboxCount) +
        " بستهٔ قدیمی در صف محلی وجود دارد. این بسته‌ها بدون بررسی دوباره منتشر نمی‌شوند و هیچ اطلاعاتی حذف نشده است.");
    }

    // Pull and replay Android changes before publishing the browser's merged
    // state. Publishing first can resurrect stale records or undo remote scope
    // changes when this browser has been offline.
    const files = await GoogleDrive.listNoteNestFiles(rootFolder.id);
    finishStage("listDriveFiles");
    const vaultCandidates = files.filter(file => file.name === "vault-v1.json");
    const vaultFile = vaultCandidates.find(file => file.mimeType === "application/json");
    if (!vaultFile) throw new Error("فایل معتبر vault-v1.json در پوشهٔ NoteNest پیدا نشد.");

    const remoteModifiedTime = vaultFile.modifiedTime || null;
    const savedModifiedTime = localStorage.getItem(DRIVE_SNAPSHOT_MODIFIED_KEY);
    const remoteSnapshotChanged = Boolean(
      !savedModifiedTime || !remoteModifiedTime || savedModifiedTime !== remoteModifiedTime
    );
    let pendingRemoteBatchCount = 0;
    if (syncReadiness.localChangeCount > 0) {
      const { validFiles } = selectValidSyncBatchFiles(files);
      const pendingStore = await openSyncStore({ namespace: syncNamespaceForAccount(driveAccountFingerprint) });
      try {
        const localDeviceId = await pendingStore.getOrCreateDeviceId();
        const cursors = new Map();
        for (const entry of validFiles) {
          if (!cursors.has(entry.deviceId)) cursors.set(entry.deviceId, await pendingStore.getCursor(entry.deviceId));
        }
        pendingRemoteBatchCount = selectPendingBatchFiles(validFiles, cursors, localDeviceId).length;
      } finally {
        pendingStore.close();
      }
    }
    const direction = decideNotesSyncDirection({
      ...syncReadiness,
      remoteSnapshotChanged,
      pendingRemoteBatchCount
    });
    if (direction.action === "stop") {
      const reason = direction.reason === "pending-outbox"
        ? "صف ارسال قدیمی نیازمند بررسی است."
        : "هم یادداشت‌های وب تغییر کرده‌اند و هم Drive تغییر جدید دارد. برای جلوگیری از بازنویسی یا گم‌شدن یادداشت‌ها، ابتدا باید تعارض‌ها بررسی شوند.";
      throw new Error("همگام‌سازی ایمن متوقف شد: " + reason + " نسخهٔ محلی و فایل‌های Drive دست‌نخورده باقی ماندند.");
    }
    if (direction.action === "publish-local") {
      const published = await publishLocalNotesChanges();
      await persistDriveAcknowledgedNoteStatus(published.acknowledgedNoteIds);
      driveFiles = files;
      driveSnapshotModifiedTime = remoteModifiedTime;
      if (remoteModifiedTime) {
        localStorage.setItem(DRIVE_SNAPSHOT_MODIFIED_KEY, remoteModifiedTime);
        localStorage.setItem(ACCOUNT_MODIFIED_PREFIX+driveAccountFingerprint,remoteModifiedTime);
      }
      if (!boundFingerprint) driveAccountBinding.stage(account.accountFingerprint);
      driveAccountBinding.commit();
      setHeading();
      render();
      const totalSeconds = Math.round((performance.now() - syncStartedAt) / 1000);
      updateDriveAccountDisplay(account,
        "ارسال انجام شد · " + fa.format(published.changes) + " تغییر · " +
        fa.format(published.publishedBatches) + " بسته منتشرشده · " +
        fa.format(totalSeconds) + " ثانیه");
      if (!quiet) showToast("یادداشت‌های وب با موفقیت برای دریافت در اندروید ارسال شدند.");
      return published;
    }
    if (!savedModifiedTime || !remoteModifiedTime || savedModifiedTime !== remoteModifiedTime) {
      const bytes = new Uint8Array(await GoogleDrive.downloadEncryptedFile(vaultFile.id));
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const envelope = JSON.parse(text);
      VaultCrypto.validateEnvelope(envelope);
      pendingSnapshotDocumentText = text;
      await applyBestAvailableSnapshot(envelope, bytes, vaultKey, remoteModifiedTime);
      pendingSetup = envelope;
      passwordWrappedKey = envelope.passwordWrappedKey;
      recoveryWrappedKey = envelope.recoveryWrappedKey;
      // This is ciphertext only. The plaintext snapshot stays in memory.
      await storeLocalVaultDocument(text, driveAccountFingerprint);
    }

    finishStage("downloadVaultSnapshot");
    driveFiles = files;
    driveSnapshotModifiedTime = remoteModifiedTime;
    const summary = await applyRemoteBatches(vaultKey);
    finishStage("replayNotes");
    // Replay persists when it actually applies remote batches. A changed
    // vault-v1 snapshot also needs a local encrypted checkpoint; otherwise an
    // unchanged refresh should not re-encrypt the entire vault twice.
    if (remoteSnapshotChanged && !summary.appliedChanges) {
      await writeEncryptedVault();
    }
    // No local edits were pending before this pull, so the fully replayed
    // merged snapshot is now the safe acknowledged base for the next web edit.
    await saveAcknowledgedNotesCheckpoint();
    // A full local reset is complete only after the remote snapshot and all
    // remote note batches have been replayed and the fresh checkpoint is saved.
    localStorage.removeItem(LOCAL_REBUILD_PENDING_KEY);

    finishStage("persistNotes");
    // Manual refresh is intentionally Notes-only for now.
    // Tasks and Password Manager remain untouched until their sync paths are re-enabled.
    // Refresh the visible list after remote batches update the in-memory state.
    setHeading();
    render();
    if (remoteModifiedTime) {
      localStorage.setItem(DRIVE_SNAPSHOT_MODIFIED_KEY, remoteModifiedTime);
      localStorage.setItem(ACCOUNT_MODIFIED_PREFIX+driveAccountFingerprint,remoteModifiedTime);
    }
    if (!boundFingerprint) driveAccountBinding.stage(account.accountFingerprint);
    driveAccountBinding.commit();
    const totalSeconds = Math.round((performance.now() - syncStartedAt) / 1000);
    stageTimes.total = Math.round(performance.now() - syncStartedAt);
    console.info("[NoteNest sync timing]", {
      ...stageTimes,
      driveFiles: files.length,
      knownNoteBatches: summary.knownBatches ?? 0,
      ignoredMalformedNoteSyncFiles: summary.ignoredMalformedNoteSyncFiles ?? 0,
      downloadedNoteBatches: summary.downloadedBatches,
      appliedNoteChanges: summary.appliedChanges
    });
    updateDriveAccountDisplay(account,
      "دریافت انجام شد · " + fa.format(state.notes.length) + " یادداشت · " +
      fa.format(summary.knownBatches ?? 0) + " بسته معتبر · " +
      fa.format(summary.pendingBatches ?? summary.downloadedBatches ?? 0) + " بسته در صف دریافت · " +
      fa.format(summary.localDeviceBatches ?? 0) + " بسته همین دستگاه · " +
      fa.format(summary.acknowledgedBatches ?? 0) + " بسته قبلاً تأییدشده · " +
      fa.format(summary.downloadedBatches ?? 0) + " دانلود · " +
      fa.format(summary.ignoredChanges ?? 0) + " تغییر نادیده‌گرفته‌شده · " +
      fa.format(summary.appliedChanges) + " تغییر دریافت · ارسال موقتاً متوقف است · " +
      fa.format(totalSeconds) + " ثانیه");
    if (!quiet) {
      showToast("دریافت " + fa.format(summary.appliedChanges) +
        " تغییر انجام شد. تغییرات جدید وب در همگام‌سازی بعدی قابل ارسال هستند.");
    }
    return summary;
  }

  function updateDriveButton() {
    const button = $("driveConnect");
    const bound = driveAccountBinding.getBoundFingerprint();
    button.textContent = bound ? "☁ اتصال دوباره به گوگل درایو" : "☁ اتصال به گوگل درایو";
  }
  async function loadDriveVault({ silent = false, forceAccountSelection = false } = {}) {
    let stage = "آماده‌سازی اتصال";
    try {
      if (!GOOGLE_CLIENT_ID) throw new Error("شناسه OAuth وب در drive-config.js تنظیم نشده است.");
      stage = "دریافت و اعتبارسنجی حساب گوگل";
      const account = await GoogleDrive.connectGoogleDrive(
        GOOGLE_CLIENT_ID,
        GOOGLE_DRIVE_SCOPES,
        { prompt: forceAccountSelection ? "select_account" : "", reuseSession: !forceAccountSelection, allowInteractive: !silent }
      );
      const previousFingerprint = driveAccountBinding.getBoundFingerprint();
      if(previousFingerprint && !localStorage.getItem(LEGACY_SYNC_OWNER_KEY)) {
        localStorage.setItem(LEGACY_SYNC_OWNER_KEY,previousFingerprint);
      }
      driveAccountFingerprint = account.accountFingerprint;
      const scopedVaultKey = ACCOUNT_VAULT_PREFIX+driveAccountFingerprint;
      if(!localStorage.getItem(scopedVaultKey) && previousFingerprint === driveAccountFingerprint) {
        const legacyVault = localStorage.getItem(VAULT_STORAGE_KEY);
        if(legacyVault) localStorage.setItem(scopedVaultKey,legacyVault);
        const legacyModified = localStorage.getItem(DRIVE_SNAPSHOT_MODIFIED_KEY);
        if(legacyModified) localStorage.setItem(ACCOUNT_MODIFIED_PREFIX+driveAccountFingerprint,legacyModified);
      }
      const accountVault = await VaultLocalStore.getEncryptedVault(driveAccountFingerprint) ||
        localStorage.getItem(scopedVaultKey);
      if(accountVault) {
        await VaultLocalStore.putEncryptedVault(driveAccountFingerprint, accountVault);
        localStorage.setItem(scopedVaultKey, accountVault);
        localStorage.setItem(VAULT_STORAGE_KEY, accountVault);
      } else {
        localStorage.removeItem(VAULT_STORAGE_KEY);
      }
      const accountModified = localStorage.getItem(ACCOUNT_MODIFIED_PREFIX+driveAccountFingerprint);
      if(accountModified) localStorage.setItem(DRIVE_SNAPSHOT_MODIFIED_KEY,accountModified);
      else localStorage.removeItem(DRIVE_SNAPSHOT_MODIFIED_KEY);
      updateDriveAccountDisplay(account, "حساب گوگل تأیید شد · در حال خواندن یادداشت‌ها…");
      // This is only a candidate until the user successfully unlocks the vault.
      // A stale or previously failed binding must not block account recovery.
      driveAccountBinding.stage(account.accountFingerprint);
      stage = "پیدا کردن پوشه NoteNest در Google Drive";
      const rootFolder = await GoogleDrive.findNoteNestFolder();
      if (!rootFolder) throw new Error("پوشهٔ NoteNest در ریشهٔ گوگل‌درایو پیدا نشد. اتصال انجام نشد و می‌توانی بعداً دوباره تلاش کنی.");
      driveFolderId = rootFolder.id;
      stage = "خواندن فهرست فایل‌های پوشه NoteNest";
      driveFiles = await GoogleDrive.listNoteNestFiles(driveFolderId);
      const namedVaultFiles = driveFiles.filter(file => file.name === "vault-v1.json");
      const vaultFile = namedVaultFiles.find(file => file.mimeType === "application/json");
      if (!vaultFile) {
        if (namedVaultFiles.length) {
          const types = [...new Set(namedVaultFiles.map(file => file.mimeType || "نوع نامشخص"))].join("، ");
          throw new Error("فایل vault-v1.json پیدا شد، اما نوع آن application/json نیست (" + types + "). برای جلوگیری از خواندن فایل اشتباه، اتصال متوقف شد.");
        }
        throw new Error("فایل vault-v1.json در پوشهٔ NoteNest پیدا نشد. هنوز خزانه‌ای برای نمایش پیدا نشده است.");
      }
      driveSnapshotModifiedTime = vaultFile.modifiedTime || null;
      stage = "دانلود فایل رمزگذاری‌شده خزانه";
      const vaultBytes = new Uint8Array(await GoogleDrive.downloadEncryptedFile(vaultFile.id));
      stage = "بررسی ساختار فایل خزانه";
      const vaultText = new TextDecoder("utf-8", { fatal: true }).decode(vaultBytes);
      if (!vaultText.trimStart().startsWith("{")) {
        throw new Error("محتوای فایل vault-v1.json دادهٔ JSON معتبر نیست؛ به‌جای سند رمزگذاری‌شده، پاسخ دیگری دریافت شد. هیچ تغییری در Google Drive انجام نشده است.");
      }
      let downloadedEnvelope;
      try {
        downloadedEnvelope = JSON.parse(vaultText);
      } catch {
        throw new Error("ساختار فایل vault-v1.json خراب یا ناقص است؛ فایل بدون تغییر باقی ماند.");
      }
      VaultCrypto.validateEnvelope(downloadedEnvelope);
      pendingSetup = downloadedEnvelope;
      pendingSnapshotDocumentText = vaultText;
      $("driveConnect").hidden = true;
      $("vaultGateTitle").textContent = "باز کردن یادداشت‌های Drive";
      $("vaultGateDescription").textContent = driveFiles.filter(f => f.name.startsWith("notenest-sync-v1-")).length +
        " بستهٔ همگام‌سازی پیدا شد.";
      let sessionKey = null;
      stage = "بازیابی نشست رمزگشایی قبلی";
      try {
        sessionKey = await SessionVault.restoreSessionVaultKey(driveAccountFingerprint);
      } catch {
        await SessionVault.clearSessionVaultKey(driveAccountFingerprint);
      }
      if (sessionKey) {
        try {
          stage = "باز کردن خزانه و بازیابی بسته‌های همگام‌سازی";
          await openVaultWithKey(sessionKey);
          showToast("نشست قبلی بازیابی شد؛ نیازی به ورود دوباره نیست.");
          return;
        } catch {
          await SessionVault.clearSessionVaultKey(driveAccountFingerprint);
          showUnlock();
          gateError("بازیابی نشست قبلی ناموفق بود؛ دوباره رمز خزانه را وارد کن.");
        }
      } else {
        showUnlock();
      }
    } catch (error) {
      const detail = error?.message || "خطای نامشخص";
      const diagnostic = "اتصال در مرحلهٔ «" + stage + "» متوقف شد.\n" + detail;
      gateError(diagnostic);
      throw new Error(diagnostic);
    }
  }
  $("changeDriveAccount").addEventListener("click", async () => {
    if(!window.confirm("حساب گوگل عوض شود؟ نسخهٔ رمزگذاری‌شدهٔ حساب فعلی حفظ می‌شود و برای حساب جدید باید خزانهٔ همان حساب را باز کنی.")) return;
    if(!$("editorBackdrop").hidden && !closeEditor()) return;
    const button=$("changeDriveAccount");
    button.disabled=true;
    try {
      const previousFingerprint=driveAccountFingerprint || driveAccountBinding.getBoundFingerprint();
      if(!previousFingerprint || !vaultKey) throw new Error("حساب یا خزانهٔ فعلی برای تغییر امن حساب آماده نیست.");

      // saveQueue resolves false on persistence errors; never switch accounts
      // after a failed save. Re-encrypt the latest committed in-memory snapshot
      // under the old fingerprint before removing its active binding.
      const queuedSaveResult=await saveQueue;
      if(queuedSaveResult===false) throw new Error("آخرین ذخیرهٔ یادداشت‌ها ناموفق بود؛ حساب عوض نشد. ابتدا خطای ذخیره را برطرف و دوباره تلاش کن.");
      await writeEncryptedVault();
      const encrypted=await VaultLocalStore.getEncryptedVault(previousFingerprint);
      if(!encrypted) throw new Error("نسخهٔ رمزگذاری‌شدهٔ حساب فعلی تأیید نشد؛ برای جلوگیری از گم‌شدن اطلاعات، تغییر حساب متوقف شد.");
      localStorage.setItem(ACCOUNT_VAULT_PREFIX+previousFingerprint,encrypted);
      const modified=localStorage.getItem(DRIVE_SNAPSHOT_MODIFIED_KEY);
      if(modified) localStorage.setItem(ACCOUNT_MODIFIED_PREFIX+previousFingerprint,modified);

      // Clear only the old account's device-unlock key. Account-scoped encrypted
      // vaults, Tasks, Password Manager data and sync cursors are retained.
      await SessionVault.clearSessionVaultKey(previousFingerprint);
      readOnlyMode=true;
      tasksController?.clear();
      passwordManagerController?.lock();
      vaultKey?.fill(0); vaultKey=null;
      passwordWrappedKey=null; recoveryWrappedKey=null; pendingSetup=null;
      pendingSnapshotDocumentText=null; driveFiles=[]; driveFolderId=null;
      driveSnapshotModifiedTime=null; driveAccountFingerprint=null; activeDriveAccount=null;
      state.notes=[]; state.folders=[]; state.activeId=null; state.folderId=null; state.filter="all"; state.activeModule="notes"; state.dirty=false;
      expandedFolderIds.clear();
      $("searchInput").value=""; $("noteTitle").value=""; $("noteContent").value="";
      $("noteFolder").replaceChildren(); $("notesGrid").replaceChildren(); $("folderList").replaceChildren(); $("notesFolderList").replaceChildren();
      $("editorBackdrop").hidden=true; document.body.classList.remove("editor-open");
      if($("folderPickerDialog").open) $("folderPickerDialog").close();
      editorDraft=null; editorIsNew=false; isViewingNote=false; pendingFolderParentId=null;
      setActiveModule("notes");
      GoogleDrive.disconnectGoogleDrive();
      driveAccountBinding.discard();
      localStorage.removeItem(DRIVE_ACCOUNT_KEY);
      localStorage.removeItem(DRIVE_ACCOUNT_INFO_KEY);
      localStorage.removeItem(VAULT_STORAGE_KEY);
      localStorage.removeItem(DRIVE_SNAPSHOT_MODIFIED_KEY);
      $("appLockGate").hidden=true;
      document.querySelector(".app-shell").inert=false;
      document.querySelector(".app-shell").hidden=true;
      $("vaultGate").hidden=false;
      updateDriveAccountDisplay(null,"در انتظار انتخاب حساب جدید");
      $("vaultUnlockForm").hidden=true;
      $("vaultSetupForm").hidden=true;
      $("vaultRecoveryStep").hidden=true;
      $("vaultError").hidden=true;
      $("driveConnect").hidden=false;
      $("driveConnect").disabled=false;
      $("driveConnect").textContent="انتخاب حساب گوگل";
      $("vaultGateTitle").textContent="تغییر حساب گوگل";
      $("vaultGateDescription").textContent="حساب جدید را انتخاب کن؛ اطلاعات حساب قبلی به حساب جدید منتقل نمی‌شود.";
      await loadDriveVault({silent:false,forceAccountSelection:true});
      if(!$("vaultUnlockForm").hidden) showToast("حساب جدید متصل شد؛ رمز خزانهٔ همان حساب را وارد کن.");
    } catch(error) {
      gateError(error?.message || "تغییر حساب گوگل انجام نشد.");
      $("driveConnect").hidden=false;
      $("driveConnect").disabled=false;
    } finally {
      button.disabled=false;
    }
  });

 $("driveDetailsToggle").addEventListener("click", () => {
    const details = $("driveSyncDetails");
    const expanded = $("driveDetailsToggle").getAttribute("aria-expanded") === "true";
    details.hidden = expanded;
    $("driveDetailsToggle").setAttribute("aria-expanded", String(!expanded));
    $("driveDetailsToggle").setAttribute("aria-label", expanded ? "نمایش جزئیات همگام‌سازی" : "بستن جزئیات همگام‌سازی");
  });

 $("refreshDrive").addEventListener("click", async () => {
    const button = $("refreshDrive");
    button.disabled = true;
    button.classList.add("is-loading");
    setDriveSyncStatus("در حال دریافت تغییرات از Google Drive…");
    try {
      await refreshDriveData({ silent: false });
    } catch (error) {
      setDriveSyncStatus("اتصال تازه‌سازی ناموفق بود · نسخهٔ محلی حفظ شد");
      showToast(error?.message || "تازه‌سازی از Google Drive ناموفق بود.");
    } finally {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
  });

  $("driveConnect").addEventListener("click", async () => {
    const button = $("driveConnect");
    // Loading Google Identity asynchronously inside the OAuth click loses
    // the browser's user-activation grant and can silently block the popup.
    // Retry loading on this click, then ask for a second click to start OAuth.
    if (!window.google?.accounts?.oauth2) {
      button.disabled = true;
      button.textContent = "در حال بارگذاری سرویس ورود گوگل…";
      $("vaultError").hidden = true;
      try {
        await GoogleDrive.prepareGoogleIdentity();
        button.textContent = "سرویس آماده است؛ برای انتخاب حساب دوباره بزن";
        gateError("سرویس ورود گوگل آماده شد. یک‌بار دیگر «اتصال به گوگل‌درایو» را بزن تا پنجره انتخاب حساب باز شود.");
      } catch (error) {
        button.textContent = "تلاش دوباره برای بارگذاری ورود گوگل";
        gateError(error?.message || "بارگذاری سرویس ورود گوگل ناموفق بود.");
      } finally {
        button.disabled = false;
      }
      return;
    }

    button.disabled = true;
    $("vaultError").hidden = true;
    try {
      await loadDriveVault({ silent: false });
      if (!$("vaultUnlockForm").hidden) showToast("اتصال برقرار شد؛ خزانه آمادهٔ بازشدن است.");
    } catch (error) {
      gateError(error?.message || "اتصال به گوگل‌درایو ناموفق بود.");
      updateDriveButton();
    } finally {
      button.disabled = false;
    }
  });
  updateDriveButton();
  $("newNote").hidden=true;$("topNewNote").hidden=true;$("emptyNewNote").hidden=true;$("addFolder").hidden=true;$("favoriteNote").hidden=true;$("deleteNote").hidden=true;$("noteTitle").readOnly=true;$("noteContent").readOnly=true;$("noteFolder").disabled=true;

  bootstrap();
})();