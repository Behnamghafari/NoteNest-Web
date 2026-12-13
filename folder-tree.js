function sortFolder(a,b){return String(a.name||"").localeCompare(String(b.name||""),"fa")||String(a.id).localeCompare(String(b.id));}
export function buildFolderTree(folders){
 if(!Array.isArray(folders))throw new TypeError("Folders must be an array.");
 const byId=new Map(folders.filter(f=>f&&typeof f.id==="string").map(f=>[f.id,f]));
 const children=new Map(),roots=[];
 for(const folder of byId.values()){
  const parentId=folder.parentSyncId??null;
  if(parentId&&parentId!==folder.id&&byId.has(parentId)){
   if(!children.has(parentId))children.set(parentId,[]);
   children.get(parentId).push(folder);
  }else roots.push(folder);
 }
 roots.sort(sortFolder);for(const list of children.values())list.sort(sortFolder);
 const output=[],visited=new Set();
 function visit(folder,depth){if(visited.has(folder.id))return;visited.add(folder.id);output.push({folder,depth});for(const child of children.get(folder.id)||[])visit(child,depth+1);}
 for(const root of roots)visit(root,0);
 for(const folder of [...byId.values()].sort(sortFolder))visit(folder,0);
 return output;
}
export function getFolderPath(folderId,folders){
 if(typeof folderId!=="string"||!Array.isArray(folders))return "";
 const byId=new Map(folders.filter(f=>f&&typeof f.id==="string").map(f=>[f.id,f]));
 const names=[],seen=new Set();let current=byId.get(folderId);
 while(current&&!seen.has(current.id)){seen.add(current.id);names.unshift(String(current.name||"پوشه"));current=current.parentSyncId?byId.get(current.parentSyncId):null;}
 return names.join(" / ");
}
