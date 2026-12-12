const services = [
  {id:"sonarr",name:"Sonarr",logo:"S",className:"sonarr",description:"TV series management",urlPlaceholder:"http://sonarr-host:8989"},
  {id:"radarr",name:"Radarr",logo:"R",className:"radarr",description:"Movie management",urlPlaceholder:"http://radarr-host:7878"},
  {id:"seerr",name:"Seerr",logo:"S",className:"seerr",description:"Media requests",urlPlaceholder:"http://seerr-host:5055"},
  {id:"sabnzbd",name:"SABnzbd",logo:"S",className:"sab",description:"Usenet downloads",urlPlaceholder:"http://sabnzbd-host:8080"},
  {id:"qbittorrent",name:"qBittorrent",logo:"q",className:"qbit",description:"Torrent downloads",urlPlaceholder:"http://qbittorrent-host:8081"},
  {id:"crafty",name:"Crafty",logo:"C",className:"crafty",description:"Minecraft server manager",urlPlaceholder:"https://crafty-host:8443"}
];
const requests = [];
const library = [];
const downloads = [];
let serviceHealth = [];
let dashboardSummary = {};
let activeFilter = "pending";
let libraryFilter = "all";
let downloadFilter = "all";
let toastTimer;
let dashboardRefreshTimer;

function poster(label, style, imageUrl="", title=""){
  const image=imageUrl?`<img class="poster-image" src="${escapeHtml(imageUrl)}" alt="${escapeHtml(title)} poster" loading="lazy" referrerpolicy="no-referrer">`:"";
  return `<div class="poster ${style}${imageUrl?" has-image":""}">${image}<span class="poster-fallback">${label}</span></div>`;
}
document.addEventListener("error",event=>{
  const image=event.target;
  if(!(image instanceof HTMLImageElement))return;
  if(image.classList.contains("library-poster")){
    const art=image.closest(".library-art");
    if(art)art.classList.remove("has-poster");
  }
  if(image.classList.contains("poster-image")){
    const art=image.closest(".poster");
    if(art)art.classList.remove("has-image");
  }
  if(image.classList.contains("download-poster")){
    const art=image.closest(".media-art");
    if(art)art.classList.remove("has-poster");
  }
  image.remove();
},true);
function requestMarkup(item, full=false){
  const kind=item.kind==="Movie"?"Movie":"Series";
  return `<div class="request-row" data-request="${escapeHtml(item.id)}" data-title="${escapeHtml(item.title.toLowerCase())}">${poster(kind==="Movie"?"FILM":"SERIES",kind==="Movie"?"live-movie":"live-series",item.posterUrl,item.title)}<div class="request-info"><div class="request-title">${escapeHtml(item.title)}</div><div class="request-meta">${escapeHtml(item.meta)}<span class="bullet">·</span><span class="requester">@${escapeHtml(item.requester)}</span></div>${full&&item.overview?`<small class="request-overview">${escapeHtml(item.overview)}</small>`:""}</div>${full?`<div class="request-user">Requested by ${escapeHtml(item.requester)}<small>${escapeHtml(item.date)}</small></div>`:""}<span class="status-label ${item.status==="pending"?"downloading":"importing"}">${escapeHtml(item.status)}</span></div>`;
}
function renderRequests(){
  const visible=requests.filter(item=>activeFilter==="all"||item.status===activeFilter);
  const seerr=serviceHealth.find(item=>item.id==="seerr");
  const emptyMessage=seerr&&seerr.ok
    ?`No ${escapeHtml(activeFilter)} requests returned by Seerr.`
    :seerr&&seerr.configured?"Could not load requests. Check the Seerr connection status."
      :"Configure Seerr to load requests.";
  document.getElementById("overview-request-list").innerHTML=visible.slice(0,3).map(r=>requestMarkup(r)).join("")||`<div class="empty-state">${emptyMessage}</div>`;
  document.getElementById("full-request-list").innerHTML=visible.map(r=>requestMarkup(r,true)).join("")||`<div class="empty-state">${emptyMessage}</div>`;
  const pending=requests.filter(item=>item.status==="pending").length;
  document.getElementById("request-nav-count").textContent=pending;
  document.getElementById("overview-request-count").textContent=pending;
  document.getElementById("overview-request-count-label").textContent=pending;
  document.getElementById("pending-request-count").textContent=pending;
}
function renderLibrary(filter=libraryFilter, search=""){
  libraryFilter=filter;
  const items=library.filter(item=>(filter==="all"||item.kind===filter)&&item.title.toLowerCase().includes(search.toLowerCase()));
  document.getElementById("library-grid").innerHTML=items.map(item=>`<article class="library-card"><div class="library-art art-live ${item.posterUrl?"has-poster":""}">${item.posterUrl?`<img class="library-poster" src="${escapeHtml(item.posterUrl)}" alt="${escapeHtml(item.title)} poster" loading="lazy" referrerpolicy="no-referrer">`:""}<span class="art-title">${escapeHtml(item.title)}</span><span class="library-type">${item.kind==="series"?"SERIES":"MOVIE"}</span></div><div class="library-details"><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.year)} · ${escapeHtml(item.detail)}</small>${item.overview?`<p class="library-overview">${escapeHtml(item.overview)}</p>`:""}<span class="quality">${escapeHtml(item.quality)}</span></div></article>`).join("")||`<div class="empty-state">No matching titles returned by your configured library services.</div>`;
}
function downloadRows(items){
  const rows=items.map(d=>{
    const fallback=d.client==="qBittorrent"?"DL":"NZB";
    const poster=d.posterUrl?`<img class="download-poster" src="${escapeHtml(d.posterUrl)}" alt="${escapeHtml(d.title)} poster" loading="lazy" referrerpolicy="no-referrer">`:"";
    return `<div class="download-row"><span class="media-name"><span class="media-art${d.posterUrl?" has-poster":""}">${poster}<span class="media-mini ${d.client==="qBittorrent"?"mini-orange":"mini-blue"}">${fallback}</span></span><span class="media-label"><b title="${escapeHtml(d.releaseTitle||d.title)}">${escapeHtml(d.title)}</b><small>${escapeHtml(d.detail)}</small></span></span><span class="client-label"><i class="client-dot ${d.client==="SABnzbd"?"sab-dot":"qbit-dot"}"></i>${escapeHtml(d.client)}</span><span class="progress-cell"><span class="progress-track ${d.client==="qBittorrent"?"purple-track":""}"><i style="width:${Math.max(0,Math.min(100,Number(d.progress)||0))}%"></i></span><small>${Math.round(Number(d.progress)||0)}%</small></span><span class="mono">${escapeHtml(d.eta)}</span><span class="status-label ${String(d.state).toLowerCase().includes("download")?"downloading":""}">${escapeHtml(d.state)}</span><span></span></div>`;
  }).join("");
  const sources=serviceHealth.filter(item=>["sabnzbd","qbittorrent"].includes(item.id));
  const configured=sources.some(item=>item.configured);
  const available=sources.some(item=>item.ok);
  const emptyMessage=!configured?"Configure SABnzbd or qBittorrent to load downloads."
    :available?"No downloads returned by the configured clients."
      :"Could not load downloads. Check the download-client connection status.";
  return `<div class="table-head"><span>NAME</span><span>CLIENT</span><span>PROGRESS</span><span>ETA</span><span>STATUS</span><span></span></div>${rows||`<div class="empty-state">${emptyMessage}</div>`}`;
}
function renderServices(){
  const stateById=Object.fromEntries(serviceHealth.map(item=>[item.id,item]));
  document.getElementById("service-card-grid").innerHTML=services.map(service=>{
    const state=stateById[service.id];
    const status=!state?"Loading":!state.configured?"Not configured":state.ok?"Operational":"Unavailable";
    const className=state&&state.ok?"good":"warn";
    let detailText="";
    if(state&&state.error)detailText=state.error;
    else if(state&&state.ok&&service.id==="sonarr")detailText=`${state.data.library.length} series · v${state.data.version}`;
    else if(state&&state.ok&&service.id==="radarr")detailText=`${state.data.library.length} movies · v${state.data.version}`;
    else if(state&&state.ok&&service.id==="seerr")detailText=`${state.data.requests.length} requests`;
    else if(state&&state.ok&&(service.id==="sabnzbd"||service.id==="qbittorrent"))detailText=`${state.data.activeCount} active · ${formatSpeed(state.data.speed)}`;
    else if(state&&state.ok&&service.id==="crafty")detailText=state.data.servers.map(server=>`${server.name}: ${server.state}`).join(" · ")||"No Minecraft servers returned";
    const detail=detailText?`<small class="${state&&state.ok?"service-data":"service-error"}">${escapeHtml(detailText)}</small>`:"";
    return `<article class="service-card"><div class="service-card-top"><span class="service-logo ${service.className}">${service.logo}</span><span><b>${service.name}</b><small>${escapeHtml(service.description)}</small></span><span class="service-card-state ${className==="warn"?"warn-state":""}"><i class="status-dot ${className}"></i>${status}</span></div><div class="service-card-url">${escapeHtml(state&&state.url||"Not configured")}</div>${detail}<div class="service-card-bottom"><span>${state&&state.latencyMs!==undefined?`${state.latencyMs} ms`:"Live status"}</span><button data-view="settings">Configure →</button></div></article>`;
  }).join("");
}
function formatSpeed(bytesPerSecond){
  const value=Number(bytesPerSecond)||0;
  if(value>=1000*1000)return `${(value/1000/1000).toFixed(1)} MB/s`;
  if(value>=1000)return `${(value/1000).toFixed(1)} KB/s`;
  return `${Math.round(value)} B/s`;
}
function renderDownloads(){
  const visible=downloadFilter==="all"?downloads:downloads.filter(item=>item.client===downloadFilter);
  document.getElementById("overview-download-table").innerHTML=downloadRows(downloads.slice(0,4));
  document.getElementById("full-download-table").innerHTML=downloadRows(visible);
  const downloadSources=serviceHealth.filter(item=>["sabnzbd","qbittorrent"].includes(item.id));
  const configured=downloadSources.some(item=>item.configured);
  document.getElementById("downloads-active-count").textContent=configured?dashboardSummary.activeDownloads:"—";
  document.getElementById("active-download-count").textContent=configured?dashboardSummary.activeDownloads:"—";
  document.getElementById("downloads-speed").textContent=configured?formatSpeed(dashboardSummary.downloadSpeed):"—";
  document.getElementById("downloads-completed-count").textContent=configured?dashboardSummary.completedDownloads:"—";
}
function renderServiceHealth(){
  const stateById=Object.fromEntries(serviceHealth.map(item=>[item.id,item]));
  document.getElementById("service-nav-list").innerHTML=services.map(service=>{
    const state=stateById[service.id];
    const dot=state&&state.ok?"good":"warn";
    return `<button class="service-link" data-view="services"><span class="service-logo ${service.className}">${service.logo}</span><span>${service.name}</span><span class="status-dot ${dot}"></span></button>`;
  }).join("");
  document.getElementById("overview-service-health").innerHTML=services.map(service=>{
    const state=stateById[service.id];
    const status=!state?"Loading":!state.configured?"Not configured":state.ok?"Operational":"Unavailable";
    const dot=state&&state.ok?"good":"warn";
    const latency=state&&state.latencyMs!==undefined?`${state.latencyMs} ms`:"—";
    return `<div class="health-row"><span class="service-logo ${service.className}">${service.logo}</span><span class="health-name">${service.name}<small>${escapeHtml(service.description)}</small></span><span class="health-state"><i class="status-dot ${dot}"></i> ${status}</span><span class="health-latency">${latency}</span></div>`;
  }).join("");
  const configured=serviceHealth.filter(item=>item.configured).length;
  const online=serviceHealth.filter(item=>item.configured&&item.ok).length;
  document.getElementById("service-summary").innerHTML=`<i class="status-dot ${configured&&online===configured?"good":"warn"}"></i> ${configured?`${online} of ${configured} configured services online`:"Configure services to see their status"}`;
  const unconfigured=serviceHealth.filter(item=>!item.configured).length;
  const errors=serviceHealth.filter(item=>item.configured&&!item.ok).length;
  const failedDownloads=downloads.filter(item=>["Error","Missing files"].includes(item.state)).length;
  document.getElementById("attention-count").textContent=errors+unconfigured+failedDownloads;
  document.getElementById("attention-summary").textContent=`${unconfigured} not configured · ${errors} service issues · ${failedDownloads} download issues`;
  document.getElementById("data-mode-badge").innerHTML=`<span></span> ${configured?`${online}/${configured} SERVICES ONLINE`:"NO SERVICES CONFIGURED"}`;
}
function renderDashboard(data){
  requests.splice(0,requests.length,...data.requests);
  library.splice(0,library.length,...data.library);
  downloads.splice(0,downloads.length,...data.downloads);
  serviceHealth=data.services;
  dashboardSummary=data.summary;
  const librarySources=serviceHealth.filter(item=>["sonarr","radarr"].includes(item.id));
  const libraryConfigured=librarySources.some(item=>item.configured);
  const libraryAvailable=librarySources.some(item=>item.ok);
  const libraryErrors=librarySources.filter(item=>item.configured&&!item.ok).length;
  document.getElementById("library-count").textContent=libraryAvailable?Number(data.summary.libraryCount).toLocaleString():"—";
  document.getElementById("library-status-note").textContent=!libraryConfigured
    ?"Configure Sonarr and/or Radarr to load your library."
    :!libraryAvailable?"Could not load library. Check the service status."
      :`${Number(data.summary.libraryCount).toLocaleString()} titles${libraryErrors?" · some services unavailable":""}`;
  const seerr=serviceHealth.find(item=>item.id==="seerr");
  document.getElementById("requests-status-note").textContent=seerr&&seerr.ok
    ?`${requests.length} requests from Seerr`
    :seerr&&seerr.configured?seerr.error:"Configure Seerr to load requests.";
  renderRequests();
  renderLibrary(libraryFilter,document.getElementById("library-search").value);
  renderDownloads();
  renderServiceHealth();
  renderServices();
  document.getElementById("dashboard-updated").textContent=`Live data refreshed ${new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"}).format(new Date())}`;
}
async function refreshDashboard(showToast=false){
  const buttons=document.querySelectorAll("#refresh-dashboard,[data-refresh-dashboard]");
  buttons.forEach(button=>button.disabled=true);
  try{
    renderDashboard(await apiRequest("/api/dashboard"));
    if(showToast)toast("Dashboard data refreshed.");
  }catch(error){
    if(showToast)toast(`Could not refresh dashboard: ${error.message}`);
    else console.error("Could not load dashboard data:",error.message);
  }finally{buttons.forEach(button=>button.disabled=false);}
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
      return `<div class="connection-row" data-service-row="${service.id}"><div class="connection-name"><span class="service-logo ${service.className}">${service.logo}</span>${service.name}<small class="connection-state ${saved&&saved.configured?"configured":""}" id="connection-state-${service.id}">${saved&&saved.configured?"Saved encrypted":"Not configured"}</small></div><div class="field"><label for="url-${service.id}">SERVICE URL</label><input id="url-${service.id}" type="url" autocomplete="url" placeholder="${service.urlPlaceholder}"></div>${credentialField}<div class="connection-actions"><button class="small-action save-service" data-service="${service.id}">Save</button><button class="small-action test-service" data-service="${service.id}" ${saved&&saved.configured?"":"disabled"}>Test</button><button class="small-action deny clear-service" data-service="${service.id}" ${saved&&saved.configured?"":"disabled"}>Clear</button></div></div>`;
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
  if(dashboardRefreshTimer){
    clearInterval(dashboardRefreshTimer);
    dashboardRefreshTimer=null;
  }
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
      await refreshDashboard(true);
      if(!dashboardRefreshTimer)dashboardRefreshTimer=setInterval(()=>{if(!document.hidden)refreshDashboard()},60000);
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
    await refreshDashboard();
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
    await refreshDashboard();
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
document.addEventListener("click",event=>{
  const viewButton=event.target.closest("[data-view]");
  if(viewButton){event.preventDefault();showView(viewButton.dataset.view);return}
  const save=event.target.closest(".save-service");
  if(save){saveServiceConnection(save.dataset.service);return}
  const test=event.target.closest(".test-service");
  if(test){testServiceConnection(test.dataset.service);return}
  const clear=event.target.closest(".clear-service");
  if(clear){clearServiceConnection(clear.dataset.service);return}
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
document.querySelectorAll("[data-download-filter]").forEach(button=>button.addEventListener("click",()=>{
  downloadFilter=button.dataset.downloadFilter;
  document.querySelectorAll("[data-download-filter]").forEach(tab=>tab.classList.toggle("active",tab===button));
  renderDownloads();
}));
document.getElementById("library-search").addEventListener("input",event=>renderLibrary(libraryFilter,event.target.value));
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
document.getElementById("refresh-dashboard").addEventListener("click",()=>refreshDashboard(true));
document.querySelectorAll("[data-refresh-dashboard]").forEach(button=>button.addEventListener("click",()=>refreshDashboard(true)));
document.getElementById("search-open").addEventListener("click",()=>{document.getElementById("search-dialog").showModal();setTimeout(()=>document.getElementById("global-search").focus(),50)});
document.getElementById("global-search").addEventListener("input",event=>{
  const term=event.target.value.trim().toLowerCase();
  const results=document.getElementById("search-results");
  if(!term){results.innerHTML="";return}
  const matches=[...library.filter(x=>x.title.toLowerCase().includes(term)).map(x=>({label:x.title,detail:"Library",view:"library",logo:x.kind==="series"?"TV":"MV",className:x.kind==="series"?"sonarr":"radarr"})),...services.filter(x=>x.name.toLowerCase().includes(term)).map(x=>({label:x.name,detail:"Service",view:"services",logo:x.logo,className:x.className}))];
  results.innerHTML=matches.map(r=>`<div class="search-result" data-view="${r.view}"><span class="service-logo ${r.className}">${r.logo}</span>${escapeHtml(r.label)}<span style="margin-left:auto;color:#7e8578">${escapeHtml(r.detail)}</span></div>`).join("")||`<div class="empty-state">No results found.</div>`;
});
document.addEventListener("keydown",event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="k"){event.preventDefault();document.getElementById("search-dialog").showModal();document.getElementById("global-search").focus()}});
document.getElementById("manage-services").addEventListener("click",()=>showView("services"));
document.getElementById("add-service").addEventListener("click",()=>{showView("settings");toast("Choose a service below to add its connection details.")});
document.getElementById("today-label").textContent=new Intl.DateTimeFormat(undefined,{weekday:"long",month:"long",day:"numeric",year:"numeric"}).format(new Date()).toUpperCase();
renderRequests();renderLibrary();renderDownloads();renderServices();
bootstrap();
