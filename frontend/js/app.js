import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyDc96h719OAZbHdLb6ox8I7BYQEx13lHzI",
  authDomain: "codebihin-ops.firebaseapp.com",
  projectId: "codebihin-ops",
  storageBucket: "codebihin-ops.firebasestorage.app",
  messagingSenderId: "883893719184",
  appId: "1:883893719184:web:6c9b0db8b3bd54c8104815"
};
const API = "https://api.ops.codebihin.in";
const auth = getAuth(initializeApp(firebaseConfig));
const $ = (id) => document.getElementById(id);
let currentUser = null;
let currentFolderId = null;
let folderStack = [];
let allItems = [];
let busy = false;
let searchMode = false;

$("year").textContent = new Date().getFullYear();
function toast(text, error=false) {
  const el=$("toast"); el.textContent=text; el.classList.toggle("error",error); el.classList.add("show");
  clearTimeout(toast.timer); toast.timer=setTimeout(()=>el.classList.remove("show"),3500);
}
function message(text,error=false){$("auth-message").textContent=text;$("auth-message").dataset.type=error?"error":"info";}
async function api(path, options={}) {
  const token=await currentUser.getIdToken();
  const headers={...(options.headers||{}),Authorization:`Bearer ${token}`};
  const response=await fetch(API+path,{...options,headers});
  const type=response.headers.get("content-type")||"";
  if(!response.ok){let body={};if(type.includes("json"))body=await response.json();throw new Error(body.error||"Request failed. Please try again.");}
  return type.includes("json")?response.json():response;
}
async function verify(user){const result=await api("/api/auth/me");return result.admin;}
async function refreshDriveConnection(){
  const button=$("drive-connect-button");
  if(!button)return;
  try{
    const status=await api("/api/google/oauth/status");
    if(status.connected){
      button.textContent="Drive connected";
      button.title="Connected Google account: "+(status.account||"Central account");
      button.classList.add("connected");
    }else{
      button.textContent="Connect Google Drive";
      button.title="Connect the central CodeBihin Google account";
      button.classList.remove("connected");
    }
  }catch(error){
    button.textContent="Connect Google Drive";
    button.classList.remove("connected");
  }
}
function showLogin(){ $("login-view").hidden=false;$("drive-view").hidden=true; }
function showDrive(admin){
  $("login-view").hidden=true;$("drive-view").hidden=false;
  $("drive-user-email").textContent=admin.email||currentUser.email||"Administrator";
  $("drive-user-role").textContent=(admin.role||"admin").replaceAll("_"," ");
  folderStack=[];currentFolderId=null;refreshDriveConnection();loadFolder(null,"CodeBihin Drive CBD");
}
async function loadFolder(folderId,name){
  currentFolderId=folderId;
  if($("current-folder-name"))$("current-folder-name").textContent=name||"CodeBihin Drive CBD";
  $("drive-list").innerHTML='<div class="loading-state">Loading items…</div>';
  $("drive-empty").hidden=true;$("drive-error").hidden=true;
  try{
    const query=folderId?"?folderId="+encodeURIComponent(folderId):"";
    searchMode=false;
    const result=await api("/api/drive/items"+query);
    allItems=result.items||[];renderItems();
    renderBreadcrumbs();
  }catch(error){
    $("drive-list").innerHTML="";$("drive-empty").hidden=true;$("drive-error").hidden=false;
    $("drive-error").textContent=error.message;
    $("item-count").textContent="Unable to load";
  }
}
function renderBreadcrumbs(){
  const nav=$("breadcrumbs");nav.innerHTML="";
  const root=document.createElement("button");root.type="button";root.textContent="My Drive";
  root.addEventListener("click",()=>{folderStack=[];searchMode=false;loadFolder(null,"CodeBihin Drive CBD");});
  nav.append(root);
  folderStack.forEach((crumb,index)=>{
    const sep=document.createElement("span");sep.textContent="›";nav.append(sep);
    if(index<folderStack.length-1){
      const button=document.createElement("button");button.type="button";button.textContent=crumb.name;
      button.addEventListener("click",()=>{folderStack=folderStack.slice(0,index+1);loadFolder(crumb.id,crumb.name);});
      nav.append(button);
    }else{
      const current=document.createElement("strong");current.id="current-folder-name";current.textContent=searchMode?"Search results":crumb.name;nav.append(current);
    }
  });
  if(folderStack.length===0){
    const sep=document.createElement("span");sep.textContent="›";nav.append(sep);
    const current=document.createElement("strong");current.id="current-folder-name";current.textContent=searchMode?"Search results":"CodeBihin Drive CBD";nav.append(current);
  }
}
function renderItems(){
  const term=searchMode?"":$("drive-search").value.trim().toLowerCase();
  const items=allItems.filter(item=>item.name.toLowerCase().includes(term));
  const folders=items.filter(item=>item.mimeType==="application/vnd.google-apps.folder");
  const files=items.filter(item=>item.mimeType!=="application/vnd.google-apps.folder");
  $("item-count").textContent=`${items.length} item${items.length===1?"":"s"}`;
  const list=$("drive-list");list.innerHTML="";
  [...folders,...files].forEach(item=>{
    const folder=item.mimeType==="application/vnd.google-apps.folder";
    const row=document.createElement("div");row.className="file-row";
    const primary=document.createElement("div");primary.className="file-primary";
    const icon=document.createElement("div");icon.className="file-icon "+(folder?"folder":"file");icon.textContent=folder?"▰":fileGlyph(item.mimeType);
    const name=document.createElement("button");name.className="file-name";name.type="button";name.textContent=item.name;
    primary.append(icon,name);
    const owner=document.createElement("span");owner.className="file-owner";const ownerName=item.owners?.[0]?.displayName||item.owners?.[0]?.emailAddress||"CodeBihin";
    owner.innerHTML='<span class="owner-mark"></span>';owner.querySelector(".owner-mark").textContent=ownerName.slice(0,1).toUpperCase();owner.append(document.createTextNode(ownerName));
    const date=document.createElement("span");date.className="file-date";date.textContent=item.modifiedTime?new Date(item.modifiedTime).toLocaleDateString():"—";
    const meta=document.createElement("span");meta.className="file-meta";meta.textContent=folder?"—":formatSize(item.size);
    const actions=document.createElement("div");actions.className="file-actions";
    if(!folder){
      const preview=document.createElement("button");preview.type="button";preview.textContent="Preview";preview.addEventListener("click",()=>previewFile(item));actions.append(preview);
      const down=document.createElement("button");down.type="button";down.textContent="↓";down.title="Download";down.addEventListener("click",()=>downloadFile(item));actions.append(down);
    }
    if(folder)name.addEventListener("click",()=>{folderStack.push({name:item.name,id:item.id});$("drive-search").value="";loadFolder(item.id,item.name);});
    else name.addEventListener("click",()=>previewFile(item));
    row.append(primary,owner,date,meta,actions);list.append(row);
  });
  $("drive-empty").hidden=items.length!==0;
}
function fileGlyph(type=""){if(type.includes("pdf"))return"PDF";if(type.startsWith("image/"))return"▧";if(type.startsWith("video/"))return"▶";if(type.includes("spreadsheet"))return"XLS";if(type.includes("document"))return"DOC";return"FILE";}
function formatSize(bytes){if(!bytes)return"—";const n=Number(bytes);if(n<1024)return n+" B";if(n<1048576)return(n/1024).toFixed(1)+" KB";return(n/1048576).toFixed(1)+" MB";}
$("login-form").addEventListener("submit",async event=>{
  event.preventDefault();const button=$("login-button");button.disabled=true;button.textContent="Verifying…";message("Signing in and checking administrator access…");
  try{const credential=await signInWithEmailAndPassword(auth,$("email").value.trim(),$("password").value);currentUser=credential.user;const admin=await verify(currentUser);showDrive(admin);}
  catch(error){if(auth.currentUser)await signOut(auth);currentUser=null;message(error.message||"Sign-in failed.",true);}
  finally{button.disabled=false;button.innerHTML='Sign in securely <span>→</span>';}
});
$("drive-connect-button").addEventListener("click",async()=>{
  const button=$("drive-connect-button");button.disabled=true;button.textContent="Connecting…";
  try{
    const result=await api("/api/google/oauth/start");
    if(!result.url)throw new Error("Google authorisation URL was not returned.");
    window.location.assign(result.url);
  }catch(error){toast(error.message,true);button.disabled=false;button.textContent="Connect Google Drive";}
});
$("logout-button").addEventListener("click",async()=>{await signOut(auth);currentUser=null;showLogin();message("You have signed out.");});
if(new URLSearchParams(window.location.search).get("drive")==="connected"){toast("Central Google Drive account connected.");history.replaceState({},document.title,window.location.pathname);}
onAuthStateChanged(auth,async user=>{
  if(!user){currentUser=null;showLogin();return;}
  currentUser=user;
  try{const admin=await verify(user);showDrive(admin);}
  catch(error){await signOut(auth);currentUser=null;showLogin();message("This account is not authorised or the Drive service is not ready.",true);}
});
$("new-button").addEventListener("click",()=>{$("new-menu").hidden=!$("new-menu").hidden;});
document.addEventListener("click",event=>{if(!event.target.closest("#new-button")&&!event.target.closest("#new-menu"))$("new-menu").hidden=true;});
$("new-folder-button").addEventListener("click",async()=>{
  $("new-menu").hidden=true;const name=prompt("Enter the new folder name:");if(!name||!name.trim())return;
  try{await api("/api/drive/folders",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:name.trim(),parentId:currentFolderId})});toast("Folder created.");await loadFolder(currentFolderId,$("current-folder-name").textContent);}
  catch(error){toast(error.message,true);}
});
$("upload-menu-button").addEventListener("click",()=>{$("new-menu").hidden=true;$("file-picker").click();});
$("file-picker").addEventListener("change",event=>uploadFiles([...event.target.files]));
async function uploadFiles(files){
  if(!files.length||busy)return;busy=true;
  for(let i=0;i<files.length;i++){
    const file=files[i];toast(`Uploading ${file.name} (${i+1}/${files.length})…`);
    const data=new FormData();data.append("file",file);if(currentFolderId)data.append("parentId",currentFolderId);
    try{await api("/api/drive/upload",{method:"POST",body:data});}
    catch(error){toast(`${file.name}: ${error.message}`,true);}
  }
  busy=false;$("file-picker").value="";await loadFolder(currentFolderId,$("current-folder-name").textContent);toast("Upload process finished.");
}
const drop=$("drop-zone");
["dragenter","dragover"].forEach(type=>drop.addEventListener(type,event=>{event.preventDefault();drop.classList.add("drag-active");}));
["dragleave","drop"].forEach(type=>drop.addEventListener(type,event=>{event.preventDefault();drop.classList.remove("drag-active");}));
drop.addEventListener("drop",event=>uploadFiles([...event.dataTransfer.files]));
$("refresh-button").addEventListener("click",()=>loadFolder(currentFolderId,$("current-folder-name").textContent));
$("sidebar-my-drive").addEventListener("click",()=>{folderStack=[];loadFolder(null,"My Drive");});
$("drive-search-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const term=$("drive-search").value.trim();
  if(term.length<2){toast("Enter at least 2 characters to search.",true);return;}
  $("drive-list").innerHTML='<div class="loading-state">Searching your CodeBihin Drive…</div>';
  $("drive-empty").hidden=true;$("drive-error").hidden=true;
  try{
    const result=await api("/api/drive/search?q="+encodeURIComponent(term));
    searchMode=true;allItems=result.items||[];
    $("current-folder-name").textContent="Search results";
    $("item-count").textContent=allItems.length+" result"+(allItems.length===1?"":"s");
    renderItems();renderBreadcrumbs();
    if(!allItems.length){$("drive-empty").hidden=false;$("drive-empty").querySelector("strong").textContent="No matching files or folders";$("drive-empty").querySelector("p").textContent="Try another search term.";}
  }catch(error){$("drive-error").hidden=false;$("drive-error").textContent=error.message;$("drive-list").innerHTML="";}
});
$("drive-search").addEventListener("input",()=>{if(!$("drive-search").value.trim()&&searchMode){searchMode=false;loadFolder(currentFolderId,"CodeBihin Drive CBD");}});
async function getFileBlob(item){const response=await api(`/api/drive/files/${encodeURIComponent(item.id)}/preview`);return response.blob();}
async function previewFile(item){
  try{const blob=await getFileBlob(item);const url=URL.createObjectURL(blob);$("preview-title").textContent=item.name;const body=$("preview-body");body.innerHTML="";
    if(blob.type.startsWith("image/")){const img=document.createElement("img");img.src=url;img.alt=item.name;body.append(img);}
    else if(blob.type==="application/pdf"){const frame=document.createElement("iframe");frame.src=url;body.append(frame);}
    else if(blob.type.startsWith("text/")){const pre=document.createElement("pre");pre.textContent=await blob.text();body.append(pre);}
    else{const note=document.createElement("p");note.textContent="Preview is not available for this file type. Use Download to open it.";body.append(note);const link=document.createElement("a");link.href=url;link.download=item.name;link.textContent="Download file";body.append(link);}
    $("preview-modal").hidden=false;$("preview-modal").dataset.url=url;
  }catch(error){toast(error.message,true);}
}
async function downloadFile(item){
  try{const blob=await getFileBlob(item);const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=item.name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
  catch(error){toast(error.message,true);}
}
function closePreview(){const url=$("preview-modal").dataset.url;if(url)URL.revokeObjectURL(url);$("preview-modal").hidden=true;$("preview-body").innerHTML="";}
$("preview-close").addEventListener("click",closePreview);
$("preview-modal").addEventListener("click",event=>{if(event.target===$("preview-modal"))closePreview();});
