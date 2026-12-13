const appScriptUrl=document.currentScript&&document.currentScript.src;
const appVersion=appScriptUrl?new URL(appScriptUrl).searchParams.get("v"):"";
document.getElementById("app-version").textContent=appVersion?`Version ${appVersion}`:"Version unknown";
const services = [
  {id:"sonarr",name:"Sonarr",logo:"S",className:"sonarr",description:"TV series management",urlPlaceholder:"http://sonarr-host:8989"},
  {id:"radarr",name:"Radarr",logo:"R",className:"radarr",description:"Movie management",urlPlaceholder:"http://radarr-host:7878"},
  {id:"seerr",name:"Seerr",logo:"S",className:"seerr",description:"Media requests",urlPlaceholder:"http://seerr-host:5055"},
  {id:"sabnzbd",name:"SABnzbd",logo:"S",className:"sab",description:"Usenet downloads",urlPlaceholder:"http://sabnzbd-host:8080"},
  {id:"qbittorrent",name:"qBittorrent",logo:"q",className:"qbit",description:"Torrent downloads",urlPlaceholder:"http://qbittorrent-host:8081"},
  {id:"truenas",name:"TrueNAS",logo:"T",className:"truenas",description:"MainStorage capacity",urlPlaceholder:"https://truenas-host"}
];
const requests = [];
const library = [];
const downloads = [];
let currentUser = null;
let serviceHealth = [];
let dashboardSummary = {};
let libraryFilter = "all";
let downloadFilter = "all";
let calendarMonth = new Date(new Date().getFullYear(),new Date().getMonth(),1);
let calendarEvents=[];
let calendarLoadId=0;
let toastTimer;
let dashboardRefreshTimer;
let downloadsRefreshTimer=null;
let downloadsRefreshInFlight=false;
const titleCollator = new Intl.Collator(undefined,{sensitivity:"base",numeric:true});

function isAdmin(){return currentUser&&currentUser.role==="admin"}
function canManageMedia(){return currentUser&&["admin","moderator"].includes(currentUser.role)}
function roleLabel(role){return ({admin:"Administrator",moderator:"Moderator",viewer:"Viewer"})[role]||"Viewer"}
function setCurrentUser(user){
  currentUser=user;
  const displayName=user.displayName||user.username;
  const initial=displayName.trim().charAt(0).toUpperCase()||"A";
  document.getElementById("profile-avatar").textContent=initial;
  document.getElementById("profile-name").textContent=displayName;
  document.getElementById("profile-role").textContent=roleLabel(user.role);
  document.getElementById("account-avatar").textContent=initial;
  document.getElementById("account-name").textContent=displayName;
  document.getElementById("account-role").textContent=`${roleLabel(user.role)} · ${user.username}`;
  if(!isAdmin()&&["connections","users","library-defaults"].includes(settingsTab))settingsTab="general";
  document.querySelectorAll(".admin-only").forEach(element=>element.hidden=!isAdmin());
  document.getElementById("add-library-item").hidden=!canManageMedia();
}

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
  const showRequester=isAdmin()&&item.requester;
  const actionButtons=full?`${canManageMedia()&&item.status==="pending"?`<button class="small-action" data-request-action="approve" data-request-id="${escapeHtml(item.id)}">Approve</button><button class="small-action deny" data-request-action="decline" data-request-id="${escapeHtml(item.id)}">Decline</button>`:""}${isAdmin()?`<button class="small-action deny" data-request-delete="${escapeHtml(item.id)}">Remove</button>`:""}`:"";
  const actions=actionButtons?`<div class="request-actions">${actionButtons}</div>`:"";
  return `<div class="request-row" data-request="${escapeHtml(item.id)}" data-title="${escapeHtml(item.title.toLowerCase())}">${poster(kind==="Movie"?"FILM":"SERIES",kind==="Movie"?"live-movie":"live-series",item.posterUrl,item.title)}<div class="request-info"><div class="request-title">${escapeHtml(item.title)}</div><div class="request-meta">${escapeHtml(item.meta)}${showRequester?`<span class="bullet">·</span><span class="requester">@${escapeHtml(item.requester)}</span>`:""}</div>${full&&item.overview?`<small class="request-overview">${escapeHtml(item.overview)}</small>`:""}</div>${full?`<div class="request-user">${showRequester?`Requested by ${escapeHtml(item.requester)}`:""}<small>${escapeHtml(item.date)}</small></div>`:""}<span class="status-label ${item.status==="pending"?"downloading":"importing"}">${escapeHtml(item.status)}</span>${actions}</div>`;
}
function renderRequests(){
  const seerr=serviceHealth.find(item=>item.id==="seerr");
  const emptyMessage=seerr&&seerr.ok
    ?"No requests returned by Seerr."
    :seerr&&seerr.configured?"Could not load requests. Check the Seerr connection status."
      :"Configure Seerr to load requests.";
  document.getElementById("overview-request-list").innerHTML=requests.slice(0,3).map(r=>requestMarkup(r)).join("")||`<div class="empty-state">${emptyMessage}</div>`;
  document.getElementById("full-request-list").innerHTML=requests.map(r=>requestMarkup(r,true)).join("")||`<div class="empty-state">${emptyMessage}</div>`;
  document.getElementById("request-nav-count").textContent=requests.length;
  document.getElementById("overview-request-count").textContent=requests.length;
  document.getElementById("overview-request-count-label").textContent=requests.length;
}
function renderLibrary(filter=libraryFilter, search=""){
  libraryFilter=filter;
  const kindFilter=filter==="movies"?"movies":filter==="series"?"series":null;
  const items=library.filter(item=>(!kindFilter||item.kind===kindFilter)&&item.title.toLowerCase().includes(search.toLowerCase())).sort((a,b)=>titleCollator.compare(a.title,b.title));
  const seriesCount=library.filter(item=>item.kind==="series").length;
  const movieCount=library.filter(item=>item.kind==="movies").length;
  document.getElementById("library-all-count").textContent=library.length;
  document.getElementById("library-series-count").textContent=`${seriesCount} Series`;
  document.getElementById("library-movie-count").textContent=`${movieCount} Movies`;
  document.getElementById("library-count-breakdown").hidden=filter!=="all";
  document.getElementById("library-grid").innerHTML=items.map(item=>`<article class="library-card"><div class="library-art art-live ${item.posterUrl?"has-poster":""}">${item.posterUrl?`<img class="library-poster" src="${escapeHtml(item.posterUrl)}" alt="${escapeHtml(item.title)} poster" loading="lazy" referrerpolicy="no-referrer">`:""}<span class="art-title">${escapeHtml(item.title)}</span><span class="library-type">${item.kind==="series"?"SERIES":"MOVIE"}</span></div><div class="library-details"><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.year)} · ${escapeHtml(item.detail)}</small>${item.overview?`<p class="library-overview">${escapeHtml(item.overview)}</p>`:""}<span class="quality">${escapeHtml(item.quality)}</span></div>${canManageMedia()?`<div class="library-card-actions">${item.kind==="series"?`<button class="small-action" data-series-manage="${item.serviceItemId}">Manage series files</button>`:`<button class="small-action deny" data-library-delete="radarr" data-library-id="${item.serviceItemId}">Remove and delete files</button>`}</div>`:""}</article>`).join("")||`<div class="empty-state">No matching titles returned by your configured library services.</div>`;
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
    const status=!state?"Loading":isAdmin()&&!state.configured?"Not configured":state.ok?"Operational":"Unavailable";
    const className=state&&state.ok?"good":"warn";
    let detailText="";
    if(isAdmin()){
      if(state&&state.error)detailText=state.error;
      else if(state&&state.ok&&service.id==="sonarr")detailText=`${state.data.library.length} series · v${state.data.version}`;
      else if(state&&state.ok&&service.id==="radarr")detailText=`${state.data.library.length} movies · v${state.data.version}`;
      else if(state&&state.ok&&service.id==="seerr")detailText=`${state.data.requests.length} requests`;
      else if(state&&state.ok&&(service.id==="sabnzbd"||service.id==="qbittorrent"))detailText=`${state.data.activeCount} active · ${formatSpeed(state.data.speed)}`;
      else if(state&&state.ok&&service.id==="truenas")detailText=`${state.data.storage.usedPercent}% used · ${formatBytes(state.data.storage.availableBytes)} available`;
    }
    const detail=detailText?`<small class="${state&&state.ok?"service-data":"service-error"}">${escapeHtml(detailText)}</small>`:"";
    const configure=isAdmin()?`<button data-view="settings">Configure →</button>`:"";
    const url=isAdmin()?`<div class="service-card-url">${escapeHtml(state&&state.url||"Not configured")}</div>`:"";
    const footer=isAdmin()?`<div class="service-card-bottom"><span>${state&&state.latencyMs!==undefined?`${state.latencyMs} ms`:"Live status"}</span>${configure}</div>`:"";
    return `<article class="service-card"><div class="service-card-top"><span class="service-logo ${service.className}">${service.logo}</span><span><b>${service.name}</b><small>${escapeHtml(service.description)}</small></span><span class="service-card-state ${className==="warn"?"warn-state":""}"><i class="status-dot ${className}"></i>${status}</span></div>${url}${detail}${footer}</article>`;
  }).join("");
}
function formatSpeed(bytesPerSecond){
  const value=Number(bytesPerSecond)||0;
  if(value>=1000*1000)return `${(value/1000/1000).toFixed(1)} MB/s`;
  if(value>=1000)return `${(value/1000).toFixed(1)} KB/s`;
  return `${Math.round(value)} B/s`;
}
function formatBytes(bytes){
  let value=Number(bytes);
  if(!Number.isFinite(value)||value<0)return "—";
  if(value<1024)return `${Math.round(value)} B`;
  const units=["KiB","MiB","GiB","TiB","PiB"];
  let unit=-1;
  while(value>=1024&&unit<units.length-1){value/=1024;unit++;}
  return `${value.toFixed(2)} ${units[unit]}`;
}
function renderStorageCard(storage){
  const state=serviceHealth.find(item=>item.id==="truenas");
  const status=document.getElementById("storage-status");
  const usage=document.getElementById("storage-usage");
  const available=document.getElementById("storage-available");
  const meter=document.getElementById("storage-meter");
  const fill=document.getElementById("storage-meter-fill");
  if(!storage){
    status.textContent=isAdmin()&&state&&!state.configured?"Not configured":"Unavailable";
    usage.textContent=isAdmin()&&state&&!state.configured
      ?"Connect TrueNAS to report MainStorage capacity."
      :"MainStorage capacity is currently unavailable.";
    available.textContent="";
    meter.hidden=true;
    return;
  }
  const percent=Math.max(0,Math.min(100,Number(storage.usedPercent)||0));
  status.textContent=`${percent}% used`;
  usage.textContent=`${formatBytes(storage.usedBytes)} of ${formatBytes(storage.totalBytes)}`;
  available.textContent=`${formatBytes(storage.availableBytes)} available`;
  fill.style.width=`${percent}%`;
  meter.setAttribute("aria-valuenow",String(percent));
  meter.hidden=false;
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
function calendarDateKey(date){
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
}
function calendarRange(){
  const first=new Date(calendarMonth.getFullYear(),calendarMonth.getMonth(),1);
  first.setDate(first.getDate()-((first.getDay()+6)%7));
  const last=new Date(first);
  last.setDate(first.getDate()+41);
  return {start:calendarDateKey(first),end:calendarDateKey(last),first};
}
function calendarEventDateKey(event){
  if(/^\d{4}-\d{2}-\d{2}$/.test(event.airDate||""))return event.airDate;
  const date=new Date(event.airDateUtc||"");
  return Number.isNaN(date.getTime())?"":calendarDateKey(date);
}
function calendarEventTime(event){
  const date=new Date(event.airDateUtc||"");
  return Number.isNaN(date.getTime())?"":new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"}).format(date);
}
function calendarEpisodeCode(event){
  return `S${String(event.seasonNumber).padStart(2,"0")}E${String(event.episodeNumber).padStart(2,"0")}`;
}
function renderCalendar(){
  const label=new Intl.DateTimeFormat(undefined,{month:"long",year:"numeric"}).format(calendarMonth);
  document.getElementById("calendar-month-label").textContent=label;
  const {first}=calendarRange();
  const byDate=new Map();
  calendarEvents.forEach(event=>{
    const key=calendarEventDateKey(event);
    if(!key)return;
    if(!byDate.has(key))byDate.set(key,[]);
    byDate.get(key).push(event);
  });
  const days=Array.from({length:42},(_,index)=>{
    const date=new Date(first);
    date.setDate(first.getDate()+index);
    const key=calendarDateKey(date);
    const events=byDate.get(key)||[];
    const entries=events.slice(0,4).map(event=>{
      const code=calendarEpisodeCode(event);
      const time=calendarEventTime(event);
      const status=event.hasFile?"Downloaded":event.monitored?"Missing":"Unmonitored";
      const statusClass=event.hasFile?"calendar-downloaded":event.monitored?"calendar-missing":"calendar-unmonitored";
      return `<article class="calendar-event"><b>${escapeHtml(event.seriesTitle)}</b><span>${escapeHtml(code)} · ${escapeHtml(event.title)}</span><small>${time?`${escapeHtml(time)} · `:""}<i class="${statusClass}">${status}</i></small></article>`;
    }).join("");
    const more=events.length>4?`<span class="calendar-more">+${events.length-4} more</span>`:"";
    const outside=date.getMonth()!==calendarMonth.getMonth();
    const today=key===calendarDateKey(new Date());
    const dayLabel=new Intl.DateTimeFormat(undefined,{weekday:"long",month:"long",day:"numeric",year:"numeric"}).format(date);
    return `<div class="calendar-day${outside?" calendar-outside":""}${today?" calendar-today":""}" role="gridcell" aria-label="${escapeHtml(dayLabel)}"><span class="calendar-day-number">${date.getDate()}</span><div class="calendar-day-events">${entries}${more}</div></div>`;
  }).join("");
  document.getElementById("calendar-grid").innerHTML=days;
}
async function loadCalendar(){
  const loadId=++calendarLoadId;
  const status=document.getElementById("calendar-status");
  const {start,end}=calendarRange();
  renderCalendar();
  status.textContent="Loading episodes from Sonarr…";
  try{
    const result=await apiRequest(`/api/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    if(loadId!==calendarLoadId)return;
    calendarEvents=result.events;
    renderCalendar();
    status.textContent=`${calendarEvents.length} Sonarr episode${calendarEvents.length===1?"":"s"} in this view`;
  }catch(error){
    if(loadId!==calendarLoadId)return;
    calendarEvents=[];
    renderCalendar();
    status.textContent=`Could not load the Sonarr calendar: ${error.message}`;
  }
}
function moveCalendarMonth(amount){
  calendarMonth=new Date(calendarMonth.getFullYear(),calendarMonth.getMonth()+amount,1);
  loadCalendar();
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
    const status=!state?"Loading":isAdmin()&&!state.configured?"Not configured":state.ok?"Operational":"Unavailable";
    const dot=state&&state.ok?"good":"warn";
    const latency=isAdmin()&&state&&state.latencyMs!==undefined?`${state.latencyMs} ms`:"";
    return `<div class="health-row"><span class="service-logo ${service.className}">${service.logo}</span><span class="health-name">${service.name}<small>${escapeHtml(service.description)}</small></span><span class="health-state"><i class="status-dot ${dot}"></i> ${status}</span><span class="health-latency">${latency}</span></div>`;
  }).join("");
  const failedDownloads=downloads.filter(item=>["Error","Missing files"].includes(item.state)).length;
  if(isAdmin()){
    const configured=serviceHealth.filter(item=>item.configured).length;
    const online=serviceHealth.filter(item=>item.configured&&item.ok).length;
    document.getElementById("service-summary").innerHTML=`<i class="status-dot ${configured&&online===configured?"good":"warn"}"></i> ${configured?`${online} of ${configured} configured services online`:"Configure services to see their status"}`;
    const unconfigured=serviceHealth.filter(item=>!item.configured).length;
    const errors=serviceHealth.filter(item=>item.configured&&!item.ok).length;
    document.getElementById("attention-count").textContent=errors+unconfigured+failedDownloads;
    document.getElementById("attention-summary").textContent=`${unconfigured} not configured · ${errors} service issues · ${failedDownloads} download issues`;
    document.getElementById("data-mode-badge").innerHTML=`<span></span> ${configured?`${online}/${configured} SERVICES ONLINE`:"NO SERVICES CONFIGURED"}`;
  }else{
    const online=serviceHealth.filter(item=>item.ok).length;
    const unavailable=serviceHealth.length-online;
    document.getElementById("service-summary").innerHTML=`<i class="status-dot ${serviceHealth.length&&online===serviceHealth.length?"good":"warn"}"></i> ${serviceHealth.length?`${online} of ${serviceHealth.length} services operational`:"Checking service status"}`;
    document.getElementById("attention-count").textContent=unavailable+failedDownloads;
    document.getElementById("attention-summary").textContent=`${unavailable} services unavailable · ${failedDownloads} download issues`;
    document.getElementById("data-mode-badge").innerHTML=`<span></span> ${serviceHealth.length?`${online}/${serviceHealth.length} SERVICES OPERATIONAL`:"CHECKING SERVICES"}`;
  }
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
    :isAdmin()?(seerr&&seerr.configured?seerr.error:"Configure Seerr to load requests.")
      :"Could not load requests. Check the service status.";
  renderRequests();
  renderLibrary(libraryFilter,document.getElementById("library-search").value);
  renderDownloads();
  renderServiceHealth();
  renderServices();
  renderStorageCard(data.storage);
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
async function refreshDownloads(){
  if(downloadsRefreshInFlight)return;
  downloadsRefreshInFlight=true;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),15000);
  try{
    const snapshot=await apiRequest("/api/downloads",{signal:controller.signal});
    downloads.splice(0,downloads.length,...snapshot.downloads);
    dashboardSummary={...dashboardSummary,...snapshot.summary};
    snapshot.services.forEach(updated=>{
      const state=serviceHealth.find(item=>item.id===updated.id);
      if(!state)return;
      state.ok=updated.ok;
      if(isAdmin()){
        state.configured=updated.configured;
        state.url=updated.url;
        state.latencyMs=updated.latencyMs;
        if(updated.error)state.error=updated.error;
        else delete state.error;
      }
    });
    renderDownloads();
    const updatedAt=new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit",second:"2-digit"}).format(new Date());
    document.getElementById("downloads-refresh-status").textContent=`Updated ${updatedAt} · Auto-refresh every 2 seconds`;
  }catch(error){
    document.getElementById("downloads-refresh-status").textContent=`Refresh failed: ${error.message}. Retrying in 2 seconds.`;
  }finally{
    clearTimeout(timeout);
    downloadsRefreshInFlight=false;
  }
}
function stopDownloadsRefresh(){
  if(downloadsRefreshTimer!==null){
    clearTimeout(downloadsRefreshTimer);
    downloadsRefreshTimer=null;
  }
}
function scheduleDownloadsRefresh(delay=0){
  stopDownloadsRefresh();
  const downloadsView=document.getElementById("view-downloads");
  if(!currentUser||document.hidden||document.getElementById("app-shell").hidden||!downloadsView.classList.contains("active"))return;
  downloadsRefreshTimer=setTimeout(async()=>{
    downloadsRefreshTimer=null;
    await refreshDownloads();
    scheduleDownloadsRefresh(2000);
  },delay);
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
        :service.id==="truenas"
          ?`<div class="credential-pair"><div class="field"><label for="username-${service.id}">USERNAME</label><input id="username-${service.id}" autocomplete="username" placeholder="${savedPlaceholder}"></div><div class="field"><label for="secret-${service.id}">API KEY</label><input id="secret-${service.id}" type="password" autocomplete="new-password" placeholder="${savedPlaceholder}"></div></div>`
        :`<div class="field"><label for="secret-${service.id}">API KEY</label><input id="secret-${service.id}" type="password" autocomplete="new-password" placeholder="${savedPlaceholder}"></div>`;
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
let settingsTab="connections";
let libraryDefaultsLoad=0;
function renderSettingsTab(tab=settingsTab){
  if(!isAdmin()&&["connections","users","library-defaults"].includes(tab))tab="general";
  settingsTab=tab;
  document.querySelectorAll("[data-settings-tab]").forEach(button=>{
    const active=button.dataset.settingsTab===tab;
    button.classList.toggle("active",active);
    button.setAttribute("aria-selected",String(active));
  });
  document.querySelectorAll("[data-settings-pane]").forEach(pane=>{
    pane.hidden=pane.dataset.settingsPane!==tab;
  });
  if(tab==="connections")renderConnections();
  if(tab==="library-defaults")renderLibraryDefaults();
  if(tab==="users")renderUsers();
}
async function renderLibraryDefaults(){
  const list=document.getElementById("library-defaults-list");
  const loadId=++libraryDefaultsLoad;
  const serviceIds=["sonarr","radarr"];
  const serviceName=serviceId=>serviceId==="sonarr"?"Sonarr":"Radarr";
  const renderCard=(serviceId,options,error)=>{
    const name=serviceName(serviceId);
    if(error)return `<section class="library-default-card"><div><h3>${name}</h3><p class="service-error">${escapeHtml(error)}</p><button class="small-action" data-library-default-retry>Retry</button></div></section>`;
    if(!options||!Array.isArray(options.rootFolders)||!Array.isArray(options.qualityProfiles)){
      return `<section class="library-default-card"><div><h3>${name}</h3><p class="service-error">Arrcadia returned invalid ${name} options.</p><button class="small-action" data-library-default-retry>Retry</button></div></section>`;
    }
    const defaults=options.defaults;
    const rootOptions=options.rootFolders.map(folder=>`<option value="${escapeHtml(folder.path)}" ${defaults&&defaults.rootFolderPath===folder.path?"selected":""}>${escapeHtml(folder.path)}</option>`).join("");
    const profileOptions=options.qualityProfiles.map(profile=>`<option value="${profile.id}" ${defaults&&defaults.qualityProfileId===profile.id?"selected":""}>${escapeHtml(profile.name)}</option>`).join("");
    const hasOptions=Boolean(options.rootFolders.length&&options.qualityProfiles.length);
    return `<section class="library-default-card" data-library-default-service="${serviceId}">
      <div><h3>${name}</h3><p>${defaults?"Moderators are restricted to these settings.":"Set both defaults to allow Moderator additions."}</p></div>
      <div class="library-default-fields">
        <label class="field"><span>ROOT FOLDER</span><select data-default-root ${hasOptions?"":"disabled"}><option value="">Choose a root folder</option>${rootOptions}</select></label>
        <label class="field"><span>QUALITY PROFILE</span><select data-default-quality ${hasOptions?"":"disabled"}><option value="">Choose a quality profile</option>${profileOptions}</select></label>
      </div>
      <div class="library-default-actions"><span data-default-message role="status"></span><button class="small-action" data-library-default-save ${hasOptions?"":"disabled"}>Save defaults</button><button class="small-action deny" data-library-default-clear ${defaults?"":"disabled"}>Clear</button></div>
    </section>`;
  };
  list.innerHTML=serviceIds.map(serviceId=>`<section class="library-default-card" data-library-default-loading="${serviceId}"><div><h3>${serviceName(serviceId)}</h3><p class="empty-state">Loading options…</p></div></section>`).join("");
  await Promise.all(serviceIds.map(async serviceId=>{
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),15000);
    let card;
    try{
      const options=await apiRequest(`/api/library/${serviceId}/defaults`,{signal:controller.signal});
      card=renderCard(serviceId,options);
    }catch(error){
      card=renderCard(serviceId,null,error.message);
    }finally{
      clearTimeout(timeout);
    }
    if(loadId===libraryDefaultsLoad){
      const loadingCard=list.querySelector(`[data-library-default-loading="${serviceId}"]`);
      if(loadingCard)loadingCard.outerHTML=card;
    }
  }));
}
async function saveLibraryDefaults(card){
  const serviceId=card.dataset.libraryDefaultService;
  const message=card.querySelector("[data-default-message]");
  const rootFolderPath=card.querySelector("[data-default-root]").value;
  const qualityProfileId=Number(card.querySelector("[data-default-quality]").value);
  if(!rootFolderPath||!qualityProfileId){message.textContent="Choose a root folder and quality profile.";return;}
  try{
    await apiRequest(`/api/library/${serviceId}/defaults`,{
      method:"PUT",
      body:JSON.stringify({rootFolderPath,qualityProfileId})
    });
    message.textContent="Saved. Moderator additions are locked to these defaults.";
    card.querySelector("[data-library-default-clear]").disabled=false;
  }catch(error){message.textContent=error.message;}
}
async function clearLibraryDefaults(card){
  const serviceId=card.dataset.libraryDefaultService;
  if(!window.confirm(`Clear the ${serviceId==="sonarr"?"Sonarr":"Radarr"} defaults? Moderators will be blocked from adding titles until an Admin sets them again.`))return;
  const message=card.querySelector("[data-default-message]");
  try{
    await apiRequest(`/api/library/${serviceId}/defaults`,{method:"DELETE"});
    card.querySelector("[data-library-default-clear]").disabled=true;
    message.textContent="Defaults cleared. Moderators can no longer add titles to this service.";
  }catch(error){message.textContent=error.message;}
}
async function renderUsers(){
  const list=document.getElementById("user-list");
  list.innerHTML=`<div class="empty-state">Loading accounts…</div>`;
  try{
    const result=await apiRequest("/api/users");
    list.innerHTML=result.users.map(user=>`<div class="user-entry" data-user-entry="${escapeHtml(user.id)}">
      <label class="field"><span>USERNAME</span><input data-user-username value="${escapeHtml(user.username)}" minlength="3" maxlength="32" pattern="[A-Za-z0-9._-]{3,32}" required></label>
      <label class="field"><span>DISPLAY NAME</span><input data-user-display-name value="${escapeHtml(user.displayName)}" maxlength="50" required></label>
      <label class="field"><span>ROLE</span><select data-user-role ${user.id===currentUser.id?"disabled":""}><option value="admin" ${user.role==="admin"?"selected":""}>Admin</option><option value="moderator" ${user.role==="moderator"?"selected":""}>Moderator</option><option value="viewer" ${user.role==="viewer"?"selected":""}>Viewer</option></select></label>
      <label class="field"><span>RESET PASSWORD</span><input data-user-password type="password" minlength="14" placeholder="Leave blank to keep current"></label>
      <div class="user-entry-actions"><button class="small-action" data-user-save>Save</button><button class="small-action deny" data-user-delete ${user.id===currentUser.id?"disabled":""}>Delete</button></div>
    </div>`).join("")||`<div class="empty-state">No accounts found.</div>`;
  }catch(error){
    list.innerHTML=`<div class="empty-state">Could not load accounts: ${escapeHtml(error.message)}</div>`;
  }
}
async function saveUser(entry){
  const username=entry.querySelector("[data-user-username]").value.trim();
  const displayName=entry.querySelector("[data-user-display-name]").value.trim();
  const role=entry.querySelector("[data-user-role]").value;
  const password=entry.querySelector("[data-user-password]").value;
  const payload={username,displayName,role};
  if(password)payload.password=password;
  try{
    const result=await apiRequest(`/api/users/${entry.dataset.userEntry}`,{method:"PUT",body:JSON.stringify(payload)});
    if(result.user.id===currentUser.id)setCurrentUser(result.user);
    document.getElementById("user-manager-message").textContent=`Updated ${result.user.displayName}.`;
    await renderUsers();
  }catch(error){document.getElementById("user-manager-message").textContent=error.message;}
}
async function deleteUser(entry){
  const username=entry.querySelector("[data-user-username]").value;
  if(!window.confirm(`Delete the dashboard account "${username}"?`))return;
  try{
    await apiRequest(`/api/users/${entry.dataset.userEntry}`,{method:"DELETE",body:"{}"});
    document.getElementById("user-manager-message").textContent=`Deleted ${username}.`;
    await renderUsers();
  }catch(error){document.getElementById("user-manager-message").textContent=error.message;}
}
let librarySearchResults=[];
let selectedLibraryResult=null;
let libraryAddOptionsReady=false;
let managedSeries=null;
let managedSeriesEpisodes=[];
let seriesManagerLoading=false;
function libraryItemExists(result,serviceId){
  return library.some(item=>item.source.toLowerCase()===serviceId&&
    ((result.tmdbId&&item.tmdbId===result.tmdbId)||(result.tvdbId&&item.tvdbId===result.tvdbId)));
}
async function loadLibraryOptions(){
  const serviceId=document.getElementById("library-add-service").value;
  const message=document.getElementById("library-add-message");
  const optionsBox=document.getElementById("library-add-options");
  libraryAddOptionsReady=false;
  document.getElementById("library-add-submit").disabled=true;
  message.textContent="Loading folders and profiles…";
  optionsBox.hidden=true;
  try{
    const options=await apiRequest(`/api/library/${serviceId}/options`);
    const rootSelect=document.getElementById("library-root-folder");
    const qualitySelect=document.getElementById("library-quality-profile");
    const languageSelect=document.getElementById("library-language-profile");
    rootSelect.innerHTML=options.rootFolders.map(item=>`<option value="${escapeHtml(item.path)}">${escapeHtml(item.path)}</option>`).join("");
    qualitySelect.innerHTML=options.qualityProfiles.map(item=>`<option value="${item.id}">${escapeHtml(item.name)}</option>`).join("");
    languageSelect.innerHTML=options.languageProfiles.map(item=>`<option value="${item.id}">${escapeHtml(item.name)}</option>`).join("");
    rootSelect.disabled=Boolean(options.selectionLocked);
    qualitySelect.disabled=Boolean(options.selectionLocked);
    document.getElementById("library-language-field").hidden=serviceId!=="sonarr";
    optionsBox.hidden=false;
    libraryAddOptionsReady=Boolean(options.rootFolders.length&&options.qualityProfiles.length&&
      (serviceId!=="sonarr"||options.languageProfiles.length));
    message.textContent=libraryAddOptionsReady
      ?(options.selectionLocked?"Folder and quality profile are locked by an Admin.":"Choose a title, folder, and profile.")
      :"Add a root folder and quality profile in the connected service first.";
  }catch(error){message.textContent=error.message;}
}
function renderLibrarySearchResults(){
  const serviceId=document.getElementById("library-add-service").value;
  const container=document.getElementById("library-add-results");
  container.innerHTML=librarySearchResults.map((item,index)=>{
    const alreadyAdded=libraryItemExists(item,serviceId);
    const hasServiceId=serviceId==="sonarr"?Boolean(item.tvdbId):Boolean(item.tmdbId);
    const selected=selectedLibraryResult===item;
    return `<button type="button" class="library-result${selected?" selected":""}" data-library-result="${index}" ${alreadyAdded||!hasServiceId?"disabled":""}><span><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.year||"Year unknown")}${alreadyAdded?" · Already in library":!hasServiceId?" · Missing service ID":""}</small></span><span>${selected?"Selected":alreadyAdded?"Added":"Choose"}</span>${item.overview?`<small class="library-result-overview">${escapeHtml(item.overview)}</small>`:""}</button>`;
  }).join("")||"";
}
async function searchLibraryTitles(){
  const serviceId=document.getElementById("library-add-service").value;
  const term=document.getElementById("library-add-title").value.trim();
  const message=document.getElementById("library-add-message");
  selectedLibraryResult=null;
  librarySearchResults=[];
  renderLibrarySearchResults();
  if(!term){message.textContent="Enter a title to search.";return;}
  message.textContent="Searching the connected catalog…";
  try{
    const result=await apiRequest(`/api/library/${serviceId}/search?term=${encodeURIComponent(term)}`);
    librarySearchResults=result.results;
    renderLibrarySearchResults();
    message.textContent=result.results.length?"Choose the correct match below.":"No matches found.";
  }catch(error){message.textContent=error.message;}
}
async function addSelectedLibraryTitle(){
  if(!selectedLibraryResult||!libraryAddOptionsReady)return;
  const serviceId=document.getElementById("library-add-service").value;
  const payload={
    tmdbId:selectedLibraryResult.tmdbId,
    tvdbId:selectedLibraryResult.tvdbId,
    rootFolderPath:document.getElementById("library-root-folder").value,
    qualityProfileId:Number(document.getElementById("library-quality-profile").value),
    languageProfileId:Number(document.getElementById("library-language-profile").value)
  };
  const button=document.getElementById("library-add-submit");
  button.disabled=true;
  try{
    const result=await apiRequest(`/api/library/${serviceId}`,{method:"POST",body:JSON.stringify(payload)});
    document.getElementById("library-add-dialog").close();
    toast(`Added ${result.title} to ${serviceId==="sonarr"?"Sonarr":"Radarr"}.`);
    await refreshDashboard();
  }catch(error){
    document.getElementById("library-add-message").textContent=error.message;
  }finally{button.disabled=!selectedLibraryResult||!libraryAddOptionsReady;}
}
async function deleteLibraryItem(button){
  const serviceId=button.dataset.libraryDelete;
  const item=library.find(media=>media.source.toLowerCase()===serviceId&&String(media.serviceItemId)===button.dataset.libraryId);
  if(!item)return;
  if(!window.confirm(`Remove "${item.title}" from ${serviceId==="sonarr"?"Sonarr":"Radarr"} and permanently delete its media files? This cannot be undone.`))return;
  button.disabled=true;
  try{
    await apiRequest(`/api/library/${serviceId}/${item.serviceItemId}`,{method:"DELETE",body:JSON.stringify({deleteFiles:true})});
    toast(`Removed ${item.title} and deleted its files.`);
    await refreshDashboard();
  }catch(error){toast(error.message);}
  finally{button.disabled=false;}
}
function selectedSeriesEpisodes(button){
  const scope=button.dataset.seriesScope;
  if(scope==="series")return managedSeriesEpisodes;
  if(scope==="season"){
    const seasonNumber=Number(button.dataset.seasonNumber);
    return managedSeriesEpisodes.filter(episode=>episode.seasonNumber===seasonNumber);
  }
  if(scope==="episode"){
    const episodeId=Number(button.dataset.episodeId);
    return managedSeriesEpisodes.filter(episode=>episode.id===episodeId);
  }
  return [];
}
function updateSeriesManagerControls(){
  document.querySelectorAll("#series-manage-dialog [data-series-action]").forEach(button=>{
    const selected=selectedSeriesEpisodes(button);
    const hasSelection=selected.length>0;
    const hasFiles=selected.some(episode=>episode.hasFile);
    button.disabled=seriesManagerLoading||!hasSelection||
      (button.dataset.seriesAction==="delete"&&!hasFiles);
  });
}
function formatEpisodeDate(episode){
  const dateOnly=episode.airDate||"";
  let date;
  if(/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)){
    const [year,month,day]=dateOnly.split("-").map(Number);
    date=new Date(year,month-1,day);
  }else{
    date=new Date(episode.airDateUtc||"");
  }
  return Number.isNaN(date.getTime())?"Air date unavailable"
    :new Intl.DateTimeFormat(undefined,{dateStyle:"medium"}).format(date);
}
function renderSeriesManagerEpisodes(){
  const seasons=[...new Set(managedSeriesEpisodes.map(episode=>episode.seasonNumber))].sort((a,b)=>a-b);
  const sortedEpisodes=managedSeriesEpisodes.slice()
    .sort((a,b)=>a.seasonNumber-b.seasonNumber||a.episodeNumber-b.episodeNumber);
  const markup=seasons.map(season=>{
    const episodes=sortedEpisodes.filter(episode=>episode.seasonNumber===season);
    const downloaded=episodes.filter(episode=>episode.hasFile).length;
    const heading=season===0?"Specials":`Season ${season}`;
    const seasonId=`series-season-episodes-${season}`;
    const episodeRows=episodes.map(episode=>{
      const code=`S${String(episode.seasonNumber).padStart(2,"0")}E${String(episode.episodeNumber).padStart(2,"0")}`;
      const status=episode.hasFile?"Downloaded":episode.monitored?"Missing":"Unmonitored";
      const statusClass=episode.hasFile?"series-file-downloaded":episode.monitored?"series-file-missing":"series-file-unmonitored";
      const file=episode.file;
      const fileDetails=file
        ?`<small class="series-episode-file">${escapeHtml(file.name||"Media file")}${file.quality?` · ${escapeHtml(file.quality)}`:""}${file.size?` · ${formatBytes(file.size)}`:""}</small>`
        :`<small class="series-episode-file">${episode.hasFile?"File details unavailable":escapeHtml(status)}</small>`;
      return `<div class="series-episode-row"><span class="series-episode-code">${code}</span><div class="series-episode-description"><b>${escapeHtml(episode.title)}</b><small>${escapeHtml(formatEpisodeDate(episode))}${episode.runtime?` · ${episode.runtime} min`:""}</small>${fileDetails}</div><span class="series-file-status ${statusClass}">${status}</span><div class="series-episode-actions"><button class="small-action deny" data-series-action="delete" data-series-scope="episode" data-episode-id="${episode.id}" type="button" ${episode.hasFile?"":"disabled"}>Delete file</button><button class="small-action" data-series-action="search" data-series-scope="episode" data-episode-id="${episode.id}" type="button">Search</button></div></div>`;
    }).join("");
    return `<section class="series-season-panel"><div class="series-season-header"><button class="series-season-toggle" data-season-toggle aria-expanded="true" aria-controls="${seasonId}" type="button"><span class="series-season-chevron">⌄</span><b>${heading}</b><small>${downloaded} of ${episodes.length} episodes downloaded</small></button><div class="series-season-actions"><button class="small-action deny" data-series-action="delete" data-series-scope="season" data-season-number="${season}" type="button" ${downloaded?"":"disabled"}>Delete files</button><button class="small-action" data-series-action="search" data-series-scope="season" data-season-number="${season}" type="button">Search season</button></div></div><div class="series-season-episodes" id="${seasonId}">${episodeRows}</div></section>`;
  }).join("");
  const downloaded=managedSeriesEpisodes.filter(episode=>episode.hasFile).length;
  document.getElementById("series-season-list").innerHTML=markup||`<div class="empty-state">Sonarr returned no episodes for this series.</div>`;
  document.getElementById("series-manager-message").textContent=
    `${managedSeriesEpisodes.length} episodes · ${downloaded} with files.`;
  updateSeriesManagerControls();
}
async function loadManagedSeriesEpisodes(){
  const result=await apiRequest(`/api/library/sonarr/${managedSeries.serviceItemId}/episodes`);
  managedSeriesEpisodes=result.episodes;
  renderSeriesManagerEpisodes();
}
async function openSeriesManager(button){
  managedSeries=library.find(item=>item.kind==="series"&&String(item.serviceItemId)===button.dataset.seriesManage);
  if(!managedSeries)return;
  managedSeriesEpisodes=[];
  seriesManagerLoading=true;
  document.getElementById("series-manager-title").textContent=managedSeries.title;
  document.getElementById("series-manager-message").textContent="Loading episodes from Sonarr…";
  document.getElementById("series-season-list").innerHTML="";
  document.getElementById("series-manage-dialog").showModal();
  updateSeriesManagerControls();
  try{await loadManagedSeriesEpisodes();}
  catch(error){document.getElementById("series-manager-message").textContent=error.message;}
  finally{seriesManagerLoading=false;updateSeriesManagerControls();}
}
function seriesSelectionPayload(button){
  const scope=button.dataset.seriesScope;
  const payload={scope};
  if(scope==="season")payload.seasonNumber=Number(button.dataset.seasonNumber);
  if(scope==="episode")payload.episodeId=Number(button.dataset.episodeId);
  return payload;
}
async function deleteSelectedSeriesFiles(button,payload){
  if(!managedSeries)return;
  const scopeLabel=payload.scope==="series"?"all episode files in this series"
    :payload.scope==="season"?`all episode files in Season ${payload.seasonNumber}`:"the selected episode file";
  if(!window.confirm(`Permanently delete ${scopeLabel} for "${managedSeries.title}"? The Sonarr series will remain monitored so it can be searched again.`))return;
  button.disabled=true;
  seriesManagerLoading=true;
  updateSeriesManagerControls();
  try{
    const result=await apiRequest(`/api/library/sonarr/${managedSeries.serviceItemId}/files`,{
      method:"DELETE",
      body:JSON.stringify({...payload,confirm:true})
    });
    await refreshDashboard();
    await loadManagedSeriesEpisodes();
    document.getElementById("series-manager-message").textContent=`Deleted ${result.deletedFiles} episode file${result.deletedFiles===1?"":"s"}.`;
  }catch(error){document.getElementById("series-manager-message").textContent=error.message;}
  finally{seriesManagerLoading=false;updateSeriesManagerControls();}
}
async function searchSelectedSeries(button,payload){
  if(!managedSeries)return;
  button.disabled=true;
  seriesManagerLoading=true;
  updateSeriesManagerControls();
  try{
    const result=await apiRequest(`/api/library/sonarr/${managedSeries.serviceItemId}/search`,{
      method:"POST",
      body:JSON.stringify(payload)
    });
    document.getElementById("series-manager-message").textContent=`Sonarr ${result.command} queued.`;
    toast(`Search queued for ${managedSeries.title}.`);
    await refreshDashboard();
  }catch(error){document.getElementById("series-manager-message").textContent=error.message;}
  finally{seriesManagerLoading=false;updateSeriesManagerControls();}
}
async function updateRequestStatus(button){
  const action=button.dataset.requestAction;
  const requestId=button.dataset.requestId;
  const item=requests.find(request=>request.id===requestId);
  if(!item||!["approve","decline"].includes(action))return;
  button.disabled=true;
  try{
    await apiRequest(`/api/requests/${requestId}/${action}`,{method:"POST",body:"{}"});
    toast(`${item.title} ${action==="approve"?"approved":"declined"}.`);
    await refreshDashboard();
  }catch(error){toast(error.message);}
  finally{button.disabled=false;}
}
async function deleteSeerrRequest(button){
  if(!isAdmin())return;
  const requestId=button.dataset.requestDelete;
  const item=requests.find(request=>request.id===requestId);
  if(!item||!window.confirm(`Remove "${item.title}" from Seerr? This will not remove it from Sonarr or Radarr.`))return;
  button.disabled=true;
  try{
    await apiRequest(`/api/requests/${requestId}`,{method:"DELETE",body:JSON.stringify({confirm:true})});
    toast(`Removed the Seerr request for ${item.title}.`);
    await refreshDashboard();
  }catch(error){toast(error.message);}
  finally{button.disabled=false;}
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
    if(options.signal&&options.signal.aborted)throw new Error("Arrcadia did not respond in time. Check that the backend and services are reachable.");
    throw new Error("Cannot reach Arrcadia backend.");
  }
  let result={};
  try{result=await response.json()}catch{
    if(options.signal&&options.signal.aborted)throw new Error("Arrcadia did not respond in time. Check that the backend and services are reachable.");
  }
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
  stopDownloadsRefresh();
  screen.hidden=false;
  document.getElementById("app-shell").hidden=true;
  form.hidden=unavailable;
  confirmField.hidden=mode!=="setup";
  const username=document.getElementById("auth-username");
  username.disabled=unavailable;
  username.autocomplete="username";
  if(mode!=="unavailable"&&!username.value)username.value="admin";
  document.getElementById("auth-retry").hidden=!unavailable;
  document.getElementById("auth-eyebrow").textContent=unavailable?"BACKEND REQUIRED":"SECURE SERVER ACCESS";
  document.getElementById("auth-title").textContent=unavailable?"Backend unavailable":mode==="setup"?"Create your admin account":"Sign in";
  document.getElementById("auth-description").textContent=unavailable
    ?"Start the Arrcadia Docker service, then open its Tailscale address. Do not enter credentials on the static demo page."
    :mode==="setup"?"First run only. Create the Admin username and a strong password for this Arrcadia instance."
    :"Sign in to manage your home server dashboard.";
  document.getElementById("auth-password-label").textContent=mode==="setup"?"ADMIN PASSWORD":"PASSWORD";
  document.getElementById("auth-password").autocomplete=mode==="setup"?"new-password":"current-password";
  document.getElementById("auth-password").minLength=mode==="setup"?14:1;
  document.getElementById("auth-submit").textContent=mode==="setup"?"Create Admin account":"Sign in";
  error.textContent=message;
  error.hidden=!message;
}
async function bootstrap(){
  try{
    const response=await fetch("/api/session",{credentials:"same-origin",cache:"no-store"});
    if(!response.ok)throw new Error("Backend health check failed.");
    const session=await response.json();
    if(session.authenticated){
      if(!session.user)throw new Error("The server did not return the signed-in account.");
      setCurrentUser(session.user);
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
  if(id==="qbittorrent"||id==="truenas"){
    payload.username=row.querySelector(`#username-${id}`).value;
    if(id==="qbittorrent")payload.password=row.querySelector(`#secret-${id}`).value;
    else payload.secret=row.querySelector(`#secret-${id}`).value;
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
  const title={overview:"Overview",requests:"Requests",library:"Library",calendar:"Calendar",downloads:"Downloads",services:"Services",settings:"Settings"}[name]||"Overview";
  document.getElementById("page-name").textContent=title;
  if(name==="settings")renderSettingsTab();
  if(name==="calendar")loadCalendar();
  if(name==="downloads")scheduleDownloadsRefresh();
  else stopDownloadsRefresh();
  window.scrollTo({top:0,behavior:"smooth"});
}
document.addEventListener("click",event=>{
  const viewButton=event.target.closest("[data-view]");
  if(viewButton){event.preventDefault();showView(viewButton.dataset.view);return}
  const requestAction=event.target.closest("[data-request-action]");
  if(requestAction){updateRequestStatus(requestAction);return}
  const requestDelete=event.target.closest("[data-request-delete]");
  if(requestDelete){deleteSeerrRequest(requestDelete);return}
  const libraryDelete=event.target.closest("[data-library-delete]");
  if(libraryDelete){deleteLibraryItem(libraryDelete);return}
  const seriesManage=event.target.closest("[data-series-manage]");
  if(seriesManage){openSeriesManager(seriesManage);return}
  const seriesAction=event.target.closest("[data-series-action]");
  if(seriesAction){
    const payload=seriesSelectionPayload(seriesAction);
    if(seriesAction.dataset.seriesAction==="delete")deleteSelectedSeriesFiles(seriesAction,payload);
    else searchSelectedSeries(seriesAction,payload);
    return;
  }
  const seasonToggle=event.target.closest("[data-season-toggle]");
  if(seasonToggle){
    const content=document.getElementById(seasonToggle.getAttribute("aria-controls"));
    if(content){
      content.hidden=!content.hidden;
      seasonToggle.setAttribute("aria-expanded",String(!content.hidden));
    }
    return;
  }
  const defaultSave=event.target.closest("[data-library-default-save]");
  if(defaultSave){saveLibraryDefaults(defaultSave.closest("[data-library-default-service]"));return}
  const defaultClear=event.target.closest("[data-library-default-clear]");
  if(defaultClear){clearLibraryDefaults(defaultClear.closest("[data-library-default-service]"));return}
  const defaultRetry=event.target.closest("[data-library-default-retry]");
  if(defaultRetry){renderLibraryDefaults();return}
  const userSave=event.target.closest("[data-user-save]");
  if(userSave){saveUser(userSave.closest("[data-user-entry]"));return}
  const userDelete=event.target.closest("[data-user-delete]");
  if(userDelete){deleteUser(userDelete.closest("[data-user-entry]"));return}
  const libraryResult=event.target.closest("[data-library-result]");
  if(libraryResult){
    selectedLibraryResult=librarySearchResults[Number(libraryResult.dataset.libraryResult)]||null;
    renderLibrarySearchResults();
    document.getElementById("library-add-submit").disabled=!selectedLibraryResult||!libraryAddOptionsReady;
    return;
  }
  const settingsTabButton=event.target.closest("[data-settings-tab]");
  if(settingsTabButton){renderSettingsTab(settingsTabButton.dataset.settingsTab);return}
  const save=event.target.closest(".save-service");
  if(save){saveServiceConnection(save.dataset.service);return}
  const test=event.target.closest(".test-service");
  if(test){testServiceConnection(test.dataset.service);return}
  const clear=event.target.closest(".clear-service");
  if(clear){clearServiceConnection(clear.dataset.service);return}
});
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
document.getElementById("user-create-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const username=document.getElementById("new-user-username").value.trim();
  const displayName=document.getElementById("new-user-display-name").value.trim();
  const role=document.getElementById("new-user-role").value;
  const password=document.getElementById("new-user-password").value;
  const message=document.getElementById("user-manager-message");
  try{
    await apiRequest("/api/users",{method:"POST",body:JSON.stringify({username,displayName,role,password})});
    event.target.reset();
    message.textContent=`Created the ${roleLabel(role)} account "${username}".`;
    await renderUsers();
  }catch(error){message.textContent=error.message;}
});
document.getElementById("account-password-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const currentPassword=document.getElementById("current-password").value;
  const password=document.getElementById("new-password").value;
  const confirmation=document.getElementById("confirm-new-password").value;
  const message=document.getElementById("account-password-message");
  if(password!==confirmation){message.textContent="The new passwords do not match.";return;}
  try{
    await apiRequest("/api/account/password",{method:"PUT",body:JSON.stringify({currentPassword,password})});
    event.target.reset();
    message.textContent="Password updated.";
  }catch(error){message.textContent=error.message;}
});
document.getElementById("auth-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const username=document.getElementById("auth-username").value.trim();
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
      body:JSON.stringify({username,password})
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
  const matches=[...library.filter(x=>x.title.toLowerCase().includes(term)).map(x=>({label:x.title,detail:"Library",view:"library",logo:x.kind==="series"?"TV":"MV",className:x.kind==="series"?"sonarr":"radarr"})),...services.filter(x=>x.name.toLowerCase().includes(term)).map(x=>({label:x.name,detail:"Service",view:"services",logo:x.logo,className:x.className})),...("calendar".includes(term)?[{label:"Calendar",detail:"Sonarr schedule",view:"calendar",logo:"▦",className:"sonarr"}]:[])];
  results.innerHTML=matches.map(r=>`<div class="search-result" data-view="${r.view}"><span class="service-logo ${r.className}">${r.logo}</span>${escapeHtml(r.label)}<span style="margin-left:auto;color:#7e8578">${escapeHtml(r.detail)}</span></div>`).join("")||`<div class="empty-state">No results found.</div>`;
});
document.addEventListener("keydown",event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="k"){event.preventDefault();document.getElementById("search-dialog").showModal();document.getElementById("global-search").focus()}});
document.addEventListener("visibilitychange",()=>{if(document.hidden)stopDownloadsRefresh();else scheduleDownloadsRefresh()});
document.getElementById("manage-services").addEventListener("click",()=>showView("services"));
document.getElementById("add-service").addEventListener("click",()=>{showView("settings");toast("Choose a service below to add its connection details.")});
document.getElementById("add-library-item").addEventListener("click",()=>{
  if(!canManageMedia())return;
  selectedLibraryResult=null;
  librarySearchResults=[];
  libraryAddOptionsReady=false;
  document.getElementById("library-add-title").value="";
  document.getElementById("library-add-results").innerHTML="";
  document.getElementById("library-add-submit").disabled=true;
  document.getElementById("library-add-message").textContent="";
  document.getElementById("library-add-dialog").showModal();
  loadLibraryOptions();
});
document.getElementById("close-library-add").addEventListener("click",()=>document.getElementById("library-add-dialog").close());
document.getElementById("library-add-service").addEventListener("change",()=>{
  selectedLibraryResult=null;
  librarySearchResults=[];
  libraryAddOptionsReady=false;
  document.getElementById("library-add-results").innerHTML="";
  document.getElementById("library-add-submit").disabled=true;
  loadLibraryOptions();
});
document.getElementById("library-add-search-button").addEventListener("click",searchLibraryTitles);
document.getElementById("library-add-title").addEventListener("keydown",event=>{
  if(event.key==="Enter"){event.preventDefault();searchLibraryTitles();}
});
document.getElementById("library-add-submit").addEventListener("click",addSelectedLibraryTitle);
document.getElementById("close-series-manager").addEventListener("click",()=>document.getElementById("series-manage-dialog").close());
document.getElementById("calendar-previous").addEventListener("click",()=>moveCalendarMonth(-1));
document.getElementById("calendar-next").addEventListener("click",()=>moveCalendarMonth(1));
document.getElementById("calendar-today").addEventListener("click",()=>{
  const today=new Date();
  calendarMonth=new Date(today.getFullYear(),today.getMonth(),1);
  loadCalendar();
});
document.getElementById("calendar-refresh").addEventListener("click",loadCalendar);
document.getElementById("today-label").textContent=new Intl.DateTimeFormat(undefined,{weekday:"long",month:"long",day:"numeric",year:"numeric"}).format(new Date()).toUpperCase();
renderRequests();renderLibrary();renderDownloads();renderServices();renderCalendar();
bootstrap();
