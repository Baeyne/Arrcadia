const requests = [
  {id:"r1",title:"The Bear",meta:"TV Series · Season 3",requester:"morgan",date:"12 min ago",poster:"bear",kind:"Series"},
  {id:"r2",title:"Dune: Part Two",meta:"Movie · 2024 · 166 min",requester:"alex",date:"48 min ago",poster:"dune",kind:"Movie"},
  {id:"r3",title:"Arcane",meta:"TV Series · Season 2",requester:"jules",date:"2 hours ago",poster:"arcane",kind:"Series"}
];
const library = [
  {title:"The Bear",kind:"series",year:"2022",detail:"3 seasons · 28 episodes",quality:"4K · HDR",poster:"bear",art:"art-bear"},
  {title:"Dune: Part Two",kind:"movies",year:"2024",detail:"166 min · Watched",quality:"4K · HDR10",poster:"dune",art:"art-dune"},
  {title:"Severance",kind:"series",year:"2022",detail:"2 seasons · 19 episodes",quality:"4K · DV",poster:"severance",art:"art-severance"},
  {title:"Arcane",kind:"series",year:"2021",detail:"2 seasons · 18 episodes",quality:"1080p · WEB-DL",poster:"arcane",art:"art-arcane"},
  {title:"Andor",kind:"series",year:"2022",detail:"2 seasons · 24 episodes",quality:"4K · HDR",poster:"andor",art:"art-andor"}
];
const sampleEpisodes = {
  "The Bear":["S03E04 · Violet","S03E03 · Doors","S03E02 · Next"],
  "Severance":["S02E01 · Hello, Ms. Cobel","S01E09 · The We We Are"],
  "Arcane":["S02E01 · Heavy Is the Crown","S01E09 · The Monster You Created"],
  "Andor":["S02E03 · Harvest","S01E12 · Rix Road"]
};
const sampleSeasons = {
  "The Bear":["Season 3","Season 2","Season 1"],
  "Severance":["Season 2","Season 1"],
  "Arcane":["Season 2","Season 1"],
  "Andor":["Season 2","Season 1"]
};
const services = [
  {id:"sonarr",name:"Sonarr",logo:"S",className:"sonarr",description:"TV series management",url:"http://sonarr.local:8989",status:"Operational",state:"good",latency:"42 ms"},
  {id:"radarr",name:"Radarr",logo:"R",className:"radarr",description:"Movie management",url:"http://radarr.local:7878",status:"Operational",state:"good",latency:"38 ms"},
  {id:"seerr",name:"Seerr",logo:"S",className:"seerr",description:"Media requests",url:"http://seerr.local:5055",status:"Operational",state:"good",latency:"56 ms"},
  {id:"sabnzbd",name:"SABnzbd",logo:"S",className:"sab",description:"Usenet downloads",url:"http://sabnzbd.local:8080",status:"Operational",state:"good",latency:"12 ms"},
  {id:"qbittorrent",name:"qBittorrent",logo:"q",className:"qbit",description:"Torrent downloads",url:"http://qbittorrent.local:8081",status:"Operational",state:"good",latency:"19 ms"},
  {id:"crafty",name:"Crafty",logo:"C",className:"crafty",description:"Minecraft server manager",url:"http://crafty.local:8443",status:"Attention",state:"warn",latency:"—"}
];
const downloads = [
  {title:"The Bear",detail:"S03E04 · Violet",client:"SABnzbd",logo:"TV",art:"mini-blue",progress:72,eta:"4 min",state:"Downloading"},
  {title:"Dune: Part Two",detail:"2024 · 2160p WEB-DL",client:"qBittorrent",logo:"MV",art:"mini-orange",progress:34,eta:"18 min",state:"Downloading"},
  {title:"Severance",detail:"S02E01 · Hello, Ms. Cobel",client:"SABnzbd",logo:"TV",art:"mini-red",progress:100,eta:"Done",state:"Importing"},
  {title:"Andor",detail:"S02E03 · Harvest",client:"qBittorrent",logo:"TV",art:"mini-blue",progress:18,eta:"32 min",state:"Downloading"}
];
let activeFilter = "pending";
let libraryFilter = "all";
let currentAction = null;
let paused = false;
let toastTimer;

function poster(label, style){return `<div class="poster ${style}"><span>${label}</span></div>`}
function requestMarkup(item, full=false){
  return `<div class="request-row" data-request="${item.id}" data-title="${item.title.toLowerCase()}">${poster(item.kind === "Movie" ? "FILM" : "SERIES",item.poster)}<div class="request-info"><div class="request-title">${item.title}</div><div class="request-meta">${item.meta}<span class="bullet">·</span><span class="requester">@${item.requester}</span></div></div>${full?`<div class="request-user">Requested by ${item.requester}<small>${item.date}</small></div>`:""}<div class="request-actions"><button class="small-action approve-action" data-id="${item.id}">Approve</button><button class="small-action deny deny-action" data-id="${item.id}">✕</button></div></div>`;
}
function renderRequests(){
  const all = document.querySelectorAll(".request-row");
  all.forEach(row=>row.remove());
  const visible = activeFilter === "approved" ? [] : requests;
  document.getElementById("overview-request-list").innerHTML=visible.slice(0,3).map(r=>requestMarkup(r)).join("")||`<div class="empty-state">No new requests. You’re all caught up.</div>`;
  document.getElementById("full-request-list").innerHTML=visible.map(r=>requestMarkup(r,true)).join("")||`<div class="empty-state">No ${activeFilter==="approved"?"approved":"pending"} requests in this demo.</div>`;
  const count = requests.length;
  document.getElementById("request-nav-count").textContent=count;
  document.querySelectorAll(".count-pill,.button-count").forEach(el=>el.textContent=count);
}
function renderLibrary(filter=libraryFilter, search=""){
  libraryFilter=filter;
  const items=library.filter(item=>(filter==="all"||item.kind===filter)&&item.title.toLowerCase().includes(search.toLowerCase()));
  document.getElementById("library-grid").innerHTML=items.map((item,index)=>`<article class="library-card"><div class="library-art ${item.art}"><span class="art-title">${item.title}</span><span class="library-type">${item.kind==="series"?"SERIES":"MOVIE"}</span></div><div class="library-details"><b>${item.title}</b><small>${item.year} · ${item.detail}</small><span class="quality">${item.quality}</span></div><div class="library-card-actions"><button class="small-action fix-action" data-index="${index}" data-title="${item.title}">↻ Fix</button><button class="small-action deny remove-action" data-title="${item.title}">Remove</button></div></article>`).join("")||`<div class="empty-state">No matching titles in your library.</div>`;
}
function downloadRows(items){
  return `<div class="table-head"><span>NAME</span><span>CLIENT</span><span>PROGRESS</span><span>ETA</span><span>STATUS</span><span></span></div>`+items.map(d=>`<div class="download-row"><span class="media-name"><span class="media-mini ${d.art}">${d.logo}</span><span><b>${d.title}</b><small>${d.detail}</small></span></span><span class="client-label"><i class="client-dot ${d.client==="SABnzbd"?"sab-dot":"qbit-dot"}"></i>${d.client}</span><span class="progress-cell"><span class="progress-track ${d.client==="qBittorrent"?"purple-track":""}"><i style="width:${d.progress}%"></i></span><small>${d.progress}%</small></span><span class="mono">${d.eta}</span><span class="status-label ${d.state==="Importing"?"importing":""}">${d.state}</span><button class="row-menu download-menu" aria-label="Download actions" data-title="${d.title}">···</button></div>`).join("");
}
function renderServices(){
  document.getElementById("service-card-grid").innerHTML=services.map(s=>`<article class="service-card"><div class="service-card-top"><span class="service-logo ${s.className}">${s.logo}</span><span><b>${s.name}</b><small>${s.description}</small></span><span class="service-card-state ${s.state==="warn"?"warn-state":""}"><i class="status-dot ${s.state}"></i>${s.status}</span></div><div class="service-card-url">${s.url}</div><div class="service-card-bottom"><span>Demo status · ${s.latency}</span><button data-view="settings">Configure →</button></div></article>`).join("");
}
async function renderConnections(){
  const form=document.getElementById("connection-form");
  form.innerHTML=`<div class="empty-state">Loading encrypted service settings…</div>`;
  try{
    const result=await apiRequest("/api/services");
    form.innerHTML=services.map(service=>{
      const saved=result.services.find(item=>item.id===service.id);
      const savedPlaceholder=saved&&saved.configured?"Saved — leave empty to keep current":"Not saved";
      const credentialField=service.id==="qbittorrent"
        ?`<div class="credential-pair"><div class="field"><label for="username-${service.id}">WEB UI USERNAME</label><input id="username-${service.id}" autocomplete="username" placeholder="${savedPlaceholder}"></div><div class="field"><label for="secret-${service.id}">WEB UI PASSWORD</label><input id="secret-${service.id}" type="password" autocomplete="new-password" placeholder="${savedPlaceholder}"></div></div>`
        :`<div class="field"><label for="secret-${service.id}">${service.id==="crafty"?"API TOKEN":"API KEY"}</label><input id="secret-${service.id}" type="password" autocomplete="new-password" placeholder="${savedPlaceholder}"></div>`;
      return `<div class="connection-row" data-service-row="${service.id}"><div class="connection-name"><span class="service-logo ${service.className}">${service.logo}</span>${service.name}<small class="connection-state ${saved&&saved.configured?"configured":""}" id="connection-state-${service.id}">${saved&&saved.configured?"Saved encrypted":"Not configured"}</small></div><div class="field"><label for="url-${service.id}">SERVICE URL</label><input id="url-${service.id}" type="url" autocomplete="url" placeholder="${service.url}"></div>${credentialField}<div class="connection-actions"><button class="small-action save-service" data-service="${service.id}">Save</button><button class="small-action test-service" data-service="${service.id}" ${saved&&saved.configured?"":"disabled"}>Test</button><button class="small-action deny clear-service" data-service="${service.id}" ${saved&&saved.configured?"":"disabled"}>Clear</button></div></div>`;
    }).join("");
    result.services.forEach(saved=>{
      const input=document.getElementById(`url-${saved.id}`);
      if(input)input.value=saved.url;
    });
    const count=result.services.filter(item=>item.configured).length;
    document.getElementById("settings-message").textContent=`${count} of ${services.length} services configured. Secrets are never returned to the browser.`;
  }catch(error){
    form.innerHTML=`<div class="empty-state">Could not load connections: ${escapeHtml(error.message)}</div>`;
    document.getElementById("settings-message").textContent="Backend connection failed";
  }
}
function toast(message){const el=document.getElementById("toast");el.textContent=message;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),2600)}
function escapeHtml(value){
  return String(value).replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
}
async function apiRequest(url,options={}){
  let response;
  try{
    response=await fetch(url,{
      ...options,
      credentials:"same-origin",
      cache:"no-store",
      headers:{"Content-Type":"application/json",...(options.headers||{})}
    });
  }catch{
    throw new Error("Cannot reach Arrcadia backend.");
  }
  let result={};
  try{result=await response.json()}catch{}
  if(response.status===401){
    showAuth("login","Your session expired. Please sign in again.");
    throw new Error("Please sign in again.");
  }
  if(!response.ok)throw new Error(result.error||`Request failed (${response.status}).`);
  return result;
}
function showAuth(mode,message=""){
  const screen=document.getElementById("auth-screen");
  const form=document.getElementById("auth-form");
  const confirmField=document.getElementById("auth-confirm-field");
  const error=document.getElementById("auth-error");
  const unavailable=mode==="unavailable";
  screen.hidden=false;
  document.getElementById("app-shell").hidden=true;
  form.hidden=unavailable;
  confirmField.hidden=mode!=="setup";
  document.getElementById("auth-retry").hidden=!unavailable;
  document.getElementById("auth-eyebrow").textContent=unavailable?"BACKEND REQUIRED":"SECURE SERVER ACCESS";
  document.getElementById("auth-title").textContent=unavailable?"Backend unavailable":mode==="setup"?"Create your admin password":"Sign in";
  document.getElementById("auth-description").textContent=unavailable
    ?"Start the Arrcadia Docker service, then open its Tailscale address. Do not enter credentials on the static demo page."
    :mode==="setup"?"First run only. Set a strong password to protect this Arrcadia instance."
    :"Sign in to manage your home server dashboard.";
  document.getElementById("auth-password-label").textContent=mode==="setup"?"ADMIN PASSWORD":"PASSWORD";
  document.getElementById("auth-password").autocomplete=mode==="setup"?"new-password":"current-password";
  document.getElementById("auth-password").minLength=mode==="setup"?14:1;
  document.getElementById("auth-submit").textContent=mode==="setup"?"Create password":"Sign in";
  error.textContent=message;
  error.hidden=!message;
}
async function bootstrap(){
  try{
    const response=await fetch("/api/session",{credentials:"same-origin",cache:"no-store"});
    if(!response.ok)throw new Error("Backend health check failed.");
    const session=await response.json();
    if(session.authenticated){
      document.getElementById("auth-screen").hidden=true;
      document.getElementById("app-shell").hidden=false;
      return;
    }
    showAuth(session.setupRequired?"setup":"login");
  }catch{
    showAuth("unavailable");
  }
}
async function saveServiceConnection(id){
  const service=services.find(item=>item.id===id);
  const row=document.querySelector(`[data-service-row="${id}"]`);
  const payload={url:row.querySelector(`#url-${id}`).value.trim()};
  if(id==="qbittorrent"){
    payload.username=row.querySelector(`#username-${id}`).value;
    payload.password=row.querySelector(`#secret-${id}`).value;
  }else{
    payload.secret=row.querySelector(`#secret-${id}`).value;
  }
  try{
    await apiRequest(`/api/services/${id}`,{method:"PUT",body:JSON.stringify(payload)});
    toast(`${service.name} connection saved encrypted on the server.`);
    await renderConnections();
  }catch(error){toast(error.message);}
}
async function testServiceConnection(id){
  const service=services.find(item=>item.id===id);
  const button=document.querySelector(`.test-service[data-service="${id}"]`);
  button.disabled=true;
  button.textContent="Testing…";
  try{
    const result=await apiRequest(`/api/services/${id}/test`,{method:"POST",body:"{}"});
    toast(result.message);
  }catch(error){toast(error.message);}
  finally{
    if(document.querySelector(`[data-service-row="${id}"]`)){
      button.disabled=false;
      button.textContent="Test";
    }
  }
}
async function clearServiceConnection(id){
  const service=services.find(item=>item.id===id);
  if(!window.confirm(`Remove the saved URL and credentials for ${service.name}?`))return;
  try{
    await apiRequest(`/api/services/${id}`,{method:"DELETE",body:"{}"});
    toast(`${service.name} connection cleared.`);
    await renderConnections();
  }catch(error){toast(error.message);}
}
function showView(name){
  document.querySelectorAll(".view").forEach(el=>el.classList.toggle("active",el.id===`view-${name}`));
  document.querySelectorAll(".nav-item,.service-link").forEach(el=>el.classList.toggle("active",el.dataset.view===name));
  const title={overview:"Overview",requests:"Requests",library:"Library",downloads:"Downloads",services:"Services",settings:"Settings"}[name]||"Overview";
  document.getElementById("page-name").textContent=title;
  if(name==="settings")renderConnections();
  window.scrollTo({top:0,behavior:"smooth"});
}
function askAction(title,action){
  currentAction=action;
  const actionType=action.split(":")[0];
  const actionTarget=action.slice(actionType.length+1);
  const target=library.find(item=>item.title===actionTarget);
  const episodes=sampleEpisodes[actionTarget]||[];
  const isSeries=target&&target.kind==="series";
  document.getElementById("modal-title").textContent=title;
  document.getElementById("modal-copy").textContent=actionType==="fix"?(isSeries?"Choose one episode or a whole season. A live Sonarr connection would remove the selection and search for replacements. This demo does not contact Sonarr.":"A live Radarr connection would remove this movie and search for a replacement. This demo does not contact Radarr."):actionType==="approve"?"This request will be marked approved in this demo. No service will be contacted.":actionType==="deny"?"This request will be dismissed in this demo. No service will be contacted.":"This will remove the title from this demo library. Select the checkbox to also remove its files.";
  document.getElementById("fix-scope").style.display=actionType==="fix"&&isSeries?"flex":"none";
  const episodeRow=document.getElementById("episode-select-row");
  episodeRow.style.display=actionType==="fix"&&isSeries?"block":"none";
  document.getElementById("delete-files-label").textContent=actionType==="fix"&&isSeries?"Also delete selected episode/season files":"Also delete files from disk";
  if(actionType==="fix"&&isSeries){
    document.querySelector('input[name="fix-scope"][value="episode"]').checked=true;
    updateFixTarget(actionTarget);
  }
  document.getElementById("delete-files").checked=false;
  document.getElementById("delete-files-row").style.display=actionType==="remove"||actionType==="fix"?"flex":"none";
  document.getElementById("confirm-action").textContent=actionType==="fix"?"Fix & search":actionType==="approve"?"Approve":actionType==="deny"?"Dismiss":"Remove title";
  document.getElementById("confirm-dialog").showModal();
}
function updateFixTarget(title){
  const scope=document.querySelector('input[name="fix-scope"]:checked').value;
  const options=scope==="season"?sampleSeasons[title]||[]:sampleEpisodes[title]||[];
  document.getElementById("fix-target-label").textContent=scope==="season"?"SELECT SEASON":"SELECT EPISODE";
  document.getElementById("episode-select").innerHTML=options.map(option=>`<option>${option}</option>`).join("");
  document.getElementById("delete-files-label").textContent=scope==="season"?"Also delete files for this season":"Also delete this episode's file";
}
document.addEventListener("click",event=>{
  const viewButton=event.target.closest("[data-view]");
  if(viewButton){event.preventDefault();showView(viewButton.dataset.view);return}
  const approve=event.target.closest(".approve-action");
  if(approve){askAction("Approve this request?",`approve:${approve.dataset.id}`);return}
  const deny=event.target.closest(".deny-action");
  if(deny){askAction("Dismiss this request?",`deny:${deny.dataset.id}`);return}
  const fix=event.target.closest(".fix-action");
  if(fix){askAction(`Fix “${fix.dataset.title}”?`,`fix:${fix.dataset.title}`);return}
  const remove=event.target.closest(".remove-action");
  if(remove){askAction(`Remove “${remove.dataset.title}”?`,`remove:${remove.dataset.title}`);return}
  const save=event.target.closest(".save-service");
  if(save){saveServiceConnection(save.dataset.service);return}
  const test=event.target.closest(".test-service");
  if(test){testServiceConnection(test.dataset.service);return}
  const clear=event.target.closest(".clear-service");
  if(clear){clearServiceConnection(clear.dataset.service);return}
  const menu=event.target.closest(".download-menu");
  if(menu){toast(`Download actions for ${menu.dataset.title} are unavailable in demo mode.`)}
});
document.querySelectorAll(".nav-item,.service-link").forEach(el=>el.addEventListener("click",()=>showView(el.dataset.view)));
document.querySelectorAll(".filter-tab[data-filter]").forEach(button=>button.addEventListener("click",()=>{
  activeFilter=button.dataset.filter;
  document.querySelectorAll(".filter-tab[data-filter]").forEach(tab=>tab.classList.toggle("active",tab===button));
  renderRequests();
}));
document.querySelectorAll(".filter-tab[data-library-filter]").forEach(button=>button.addEventListener("click",()=>{
  document.querySelectorAll(".filter-tab[data-library-filter]").forEach(tab=>tab.classList.toggle("active",tab===button));
  renderLibrary(button.dataset.libraryFilter,document.getElementById("library-search").value);
}));
document.getElementById("library-search").addEventListener("input",event=>renderLibrary(libraryFilter,event.target.value));
document.querySelectorAll('input[name="fix-scope"]').forEach(input=>input.addEventListener("change",()=>{
  const actionTarget=String(currentAction).slice("fix:".length);
  updateFixTarget(actionTarget);
}));
document.getElementById("confirm-action").addEventListener("click",event=>{
  event.preventDefault();
  const action=String(currentAction).split(":")[0];
  const id=String(currentAction).slice(action.length+1);
  if(action==="approve"||action==="deny"){
    const index=requests.findIndex(r=>r.id===id);
    if(index>=0){const name=requests[index].title;requests.splice(index,1);renderRequests();toast(action==="approve"?`${name} approved in demo.`:`${name} dismissed in demo.`)}
  }else if(action==="remove"){
    const index=library.findIndex(item=>item.title===id);
    if(index>=0){library.splice(index,1);renderLibrary();toast(`“${id}” removed from demo library.`)}
  }
  else{
    const target=document.getElementById("episode-select").value;
    const deleteFiles=document.getElementById("delete-files").checked?" (including files)":"";
    toast(`Fix & search for ${target||id}${deleteFiles} is a preview. Connect Sonarr or Radarr to enable it.`);
  }
  document.getElementById("confirm-dialog").close();
});
document.getElementById("auth-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const password=document.getElementById("auth-password").value;
  const setup=!document.getElementById("auth-confirm-field").hidden;
  if(setup&&password!==document.getElementById("auth-confirm").value){
    showAuth("setup","The passwords do not match.");
    return;
  }
  const button=document.getElementById("auth-submit");
  button.disabled=true;
  try{
    const response=await fetch(setup?"/api/setup":"/api/login",{
      method:"POST",
      credentials:"same-origin",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({password})
    });
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||"Sign-in failed.");
    document.getElementById("auth-form").reset();
    await bootstrap();
  }catch(error){
    showAuth(setup?"setup":"login",error.message);
  }finally{button.disabled=false}
});
document.getElementById("auth-retry").addEventListener("click",bootstrap);
document.getElementById("logout-button").addEventListener("click",async()=>{
  try{
    await apiRequest("/api/logout",{method:"POST",body:"{}"});
    showAuth("login");
  }catch(error){toast(error.message)}
});
document.getElementById("pause-downloads").addEventListener("click",event=>{paused=!paused;event.currentTarget.innerHTML=paused?"▶ Resume all":"Ⅱ Pause all";toast(paused?"Downloads paused in demo.":"Downloads resumed in demo.")});
document.getElementById("search-open").addEventListener("click",()=>{document.getElementById("search-dialog").showModal();setTimeout(()=>document.getElementById("global-search").focus(),50)});
document.getElementById("global-search").addEventListener("input",event=>{
  const term=event.target.value.trim().toLowerCase();
  const results=document.getElementById("search-results");
  if(!term){results.innerHTML="";return}
  const matches=[...library.filter(x=>x.title.toLowerCase().includes(term)).map(x=>({label:x.title,detail:"Library",view:"library",logo:x.kind==="series"?"TV":"MV",className:x.kind==="series"?"sonarr":"radarr"})),...services.filter(x=>x.name.toLowerCase().includes(term)).map(x=>({label:x.name,detail:"Service",view:"services",logo:x.logo,className:x.className}))];
  results.innerHTML=matches.map(r=>`<div class="search-result" data-view="${r.view}"><span class="service-logo ${r.className}">${r.logo}</span>${r.label}<span style="margin-left:auto;color:#7e8578">${r.detail}</span></div>`).join("")||`<div class="empty-state">No results found.</div>`;
});
document.addEventListener("keydown",event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="k"){event.preventDefault();document.getElementById("search-dialog").showModal();document.getElementById("global-search").focus()}});
document.getElementById("manage-services").addEventListener("click",()=>showView("services"));
document.getElementById("add-service").addEventListener("click",()=>{showView("settings");toast("Choose a service below to add its connection details.")});
document.getElementById("overview-request-list").addEventListener("click",event=>{if(event.target.closest("button"))return});
document.getElementById("full-download-table").innerHTML=downloadRows(downloads);
document.getElementById("full-download-table").addEventListener("click",event=>{const menu=event.target.closest(".download-menu");if(menu)toast(`Download actions for ${menu.dataset.title} are unavailable in demo mode.`)});
document.getElementById("today-label").textContent=new Intl.DateTimeFormat(undefined,{weekday:"long",month:"long",day:"numeric",year:"numeric"}).format(new Date()).toUpperCase();
renderRequests();renderLibrary();renderServices();
bootstrap();
