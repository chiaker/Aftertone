"use strict";

let autoObserver,likeRun,sourceView,activeMix,menu,cycle=[],likesMemory={text:"",top:0};
let hiddenRail=false,hideTimer,saveStatsAt=0;
const readLocal=key=>{try{return JSON.parse(localStorage.getItem(key)) || {};}catch{return {};}};
const localCovers=readLocal("aftertone.covers");
const listening=readLocal("aftertone.listening");
const statsFormat=new Intl.DateTimeFormat("sv-SE");
let period=7;

function whenNearEnd(more) {
  const end=node("div","auto-end");
  elements.content.append(end);
  autoObserver?.disconnect();
  const observer=autoObserver=new IntersectionObserver(entries=>{
    if (!end.isConnected || observer!==autoObserver || !entries.some(e=>e.isIntersecting)) return;
    observer.disconnect();
    if (more() && end.isConnected) observer.observe(end);
  },{root:elements.content,rootMargin:"0px 0px 280px"});
  observer.observe(end);
}
function followLikes(tracks) {
  if (!library.likes?.loading) return;
  likeRun={state:library.likes,filter:{...likeDefaults},seen:new Set(tracks.map(t=>t.url)),list:upcoming};
}
function extendLikeQueue(state) {
  if (!likeRun || likeRun.list!==upcoming || likeRun.state!==state) return;
  const list=filteredLikes(classifyLikes(state.tracks),likeRun.filter);
  const excluded=new Set([current?.url,...storage.queue.map(t=>t.url)]);
  const fresh=uniqueTracks(list).filter(t=>!likeRun.seen.has(t.url) && !excluded.has(t.url));
  if (!fresh.length) return;
  fresh.forEach(t=>likeRun.seen.add(t.url));
  const rank=new Map(list.map((t,i)=>[t.url,i]));
  queueOrder={list:upcoming,rank};
  upcoming.push(...fresh);
  if (storage.shuffleLikes) shuffle(upcoming);
  else upcoming.sort((a,b)=>(rank.get(a.url)??Infinity)-(rank.get(b.url)??Infinity));
  cycle=uniqueTracks(cycle,fresh);
  if (sourceView?.view==="favorites") sourceView.tracks=list;
  renderQueueCount();
}

function setSource(view,tracks) {
  sourceView={view,tracks,artist:artistView,tab:section,query:elements.search.value,search,filter:{...likeFilter},mix:activeMix};
}
function locatePlaying() {
  if (!current) return;
  if (document.body.classList.contains("immersive")) toggleScreen(false);
  const origin=sourceView;
  const index=origin?.tracks.findIndex(t=>t.url===current.url)??-1;
  let dest=index<0?"history":origin.view;
  if (dest==="home" || dest==="queue") dest="history";
  if (dest==="artist") artistView=origin.artist;
  if (dest==="mix") activeMix=origin.mix;
  if (dest==="search") search=origin.search;
  if (dest==="favorites") {
    likesMemory.text=origin.query;
    likeFilter={...origin.filter};likesVisible=Math.max(100,index+1);
  }
  if (dest==="library") {
    section=origin.tab;
    if (library[section]) library[section].visible=Math.max(100,index+1);
  }
  render(dest);
  if (dest==="favorites" || dest==="search") {elements.search.value=origin.query;render(dest);}
  if (!elements.content.querySelector(".current")) render("history");
  const row=elements.content.querySelector(".current");
  row?.scrollIntoView({block:"center",behavior:"smooth"});
  row?.querySelector(".track-main")?.focus({preventScroll:true});
}
function showRepeat() {
  const el=$("repeat");
  el.dataset.mode=storage.repeat;
  el.setAttribute("aria-pressed",String(storage.repeat!=="off"));
  el.title=({off:"Повтор выключен",all:"Повтор списка",one:"Повтор трека"})[storage.repeat];
  el.setAttribute("aria-label",el.title);
}
// A new source owns a new object. Late responses cannot change its queue.
function newStation(seed=null) {
  return {seed,reserve:[],seen:new Set(),pending:null,error:"",batch:false};
}
let station=newStation();
const canSeed=t=>!!t?.urn?.startsWith("soundcloud:tracks:") && !t.isSet;
function canContinue() {
  return storage.autoplay && storage.repeat==="off" && credentialStatus.usesApi &&
    !(likeRun?.list===upcoming && likeRun.state?.loading);
}
function radioUI() {
  const title=station.seed ? "Радио · "+station.seed.title : "Автопродолжение";
  for(const b of document.querySelectorAll(".autoplay")) {
    b.setAttribute("aria-pressed",String(storage.autoplay));
    b.title=storage.autoplay ? "Выключить автопродолжение" : "Продолжать похожими треками";
    b.setAttribute("aria-label",b.title);
  }
  const status=$("radio-status");
  if(status) {
    status.textContent=!storage.autoplay ? "Автопродолжение выключено" :
      !credentialStatus.usesApi ? "Для радио нужны ключи SoundCloud" :
      storage.repeat!=="off" ? "Автопродолжение приостановлено на время повтора" :
      station.error || (station.pending ? "Подбираем похожие треки…" : title);
    status.title=status.textContent;
  }
}
function infinityButton() {
  const b=node("button","icon-button autoplay");
  b.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 12C9 8 8 7 6 7a5 5 0 0 0 0 10c4 0 8-10 12-10a5 5 0 0 1 0 10c-2 0-3-1-6-5Z"/></svg>';
  b.onclick=()=>{
    storage.autoplay=!storage.autoplay;
    if(!storage.autoplay) {
      if(station.batch) {
        for(let i=upcoming.length-1;i>=0;i--) if(station.seen.has(upcoming[i].url)) upcoming.splice(i,1);
      }
      station=newStation();
    } else storage.repeat="off";
    save();showRepeat();renderQueueCount();
    toast(storage.autoplay?"Автопродолжение включено":"Автопродолжение выключено");
    if (storage.autoplay && current && !upcoming.length) fillRadio();
  };
  return b;
}
function startRadio(track) {
  if(!credentialStatus.usesApi) {toast("Для радио добавь ключи SoundCloud");return;}
  storage.autoplay=true;
  storage.repeat="off";
  save();showRepeat();
  setContinuation([]);
  sourceView=null;
  station=newStation(track);
  station.batch=true;
  cycle=[track];
  if(current?.url!==track.url || !active?.ready) playTrack(track);
  else renderQueueCount();
  fillRadio();
  toast("Радио · "+track.title);
}
function prefetchRadio() {
  if (!canContinue() || station.pending || station.error || !active?.playing ||
      storage.queue.length || upcoming.length || active.index+1<active.count) return;
  fillRadio();
}
function fillRadio(force=false) {
  const s=station,list=upcoming,anchor=current;
  if(s.pending) return s.pending;
  if(!credentialStatus.usesApi || !anchor || (!force && !canContinue())) return;
  // Keep the station close to the chosen music, even after a manual detour.
  const primary=s.batch && !s.seen.has(anchor.url) && s.seed ? s.seed : anchor;
  const seeds=uniqueTracks([primary],s.reserve,[s.seed]).filter(canSeed).slice(0,4);
  if(!seeds.length) {s.error="Нет данных трека для радио";radioUI();return;}
  s.error="";
  const valid=()=>s===station && list===upcoming && !list.length && (force || canContinue());
  const run=async()=>{
    for(const seed of seeds) {
      const result=await account("related",{urn:seed.urn});
      if(!valid()) return;
      s.reserve=s.reserve.filter(t=>t.url!==seed.url);
      const blocked=new Set([...s.seen,...storage.hiddenSongs]);
      for(const t of [anchor,current,s.seed,...storage.queue,...storage.history.slice(0,60)]) {
        if(t) {blocked.add(t.url);if(t.urn) blocked.add(t.urn);}
      }
      const fresh=uniqueTracks(result.tracks).filter(t=>{
        if(t.isSet || blocked.has(t.url) || (t.urn && blocked.has(t.urn))) return false;
        if(t.urn) blocked.add(t.urn);
        return true;
      });
      if(!fresh.length) continue;
      s.reserve=uniqueTracks(fresh.filter(canSeed).slice(0,3),s.reserve).slice(0,9);
      for(const t of [anchor,...fresh]) {
        s.seen.add(t.url); if(t.urn) s.seen.add(t.urn);
      }
      s.seen=new Set([...s.seen].slice(-500));
      s.batch=true;
      likeRun=null;
      cycle=fresh.slice();
      list.push(...fresh);
      queueOrder={list,rank:new Map(list.map((t,i)=>[t.url,i]))};
      if(storage.shuffleLikes) shuffle(list);
      renderQueueCount();
      return;
    }
    if(valid()) s.error="Похожих треков пока нет";
  };
  s.pending=run().catch(()=>{if(valid()) s.error="Не удалось загрузить радио. Нажми «Дальше» для повтора.";})
    .finally(()=>{s.pending=null;if(s===station) radioUI();});
  radioUI();
  return s.pending;
}

function finishTrack() {
  if(sleepUntil===-1){sleepUntil=0;elements.play.disabled=false;toast("Таймер сна · пауза");return;}
  if (storage.repeat==="one" && current) {
    if (active) active.ready=false;
    playTrack(current,false);
    return;
  }
  if (storage.repeat==="all" && !storage.queue.length && !upcoming.length && cycle.length) {
    const list=cycle.slice();
    setContinuation(list);
    cycle=list;
  }
  if (storage.queue.length || upcoming.length || canContinue()) playNext(false);
  else elements.play.disabled=false;
}

function countListening(position) {
  if (!active || !current) return;
  const now=performance.now(),delta=position-active.lastPos,elapsed=now-active.lastTick;
  active.lastPos=position;active.lastTick=now;
  if (!active.playing || active.seeking || !storage.volume || !(delta>0 && delta<Math.min(15000,elapsed+1600))) return;
  const day=statsFormat.format(new Date());
  const bucket=listening[day] ||= {};
  const t=bucket[current.url] ||= {ms:0,plays:0,track:{url:current.url,title:current.title,artist:current.artist,artwork:current.artwork,urn:current.urn,artistUrn:current.artistUrn,duration:current.duration}};
  t.ms+=delta;
  active.heard=(active.heard||0)+delta;
  if (!active.counted && active.heard>=Math.min(30000,(current.duration||60000)/2)) {
    t.plays++;active.counted=true;
  }
  if (now-saveStatsAt>10000) saveListening();
}
function saveListening() {
  saveStatsAt=performance.now();
  const days=Object.keys(listening).sort();
  for(const key of days.slice(0,-366)) delete listening[key];
  try {localStorage.setItem("aftertone.listening",JSON.stringify(listening));} catch {}
}
function totals(days) {
  const start=new Date();start.setDate(start.getDate()-days+1);
  const since=statsFormat.format(start);
  const map=new Map(),artists=new Map();
  let ms=0,plays=0;
  for (const [day,items] of Object.entries(listening)) if (day>=since) {
    for (const entry of Object.values(items)) {
      const t=entry.track;
      const sum=map.get(t.url)||{track:t,ms:0,plays:0};
      sum.ms+=entry.ms;sum.plays+=entry.plays;
      ms+=entry.ms;plays+=entry.plays;
      map.set(t.url,sum);
      if (t.artist) {
        const a=artists.get(t.artist)||{track:t,ms:0};
        a.ms+=entry.ms;artists.set(t.artist,a);
      }
    }
  }
  return {ms,plays,tracks:[...map.values()].sort((a,b)=>b.plays-a.plays || b.ms-a.ms),artists:[...artists.values()].sort((a,b)=>b.ms-a.ms)};
}
function renderStats() {
  const box=elements.content;
  box.append(actionButton("‹ Библиотека",()=>render("library")),node("h1","page-title","Статистика"));
  const tabs=node("div","library-tabs");
  for (const [days,label] of [[7,"Неделя"],[30,"Месяц"],[365,"Год"]]) {
    const control=actionButton(label,()=>{period=days;render("stats");});
    if (period===days) control.setAttribute("aria-current","page");
    tabs.append(control);
  }
  const data=totals(period);
  box.append(tabs);
  const numbers=node("div","stats-numbers");
  for (const [n,name] of [[Math.round(data.ms/60000),"Минуты"],[data.plays,"Прослушивания"],[data.artists.length,"Исполнители"]]) {
    const cell=node("div");cell.append(node("strong","",String(n)),node("small","",name));numbers.append(cell);
  }
  box.append(numbers,node("p","page-description","На этом ПК за последние "+period+" дн. Прослушивание засчитывается через 30 секунд или половину короткого трека."));
  if (!data.tracks.length) return;
  box.append(node("h2","shelf-heading","Топ исполнителей"));
  data.artists.slice(0,5).forEach(({track,ms})=>{
    const row=node("div","stat-line");
    row.append(artistLink(node("span","",track.artist),track),node("small","",formatTime(ms)));
    box.append(row);
  });
  const list=node("div");
  box.append(node("h2","shelf-heading","Топ треков"),list);
  replaceList(list,data.tracks.slice(0,20).map(t=>t.track),"stats");
  [...list.querySelectorAll(".track-time")].forEach((el,i)=>el.textContent=data.tracks[i].plays+" ×");
}
function openMix(title,tracks) {activeMix={title,tracks};render("mix");}
function renderMix() {
  const {title,tracks}=activeMix;
  const list=node("div");
  elements.content.append(actionButton("‹ Главная",()=>render("home")),node("h1","page-title",title),list);
  replaceList(list,tracks,"mix",tracks);
}
function personalizedShelves(shelf,likes,recent,feed) {
  const heard=new Set(recent.map(t=>t.url));
  const favoriteArtists=new Set([...likes,...recent].map(t=>t.artist).filter(Boolean));
  const mix=uniqueTracks(feed,likes,recent).filter(t=>!t.isSet);
  const week=Math.floor(Date.now()/604800000);
  const rotate=list=>list.length?list.slice(week%list.length).concat(list.slice(0,week%list.length)):[];
  const fresh=feed.filter(t=>!t.isSet && !heard.has(t.url));
  const picks=rotate(fresh.filter(t=>!favoriteArtists.has(t.artist)));
  const top=totals(30).tracks.filter(t=>t.plays>=2).map(t=>t.track);
  const older=likes.filter(t=>!heard.has(t.url) && !t.isSet && (!likedTime(t) || Date.now()-likedTime(t)>30*86400000)).reverse();
  shelf("Новинки твоих исполнителей",fresh.filter(t=>favoriteArtists.has(t.artist)),"mix");
  shelf("Часто слушаешь",top,"mix");
  shelf("Открытия недели",picks.slice(0,24),"mix");
  if (recent[0]?.artist) {
    const matches=uniqueTracks(relatedCache.get(recent[0].url)||[],mix.filter(t=>t.artist===recent[0].artist && !heard.has(t.url)));
    if (matches.length) shelf("После «"+recent[0].title+"»",matches,"mix");
    if (credentialStatus.usesApi && recent[0].urn?.startsWith("soundcloud:tracks:") && !relatedCache.has(recent[0].url)) {
      const {url,urn}=recent[0];relatedCache.set(url,[]);
      account("related",{urn}).then(result=>{
        relatedCache.set(url,result.tracks.filter(t=>!heard.has(t.url)));
        if (page==="home" && storage.history[0]?.url===url) render("home",elements.content.scrollTop);
      }).catch(()=>{});
    }
  }
  shelf("Давно не слушал",rotate(older).slice(0,24),"mix");
}
const relatedCache=new Map();

function closeMenu() {menu?.remove();menu=null;}
function showMenu(event,track,release) {
  event.preventDefault();
  closeMenu();
  const pop=menu=node("div","track-menu glass");
  pop.setAttribute("role","menu");
  const add=(name,action)=>{
    const b=actionButton(name,()=>{closeMenu();Promise.resolve().then(action).catch(e=>toast(e.message));});
    b.setAttribute("role","menuitem");
    pop.append(b);
  };
  if (!track.isSet) {
    if(canSeed(track)) add("Радио по треку",()=>startRadio(track));
    add("Играть следующим",()=>enqueue(track,true));
    add("Добавить в очередь",()=>enqueue(track));
    add("Добавить в плейлист",()=>pickPlaylist(track));
  }
  if(track.isSet)add(storage.pins.some(t=>t.url===track.url)?"Открепить":"Закрепить в меню",()=>togglePin(track));
  if(!track.isSet)add(storage.hiddenSongs.includes(track.url)?"Вернуть в радио":"Скрыть из радио",()=>{
    if(storage.hiddenSongs.includes(track.url))storage.hiddenSongs=storage.hiddenSongs.filter(url=>url!==track.url);
    else {
      storage.hiddenSongs.push(track.url);
      if(station.batch){const i=upcoming.findIndex(t=>t.url===track.url);if(i!==-1)upcoming.splice(i,1);}
    }
    save();renderQueueCount();
  });
  if(event.target.closest("#player,#sleeve,#caption")){
    add(sleepLabel(),sleepOptions);
    add(mini?"Развернуть":"Мини-плеер",()=>setMini(!mini));
  }
  const moods=event.target.closest(".track-row")?.moods;
  if (moods) add("Настроение…",()=>editMood(track,moods));
  if (track.artist) add("К исполнителю",()=>artistLink(node("button"),track).click());
  if (release || track.albumUrl) add("К альбому",()=>{
    if (release?.view?.releases) {
      artistView=release.view;
      artistView.tab="releases";
      render("artist");
      openRelease(artistView,release.item);
    } else openBrowser(track.albumUrl);
  });
  add("Скопировать ссылку",async()=>{await navigator.clipboard.writeText(track.url);toast("Ссылка скопирована");});
  add("Открыть в SoundCloud",()=>openBrowser(track.url));
  document.body.append(pop);
  const x=event.clientX || event.target.getBoundingClientRect().left;
  const y=event.clientY || event.target.getBoundingClientRect().bottom;
  pop.style.left=Math.max(8,Math.min(x,innerWidth-pop.offsetWidth-8))+"px";
  pop.style.top=Math.max(8,Math.min(y,innerHeight-pop.offsetHeight-8))+"px";
  pop.firstElementChild.focus({preventScroll:true});
  pop.onkeydown=e=>{
    if (e.key==="Escape" || e.key==="Tab") {e.preventDefault();e.stopPropagation();closeMenu();event.target.focus();}
    if (e.key==="ArrowDown" || e.key==="ArrowUp") {
      e.preventDefault();
      (e.key==="ArrowDown"?e.target.nextElementSibling||pop.firstChild:e.target.previousElementSibling||pop.lastChild).focus();
    }
  };
}
function sheet(title) {
  const d=node("dialog","sheet dialog glass");
  const head=node("div","sheet-head");
  head.append(node("h2","",title),button("close","Закрыть",()=>d.close()));
  d.append(head);
  d.addEventListener("close",()=>d.remove(),{once:true});
  document.body.append(d);
  d.showModal();
  return d;
}
async function pickPlaylist(track) {
  if (!credentialStatus.connected) {render("settings");return;}
  if(Array.isArray(track) && track.some(t=>!t.urn))return toast('Выбирай треки из каталога SoundCloud.');
  if (!Array.isArray(track) && !track.urn) {
    const found=library.likes?.tracks?.find(t=>t.url===track.url);
    if (!found?.urn) return toast("Для добавления открой трек из каталога SoundCloud.");
    track=found;
  }
  const d=sheet("В плейлист");
  d.append(actionButton("＋ Новый плейлист",()=>{d.close();editPlaylist(null,track);}));
  const status=node("p","page-description","Загружаем плейлисты…");
  d.append(status);
  let cursor=null;
  const seen=new Set();
  try {
    do {
      seen.add(cursor);
      const data=await account("collection",{kind:"playlists",cursor});
      if(!d.open)return;
      for (const item of data.tracks) {
        const b=actionButton(item.title,()=>{d.close();editPlaylist(item,track);});
        b.classList.add("pick-list");
        d.append(b);
      }
      cursor=data.next;
      if (!data.tracks.length) break;
    } while(cursor && !seen.has(cursor));
    status.remove();
  } catch(e) {status.textContent=e.message;}
}
async function coverFile(file) {
  if (!file || !["image/jpeg","image/png","image/webp"].includes(file.type) || file.size>12000000) throw Error("Выбери PNG, JPEG или WebP до 12 МБ.");
  const image=await createImageBitmap(file);
  const c=document.createElement("canvas");
  c.width=c.height=420;
  const side=Math.min(image.width,image.height);
  c.getContext("2d").drawImage(image,(image.width-side)/2,(image.height-side)/2,side,side,0,0,420,420);
  image.close();
  return c.toDataURL("image/jpeg",.8);
}
async function editPlaylist(item,addition) {
  if (!credentialStatus.connected) {render("settings");return;}
  const d=sheet(item?"Мой плейлист":"Новый плейлист");
  const status=node("p","page-description","Загрузка…");
  d.append(status);
  let original;
  try {
    original=item?await account("playlist_read",{urn:item.urn}):{title:"",tracks:[]};
  } catch(e) {status.textContent=e.message;return;}
  if (!d.open) return;
  const tracks=original.tracks.slice();
  status.textContent="";
  for(const entry of (Array.isArray(addition)?addition:addition?[addition]:[])) {
    if (tracks.some(t=>t.urn===entry.urn || t.url===entry.url)) status.textContent="Трек уже есть в плейлисте.";
    else tracks.push(entry);
  }
  const fields=node("div","playlist-info");
  const cover=node("button","cover");
  cover.title="Выбрать обложку для этого ПК";
  artwork(cover,item||tracks[0]);
  const file=node("input");
  file.type="file";file.accept="image/png,image/jpeg,image/webp";file.hidden=true;
  let picture;
  cover.onclick=()=>file.click();
  file.onchange=async()=>{
    try {
      picture=await coverFile(file.files[0]);
      const img=node("img");img.src=picture;cover.replaceChildren(img);
    } catch(e){status.textContent=e.message;}
  };
  const title=node("input");
  title.placeholder="Название";title.value=original.title;title.maxLength=100;
  const info=node("div");
  info.append(title,node("small","page-description","Обложка хранится на этом ПК"));
  const sharing=node("input");sharing.type="checkbox";
  if(!item) {
    const label=node("label","playlist-access","Опубликовать на SoundCloud");
    label.prepend(sharing); info.append(label);
  }
  fields.append(cover,info,file);
  const list=node("div","edit-list");
  const searchSongs=node("input","song-filter");
  searchSongs.placeholder="Поиск по плейлисту";
  searchSongs.type="search";
  searchSongs.setAttribute("aria-label",searchSongs.placeholder);
  searchSongs.oninput=()=>{draw();list.scrollTop=0;};
  const footer=node("div","sheet-head");
  const amount=node("small");
  const draw=()=>{
    list.replaceChildren();
    amount.textContent=tracks.length+" / 500";
    if(!tracks.length)list.append(node("p","page-description","Добавь треки через правую кнопку мыши."));
    tracks.forEach((t,i)=>{
      if(!(t.title+" "+t.artist).toLowerCase().includes(searchSongs.value.trim().toLowerCase()))return;
      const row=node("div","edit-row");
      row.draggable=true;
      const name=node("span","",[t.title,t.artist].filter(Boolean).join(" · "));
      name.title=t.title;
      const move=to=>{
        if (to<0 || to>=tracks.length) return;
        tracks.splice(to,0,tracks.splice(i,1)[0]);draw();
      };
      row.ondragstart=e=>e.dataTransfer.setData("application/x-aftertone",String(i));
      row.ondragover=e=>e.preventDefault();
      row.ondrop=e=>{
        e.preventDefault();
        const raw=e.dataTransfer.getData("application/x-aftertone");
        if (/^\d+$/.test(raw) && +raw<tracks.length) {tracks.splice(i,0,tracks.splice(+raw,1)[0]);draw();}
      };
      const filtering=!!searchSongs.value.trim();
      row.draggable=!filtering;
      const up=actionButton("↑",()=>move(i-1),filtering||!i),down=actionButton("↓",()=>move(i+1),filtering||i===tracks.length-1);
      up.title="Выше";down.title="Ниже";
      row.append(name,up,down,button("close","Убрать из плейлиста",()=>{tracks.splice(i,1);draw();}));
      list.append(row);
    });
    if(searchSongs.value.trim()){
      amount.textContent="Найдено "+list.querySelectorAll(".edit-row").length+" из "+tracks.length;
      if(!list.children.length)list.append(node("p","page-description","Ничего не найдено"));
    }
  };
  const commit=actionButton("Сохранить",async()=>{
    if (!title.value.trim()) {title.focus();status.textContent="Введи название.";return;}
    if(tracks.length>500 || tracks.some(t=>!t.urn)){status.textContent="Проверь доступность треков и лимит 500.";return;}
    commit.disabled=true;
    fields.inert=list.inert=true;
    status.textContent="Сохраняем…";
    try {
      const ids=tracks.map(t=>t.urn),old=original.tracks.map(t=>t.urn);
      const changed=!item || title.value.trim()!==original.title || JSON.stringify(ids)!==JSON.stringify(old);
      const savedList=changed ? await account("playlist_save",{urn:item?.urn,title:title.value.trim(),tracks:ids,original:old,original_title:original.title,public:sharing.checked}) : item;
      if (picture && savedList?.urn) {
        localCovers[savedList.urn]=picture;
        try {localStorage.setItem("aftertone.covers",JSON.stringify(localCovers));}
        catch {toast("Плейлист сохранён, но для обложки не хватило места.");}
      }
      d.close();
      loadSection("playlists");
      if(!picture) toast("Плейлист сохранён");
    } catch(e) {
      status.textContent=e.message;
      fields.inert=list.inert=false;
      commit.disabled=false;
    }
  });
  commit.classList.add("commit");
  footer.append(amount,commit);
  d.append(fields,searchSongs,list,status,footer);
  draw();
  if(!item)title.focus();
  if(addition)list.scrollTop=list.scrollHeight;
}

function initFeatures() {
  $("all-queue").before(infinityButton());
  radioUI();
  $("repeat").onclick=()=>{
    storage.repeat=({off:"all",all:"one",one:"off"})[storage.repeat]||"off";
    showRepeat();save();radioUI();prefetchRadio();
  };
  showRepeat();
  $("now-title").title="Показать в списке";
  $("now-title").onclick=locatePlaying;
  const rail=button("list","Свернуть очередь",()=>{
    hiddenRail=!hiddenRail;
    document.body.classList.toggle("no-rail",hiddenRail);
    rail.setAttribute("aria-pressed",String(hiddenRail));
    rail.title=hiddenRail?"Показать очередь":"Свернуть очередь";
  });
  rail.id="toggle-rail";
  elements.source.before(rail);
  elements.mute.addEventListener("wheel",e=>{
    e.preventDefault();
    updateVolume(Math.max(0,Math.min(100,storage.volume+(e.deltaY<0?5:-5))));
    toast("Громкость "+storage.volume+"%");
  },{passive:false});
  document.addEventListener("contextmenu",event=>{
    if (event.target.closest("dialog, input, textarea")) return;
    const row=event.target.closest(".track-row,.album");
    const track=row?.track || row?.release || (event.target.closest("#player,#sleeve,#caption,.feature")?event.target.closest(".feature")?.track||current:null);
    if(mini){event.preventDefault();setMini(false);return;}
    if(track) showMenu(event,track,row?.release ? {item:row.release,view:artistView} : trackAlbum.get(track.url));
  });
  document.addEventListener("pointerdown",e=>{if(menu && !menu.contains(e.target))closeMenu();},true);
  window.addEventListener("blur",closeMenu);
  window.addEventListener("resize",closeMenu);
  elements.content.addEventListener("scroll",closeMenu);
  const wake=()=>{
    clearTimeout(hideTimer);document.body.classList.remove("idle");
    if (document.body.classList.contains("immersive")) hideTimer=setTimeout(()=>{
      if(active?.playing && !menu && !document.querySelector("dialog[open],.dock:hover")) document.body.classList.add("idle");
    },3200);
  };
  for (const event of ["pointermove","keydown","click"]) document.addEventListener(event,wake);
  window.addEventListener("pagehide",saveListening);
  document.addEventListener("visibilitychange",saveListening);
}
const trackAlbum=new Map();
