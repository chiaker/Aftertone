"use strict";

const artistCache=new Map();
let redrawTracks=null;
function windowTracks(frame,tracks,mode,labels){
  if(tracks.length<120)return replaceList(frame,tracks,mode,tracks,labels);
  const height=64, root=elements.content;
  frame.classList.add("window-tracks");
  frame.style.height=height*tracks.length+"px";
  frame.entriesList=tracks;
  let start=-1,end=-1;
  redrawTracks=()=>{
    if(!frame.isConnected)return;
    const top=root.getBoundingClientRect().top-frame.getBoundingClientRect().top;
    const first=Math.max(0,Math.min(tracks.length-1,Math.floor(top/height)));
    const last=Math.min(tracks.length,first+Math.ceil(root.clientHeight/height)+1);
    if(start>=0 && (start===0 || first>=start+5) && (end===tracks.length || last<=end-5))return;
    start=Math.max(0,first-16); end=Math.min(tracks.length,last+16);
    const focus=frame.contains(document.activeElement)?document.activeElement.closest(".track-row")?.dataset.url:null;
    frame.style.paddingTop=start*height+"px";
    replaceList(frame,tracks.slice(start,end),mode,tracks,labels,false,start);
    if(mode==="favorites")likesVisible=end;
    for(const row of frame.children){
      if(focus && row.dataset.url===focus)row.querySelector(".track-main").focus({preventScroll:true});
      row.classList.toggle("running",row.track.url===current?.url && !!active?.playing);
    }
  };
  redrawTracks();
}
const libraryKey="aftertone.library.v1";
let cacheTimer,mini=false,latestVersion="",sleepUntil=0,sleepTimer,restoreOnConnect=null;
let retryStamp=0;
const activityLog=[];
function logEvent(code){
  activityLog.unshift(new Date().toLocaleTimeString()+"  "+code);
  activityLog.length=Math.min(40,activityLog.length);
}
function restoreLibrary(){
  if(!credentialStatus.connected)return;
  const data=readLocal(libraryKey);
  if(!credentialStatus.connected || !credentialStatus.cacheId || data.id!==credentialStatus.cacheId ||
    Date.now()-data.at>86400000) {clearLibrary();return;}
  for(const key of ["likes","playlists","feed","recent","saved","stations"]){
    const value=data[key];
    if(!Array.isArray(value?.tracks) || Date.now()-(value.fetchedAt||data.at)>86400000) continue;
    library[key]={tracks:value.tracks,visible:100,next:value.next,fetchedAt:value.fetchedAt||data.at,cached:true};
  }
  artistCache.clear();
  for(const entry of Array.isArray(data.artists)?data.artists:[]){
    if(entry?.artist?.urn && Date.now()-entry.at<86400000 && Array.isArray(entry.tracks))artistCache.set(entry.artist.urn,entry);
  }
  if(library.likes) indexLikes();
}
function clearLibrary(){
  artistCache.clear();
  clearTimeout(cacheTimer);
  localStorage.removeItem(libraryKey);
}
function cacheLibrary(){
  if(!credentialStatus.connected || !credentialStatus.cacheId || signingOut) return;
  const owner=credentialStatus.cacheId;
  clearTimeout(cacheTimer);
  cacheTimer=setTimeout(()=>{
    if(owner!==credentialStatus.cacheId || signingOut || !credentialStatus.connected || library.likes?.loading)return;
    const data={id:credentialStatus.cacheId,at:Date.now()};
    for(const [kind,state] of Object.entries(library)){
      if(state.error || !state.tracks || (state.loading && !state.tracks.length)) continue;
      data[kind]={tracks:state.tracks,next:state.next,fetchedAt:state.fetchedAt||Date.now()};
    }
    try {
      data.artists=[...artistCache.values()];
      let value=JSON.stringify(data);
      while(value.length>2500000 && data.artists.length){data.artists.shift();value=JSON.stringify(data);}
      if(value.length<=2500000) localStorage.setItem(libraryKey,value);
      else clearLibrary();
    }catch{clearLibrary();logEvent("Не хватило места для кеша");}
  },650);
}
function cacheSize(){
  return (new Blob([localStorage.getItem(libraryKey)||""]).size/1048576).toFixed(2)+" МБ";
}

function restartStream(session){
  if(session!==active || !current || session.seeking || session.manualPause || session.prompt || session.failed || session.ended) return;
  const position=session.position||session.resumeAt||0;
  if(!navigator.onLine){restoreOnConnect=session;return;}
  if(Date.now()-retryStamp<30000) return;
  retryStamp=Date.now();
  logEvent("Восстановление воспроизведения");
  session.ready=false;
  resume={track:current,position};
  playTrack(current,false);
}
function observeProgress(session,position){
  const now=Date.now();
  if(!session.playing || session.seeking || session.lastProgress!==position || session.prompt){
    session.progressAt=now;
    session.lastProgress=position;
  }
}
function restoreDevice(){
  const s=active;
  if(!s?.ready || s.failed || s.ended || s.manualPause || !s.playing)return;
  s.widget.setVolume(storage.volume);
  if(s.audio?.paused && !s.audio.ended)s.widget.play();
}
function checkPlayer(){
  const s=active;
  if(s?.playing && (s.site || s.audio) && s.progressAt && Date.now()-s.progressAt>17000 &&
      !s.seeking && !s.prompt && !s.manualPause && (!current.duration || current.duration-s.position>1500)){
    s.progressAt=Date.now();
    restartStream(s);
  }
  if(sleepUntil>0 && Date.now()>=sleepUntil) sleepNow();
}
function sleepNow(){
  sleepUntil=0;
  clearTimeout(sleepTimer);
  if(active?.playing) elements.play.click();
  else if(active && !active.ready && !active.failed){
    if(active.site)request("site",{action:"close"}).catch(()=>{});
    detachWidget();elements["widget-pane"].replaceChildren();
    resume={track:current,position:0};setPlaying(false);refreshTransport();
  }
  toast("Таймер сна · пауза");
}
function setSleep(minutes){
  clearTimeout(sleepTimer);
  sleepUntil=minutes>0?Date.now()+minutes*60000:minutes;
  if(minutes>0) sleepTimer=setTimeout(sleepNow,minutes*60000);
  toast(minutes===-1?"Пауза в конце трека":minutes?"Таймер сна · "+minutes+" мин":"Таймер отключён");
}
function sleepLabel(){
  return sleepUntil>0?"Сон в "+new Date(sleepUntil).toLocaleTimeString("ru",{hour:"2-digit",minute:"2-digit"}):sleepUntil===-1?"Сон после трека":"Таймер сна";
}
function sleepOptions(){
  const d=sheet(sleepLabel());
  for(const n of [15,30,45,60,-1,0]){
    const b=actionButton(n===-1?"До конца трека":n?n+" мин":"Выключить",()=>{setSleep(n);d.close();});
    b.classList.add("pick-list");
    d.append(b);
  }
}
async function setMini(enabled){
  if(document.body.classList.contains("immersive")) toggleScreen(false);
  try{
    mini=await request("window_mode",{mode:"mini",enabled});
    clearSelection();
    if(mini)elements.search.blur();
    document.body.classList.toggle("mini",mini);
    $("mini-exit").hidden=!mini;
    closeMenu();
  }catch(e){toast(e.message);}
}
function setting(title,detail,control){
  const row=node("section","setting glass"),info=node("div");
  info.append(node("h2","",title));
  if(detail)info.append(node("p","",detail));
  row.append(info,control);
  elements.content.append(row);
}
function preference(id,title,info,windows=false){
  const label=node("label","toggle"),input=node("input");
  input.type="checkbox";input.role="switch";input.id="pref-"+id;
  input.setAttribute("aria-label",title);
  input.checked=id==="startup"?!!credentialStatus.startup:!!storage[id];
  label.append(input);
  input.onchange=async()=>{
    input.disabled=true;
    try{
      const value=windows?await request("window_mode",{mode:id,enabled:input.checked}):input.checked;
      if(value!==input.checked)throw Error("Windows не применила настройку");
      if(id==="startup") credentialStatus.startup=value;
      else {storage[id]=value;save();}
      if(id==="adaptive")applyAccent();
      if(id==="checkUpdates" && value)checkRelease(true);
    }catch(e){input.checked=!input.checked;toast(e.message);}
    finally{input.disabled=false;}
  };
  setting(title,info,label);
}
const portablePrefs=["accent","adaptive","theme","filtersHidden","shuffleLikes","autoplay","repeat","leftWidth","rightWidth"];
function preferencesDialog(){
  const d=sheet("Перенос оформления и настроек");
  const field=node("textarea","prefs");
  field.value=JSON.stringify(Object.fromEntries(portablePrefs.map(k=>[k,storage[k]])),null,2);
  field.setAttribute("aria-label","Настройки JSON");
  const controls=node("div","setting-actions");
  controls.append(actionButton("Скопировать",async()=>{
    try{await navigator.clipboard.writeText(field.value);d.close();toast("Настройки скопированы");}catch{field.select();}
  }),actionButton("Применить",()=>{
    try{applyPreferences(JSON.parse(field.value));d.close();}catch{field.setCustomValidity("Проверь формат настроек");field.reportValidity();}
  }),actionButton("По умолчанию",()=>{applyPreferences({});d.close();}));
  field.oninput=()=>field.setCustomValidity("");
  d.append(node("p","page-description","Скопируй настройки или вставь сохранённый JSON. Аккаунт, история и ключи останутся без изменений."),field,controls);
}
function applyPreferences(input){
  if(!input || typeof input!=="object" || Array.isArray(input))throw Error();
  const defaults={accent:accents[0][1],adaptive:false,theme:"glass",filtersHidden:false,shuffleLikes:false,autoplay:true,repeat:"off",leftWidth:0,rightWidth:0};
  for(const k of portablePrefs){
    if(!(k in input))continue;
    if(typeof input[k]!==typeof defaults[k] || (k==="accent" && !accents.some(a=>a[1]===input[k])) ||
      (k==="theme" && !["glass","flat"].includes(input[k])) ||
      (k==="repeat" && !["one","off","all"].includes(input[k])) ||
      (k.endsWith("Width") && (!Number.isInteger(input[k]) || input[k]<0 || input[k]>440)))throw Error();
    defaults[k]=input[k];
  }
  if(storage.shuffleLikes!==defaults.shuffleLikes)toggleShuffle();
  Object.assign(storage,defaults);
  save();document.documentElement.dataset.theme=storage.theme;applyAccent();resizePanels();showRepeat();radioUI();
  render("settings",elements.content.scrollTop);
}
function newerVersion(tag,local){
  if(!/^v?\d+\.\d+\.\d+$/.test(tag))return false;
  const v=tag.replace(/^v/,"").split(".").map(Number),l=local.split("-")[0].split(".").map(Number);
  for(let i=0;i<3;i++)if(v[i]!==l[i])return v[i]>l[i];
  return local.includes("-");
}
function aboutApp(){
  const d=sheet("Aftertone "+(credentialStatus.version||""));
  d.append(node("p","page-description","Неофициальный клиент SoundCloud для Windows 11"));
  const changes=[
    ["1.0.1","Чёткие обложки на главной и в профиле исполнителя. Установщик Setup.exe."],
    ["1.0.0","Восстановление после сна и смены аудиоустройства. Обновление сохранённых списков в фоне."],
    ["0.9.7","Обновления из приложения и журнал изменений"],
    ["0.9.6","Недавние исполнители, поиск в плейлистах и сортировка библиотеки"],
    ["0.9.5","Переходы между страницами и компактное окно"],
    ["0.9.4","Тихие уведомления Windows о смене трека"],
    ["0.9.3","Быстрая прокрутка больших коллекций и кеш исполнителей"],
    ["0.9.2","Восстановление воспроизведения, мини-плеер, трей и таймер сна"]
  ];
  for(const [v,label] of changes)d.append(node("strong","",v),node("p","page-description",label));
  d.append(actionButton("Релизы на GitHub",()=>request("updates",{open:true}).catch(e=>toast(e.message))));
}
function confirmUpdate(){
  const tag=latestVersion;
  const d=sheet("Обновить до "+tag+"?");
  const message=node("p","page-description","Скачаем MSI из GitHub Releases и сверим SHA-256. После проверки Aftertone закроется и откроется установщик Windows. Для переносной версии скачай ZIP из раздела «Релизы».");
  const start=actionButton("Скачать и установить",async()=>{
    start.disabled=true;
    message.textContent="Загружаем и проверяем установщик…";
    d.querySelector("button").disabled=true;
    d.oncancel=e=>e.preventDefault();
    try{checkpoint();await request("updates",{open:false,install:tag},120000);}
    catch(e){message.textContent=e.message;start.disabled=false;d.oncancel=null;d.querySelector("button").disabled=false;}
  });
  d.append(message,start);
}
async function checkRelease(silent){
  try{
    const tag=await request("updates",{open:false});
    latestVersion=newerVersion(tag,credentialStatus.version||"0.0.0")?tag:"";
    if(latestVersion)toast("Доступна версия "+tag+" · Настройки");
    else if(!silent)toast("Установлена актуальная версия");
    if(page==="settings")render(page,elements.content.scrollTop);
  }catch(e){if(!silent)toast(e.message);}
}
function desktopSettings(){
  preference("adaptive","Цвет обложки","Автоматический акцент во время прослушивания");
  preference("tray","Закрывать в трей","Музыка продолжит играть. Для выхода нажми ПКМ по значку в трее.",true);
  preference("notifications","Уведомления о треках","Тихие уведомления Windows при смене песни · для версии из MSI");
  preference("startup","Запускать при входе в Windows","",true);
  setting("Мини-плеер","Поверх других окон · Ctrl + M",actionButton("Открыть",()=>setMini(true)));
  setting("Таймер сна","Остановить музыку через заданное время",actionButton(sleepUntil?sleepLabel():"Настроить",sleepOptions));
  setting("Кеш библиотеки",cacheSize()+" · Только данные списков",actionButton("Очистить",()=>{clearLibrary();render(page,elements.content.scrollTop);}));
  setting("Оформление и режимы","Без аккаунта и ключей",actionButton("Перенос и сброс",preferencesDialog));
  if(storage.hiddenSongs.length)setting("Скрыто из радио",String(storage.hiddenSongs.length),actionButton("Вернуть все",()=>{storage.hiddenSongs=[];save();render(page,elements.content.scrollTop);}));
  preference("checkUpdates","Проверять обновления","Запрашивать версию на GitHub при запуске");
  const controls=node("div","setting-actions");
  if(latestVersion)controls.append(actionButton("Обновить до "+latestVersion,confirmUpdate));
  controls.append(actionButton("О приложении",aboutApp),actionButton("Проверить",()=>checkRelease(false)),
    actionButton("Диагностика",()=>{const d=sheet("События этого запуска");d.append(node("pre","events",activityLog.join("\n")||"Сбоев не зарегистрировано"));}));
  setting("Aftertone "+(credentialStatus.version||""),"Неофициальный клиент SoundCloud",controls);
}
let accentRequest=0;
function applyAccent(){
  const rev=++accentRequest;
  const root=document.documentElement;
  root.style.setProperty("--accent",storage.accent);
  if(!storage.adaptive || !current?.artwork)return;
  let url;
  try {url=new URL(current.artwork);}catch{return;}
  if(url.protocol!=="https:" || !url.hostname.endsWith(".sndcdn.com"))return;
  const img=new Image();
  img.crossOrigin="anonymous";
  img.referrerPolicy="no-referrer";
  img.onload=()=>{
    if(rev!==accentRequest)return;
    const c=node("canvas");c.width=c.height=12;
    const ctx=c.getContext("2d");ctx.drawImage(img,0,0,12,12);
    const pixels=ctx.getImageData(0,0,12,12).data;
    let score=0,best;
    for(let i=0;i<pixels.length;i+=4){
      const triple=[pixels[i],pixels[i+1],pixels[i+2]];
      const sat=Math.max(...triple)-Math.min(...triple);
      if(sat>score && sat>24){score=sat;best=triple;}
    }
    if(best)root.style.setProperty("--accent","rgb("+best.map(n=>Math.round(154+n*.395)).join(",")+")");
  };
  img.src=url.href;
}
function resizePanels(){
  const shell=document.querySelector(".shell");
  for(const [key,min,max] of [["leftWidth",176,276],["rightWidth",230,Math.min(426,Math.floor(innerWidth*.33))]]){
    if(storage[key])shell.style.setProperty("--"+key,Math.min(max,Math.max(min,storage[key]))+"px");
    else shell.style.removeProperty("--"+key);
  }
}
function initPanels(){
  for(const [name,key,sign] of [["masthead","leftWidth",1],["rail","rightWidth",-1]]){
    const box=document.querySelector("."+name);
    const grip=node("div","resize-grip "+name+"-grip");
    grip.title="Изменить ширину · двойной щелчок для сброса";
    document.querySelector(".shell").append(grip);
    grip.onpointerdown=e=>{
      if(e.button!==0)return;
      const x=e.clientX,width=box.offsetWidth;
      grip.setPointerCapture(e.pointerId);
      grip.onpointermove=event=>{
        storage[key]=Math.max(160,Math.min(426,width+sign*(event.clientX-x)));
        resizePanels();
      };
    };
    grip.onlostpointercapture=()=>{grip.onpointermove=null;save();};
    grip.ondblclick=()=>{storage[key]=0;resizePanels();save();};
  }
  window.addEventListener("resize",resizePanels);
  resizePanels();
}
const prevViews=[],nextViews=[],positions=new Map();
let navigating=false;
function snapshotView(){
  return {page,top:elements.content.scrollTop,artistView,search,section,activeMix,text:page==="search"?search.query:elements.search.value};
}
function transitionTo(view,top){
  if(view===page)return top;
  clearSelection();
  if(!navigating){
    const here=snapshotView();
    if(["home","queue","history","library","settings"].includes(here.page))here.text="";
    positions.set(page,here.top);
    prevViews.push(here);
    if(prevViews.length>40)prevViews.shift();
    nextViews.length=0;
    if(["library","history","home","settings","queue"].includes(view) && !top)top=positions.get(view)||0;
  }
  updateArrows();
  return top;
}
function updateArrows(){
  $("nav-back").disabled=!prevViews.length;
  $("nav-forward").disabled=!nextViews.length;
}
function navigateHistory(delta){
  if(mini || document.querySelector("dialog[open]") || document.body.classList.contains("immersive"))return;
  const dest=(delta<0?prevViews:nextViews).pop();
  if(!dest)return;
  (delta<0?nextViews:prevViews).push(snapshotView());
  clearTimeout(searchTimer);++searchGeneration;
  navigating=true;
  try{
    if(dest.page==="artist")artistView=dest.artistView;
    if(dest.page==="mix")activeMix=dest.activeMix;
    if(dest.page==="search")search=dest.search;
    if(dest.page==="library")section=dest.section;
    render(dest.page,dest.top);
    if(dest.page!=="favorites")elements.search.value=dest.text||"";
  }finally{navigating=false;updateArrows();}
}
function historySuggestions(){
  const wrap=$("query-history");
  wrap.replaceChildren();
  wrap.hidden=true;
  const artists=credentialStatus.connected?[...artistCache.values()].reverse().slice(0,4):[];
  if(mini || (!storage.queries.length && !artists.length) || elements.search.value || ["favorites","artist"].includes(page))return;
  for(const {artist} of artists){
    const b=actionButton("",()=>{
      wrap.hidden=true;
      artistView={artist,from:page,query:"",back:elements.content.scrollTop,tracks:[]};
      loadArtistTracks(artistView);
    });
    b.classList.add("recent-artist");
    b.append(artistPhoto(artist),node("span","",artist.name));
    b.type="button";wrap.append(b);
  }
  for(const q of storage.queries){
    const b=actionButton(q,()=>{wrap.hidden=true;elements.search.value=q;runSearch();});
    b.type="button";wrap.append(b);
  }
  wrap.append(actionButton("Очистить историю",()=>{storage.queries=[];artistCache.clear();
    const cache=readLocal(libraryKey);
    if(cache.id===credentialStatus.cacheId && cache.artists){
      delete cache.artists;
      try{localStorage.setItem(libraryKey,JSON.stringify(cache));}catch{clearLibrary();}
    }
    save();wrap.hidden=true;}));
  wrap.lastChild.type="button";wrap.hidden=false;
}
const picked=new Map();
let anchorRow=null;
function clearSelection(){
  picked.clear();anchorRow=null;
  document.querySelectorAll(".picked").forEach(el=>el.classList.remove("picked"));
  $("selection")?.remove();
}
function selectRows(row,range){
  const all=row.parentElement.entriesList;
  if(range && all && anchorRow && all.includes(anchorRow.track)){
    const a=all.indexOf(anchorRow.track),b=all.indexOf(row.track);
    for(const t of all.slice(Math.min(a,b),Math.max(a,b)+1))if(!t.isSet)picked.set(t.url,t);
  }else if(range && anchorRow?.parentElement===row.parentElement){
    const rows=[...row.parentElement.children].filter(el=>el.track && !el.track.isSet);
    const a=rows.indexOf(anchorRow),b=rows.indexOf(row);
    for(const el of rows.slice(Math.min(a,b),Math.max(a,b)+1))picked.set(el.track.url,el.track);
  }else{
    if(picked.has(row.track.url))picked.delete(row.track.url);
    else picked.set(row.track.url,row.track);
    anchorRow=row;
  }
  for(const el of elements.content.querySelectorAll(".track-row"))el.classList.toggle("picked",picked.has(el.track.url));
  $("selection")?.remove();
  if(!picked.size)return;
  const bar=node("div","selection glass");
  bar.id="selection";
  bar.append(node("strong","",String(picked.size)),actionButton("В очередь",()=>{
    const list=uniqueTracks(storage.queue,[...picked.values()]);
    storage.queue=list;
    for(let i=upcoming.length-1;i>=0;i--)if(picked.has(upcoming[i].url))upcoming.splice(i,1);
    clearSelection();save();renderQueueCount();
  }),actionButton("В плейлист",()=>{
    const list=[...picked.values()];clearSelection();pickPlaylist(list);
  }),button("close","Снять выделение",clearSelection));
  document.body.append(bar);
}
let undoTimeout;
function undoNotice(message,fn){
  clearTimeout(undoTimeout);
  $("undo-bar")?.remove();
  const bar=node("div","selection glass");bar.id="undo-bar";
  bar.append(node("span","",message),actionButton("Отменить",()=>{bar.remove();fn();}));
  document.body.append(bar);
  undoTimeout=setTimeout(()=>bar.remove(),5500);
}
function removeQueued(manual,index){
  const list=manual?storage.queue:upcoming;
  const [removed]=list.splice(index,1);
  if(manual)save();
  if(!removed)return;
  undoNotice("Убрано из очереди",()=>{
    const dest=manual?storage.queue:upcoming;
    if((!manual && list!==dest) || current?.url===removed.url || [...storage.queue,...upcoming].some(t=>t.url===removed.url))return;
    dest.splice(index,0,removed);
    if(manual)save();
    renderQueueCount();
  });
}
function renderPins(){
  const pins=$("pinned");
  pins.replaceChildren();
  if(!credentialStatus.connected)return;
  for(const t of storage.pins){
    const b=node("button","",t.title);
    b.title=t.title;b.track=t;
    b.onclick=()=>{setContinuation([]);playTrack(t);};
    b.oncontextmenu=e=>{e.stopPropagation();showMenu(e,t);};
    pins.append(b);
  }
}
function togglePin(track){
  const existing=storage.pins.some(t=>t.url===track.url);
  storage.pins=storage.pins.filter(t=>t.url!==track.url);
  if(!existing)storage.pins.unshift(track);
  save();renderPins();
}
function initDesktop(){
  elements.content.addEventListener("scroll",()=>redrawTracks?.(),{passive:true});
  new ResizeObserver(()=>redrawTracks?.()).observe(elements.content);
  const arrows=node("div","view-nav");
  for(const [id,title,delta] of [["nav-back","Назад",-1],["nav-forward","Вперёд",1]]){
    const b=node("button","icon-button");
    b.id=id;b.title=title;b.setAttribute("aria-label",title);b.onclick=()=>navigateHistory(delta);
    arrows.append(b);
  }
  elements["search-form"].before(arrows);updateArrows();
  const queries=node("div","query-list glass");queries.id="query-history";queries.hidden=true;
  elements["search-form"].append(queries);
  elements.search.addEventListener("focus",historySuggestions);
  elements.search.addEventListener("input",()=>{queries.hidden=true;});
  document.addEventListener("pointerdown",e=>{if(!queries.contains(e.target) && e.target!==elements.search)queries.hidden=true;});
  window.addEventListener("mousedown",e=>{if([3,4].includes(e.button))e.preventDefault();});
  window.addEventListener("mouseup",e=>{if([3,4].includes(e.button)){e.preventDefault();navigateHistory(e.button===3?-1:1);}});
  window.addEventListener("keydown",e=>{
    if(document.querySelector("dialog[open]"))return;
    if(e.key==="Escape"){
      if(mini){e.preventDefault();setMini(false);}
      else if(!queries.hidden){queries.hidden=true;e.preventDefault();}
      else if(picked.size){clearSelection();e.preventDefault();}
    }
    if(mini && e.code==="F11"){e.preventDefault();return;}
    if(e.ctrlKey && e.code==="KeyM"){e.preventDefault();if(!e.repeat)setMini(!mini);}
    if(e.key==="Home" || e.key==="End"){
      if(!mini && !e.target.closest("input,textarea,select,[contenteditable=true],dialog,.rail")){
        e.preventDefault();elements.content.scrollTop=e.key==="Home"?0:elements.content.scrollHeight;
      }
    }
    if(e.altKey && ["ArrowLeft","ArrowRight"].includes(e.key)){e.preventDefault();navigateHistory(e.key==="ArrowLeft"?-1:1);}
  },true);
  const close=button("expand","Развернуть · Esc",()=>setMini(false));
  close.id="mini-exit";close.hidden=true;
  elements.expand.after(close);
  const pins=node("div");pins.id="pinned";document.querySelector(".navigation").after(pins);
  initPanels();
  window.addEventListener("offline",()=>{if(active?.playing)restoreOnConnect=active;logEvent("Нет сети");});
  window.addEventListener("online",()=>{
    const s=restoreOnConnect;restoreOnConnect=null;
    if(s && s===active && !s.manualPause && !s.ended && (!s.playing || s.failed || Date.now()-s.progressAt>5000)){
      s.failed=false;restartStream(s);
    }
    sync();
  });
  let previousTick=Date.now();
  setInterval(()=>{
    const now=Date.now();
    const woke=now-previousTick>20000;
    previousTick=now;
    if(sleepUntil>0 && now>=sleepUntil){sleepNow();return;}
    if(woke && active?.playing){
      active.progressAt=now;
      restoreDevice();
    }
    checkPlayer();
  },3000);
  navigator.mediaDevices?.addEventListener("devicechange",restoreDevice);
}
