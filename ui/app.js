"use strict";

const $ = (id) => document.getElementById(id);
const elements = Object.fromEntries([
  "content", "toast", "search", "search-form", "link-dialog", "link-form", "track-url",
  "link-error", "player", "player-state", "now-title", "now-artist", "now-cover", "now-heart",
  "widget-pane", "elapsed", "duration", "seek", "source", "expand", "mute", "play", "previous", "next",
].map((id) => [id, $(id)]));

const storageKey = "aftertone.settings.v1";
let saved;
try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch {}
const accents = [
  ["Коралловый","#ffa49b"], ["Розовый","#ff89b2"], ["Янтарный","#ffc66a"],
  ["Мятный","#70dfad"], ["Голубой","#72d9ed"], ["Синий","#86b6ff"],
  ["Сиреневый","#c0a3ff"], ["Белый","#f6f7fc"]
];
const storage = {
  libraryOrder:saved?.libraryOrder||"default",
  notifications:!!saved?.notifications,tray:!!saved?.tray,adaptive:!!saved?.adaptive,checkUpdates:!!saved?.checkUpdates,
  leftWidth:Number(saved?.leftWidth)||0,rightWidth:Number(saved?.rightWidth)||0,
  pins:saved?.pins||[],hiddenSongs:saved?.hiddenSongs||[],queries:saved?.queries||[],
  accent:accents.find(([,value])=>value===saved?.accent)?.[1] || accents[0][1],
  autoplay:saved?.autoplay!==false,
  repeat: saved?.repeat || "off",
  previousVolume:saved?.previousVolume || 75,
  moodOverrides: {...saved?.moodOverrides},
  webPlayer: saved?.webPlayer === true,
  filtersHidden: saved?.filtersHidden === true,
  shuffleLikes: saved?.shuffleLikes === true,
  theme: saved?.theme === "flat" ? "flat" : "glass",
  volume: Number.isFinite(saved?.volume) ? Math.min(100, Math.max(0, saved.volume)) : 75,
  favorites: Array.isArray(saved?.favorites) ? saved.favorites : [],
  history: Array.isArray(saved?.history) ? saved.history : [],
  queue: Array.isArray(saved?.queue) ? saved.queue : [],
};
// Manual additions stay ahead of the automatic continuation. Save their
// original order so disabling shuffle also works after restarting the app.
const save = () => {
  try { localStorage.setItem(storageKey, JSON.stringify(storage)); } catch {
    clearLibrary();
    try { localStorage.setItem(storageKey,JSON.stringify(storage)); }catch{toast("Не удалось сохранить настройки. Освободи место в профиле.");}
  }
};
document.documentElement.dataset.theme = storage.theme;
document.documentElement.style.setProperty("--accent",storage.accent);

let page = "home";
let search = { query: "", status: "loading", tracks: [], error: "", browser: "" };
let searchGeneration = 0;
let credentialStatus = { usesApi: false, stored: false };
let editingCredentials = false;
let current = null;
let active = null;
let playerScript;
let toastTimer;
let lastVolume = storage.volume || storage.previousVolume;
const backStack = [];
let upcoming = [];
let queueVisible = 100;
const replies = new Map();
let sequence = Math.floor(Math.random()*0x40000000);

window.aftertoneReply = ({ id, data, error }) => {
  const pending = replies.get(id);
  if (!pending) return;
  clearTimeout(pending.timer);
  replies.delete(id);
  if (error) pending.reject(new Error(error));
  else pending.resolve(data);
};

function request(command, fields = {}, timeout = 60_000) {
  return new Promise((resolve, reject) => {
    if (!window.ipc) {
      reject(new Error("Открой Aftertone как приложение Windows."));
      return;
    }
    const id = ++sequence;
    const timer = timeout === null ? null : setTimeout(() => {
      replies.delete(id);
      reject(new Error("SoundCloud не ответил вовремя. Попробуй ещё раз."));
    }, timeout);
    replies.set(id, { resolve, reject, timer });
    window.ipc.postMessage(JSON.stringify({ id, command, ...fields }));
  });
}

function node(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}

function button(name, label, action, className = "icon-button", showLabel = false) {
  const result = node("button", className);
  result.type = "button";
  result.setAttribute("aria-label", label);
  if (!showLabel) result.title = label;
  result.append(icon(name));
  if (showLabel) result.append(document.createTextNode(label));
  result.addEventListener("click", action);
  return result;
}

function toast(message) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.hidden = false;
  toastTimer = setTimeout(() => { elements.toast.hidden = true; }, 3900);
}

async function openBrowser(url) {
  try { await request("open", { url }); }
  catch (error) { toast(error.message); }
}

function coverSource(url, highResolution) {
  if(!highResolution || url.search) return url.href;
  const full=new URL(url.href);
  full.pathname=full.pathname.replace(/-(?:large|small|badge|tiny|mini|t\d{2,3}x\d{2,3})(?=\.(?:jpg|jpeg|webp|png)$)/i,
    size=>Number(size.match(/\d+/)?.[0])>=500 ? size : "-t500x500");
  return full.href;
}
function artwork(container, track, highResolution=false) {
  container.replaceChildren(icon("music"));
  if (track?.isSet && localCovers[track.urn]) {
    const img=node("img");img.alt="";img.src=localCovers[track.urn];container.replaceChildren(img);return;
  }
  if (!track?.artwork) return;
  try {
    const url = new URL(track.artwork);
    if (url.protocol !== "https:" || !url.hostname.endsWith(".sndcdn.com")) return;
    const image = node("img");
    image.alt = "";
    image.decoding = "async";
    image.classList.add("pending-cover");
    image.addEventListener("load",()=>image.classList.remove("pending-cover"),{once:true});
    if (!container.id) image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.onerror=()=>{
      if(image.src!==url.href){image.src=url.href;return;}
      image.onerror=null;
      image.replaceWith(icon("music"));
    };
    image.src = coverSource(url, highResolution);
    container.replaceChildren(image);
  } catch {}
}

function formatTime(ms) {
  const total = Math.floor((Number(ms) || 0) / 1000);
  const seconds = String(total % 60).padStart(2, "0");
  const minutes = Math.floor(total / 60);
  return minutes < 60 ? minutes + ":" + seconds : Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0") + ":" + seconds;
}

function card(symbol, title, description) {
  const frame = node("div", "empty");
  const badge = node("span", "empty-icon");
  badge.append(icon(symbol));
  const text = node("div");
  text.append(node("strong", "", title), node("p", "", description));
  frame.append(badge, text);
  return frame;
}


const sections = {likes:"Лайки", feed:"Лента", playlists:"Мои плейлисты", saved:"Сохранённые", stations:"Станции", recent:"Недавние"};
const account = (action, fields = {}) => request("account", {action, ...fields});
let library = {};
let section = "playlists";
let profileName = "";
let accountError = "";
let signingIn = false;
let cancelRequested = false;
let signingOut = false;
let changingLike = false;
let lastSync = 0;

function actionButton(label, handler, disabled = false) {
  const control = node("button", "button secondary", label);
  control.disabled = disabled;
  control.addEventListener("click", handler);
  return control;
}

function repaintAccount() {
  const settings = document.querySelector(".settings-nav");
  settings.title = profileName || "Настройки";
  setFavoriteButton(elements["now-heart"], current);
  if (["settings","library","home","favorites"].includes(page)) render(page, elements.content.scrollTop);
  else for (const row of document.querySelectorAll(".track-row")) {
    if (row.track) setFavoriteButton(row.querySelector("[aria-pressed]"), row.track);
  }
}

async function login() {
  signingIn = true;
  cancelRequested = false;
  accountError = "";
  repaintAccount();
  try {
    await account("login");
    while (!cancelRequested) {
      await new Promise(resolve => setTimeout(resolve, 350));
      if (cancelRequested) break;
      if (await account("poll_login")) {
        credentialStatus.connected = true;
        request("ready").then(v=>{if(credentialStatus.connected)credentialStatus.cacheId=v.cacheId;}).catch(()=>{});
        likeFilter={...likeDefaults};
        likesVisible=100;
        library = {};
        section = "playlists";
        sync();
        if (page === "settings") render("home");
        break;
      }
    }
  } catch (error) {
    accountError = error.message;
  } finally {
    if (cancelRequested) await account("cancel_login").catch(error => toast(error.message));
    signingIn = false;
    repaintAccount();
  }
}

async function logout() {
  signingOut = true;
  repaintAccount();
  try {
    const {revoked} = await account("logout");
    credentialStatus.connected = false;
    credentialStatus.cacheId=null;
    artistView=null;
    clearLibrary();storage.pins=[];storage.queries=[];save();renderPins();
    prevViews.length=nextViews.length=0;updateArrows();
    relatedCache.clear();releaseTracks.clear();
    likeFilter={...likeDefaults};
    likesVisible=100;
    library = {};
    profileName = "";
    accountError = "";
    if (page === "library" || page==="artist") render("settings");
    toast(revoked ? "Вышли из SoundCloud" : "Сеанс удалён на этом ПК. Проверь доступ приложения в SoundCloud.");
  } catch (error) { accountError = error.message; }
  finally { signingOut = false; repaintAccount(); }
}

function sync() {
  if (!credentialStatus.connected || signingOut || changingLike || library.likes?.loading) return;
  lastSync = Date.now();
  accountError = "";
  const snapshot = library;
  account("profile").then(profile => {
    if (snapshot === library) profileName = profile.name;
  }).catch(error => {
    if (snapshot === library) accountError = error.message;
  }).finally(repaintAccount);
  for (const kind of new Set(["likes","recent","feed","playlists",section])) loadSection(kind);
}

async function loadSection(kind, more = false) {
  if (!credentialStatus.connected || signingOut || library[kind]?.loading || (kind === "likes" && changingLike)) return;
  const previous = library[kind];
  const state = library[kind] = {visible:more ? previous.visible : 100, tracks:previous?.tracks || [], loading:true};
  if (kind==='likes' && previous && likeRun?.state===previous) likeRun.state=state;
  if(previous?.ids)state.ids=previous.ids;
  const items = more ? [...state.tracks] : [];
  let cursor = more ? previous.next : null;
  const seen = new Set();
  repaintAccount();
  try {
    do {
      if (seen.has(cursor)) throw new Error("SoundCloud повторил страницу. Попробуй обновить.");
      seen.add(cursor);
      const result = await account("collection", {kind, cursor});
      if (library[kind] !== state || signingOut) return;
      items.push(...result.tracks);
      cursor = result.next;
      if (kind === "likes" && (!previous || more) && (!state.tracks.length || page==="favorites" || likeRun)) {
        state.tracks = items.slice();
        extendLikeQueue(state);
        repaintAccount();
      }
    } while (kind === "likes" && cursor);
    state.tracks = items;
    state.fetchedAt=Date.now();
    state.next = cursor;
    cacheLibrary();
    if (kind === "likes") {indexLikes();extendLikeQueue(state);}
  } catch (error) {
    state.error = error.message;
    if (kind==="likes" && cursor && (!previous || more) && library.likes===state) {
      state.tracks=items;
      state.next=cursor;
      indexLikes();
      extendLikeQueue(state);
    }
  }
  finally {
    state.loading = false;
    if (library[kind] === state) {repaintAccount(); if(kind==="likes") prefetchRadio();}
  }
}

const likeDefaults = {sort:"new",period:"",genre:"",mood:""};
let likeFilter = {...likeDefaults,...saved?.likeFilter};
let likesVisible = 100;
const alphabet = new Intl.Collator("ru",{sensitivity:"base",numeric:true});
const moodRules = [
  ["Спокойное", / jazz |джаз|folk|chill|ambient|lo fi|lofi|relax|downtempo|calm|mellow|peaceful|meditation|sleep|lounge|acoustic|slowed|slowcore|dream pop|soft piano|спокой|чилл|релакс|эмбиент|замедлен|акустик|колыбельн/],
  ["Энергичное", /energetic|energy|workout|hype|hardstyle|hardcore|drum (and )?bass|dnb|dubstep|gym|metal|punk|rage|hyperpop|breakcore|phonk|drift|hard rock|sped up|nightcore|aggress|speedcore|бодр|качев|энерг|драмнбейс|фонк|панк|ускорен|жестк|агресси/],
  ["Танцевальное", /dance|house|techno|disco|trance|rave|garage|club|edm|funk|reggaeton|breakbeat| ukg |latino|afrobeat|dancehall|jersey|twerk|танц|дискотек|техно|хаус|рейв|клубн/],
  ["Грустное", / sad|melanchol|heartbreak|sorrow| emo | lonely | alone |tears|crying|broken heart|груст|меланхол|тоск|печал|одинок|одиночеств|слез|плачу|разбит|больно|депресс/],
  ["Мрачное", /dark|goth|industrial|witch house|horror|doom|evil|nightmare|мрач|готик|дарк|кошмар|темнот|тьма/],
  ["Романтичное", /romantic| love | loving | loved |lover|sensual|kiss|романти|любов|люблю|любишь|поцелу|влюбл/],
  ["Радостное", /happy|uplifting|feel good|cheerful|sunny|joyful|радост|весел|позитив|счасть|счастлив/],
  ["Ритмичное", /hip hop|hiphop| rap |trap|drill|grime|boom bap|r n b|r b |beats|808|хип хоп|рэп|реп |трэп|трап|дрилл/],
  ["Драйвовое", / rock | рок |alternative rock|альтернативный рок|grunge|nu metal|stadium|anthem|guitar solo|гранж|драйв/],
  ["Душевное", / soul | neo soul | blues |ballad|gospel|шансон|блюз|баллад|душевн|лирич| unplugged /],
  ["Атмосферное", /cinematic|soundtrack|classical|orchestral|film score|post rock|electronic|electronica|synth pop|атмосфер|классическ|саундтрек|электрони|инструментал| instrumental | ost /],
  ["Лёгкое", / pop |поп |indie pop|bossa nova|reggae|ska |ska punk| summer |летн|легк| easy listening /],
  ["Мечтательное", /dream| indie |инди |shoegaze|cloud rap|ethereal|atmospheric|synthwave|vaporwave|nostalg|мечт|ностальг|атмосфер|сновид/]
];
const normalizeLike = value => String(value || "").normalize("NFKC").toLowerCase().replaceAll("ё","е").replace(/[^\p{L}\d]+/gu," ").trim();
const metadataCache = new WeakMap();
function likedTime(track) {
  const value=String(track.likedAt || "").replace(/^(\d{4})\/(\d\d)\/(\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)$/,"$1-$2-$3T$4$5:$6");
  return Date.parse(value) || 0;
}
function likeMetadata(track) {
  if (metadataCache.has(track)) return metadataCache.get(track);
  const genre=String(track.genre || "").trim().replace(/^#+/,"").replace(/\s+/g," ") ||
    String(track.tags || "").match(/\b(hip[- ]?hop|house|drum and bass|dnb|electronic|techno|metal|lo[- ]?fi|jazz|pop|indie|ambient|trance|rap|rock|phonk|dubstep|trap|r&b)\b/i)?.[0] || "";
  const tags=" "+normalizeLike([genre,track.tags,track.hints,track.title].join(" "))+" ";
  const moods=moodRules.filter(([,rule])=>rule.test(tags)).map(([mood])=>mood);
  const bpm=Number(track.bpm);
  if (!moods.length && bpm>=45 && bpm<=85) moods.push("Спокойное");
  if (!moods.length && bpm>85 && bpm<115) moods.push("Ритмичное");
  if (!moods.length && bpm>=115 && bpm<140) moods.push("Танцевальное");
  if (!moods.length && bpm>=140 && bpm<=240) moods.push("Энергичное");
  const item={track,genre:genre.toLowerCase(),label:genre || "Без жанра",moods,time:likedTime(track),
    text:normalizeLike(track.title+" "+(track.artist || ""))};
  metadataCache.set(track,item);
  return item;
}

function classifyLikes(tracks) {
  const items=tracks.map(track=>{
    const item=likeMetadata(track);
    const chosen=storage.moodOverrides[track.url];
    return chosen ? {...item,moods:[chosen]} : item;
  });
  const artists=new Map();
  for (const {track,moods} of items) {
    if (!track.artist || !moods.length || track.artist==="SoundCloud") continue;
    const artist=normalizeLike(track.artist);
    const group=artists.get(artist) || {total:0,counts:new Map()};
    group.total++;
    for (const mood of moods) group.counts.set(mood,(group.counts.get(mood)||0)+1);
    artists.set(artist,group);
  }
  return items.map(item=>{
    if (item.moods.length) return item;
    const group=artists.get(normalizeLike(item.track.artist));
    const estimate=group?.total>=2 && [...group.counts]
      .sort((a,b)=>b[1]-a[1]).find(([,count])=>count/group.total>=0.75);
    return {...item,moods:[estimate ? estimate[0] : "Без оценки"]};
  });
}
function editMood(track, moods) {
  const dialog=node("dialog","dialog glass mood-dialog");
  const heading=node("h2","","Настроение");
  heading.id="mood-title";
  dialog.setAttribute("aria-labelledby",heading.id);
  const close=button("close","Закрыть",()=>dialog.close(),"icon-button close-dialog");
  const options=node("div","mood-chips");
  const manual=storage.moodOverrides[track.url];
  for (const name of ["",...moodRules.map(([label])=>label)]) {
    const option=actionButton(name || "Автоматически",()=>{
      if (name) storage.moodOverrides[track.url]=name;
      else delete storage.moodOverrides[track.url];
      save();
      dialog.close();
      if (page==="favorites") render(page,elements.content.scrollTop);
    });
    option.setAttribute("aria-pressed",String((manual || "")===name));
    options.append(option);
  }
  dialog.append(heading,close,node("strong","",track.title),node("p","page-description",
    (manual ? "Выбрано вручную" : "Автоматически") + " · "+moods.join(", ")),options,
    node("p","page-description","Изменения сохраняются только на этом компьютере."));
  document.body.append(dialog);
  dialog.addEventListener("close",()=>dialog.remove(),{once:true});
  dialog.showModal();
}
function filteredLikes(items,filter,now=Date.now()) {
  const words=normalizeLike(filter.query).split(" ").filter(Boolean);
  const matches=items.filter(item=>
    words.every(word=>item.text.includes(word)) &&
    (!filter.genre || (item.genre || "-")===filter.genre) &&
    (!filter.mood || item.moods.includes(filter.mood)) &&
    (!filter.period || item.time>=now-Number(filter.period)*86400000));
  const played=filter.sort==="listened"?new Map(uniqueTracks(storage.history,library.recent?.tracks || []).map((t,i)=>[t.url,i])):null;
  matches.sort((a,b)=>{
    if(played)return (played.get(a.track.url)??Infinity)-(played.get(b.track.url)??Infinity);
    switch(filter.sort) {
      case "title":return alphabet.compare(a.track.title,b.track.title);
      case "reverse":return alphabet.compare(b.track.title,a.track.title);
      case "artist":return alphabet.compare(a.track.artist,b.track.artist) || alphabet.compare(a.track.title,b.track.title);
      default:
        if (!a.time || !b.time) return Number(!a.time)-Number(!b.time);
        return filter.sort==="old" ? a.time-b.time : b.time-a.time;
    }
  });
  if (filter.sort==="old" && !matches.some(item=>item.time)) matches.reverse();
  return matches.map(item=>item.track);
}

let queueOrder = null;
function shuffle(list) {
  for (let i=list.length-1;i>0;i--) {
    const j=Math.floor(Math.random()*(i+1));
    [list[i],list[j]]=[list[j],list[i]];
  }
  return list;
}

function setContinuation(tracks, random=storage.shuffleLikes) {
  station=newStation();
  cycle=[];
  likeRun=null;
  const manual=new Set(storage.queue.map(t=>t.url));
  upcoming=uniqueTracks(tracks).filter(t=>!manual.has(t.url));
  queueOrder={list:upcoming,rank:new Map(tracks.map((t,i)=>[t.url,i]))};
  if (random) shuffle(upcoming);
}

function startLikes(tracks, index) {
  const order=tracks.slice();
  let selected;
  if (index!==undefined) selected=order.splice(index,1)[0];
  if (!storage.shuffleLikes && index!==undefined) order.splice(0,index);
  setContinuation(order);
  selected ||= upcoming.shift();
  if (selected) {
    likeRun={state:library.likes,filter:{...likeFilter,query:page==="favorites"?elements.search.value:""},seen:new Set(tracks.map(t=>t.url)),list:upcoming};
    setSource("favorites",tracks);
    playTrack(selected,true,index===undefined ? 3 : 0);
  }
}

function showShuffle() {
  for (const control of document.querySelectorAll("#shuffle,.likes-shuffle")) {
    control.setAttribute("aria-pressed",String(storage.shuffleLikes));
    control.title=storage.shuffleLikes ? "Выключить перемешивание" : "Включить перемешивание";
  }
}

function toggleShuffle() {
  storage.shuffleLikes=!storage.shuffleLikes;
  if (queueOrder?.list!==upcoming) setContinuation(upcoming,false);
  if (storage.shuffleLikes) {
    shuffle(upcoming);
  } else {
    upcoming.sort((a,b)=>(queueOrder.rank.get(a.url)??Infinity)-(queueOrder.rank.get(b.url)??Infinity));
  }
  save();
  showShuffle();
  renderQueueCount();
}

function likeControls(result) {
  const title=elements.content.querySelector("h1");
  const heading=node("div","likes-heading");
  title.replaceWith(heading);
  const play=button("play","Слушать лайки",()=>startLikes(result),"icon-button likes-play");
  play.disabled=!result.length;
  const random=button("shuffle","Вперемешку",toggleShuffle,"icon-button likes-shuffle");
  heading.append(title,play,random);
  showShuffle();
}
function renderLikes() {
  const connected=credentialStatus.connected;
  const state=connected ? library.likes : {tracks:storage.favorites};
  if (!connected) elements.content.append(actionButton("Подключить аккаунт",()=>render("settings")));
  if (!state) return;
  const items=classifyLikes(state.tracks);
  const genres=new Map();
  const moods=new Map();
  for (const item of items) {
    const key=item.genre || "-";
    if (!genres.has(key)) genres.set(key,item.label);
    for (const mood of item.moods) moods.set(mood,(moods.get(mood)||0)+1);
  }
  const result=filteredLikes(items,{...likeFilter,query:elements.search.value});
  likeControls(result);
  const panel=node("div","filter-panel");
  panel.id="like-filters";
  panel.hidden=storage.filtersHidden;
  const toolbar=node("div","like-tools");
  const change=(field,value)=>{
    likeFilter[field]=value;
    likesVisible=100;
    render("favorites");
    $(field+"-filter")?.focus({preventScroll:true});
  };
  function select(field,label,options) {
    const control=node("select");
    control.id=field+"-filter";
    control.setAttribute("aria-label",label);
    if (!options.some(([value])=>value===likeFilter[field])) options.push([likeFilter[field],likeFilter[field]]);
    for (const [value,name] of options) control.add(new Option(name,value));
    control.value=likeFilter[field];
    control.onchange=()=>change(field,control.value);
    toolbar.append(control);
  }
  select("sort","Сортировка",[["new","Сначала новые"],["old","Сначала старые"],["listened","Недавно слушал"],["title","Название · А–Я"],["reverse","Название · Я–А"],["artist","Исполнитель · А–Я"]]);
  select("period","Дата добавления",[["","За всё время"],["7","За неделю"],["30","За 30 дней"],["90","За 90 дней"],["365","За год"]]);
  select("genre","Жанр",[["","Все жанры"],...[...genres].sort((a,b)=>alphabet.compare(a[1],b[1]))]);
  panel.append(toolbar);
  const chips=node("div","mood-chips");
  chips.setAttribute("aria-label","Настроение треков");
  chips.title="Примерная оценка по тегам, жанру, названию, темпу и другим лайкам этого исполнителя. Нажми на смайлик у трека, чтобы исправить.";
  if (likeFilter.mood && !moods.has(likeFilter.mood)) moods.set(likeFilter.mood,0);
  for (const [mood,count] of [...moods].sort((a,b)=>b[1]-a[1])) {
    if (mood==="Без оценки" && moods.size===1 && !likeFilter.mood) continue;
    const selected=likeFilter.mood===mood;
    const chip=actionButton(mood,()=>change("mood",selected?"":mood));
    chip.setAttribute("aria-pressed",String(selected));
    chip.append(node("span","",count));
    chips.append(chip);
  }
  if (chips.childElementCount) panel.append(chips);
  const summary=node("div","like-summary");
  summary.append(node("span","",state.loading ? "Синхронизация…" : result.length+" из "+items.length));
  const count=Object.keys(likeDefaults).filter(k=>likeDefaults[k]!==likeFilter[k]).length;
  const toggle=actionButton("",()=>{
    storage.filtersHidden=!storage.filtersHidden;
    save();
    panel.hidden=storage.filtersHidden;
    updateToggle();
  });
  function updateToggle() {
    toggle.textContent=(panel.hidden ? "Показать фильтры" : "Скрыть фильтры")+(count ? " · "+count : "");
    toggle.setAttribute("aria-expanded",String(!panel.hidden));
  }
  toggle.setAttribute("aria-controls",panel.id);
  updateToggle();
  summary.append(toggle,actionButton("Сбросить всё",()=>{
    likeFilter={...likeDefaults};
    likesVisible=100;
    elements.search.value="";
    render("favorites");
  },!count && !elements.search.value));
  if (connected) summary.append(actionButton(state.error && state.next?"Повторить загрузку":"Обновить",()=>loadSection("likes",!!state.error && !!state.next),state.loading || changingLike));
  elements.content.append(summary,panel);
  if (state.error) elements.content.append(node("p","page-description",state.error));
  if (!result.length && items.length) {
    elements.content.append(node("p","page-description","Ничего не найдено. Измени запрос или сбрось фильтры."));
    return;
  }
  if (!items.length && (state.error || state.loading)) return;
  const list=node("div");
  const labels=new Map(items.map(item=>[item.track,item.moods]));
  elements.content.append(list);
  windowTracks(list,result,"favorites",labels);
}

function renderLibrary() {
  const statsButton=actionButton("Статистика",()=>render("stats"));
  statsButton.classList.add("library-stats");
  elements.content.append(statsButton);
  if (!credentialStatus.connected) {
    elements.content.append(actionButton("Подключить аккаунт", () => render("settings")));
    if (storage.favorites.length) {
      const local = node("div");
      replaceList(local,storage.favorites,"favorites");
      elements.content.append(local);
    }
    return;
  }
  const selected = section;
  const tabs = node("div", "library-tabs");
  for (const [kind,label] of Object.entries(sections)) {
    if (kind === "likes") continue;
    const tab = actionButton(label, () => {
      section = kind;
      if (library[kind] && !library[kind].cached) render("library");
      else loadSection(kind);
    });
    if (selected === kind) tab.setAttribute("aria-current","page");
    tabs.append(tab);
  }
  const state = library[selected];
  if(state?.tracks.length){
    const sort=node("select","library-order");
    sort.setAttribute("aria-label","Порядок в библиотеке");
    for(const [id,title] of [["default","Из SoundCloud"],["newest","Сначала новые"],["oldest","Сначала старые"],["title","По названию"],["listened","Недавно слушал"]]){
      const option=node("option","",title);option.value=id;sort.append(option);
    }
    sort.title="По дате добавления, если она доступна. Для своих плейлистов — по дате создания.";
    sort.value=storage.libraryOrder;
    sort.onchange=()=>{storage.libraryOrder=sort.value;save();render("library");};
    tabs.append(sort);
  }
  tabs.append(actionButton("Обновить", () => loadSection(selected), state?.loading || changingLike));
  elements.content.append(tabs);
  if (selected==="playlists") elements.content.append(actionButton("Создать плейлист",()=>editPlaylist(null)));
  if (!state) return;
  if (state.loading || state.error) elements.content.append(node("p","page-description",state.error || "Синхронизация…"));
  const list = node("div");
  if (state.tracks.length || !(state.loading || state.error)) {
    const sorted=state.tracks.slice();
    if(["newest","oldest"].includes(storage.libraryOrder)){
      const direction=storage.libraryOrder==="newest"?-1:1;
      const date=t=>likedTime(t) || Date.parse(t.addedAt) || 0;
      sorted.sort((a,b)=>{
        const x=date(a),y=date(b);
        return x && y ? direction*(x-y) : Number(!!y)-Number(!!x);
      });
    }
    if(storage.libraryOrder==="title")sorted.sort((a,b)=>alphabet.compare(a.title,b.title));
    if(storage.libraryOrder==="listened"){
      const played=new Map(uniqueTracks(storage.history,library.recent?.tracks || []).map((t,i)=>[t.url,i]));
      sorted.sort((a,b)=>(played.get(a.url)??Infinity)-(played.get(b.url)??Infinity));
    }
    replaceList(list, sorted.slice(0, state.visible || 100), selected,sorted);
    elements.content.append(list);
  }
  if (state.tracks.length > (state.visible || 100) || state.next) {
    elements.content.append(actionButton("Показать ещё", () => {
      state.visible = (state.visible || 100) + 100;
      if (state.next) loadSection(selected, true);
      else repaintAccount();
    }, state.loading));
  }
}

function indexLikes() {
  library.likes.ids = new Set(library.likes.tracks.flatMap(item => [item.url, item.urn]).filter(Boolean));
}

function isFavorite(track) {
  if (credentialStatus.connected) return library.likes?.ids?.has(track.urn) || library.likes?.ids?.has(track.url) || false;
  return storage.favorites.some((favorite) => favorite.url === track.url);
}

function setFavoriteButton(control, track) {
  if (!control) return;
  const selected = !!track && isFavorite(track);
  const remote = credentialStatus.connected;
  const label = remote ? (selected ? "Убрать лайк SoundCloud" : "Поставить лайк SoundCloud")
    : selected ? "Убрать из избранного" : "Добавить в избранное";
  control.disabled = !track || (remote && (track.isSet || track.url.includes("/sets/") || !library.likes?.ids || library.likes.loading || changingLike || signingOut));
  if(selected && control.getAttribute("aria-pressed")==="false") {control.classList.add("like-pop");control.onanimationend=()=>control.classList.remove("like-pop");}
  control.setAttribute("aria-pressed", String(selected));
  control.setAttribute("aria-label", label);
  control.title = label;
  control.replaceChildren(icon(selected ? "liked" : "heart"));
}

async function toggleFavorite(track) {
  if (credentialStatus.connected) {
    const likes = library.likes;
    if (!likes?.ids || likes.loading || changingLike || signingOut) return;
    changingLike = true;
    const liked = !isFavorite(track);
    try {
      await account("like", {url:track.url, urn:track.urn, liked});
      if (library.likes !== likes) return;
      if (liked) likes.tracks.unshift({...track,likedAt:new Date().toISOString()});
      else likes.tracks = likes.tracks.filter(item => item.url !== track.url && (!track.urn || item.urn !== track.urn));
      indexLikes();cacheLibrary();
      if(!liked) undoNotice("Лайк снят",()=>{if(library.likes===likes && !isFavorite(track))toggleFavorite(track);});
    } catch (error) { toast(error.message); }
    finally { changingLike = false; repaintAccount(); }
    return;
  }
  if (isFavorite(track)) {
    const index=storage.favorites.findIndex(item=>item.url===track.url);
    const [removed]=storage.favorites.splice(index,1);
    undoNotice("Убрано из избранного",()=>{
      if(credentialStatus.connected || !removed || isFavorite(removed))return;
      storage.favorites.splice(index,0,removed);save();repaintAccount();
    });
  }
  else storage.favorites.unshift({...track,likedAt:new Date().toISOString()});
  save();
  setFavoriteButton(elements["now-heart"], current);
}

function replaceList(frame, list, mode, playbackList = null, labels = null, append = false, offset = 0) {
  if (!append) frame.replaceChildren();
  frame.classList.remove("track-list");
  if (list.length === 0) {
    if (mode === "queue" && upcoming.length) return;
    if (frame.id === "recent-content" || frame.id === "home-queue") {
      frame.append(node("p", "section-empty", mode === "queue"
        ? "При открытии ссылки можно выбрать «В очередь»."
        : "Нет прослушанных треков."));
      return;
    }
    const emptyStates = {
      favorites: ["heart", "Пока нет избранного", "Сохраняй треки сердечком рядом с названием."],
      history: ["clock", "История пока пуста", "Здесь появятся треки, которые ты слушал."],
      queue: ["list", "Очередь пуста", "Нажми «+» рядом с треком, чтобы добавить его сюда."],
      search: ["search", "Ничего не найдено", "Попробуй другое название или имя артиста."],
    };
    frame.append(card(...(emptyStates[mode] || ["music","Здесь пока пусто","В этом разделе SoundCloud нет записей."])));
    return;
  }
  frame.classList.add("track-list");
  list.forEach((track, localIndex) => {
    const index=offset+localIndex;
    const row = node("div", "track-row");
    row.classList.toggle("current", current?.url === track.url);
    row.dataset.url = track.url;
    row.track = track;
    row.release=page==="artist" && mode==="artist" && artistView.tab==="releases" ? artistView.releases.selected : null;
    const select = node("button", "track-main");
    select.type = "button";
    if(frame.id!=="home-queue" && !track.isSet && !["queue","upcoming"].includes(mode)){
      row.classList.toggle("picked",picked.has(track.url));
      select.addEventListener("click",e=>{
        if(e.ctrlKey||e.shiftKey){e.preventDefault();e.stopImmediatePropagation();selectRows(row,e.shiftKey);}
        else if(picked.size)clearSelection();
      },true);
    }
    select.addEventListener("click", () => {
      if (mode !== "queue" && mode !== "upcoming" && current?.url === track.url && active?.ready) {
        active.widget.toggle();
        return;
      }
      if (mode==="playlists" && track.isSet) return editPlaylist(track);
      if (mode === "queue") {
        storage.queue.splice(index, 1);
        save();
        renderQueueCount();
      }
      if (mode === "favorites" && playbackList && !track.isSet) return startLikes(playbackList,index);
      if (mode === "upcoming") upcoming.splice(0,index+1);
      else if (mode !== "queue") {
        const source = playbackList || library[mode]?.tracks || list;
        setSource(page,source);
        setContinuation(track.isSet ? [] : storage.shuffleLikes ? source.filter(t=>t.url!==track.url) : source.slice(index+1));
      }
      playTrack(track);
    });
    const thumb = node("span", "cover");
    artwork(thumb, track, mode==="artist" && devicePixelRatio>2);
    const details = node("span", "track-details");
    details.append(node("strong", "", track.title), artistLink(node("span", "", track.artist || "SoundCloud"),track));
    select.title = [track.title, track.artist].filter(Boolean).join(" — ");
    select.append(thumb, details);
    const time = node("span", "track-time", track.duration ? formatTime(track.duration) : "");
    if (mode==="favorites" && likedTime(track)) {
      const date=new Date(likedTime(track));
      time.title="Добавлено " + date.toLocaleString("ru-RU");

      const dateLabel=node("span","liked-date",date.toLocaleDateString("ru-RU",{day:"2-digit",month:"2-digit",year:"2-digit"}));
      dateLabel.title=time.title;
      select.append(dateLabel);
    }
    const favorite = button("heart", "Добавить в избранное", () => {
      toggleFavorite(track);
      if (mode === "favorites" && !credentialStatus.connected) {
        render("favorites",elements.content.scrollTop);
        (elements.content.querySelectorAll(".track-main")[index] || elements.content).focus();
      } else setFavoriteButton(favorite, track);
    });
    setFavoriteButton(favorite, track);
    const queueAction = mode==="favorites" ? null : mode === "queue" || mode === "upcoming"
      ? button("close", "Убрать из очереди", () => {
        const rows = frame.id === "home-queue" ? "#home-queue" : mode === "queue" ? "#page-list" : "#future";
        const offset = rows === "#home-queue" && mode === "upcoming" ? storage.queue.length : 0;
        removeQueued(mode==="queue",index);
        renderQueueCount();
        const remaining = document.querySelectorAll(rows + " .track-main");
        (remaining[Math.min(index + offset, remaining.length - 1)] || elements.content).focus({preventScroll:true});
      })
      : button("plus", "Добавить в очередь", () => enqueue(track));
    row.append(select,time);
    if (labels) row.moods=labels.get(track);
    if (mode==="playlists") row.append(button("play","Слушать",()=>{setContinuation([]);playTrack(track);}),button("list","Изменить плейлист",()=>editPlaylist(track)));
    else {row.append(favorite);if(queueAction) row.append(queueAction);}
    if (mode==="queue" || mode==="upcoming") queueRow(row,mode,index);
    frame.append(row);
  });
}

let previewLimit=40;
let dragging=null;
function resetDrag() {
  dragging=null;
  document.querySelectorAll(".moving,.drop-before,.drop-after").forEach(row=>row.classList.remove("moving","drop-before","drop-after"));
}
function queueRow(row,mode,index) {
  const list=mode==="queue" ? storage.queue : upcoming;
  row.classList.toggle("manual-entry",mode==="queue");
  if (mode==="queue") row.querySelector(".cover").title="Добавлено вручную";
  row.draggable=true;
  row.querySelectorAll("img").forEach(image=>image.draggable=false);
  const move=(from,to)=>{
    if (from===to || to<0 || to>=list.length || list[from]===undefined) return;
    list.splice(to,0,list.splice(from,1)[0]);
    if (mode==="queue") {
      save();
    }
    renderQueueCount();
  };
  row.addEventListener("dragstart",e=>{
    dragging={list,index,track:list[index]};
    e.dataTransfer.effectAllowed="move";
    e.dataTransfer.setData("text/plain",row.track.title);
    row.classList.add("moving");
  });
  row.ondragend=resetDrag;
  row.ondragover=e=>{
    if (dragging?.list!==list || dragging.index===index) return;
    e.preventDefault();
    e.dataTransfer.dropEffect="move";
    row.classList.add(dragging.index<index?"drop-after":"drop-before");
  };
  row.ondragleave=()=>row.classList.remove("drop-after","drop-before");
  row.ondrop=e=>{
    if (dragging?.list!==list || list[dragging.index]!==dragging.track) return;
    e.preventDefault();
    const from=dragging.index;
    resetDrag();
    move(from,index);
  };
  row.onkeydown=e=>{
    if (!e.altKey || !["ArrowUp","ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const selector=row.closest("#home-queue")?"#home-queue":mode==="queue"?"#page-list":"#future";
    const to=index+(e.key==="ArrowUp"?-1:1);
    move(index,to);
    document.querySelectorAll(selector+(mode==="queue"?" .manual-entry":" .track-row:not(.manual-entry)")+" .track-main")[to]?.focus();
  };
}
function renderPreview() {
  const preview=$("home-queue");
  const y=preview.scrollTop;
  const manual=storage.queue.slice(0,previewLimit);
  if (manual.length) replaceList(preview,manual,"queue");
  if (upcoming.length && manual.length<previewLimit)
    replaceList(preview,upcoming.slice(0,previewLimit-manual.length),"upcoming",null,null,!!manual.length);
  if (!manual.length && !upcoming.length) preview.replaceChildren(node("p","section-empty","Очередь пуста"));
  preview.scrollTop=y;
}
$("home-queue").addEventListener("scroll",e=>{
  const box=e.currentTarget;
  if (previewLimit<storage.queue.length+upcoming.length && box.scrollTop+box.clientHeight>=box.scrollHeight-240) {
    const start=previewLimit;
    previewLimit+=40;
    if (start<storage.queue.length)
      replaceList(box,storage.queue.slice(start,previewLimit),"queue",null,null,true,start);
    const offset=Math.max(0,start-storage.queue.length);
    if (previewLimit>storage.queue.length)
      replaceList(box,upcoming.slice(offset,previewLimit-storage.queue.length),"upcoming",null,null,true,offset);
  }
});

function renderQueueCount() {
  radioUI();
  saveContinuation();
  const queuePage = page === "queue" ? $("page-list") : null;
  const future = $("future");
  if (future) {
    future.replaceChildren();
    if (upcoming.length) {
      future.append(node("h2","shelf-heading",(station.batch?"Радио · ":"Дальше из списка · ") + upcoming.length));
      const list=node("div");
      replaceList(list,upcoming.slice(0,queueVisible),"upcoming");
      future.append(list);
      if (queueVisible < upcoming.length) future.append(actionButton("Показать ещё", () => {
        queueVisible += 100;
        renderQueueCount();
      }));
    }
  }
  renderPreview();
  if (queuePage) {
    replaceList(queuePage, storage.queue, "queue");
    if (storage.queue.length) queuePage.prepend(node("h2","shelf-heading","Добавлено вручную · " + storage.queue.length));
  }
  refreshTransport();
  prepareNext(active);
}

function enqueue(track,first=false) {
  const match=t=>t.url===track.url || !!track.urn && t.urn===track.urn;
  const exists=storage.queue.some(match);
  if (!exists || first) {
    storage.queue=storage.queue.filter(t=>!match(t));
    if (first) storage.queue.unshift({...track});
    else storage.queue.push({...track});
  }
  for(let i=upcoming.length-1;i>=0;i--) if(match(upcoming[i])) upcoming.splice(i,1);
  save();
  renderQueueCount();
  toast(first?"Сыграет следующим":exists?"Уже в очереди":"Добавлено в очередь");
}

function accentPicker() {
  const panel=node("section","setting glass");
  const heading=node("div");
  const name=node("p");
  heading.append(node("h2","","Акцентный цвет"),name);
  const choices=node("div","swatches");
  choices.setAttribute("role","group");
  choices.setAttribute("aria-label","Акцентный цвет");
  const update=()=>{
    for(const choice of choices.children) {
      const selected=choice.value===storage.accent;
      choice.setAttribute("aria-pressed",String(selected));
      if(selected) name.textContent=choice.title;
    }
  };
  for(const [label,color] of accents) {
    const b=node("button","swatch");
    b.title=label;
    b.setAttribute("aria-label",label);
    b.value=color;
    b.style.setProperty("--color",color);
    b.onclick=()=>{
      storage.accent=color;storage.adaptive=false;if($("pref-adaptive"))$("pref-adaptive").checked=false;++accentRequest;
      document.documentElement.style.setProperty("--accent",color);
      update();
      save();
    };
    choices.append(b);
  }
  update();
  panel.append(heading,choices);
  return panel;
}
function renderSettings() {
  const theme = node("section", "setting glass");
  const themeText = node("div");
  themeText.append(node("h2", "", "Стеклянное оформление"), node("p", "", "Полупрозрачная панель плеера и диалоги."));
  const toggle = node("label", "toggle");
  const checkbox = node("input");
  checkbox.type = "checkbox";
  checkbox.role = "switch";
  checkbox.checked = storage.theme === "glass";
  checkbox.setAttribute("aria-label", "Стеклянное оформление");
  checkbox.addEventListener("change", () => {
    storage.theme = checkbox.checked ? "glass" : "flat";
    document.documentElement.dataset.theme = storage.theme;
    save();
  });
  toggle.append(checkbox);
  theme.append(themeText, toggle);
  const integration = node("section", "setting glass");
  const integrationText = node("div");
  const {connected, stored, usesApi, redirect} = credentialStatus;
  integrationText.append(node("h2", "", "SoundCloud API · Artist Pro"), node("p","", stored
    ? "Ключи сохранены в Windows." : usesApi ? "Ключи загружены из окружения."
    : "Введи Client ID в поле «Имя пользователя», Client Secret в поле «Пароль». Windows запомнит ключи."));
  if (!connected && redirect) {
    const address = node("code","redirect",redirect);
    integrationText.append(node("p","","Добавь этот Redirect URI в настройках приложения SoundCloud."),address,
      actionButton("Скопировать URI", async () => {
        try { await navigator.clipboard.writeText(redirect); toast("Адрес скопирован"); }
        catch { window.getSelection().selectAllChildren(address); toast("Нажми Ctrl+C"); }
      }), actionButton("Мои приложения", () => openBrowser("https://soundcloud.com/you/apps")));
  }
  const actions = node("div", "setting-actions");
  const configure = node("button", "button secondary", credentialStatus.stored ? "Изменить ключи" : "Добавить ключи");
  configure.type = "button";
  configure.disabled = editingCredentials || signingIn;
  configure.addEventListener("click", () => changeCredentials("configure_credentials"));
  actions.append(configure);
  if (credentialStatus.stored) {
    const remove = node("button", "button secondary", "Удалить ключи");
    remove.type = "button";
    remove.disabled = editingCredentials || signingIn;
    remove.addEventListener("click", () => changeCredentials("remove_credentials"));
    actions.append(remove);
  }
  if (!usesApi) configure.className = "button primary";
  integration.append(integrationText);
  if (!connected) integration.append(actions);
  const panel = node("section","setting glass");
  const info = node("div");
  const status = accountError || library.likes?.error || (signingIn ? "Подтверди вход в браузере."
    : connected ? (library.likes?.loading ? "Синхронизация…" : "Лайков в SoundCloud · " + (library.likes?.tracks.length || 0))
    : usesApi ? "Вход откроется в браузере." : "Сначала добавь ключи Artist Pro.");
  info.append(node("h2","",profileName || "Аккаунт SoundCloud"),node("p","",status));
  const controls = node("div","setting-actions");
  if (connected) {
    controls.append(actionButton("Синхронизировать", sync, signingOut || library.likes?.loading || changingLike),
      actionButton("Выйти",logout,signingOut || changingLike));
  } else if (signingIn) {
    controls.append(actionButton("Отменить", async event => {
      event.target.disabled = true;
      cancelRequested = true;
    }));
  } else controls.append(actionButton("Войти в SoundCloud",login,!usesApi || editingCredentials));
  if (usesApi && !connected && !signingIn) controls.firstChild.className = "button primary";
  panel.append(info,controls);
  const web=node("section","setting glass");
  const description=node("div");
  description.append(node("h2","","Веб-плеер SoundCloud · Go+"),
    node("p","","Войди на сайте один раз и закрой окно крестиком. Музыка продолжит играть в фоне. Для выхода из аккаунта открой меню профиля на сайте."));
  const webActions=node("div","setting-actions");
  const launch=actionButton("Включить и войти",()=>openSite(true));
  launch.id="site-login";
  const switchMode=actionButton("Выключить веб-плеер",()=>{
      storage.webPlayer=false;
      save();
      if (active?.site) stopSite();
      request("site",{action:"close"}).catch(error=>toast(error.message));
      render("settings",elements.content.scrollTop);
  });
  switchMode.id="site-mode";
  if (storage.webPlayer) webActions.append(actionButton("Открыть сайт",()=>openSite(false)),switchMode);
  else webActions.append(launch);
  web.append(description,webActions);
  elements.content.append(web,integration,panel,theme,accentPicker());
  desktopSettings();
  if (connected && storage.favorites.length) {
    const local=node("details","old-favorites");
    const list=node("div");
    local.append(node("summary","","Избранное до входа"),list);
    replaceList(list,storage.favorites,"local");
    elements.content.append(local);
  }
}

async function changeCredentials(command) {
  if (editingCredentials) return;
  editingCredentials = true;
  elements.content.querySelectorAll(".setting-actions button").forEach((control) => { control.disabled = true; });
  try {
    const status = await request(command, {}, null);
    if (status) {
      Object.assign(credentialStatus,status);
      toast(status.stored ? "Ключи сохранены" : "Сохранённые ключи удалены");
    }
  } catch (error) {
    toast(error.message);
  } finally {
    editingCredentials = false;
    if (page === "settings") {
      render(page, elements.content.scrollTop);
      elements.content.querySelector(".setting-actions button")?.focus();
    }
  }
}

let artistView = null;
const compactCount = new Intl.NumberFormat("ru",{notation:"compact",maximumFractionDigits:1});
function artistLink(el,track) {
  if (!track?.artist) {el.onclick=el.onkeydown=null;el.removeAttribute("role");el.classList.remove("artist-link");return el;}
  el.classList.add("artist-link");
  el.tabIndex=0;
  el.setAttribute("role","link");
  el.title="Открыть профиль · "+track.artist;
  el.onclick=async e=>{
    e.stopPropagation();
    if (document.body.classList.contains("immersive")) toggleScreen(false);
    const url=new URL(track.url);
    const profile="https://soundcloud.com/"+url.pathname.split("/")[1];
    if (!credentialStatus.usesApi) return openBrowser(profile);
    const from=page,back=elements.content.scrollTop,query=elements.search.value;
    let artist={name:track.artist,url:profile,urn:track.artistUrn,avatar:track.artistAvatar};
    if (!artist.urn) {
      try {
        const choices=await account("artists",{query:track.artist.slice(0,200)});
        if (page!==from || query!==elements.search.value) return;
        artist=choices.find(a=>a.url.replace(/\/$/,"")===profile);
      } catch {artist=null;}
      if (!artist) return openBrowser(profile);
    }
    if (page==="artist" && artistView?.artist?.urn===artist.urn) return;
    clearTimeout(searchTimer);
    artistView={artist,tracks:[],back,from,query,likesVisible,prior:from==="artist"?artistView:null};
    loadArtistTracks(artistView);
  };
  el.onkeydown=e=>{
    if (e.key==="Enter" || e.key===" ") {e.preventDefault();e.stopPropagation();el.click();}
  };
  return el;
}
function artistPhoto(artist) {
  const cover=node("span","cover portrait");
  artwork(cover,{artwork:artist.avatar},true);
  return cover;
}

function renderArtistShelf() {
  const shelf=$("artist-shelf");
  if (!shelf) return;
  shelf.replaceChildren();
  if (search.artistError) {
    shelf.append(actionButton("Повторить поиск исполнителей",()=>loadArtists(searchGeneration)));
    return;
  }
  if (!search.artists?.length) return;
  const strip=node("div","artists");
  for (const artist of search.artists) {
    const tile=node("button","artist-tile");
    tile.title=artist.name+" · "+artist.url;
    tile.append(artistPhoto(artist),node("strong","",artist.name),
      node("small","",artist.followers==null ? "Исполнитель" : "Подписчики · "+compactCount.format(artist.followers)));
    tile.onclick=()=>{
      artistView={artist,tracks:[],back:elements.content.scrollTop,strip:strip.scrollLeft};
      loadArtistTracks(artistView);
    };
    strip.append(tile);
  }
  shelf.append(node("h2","shelf-heading","Исполнители"),strip,node("h2","shelf-heading","Треки"));
}

async function loadArtists(generation) {
  if (!credentialStatus.usesApi || generation!==searchGeneration) return;
  try {
    const artists=await account("artists",{query:search.query.slice(0,200)});
    if (generation!==searchGeneration) return;
    search.artists=artists;
    search.artistError=false;
  } catch {
    if (generation!==searchGeneration) return;
    search.artistError=true;
  }
  if (page==="search") renderArtistShelf();
}

function appendArtistPage(state,field,result,total) {
  const previous=state[field];
  const merged=uniqueTracks(previous,result.tracks);
  const seen=state.seenCursors ||= new Set();
  if (state.next) seen.add(state.next);
  const known=Number.isInteger(total) && total>0;
  const more=merged.length>previous.length && result.next && !seen.has(result.next) &&
    (known ? merged.length<total : !result.shortPage);
  state[field]=merged;
  state.next=more ? result.next : null;
  state.complete=!state.next;
}

async function loadArtistTracks(view) {
  if (view.loading || view.complete) return;
  const first=!view.next && (!view.tracks.length || view.stale);
  const cached=first && artistCache.get(view.artist.urn);
  if(cached && Date.now()-cached.at<86400000){view.tracks=cached.tracks;view.stale=true;}
  view.loading=true;
  view.error="";
  const top=page==="artist" && view.tracks.length ? elements.content.scrollTop : 0;
  render("artist",top);
  try {
    const result=await account("artist_tracks",{urn:view.artist.urn,cursor:view.next || null});
    if (view!==artistView) return;
    if(first){
      view.tracks=[];view.stale=false;
      artistCache.delete(view.artist.urn);
      artistCache.set(view.artist.urn,{at:Date.now(),artist:view.artist,tracks:result.tracks.slice(0,40)});
      if(artistCache.size>10)artistCache.delete(artistCache.keys().next().value);
      cacheLibrary();
    }
    appendArtistPage(view,"tracks",result,view.artist.count);
  } catch (error) {view.error=error.message;}
  finally {
    view.loading=false;
    if (view===artistView && page==="artist" && view.tab!=="releases") {
      render("artist",elements.content.scrollTop);
      if (view.filter && view.next && !view.error) searchMore(view);
    }
  }
}

function searchMore(view) {
  clearTimeout(searchTimer);
  searchTimer=setTimeout(()=>{
    if (page==="artist" && view===artistView && view.filter && view.next && !view.loading && !view.error)
      loadArtistTracks(view);
  },300);
}
function filterArtist() {
  const view=artistView;
  view.filter=elements.search.value;
  view.tab="tracks";
  render("artist");
  if (view.filter && view.next) searchMore(view);
}
async function loadReleases(view) {
  const data=view.releases ||= {items:[]};
  if (data.loading || data.complete) return;
  data.loading=true;
  data.error="";
  render("artist",elements.content.scrollTop);
  try {
    const result=await account("artist_releases",{urn:view.artist.urn,cursor:data.next || null});
    appendArtistPage(data,"items",result,view.artist.releaseCount);
  } catch(e) { data.error=e.message; }
  finally {
    data.loading=false;
    if (page==="artist" && view===artistView && view.tab==="releases") render("artist",elements.content.scrollTop);
  }
}
const trackPlural=new Intl.PluralRules("ru");
const releaseTracks=new Map();
async function getReleaseTracks(item) {
  if (!item.url.includes("/sets/") || (item.urn && !item.urn.startsWith("soundcloud:playlists:"))) throw Error("Нет ссылки на релиз.");
  if (!releaseTracks.has(item.url)) {
    const ready=account("playback",{url:item.url,urn:item.urn,web:true}).then(result=>{
      if (!result.tracks?.length) throw Error(result.message || "В этом релизе нет доступных треков.");
      return result.tracks.filter(t=>!t.isSet);
    }).catch(error=>{releaseTracks.delete(item.url);throw error;});
    if (releaseTracks.size>=24) releaseTracks.delete(releaseTracks.keys().next().value);
    releaseTracks.set(item.url,ready);
  }
  return releaseTracks.get(item.url);
}
async function fillReleaseCovers(grid) {
  for (const tile of grid.children) {
    if (!grid.isConnected) break;
    const item=tile.release;
    if (item.artwork || item.coverChecked) continue;
    const rect=tile.getBoundingClientRect();
    if (rect.top>innerHeight+120 || rect.bottom<0) continue;
    item.coverChecked=true;
    try {
      const songs=await getReleaseTracks(item);
      item.artwork=songs.find(t=>t.artwork)?.artwork;
      if (item.artwork) {
        const currentGrid=elements.content.querySelector(".release-grid");
        const visible=currentGrid && [...currentGrid.children].find(t=>t.release===item);
        if (visible) artwork(visible.querySelector(".cover"),item,true);
      }
    } catch { /* The release still opens with a retry action. */ }
  }
}
function releaseKind(item) {
  const kind=(item.releaseType || "").toLowerCase().replace(/[-_]/g," ");
  if (kind==="ep" || /(?:^|[ (\[-])ep(?:[)\]]|$)/i.test(item.title)) return "EP";
  return ({album:"Альбом",single:"Сингл",compilation:"Сборник",mixtape:"Микстейп",demo:"Демо", "dj set":"DJ-сет"})[kind] || (item.trackCount ? item.trackCount+" "+({one:"трек",few:"трека",many:"треков",other:"трека"})[trackPlural.select(item.trackCount)] : "Релиз");
}
async function openRelease(view,item) {
  const data=view.releases;
  data.selected=item;
  data.back=elements.content.scrollTop;
  data.songs=null;
  data.detailError="";
  render("artist");
  try {
    const songs=await getReleaseTracks(item);
    if (data.selected!==item) return;
    data.songs=songs;
    songs.forEach(song=>trackAlbum.set(song.url,{view,item}));
  } catch(e) {if(data.selected===item) data.detailError=e.message;}
  if (page==="artist" && view===artistView && data.selected===item && view.tab==="releases") render("artist");
}
let coverTimer;
elements.content.addEventListener("scroll",()=>{
  if (page!=="artist" || artistView.tab!=="releases") return;
  clearTimeout(coverTimer);
  coverTimer=setTimeout(()=>{
    const grid=elements.content.querySelector(".release-grid");
    if (grid) fillReleaseCovers(grid);
  },180);
});
function renderReleases(view) {
  const data=view.releases;
  if (!data) return;
  if (data.selected) {
    const item=data.selected;
    const back=actionButton("‹  Все релизы",()=>{
      data.selected=null;
      render("artist",data.back);
    });
    back.classList.add("release-back");
    elements.content.append(back,node("h2","shelf-heading",item.title));
    if (data.detailError) elements.content.append(node("p","page-description",data.detailError),actionButton("Повторить",()=>openRelease(view,item)));
    else if (!data.songs) elements.content.append(node("p","page-description","Загружаем треки…"));
    else {
      const songs=node("div");
      replaceList(songs,data.songs,"artist",data.songs);
      elements.content.append(songs);
    }
    return;
  }
  const grid=node("div","release-grid");
  for (const item of data.items) {
    const tile=node("button","album");
    const cover=node("span","cover");
    artwork(cover,item,true);
    const year=item.released?.match(/^\d{4}/)?.[0];
    const meta=[year,releaseKind(item)].filter(Boolean).join(" · ");
    tile.title=item.title+" · "+meta;
    tile.append(cover,node("strong","",item.title),node("small","",meta));
    tile.release=item;
    tile.onclick=()=>openRelease(view,item);
    grid.append(tile);
  }
  elements.content.append(grid);
  requestAnimationFrame(()=>fillReleaseCovers(grid));
  if (data.loading) elements.content.append(node("p","page-description","Загружаем релизы…"));
  else if (data.error) elements.content.append(node("p","page-description",data.error),actionButton("Повторить",()=>loadReleases(view)));
  else if (data.next) whenNearEnd(()=>{loadReleases(view);});
  else if (!data.items.length) elements.content.append(node("p","page-description","Нет опубликованных релизов."));
}

function renderArtist() {
  const view=artistView;
  const {artist}=view;
  const normalize=text=>text.toLowerCase().replaceAll("ё","е");
  const terms=normalize(view.filter || "").trim().split(/\s+/);
  const tracks=view.filter ? view.tracks.filter(t=>terms.every(w=>normalize(t.title).includes(w))) : view.tracks;
  const back=actionButton(view.from && view.from!=="search"?"‹  Назад":"‹  К поиску",()=>{
    elements.search.value=view.query??search.query;
    if (view.prior) artistView=view.prior;
    const dest=view.from || "search";
    render(dest,view.back);
    if (dest==="favorites") {likesVisible=view.likesVisible;elements.search.value=view.query;render(dest,view.back);}
    const strip=elements.content.querySelector(".artists");
    if (strip) strip.scrollLeft=view.strip || 0;
  });
  back.classList.add("artist-back");
  const head=node("div","artist-head");
  const info=node("div");
  const facts=[new URL(artist.url).pathname.slice(1)];
  if (artist.followers!=null) facts.push("Подписчики "+compactCount.format(artist.followers));
  if (artist.count!=null) facts.push("Треки "+artist.count);
  info.append(node("h1","page-title",artist.name),node("p","page-description",facts.join(" · ")));
  head.append(artistPhoto(artist),info,button("external","Профиль на SoundCloud",()=>openBrowser(artist.url)));
  const tabs=node("div","library-tabs artist-tabs");
  for (const [tab,name] of [["tracks","Треки"],["releases","Альбомы и EP"]]) {
    const control=actionButton(name,()=>{
      clearTimeout(searchTimer);
      view.tab=tab;
      view.filter="";
      elements.search.value="";
      if (tab==="releases" && !view.releases) return loadReleases(view);
      if (view.releases) view.releases.selected=null;
      render("artist");
    });
    control.dataset.tab=tab;
    if ((view.tab||"tracks")===tab) control.setAttribute("aria-current","page");
    tabs.append(control);
  }
  elements.content.append(back,head,tabs);
  if (view.tab==="releases") return renderReleases(view);
  if (tracks.length) {
    const list=node("div");
    elements.content.append(list);
    windowTracks(list,tracks,"artist");
  }
  if (view.loading) elements.content.append(node("p","page-description","Загружаем треки…"));
  else if (view.error) elements.content.append(node("p","page-description",view.error),actionButton("Повторить",()=>loadArtistTracks(view)));
  else if (view.next && !view.filter) whenNearEnd(()=>{loadArtistTracks(view);});
  else if (!tracks.length) elements.content.append(node("p","page-description",view.filter?"У этого исполнителя ничего не найдено.":"Нет опубликованных треков, доступных через API."));
}

function renderSearch() {
  const shelf=node("section");
  shelf.id="artist-shelf";
  elements.content.append(shelf);
  renderArtistShelf();
  const local = search.local || [];
  const matches = node("div");
  let list = local;
  if (search.status === "ready") {
    list = uniqueTracks(search.tracks,local);
    const normalize = value => value.toLocaleLowerCase().replaceAll("ё","е").trim();
    const q=normalize(search.query);
    const rank = item => {
      const title=normalize(item.title);
      const artist=normalize(item.artist || "");
      if (title===q || artist+" "+title===q) return 0;
      if (title.startsWith(q) || artist===q) return 1;
      if (title.includes(q) || artist.includes(q)) return 2;
      return 3;
    };
    list.sort((a,b)=>rank(a)-rank(b));
  }
  if (search.status==="loading") elements.content.append(node("p","page-description","Поиск в каталоге…"));
  if (search.status==="browser" || search.status==="error") {
    elements.content.append(node("p","page-description",search.error || "Для поиска по всему каталогу подключи ключи SoundCloud."),
      actionButton(search.status==="error" ? "Повторить" : "Настройки",()=>search.status==="error" ? runSearch() : render("settings")),
      actionButton("Открыть на сайте",()=>openBrowser(search.browser)));
  }
  if (list.length || search.status==="ready") {
    replaceList(matches,list,"search");
    elements.content.append(matches);
  }
}

function uniqueTracks(...lists) {
  const seen = new Set();
  return lists.flat().filter(item => item?.url && !seen.has(item.url) && seen.add(item.url));
}

function renderHome() {
  const connected = credentialStatus.connected;
  const likes = connected ? library.likes?.tracks || [] : storage.favorites;
  const recent = uniqueTracks(storage.history,library.recent?.tracks || []);
  const feed = library.feed?.tracks || [];
  const mix = uniqueTracks(likes,feed,recent).filter(t => !t.isSet);
  const favorites=new Map();
  for (const [i,t] of recent.slice(0,40).entries()) {
    if (!t.artist || t.isSet) continue;
    const entry=favorites.get(t.artist) || {track:t,score:0};
    entry.score+=1+(40-i)/40;
    favorites.set(t.artist,entry);
  }
  const artists=[...favorites.values()].sort((a,b)=>b.score-a.score).slice(0,8);
  const today=Math.floor(Date.now()/86400000);
  const unseen=mix.filter(t=>favorites.has(t.artist) && !recent.some(r=>r.url===t.url));
  const picks=unseen.length ? unseen : mix;
  const featured=resume?.track || (picks.length ? picks[today%picks.length] : null);
  const heading = node("div","home-heading");
  heading.append(node("h1","page-title","Главная"));
  if (profileName) heading.append(actionButton(profileName,() => render("settings")));
  const hero = node("section","feature");hero.track=featured;
  const copy = node("div","feature-copy");
  const art = node("div","feature-art");
  art.append(node("div","disc"));
  if (featured?.artwork) {
    const cover = node("span","cover jacket");
    artwork(cover,featured,true);
    const image = cover.querySelector("img");
    if (image) {
      image.loading = "eager";
      const wash = node("img","wash");
      wash.alt="";
      image.addEventListener("load",()=>{wash.src=image.currentSrc;},{once:true});
      hero.append(wash);
      art.append(cover);
    }
  }
  if (featured) {
    copy.append(node("small","",resume ? "Продолжить с "+formatTime(resume.position) : unseen.length ? "На сегодня" : likes.includes(featured) ? "Из лайков" : feed.includes(featured) ? "Из ленты" : "Слушать снова"),
      node("h2","",featured.title),artistLink(node("p","",featured.artist),featured));
    const controls = node("div","feature-actions");
    controls.append(button("play","Слушать",() => {
      if (!resume || !upcoming.length) {setContinuation(mix.filter(item => item.url !== featured.url));setSource("home",mix);followLikes(mix);}
      playTrack(featured);
    },"button primary",true));
    if (mix.length>1) controls.append(actionButton("Вперемешку",() => {
      if (!storage.shuffleLikes) toggleShuffle();
      setContinuation(mix);
      setSource("home",mix);followLikes(mix);
      if (upcoming.length) playTrack(upcoming.shift());
    }));
    copy.append(controls);
  } else {
    copy.append(node("h2","",connected ? "Твоя музыка" : "Слушай своё"),
      node("p","",connected ? library.likes?.error || (library.likes?.loading ? "Загружаем библиотеку…" : "Найди первый трек в поиске.") : "Войди, чтобы слушать лайки, плейлисты и ленту."),
      actionButton(connected ? "Найти трек" : "Войти в SoundCloud",() => connected ? elements.search.focus() : render("settings")));
  }
  hero.append(copy,art);
  elements.content.append(heading,hero);
  const shelf = (title,tracks,view) => {
    if (!tracks.length) return;
    const top = node("div","shelf-top");
    top.append(node("h2","shelf-heading",title),actionButton("Все",() => {
      if (view === "recent" || view === "playlists") {
        section=view;
        render("library");
      } else if (view==="mix") openMix(title,tracks);
      else render(view);
    }));
    const strip = node("div","albums");
    tracks.slice(0,8).forEach((track,index) => {
      const tile = node("button","album");
      const cover = node("span","cover");
      artwork(cover,track,true);
      tile.append(cover,node("strong","",track.title),artistLink(node("small","",track.artist || "SoundCloud"),track));
      tile.track=track;
      tile.onclick = () => {
        if (view==="favorites") return startLikes(tracks,index);
        if (view==="playlists") return editPlaylist(track);
        setSource("home",tracks);
        setContinuation(track.isSet ? [] : storage.shuffleLikes ? tracks.filter(t=>t.url!==track.url) : tracks.slice(index+1));
        playTrack(track);
      };
      strip.append(tile);
    });
    elements.content.append(top,strip);
  };
  shelf("Слушать снова",recent,connected && !storage.history.length ? "recent" : "history");
  if (artists.length>=2) {
    const strip=node("div","artists home-artists");
    for (const {track} of artists) {
      const tile=artistLink(node("div","artist-tile"),track);
      tile.append(artistPhoto({avatar:track.artistAvatar || track.artwork}),node("strong","",track.artist));
      strip.append(tile);
    }
    elements.content.append(node("h2","shelf-heading","Твои исполнители"),strip);
  }
  personalizedShelves(shelf,likes,recent,feed);
  if (likes.length) shelf("Лайки",likes,"favorites");
  shelf("Мои плейлисты",library.playlists?.tracks || [],"playlists");
  if (feed.length) {
    const top = node("div","shelf-top");
    top.append(node("h2","shelf-heading","Из подписок"),actionButton("Вся лента",()=>{section="feed";render("library");}));
    const list=node("div");
    replaceList(list,feed.slice(0,8),"feed");
    elements.content.append(top,list);
  }
  if (!mix.length && !connected) {
    const tips=node("div","home-tips");
    tips.append(actionButton("Открыть ссылку",()=>showLink()), actionButton("Настроить оформление",()=>render("settings")));
    elements.content.append(tips);
  }
  renderQueueCount();
}

function render(view, scrollTop = 0) {
  const entering=view!==page;
  if(entering && $("query-history"))$("query-history").hidden=true;
  scrollTop=transitionTo(view,scrollTop);
  if (page!==view && (page==="favorites" || view==="favorites")) {
    clearTimeout(searchTimer);
    ++searchGeneration;
    if (page==="favorites") {likesMemory={text:elements.search.value,top:elements.content.scrollTop};}
    elements.search.value=view==="favorites" ? likesMemory.text : "";
    if (view==="favorites" && !scrollTop) scrollTop=likesMemory.top;
  }
  if (view==="artist" && elements.search.value!==(artistView.filter || "")) elements.search.value=artistView.filter || "";
  elements.search.placeholder=view==="artist" ? "Поиск по трекам · "+artistView.artist.name : view==="favorites" ? "Поиск в лайках" : "Трек или исполнитель";
  elements.search.setAttribute("aria-label",elements.search.placeholder);
  if (view === "queue" && page !== view && !scrollTop) queueVisible=100;
  page = view;
  for (const control of document.querySelectorAll(".navigation button, .settings-nav")) {
    if (control.dataset.view === page) control.setAttribute("aria-current", "page");
    else control.removeAttribute("aria-current");
  }
  autoObserver?.disconnect();
  redrawTracks=null;
  elements.content.replaceChildren();
  if (page==="stats") renderStats();
  else if (page==="mix") renderMix();
  else if (page === "artist") renderArtist();
  else if (page === "home") {
    renderHome();
  } else {
    const headings = { library:"Библиотека", favorites:"Лайки", history: "История", queue: "Очередь", settings: "Настройки", search: "Поиск" };
    elements.content.append(node("h1", "page-title", headings[page]));
    if (page === "favorites") renderLikes();
    else if (page === "library") renderLibrary();
    else if (page === "settings") renderSettings();
    else if (page === "search") {
      elements.content.append(node("p", "page-description", search.query));
      renderSearch();
    } else {
      const list = node("div");
      if(page==="queue") {
        const bar=node("div","radio-bar");
        const label=node("span");
        label.id="radio-status";
        bar.append(infinityButton(),label);
        elements.content.append(bar);
      }
      list.id = "page-list";
      replaceList(list, storage[page], page);
      elements.content.append(list);
      if (page === "queue") {
        const future=node("section");
        future.id="future";
        elements.content.append(future);
        renderQueueCount();
      }
    }
  }
  elements.content.scrollTop = scrollTop;
  redrawTracks?.();
  if(entering && !matchMedia("(prefers-reduced-motion: reduce)").matches){
    elements.content.animate([{opacity:.55,transform:"translateY(4px)"},{opacity:1,transform:"none"}],{duration:155,easing:"ease-out"});
  }
  if (page==="favorites" && JSON.stringify(storage.likeFilter)!==JSON.stringify(likeFilter)) {storage.likeFilter={...likeFilter};save();}
}

function looksLikeLink(input) {
  return /^https?:\/\//i.test(input) || /^(?:(?:www|m|on)\.)?soundcloud\.com\/|^snd\.sc\/|^soundcloud\.app\.goo\.gl\//i.test(input);
}

function showLink(value = "") {
  elements["link-error"].hidden = true;
  elements["track-url"].value = value;
  if (!elements["link-dialog"].open) elements["link-dialog"].showModal();
  elements["track-url"].focus();
  if (value) elements["track-url"].select();
}

let searchTimer;
let beforeSearch = "home";
let beforeSearchTop = 0;
function resetSearch() {
  clearTimeout(searchTimer);
  searchGeneration++;
  elements.search.value = "";
  if (page === "favorites") {likesVisible=100;render("favorites");}
  else if (page==="artist") filterArtist();
  else if (page==="search") render(beforeSearch,beforeSearchTop);
}
elements.search.addEventListener("input",event => {
  clearTimeout(searchTimer);
  ++searchGeneration;
  const text = event.target.value.trim();
  if (!text) return resetSearch();
  if (event.isComposing) return;
  if (page==="artist") return filterArtist();
  if (page==="favorites") {likesVisible=100;render("favorites");return;}
  if (looksLikeLink(text)) return;
  searchTimer=setTimeout(runSearch,330);
});
elements.search.addEventListener("keydown",event => {
  if (event.key === "Escape" && page!=="artist") {event.preventDefault();resetSearch();elements.search.blur();}
});
elements["search-form"].addEventListener("submit",event => {
  $("query-history").hidden=true;
  event.preventDefault();
  clearTimeout(searchTimer);
  runSearch();
});
async function runSearch() {
  if (page==="artist") return filterArtist();
  if (page==="favorites") {likesVisible=100;render("favorites");return;}
  const query = elements.search.value.trim();
  if (!query) return;
  const generation = ++searchGeneration;
  if (looksLikeLink(query)) { showLink(query); return; }
  $("query-history").hidden=true;
  const term=query.slice(0,200);
  const browser = new URL("https://soundcloud.com/search/sounds");
  browser.searchParams.set("q", query);
  if (page !== "search" && page !== "artist") {
    beforeSearch = page;
    beforeSearchTop = elements.content.scrollTop;
  }
  const words=query.toLowerCase().replaceAll("ё","е").split(/\s+/);
  const local=uniqueTracks(library.likes?.tracks || [],library.feed?.tracks || [],storage.history,storage.favorites)
    .filter(t=>words.every(word=>(t.title+" "+t.artist).toLowerCase().replaceAll("ё","е").includes(word))).slice(0,40);
  search = { query, local, status:"loading", browser:browser.href };
  render("search");
  try {
    const result = await request("search", { query: query.slice(0, 200),web:storage.webPlayer });
    if (generation !== searchGeneration) return;
    storage.queries=[term,...storage.queries.filter(q=>q!==term && !term.startsWith(q))].slice(0,7);save();
    search = result.browser
      ? { ...search, status: "browser", browser: result.browser }
      : { ...search, status: "ready", tracks: result.tracks };

  } catch (error) {
    if (generation !== searchGeneration) return;
    search = { ...search, status: "error", error: error.message };
  }
  if (generation === searchGeneration && page === "search") {
    render("search");
    loadArtists(generation);
  }
}

elements["link-form"].addEventListener("submit", async (event) => {
  event.preventDefault();
  const url = elements["track-url"].value.trim();
  const action = event.submitter?.value ?? "play";
  const submitters = [...elements["link-form"].querySelectorAll("[type=submit]")];
  if (submitters[0].disabled) return;
  elements["link-error"].hidden = true;
  submitters.forEach((control) => { control.disabled = true; });
  elements["track-url"].readOnly = true;
  try {
    const track = await request("resolve", { url });
    if (!elements["link-dialog"].open || elements["track-url"].value.trim() !== url) return;
    elements["link-dialog"].close();
    if (action === "queue") enqueue(track);
    else { setContinuation([]); playTrack(track); }
    if (elements.search.value.trim() === url) elements.search.value = "";
  } catch (error) {
    if (!elements["link-dialog"].open || elements["track-url"].value.trim() !== url) return;
    elements["link-error"].textContent = error.message;
    elements["link-error"].hidden = false;
    elements["track-url"].focus();
  } finally {
    submitters.forEach((control) => { control.disabled = false; });
    elements["track-url"].readOnly = false;
  }
});

function applyRange(input, value) {
  input.value = String(value);
  input.style.setProperty("--value", (Number(input.value) / (Number(input.max) || 1) * 100) + "%");
}

const resumeKey="aftertone.resume.v1";
const continuationKey="aftertone.continuation.v1";
let continuationSaved="", restoredEmpty=false;
function saveContinuation() {
  if (!current) return;
  const rank=queueOrder?.list===upcoming ? queueOrder.rank : null;
  const key=(station.seed?.url||"")+station.batch+current.url+"\n"+upcoming.map(t=>t.url).join("\n");
  if (continuationSaved===key) return;
  const tracks=upcoming.map(({url,title,artist,urn,artistUrn,artwork,duration,isSet},i)=>
    [url,title,artist,urn,artistUrn,artwork,duration,isSet,rank?.get(url)??i]);
  try {
    localStorage.setItem(continuationKey,JSON.stringify({url:current.url,tracks,seed:station.seed,batch:station.batch,reserve:station.reserve,seen:[...station.seen]}));
    continuationSaved=key;
  } catch {
    toast("Не удалось сохранить продолжение очереди. Проверь свободное место.");
  }
}
function restoreContinuation() {
  try {
    const data=JSON.parse(localStorage.getItem(continuationKey));
    if (data?.url!==current.url || !Array.isArray(data.tracks)) return;
    station=newStation(canSeed(data.seed)?data.seed:null);
    station.batch=!!data.batch;
    station.reserve=Array.isArray(data.reserve)?data.reserve.filter(canSeed):[];
    station.seen=new Set(data.seen||[]);
    const rank=new Map();
    upcoming=data.tracks.map(([url,title,artist,urn,artistUrn,artwork,duration,isSet,order])=>{
      if (new URL(url).origin!=="https://soundcloud.com" || !title) throw Error();
      rank.set(url,order);
      return {url,title,artist,urn,artistUrn,artwork,duration,isSet};
    });
    queueOrder={list:upcoming,rank};
  } catch { upcoming=[]; }
}
function refillRestoredQueue() {
  radioUI();
  if (restoredEmpty && !upcoming.length && !storage.queue.length && canContinue()) fillRadio();
  restoredEmpty=false;
}
let resume=null, lastCheckpoint="", lastMedia="";
function checkpoint() {
  if (!current || !active?.ready || active.failed || active.resumeAt || active.seeking || active.seekGrace>Date.now()) return;
  if (!active.playing && !active.position) return;
  const position=current.duration && active.position>=current.duration-1200 ? 0 : Math.round(active.position || 0);
  const marker=current.url+"|"+Math.floor(position/1000);
  if (marker===lastCheckpoint) return;
  lastCheckpoint=marker;
  try { localStorage.setItem(resumeKey,JSON.stringify({track:current,position})); } catch {}
}
function restoreSession() {
  try {
    const data=JSON.parse(localStorage.getItem(resumeKey));
    if (!data?.track?.title || new URL(data.track.url).origin!=="https://soundcloud.com") return;
    resume=data;
    current=data.track;
    restoreContinuation();
    restoredEmpty=!upcoming.length;
    document.body.classList.add("has-track");
    updateNow();
    elements.player.dataset.state="paused";
    setTimeline(data.position,current.duration);
    refreshTransport();
  } catch {}
}
function resumePlayback(session) {
  if (!session.resumeAt || session!==active || !session.ready || (session.site && !session.canSeek)) return;
  const ms=session.resumeAt;
  session.resumeAt=0;
  session.seekGrace=Date.now()+1800;
  session.widget.seekTo(ms);
  session.position=ms;
}
let announcedUrl="";
function syncMedia() {
  if (!current || (!active?.ready && !resume)) return;
  const info={artwork:current.artwork||null,title:String(current.title).slice(0,320),artist:String(current.artist||"SoundCloud").slice(0,200),
    playing:!!active?.playing,next:!elements.next.disabled,previous:!elements.previous.disabled};
  const key=JSON.stringify(info);
  if (lastMedia===key) return;
  lastMedia=key;
  if(info.playing && announcedUrl!==current.url){
    announcedUrl=current.url;
    info.notify=storage.notifications;
  }
  request("media",info).then(ok=>{window.mediaConnected=ok;}).catch(()=>{});
}
window.aftertoneMedia=action=>{
  if(action==="toggle"){elements.play.click();return;}
  if (action==="next" || action==="previous") elements[action].click();
  else if (action==="play" && !active?.playing || action==="pause" && active?.playing) elements.play.click();
};
function toggleScreen(enabled=!document.body.classList.contains("immersive")) {
  if (mini) {setMini(false);return;}
  if (!current) return;
  document.body.classList.toggle("immersive",enabled);
  elements.expand.replaceChildren(icon(enabled?"collapse":"expand"));
  elements.expand.title=enabled?"Выйти из полноэкранного режима · Esc":"На весь экран · F11";
  elements.expand.setAttribute("aria-label",elements.expand.title);
  request("fullscreen",{enabled}).catch(e=>toast(e.message));
}
elements.expand.onclick=()=>toggleScreen();
$("sleeve").onclick=()=>toggleScreen();
$("now-cover").onclick=()=>toggleScreen();
$("sleeve").title="На весь экран · F11";
window.addEventListener("pagehide",checkpoint);

function setTimeline(position, duration) {
  if(active)observeProgress(active,position);
  countListening(position);
  const max = Math.max(0, Math.round(duration || 0));
  if (elements.seek.max !== String(max)) elements.seek.max = String(max);
  applyRange(elements.seek, Math.max(0, Math.min(max, Math.round(position || 0))));
  checkpoint();
  const elapsed = formatTime(position);
  const total = formatTime(duration);
  if (elements.elapsed.textContent !== elapsed) elements.elapsed.textContent = elapsed;
  if (elements.duration.textContent !== total) elements.duration.textContent = total;
}

function setPlaying(playing) {
  const started=playing && !active?.playing;
  if(started && active){active.progressAt=Date.now();active.manualPause=false;}
  if (active) active.playing = playing;
  if(started) prefetchRadio();
  document.body.classList.toggle("running",!!playing);
  const state = !current ? "empty"
    : playing ? "playing"
    : active?.ready ? "paused"
    : active?.failed ? "unavailable"
    : "loading";
  elements.player.dataset.state = state;
  elements["player-state"].textContent = {
    empty: "SoundCloud",
    playing: "Воспроизводится",
    paused: "Пауза",
    unavailable: "Трек недоступен",
    loading: "",
  }[state];
  syncMedia();
  if (!playing) {checkpoint();if(active?.heard) saveListening();}
  const label = playing ? "Пауза" : "Воспроизвести";
  if (elements.play.getAttribute("aria-label") === label) return;
  elements.play.setAttribute("aria-label", label);
  elements.play.title = label + " · Пробел";
  elements.play.replaceChildren(icon(playing ? "pause" : "play"));
}

function refreshTransport() {
  const ready = !!active?.ready;
  elements.play.disabled = !ready && !active?.failed && !active?.ended && !resume;
  elements.seek.disabled = !ready || !!(active?.site && !active.canSeek);
  elements.previous.disabled = backStack.length === 0 && !(ready && (active.index > 0 || active.position > 3000));
  const related = credentialStatus.usesApi && current?.urn?.startsWith("soundcloud:tracks:") && !storage.queue.length && !upcoming.length;
  elements.next.disabled = !storage.queue.length && !upcoming.length && !(ready && active.index + 1 < active.count) && (!related || (active || resume)?.finding);
  elements.next.title = related ? "Найти похожий трек" : "Следующий трек";
  elements.next.setAttribute("aria-label",elements.next.title);
  elements.next.title+=" · Ctrl + →";
  elements.previous.title="Предыдущий трек · Ctrl + ←";
  syncMedia();
}

let lightVersion = 0;
let lightUrl = "";
function fadeLight(src) {
  if (lightUrl === src) return;
  lightUrl = src;
  const version = ++lightVersion;
  const light = $("light");
  const reveal = image => {
    if (version !== lightVersion) return;
    const previous = [...light.children];
    if (image) {
      light.append(image);
      image.getBoundingClientRect();
      image.classList.add("lit");
    }
    for (const layer of previous) {
      if (layer.classList.contains("lit")) {
        layer.classList.remove("lit");
        setTimeout(() => layer.remove(),1250);
      }
    }
  };
  if (!src) return reveal(null);
  const layer = new Image();
  layer.referrerPolicy="no-referrer";
  layer.onload=()=>reveal(layer);
  layer.onerror=()=>reveal(null);
  layer.src=src;
}
function showSleeve(track) {
  const sleeve = $("sleeve");
  artwork(sleeve,track,true);
  const image = sleeve.querySelector("img");
  fadeLight(image?.src || "");
  if(image){
    const first=image.src;
    image.addEventListener("load",()=>{
      if(image.isConnected && image.currentSrc!==first)fadeLight(image.currentSrc);
    },{once:true});
  }
  $("caption").replaceChildren();
  if (track) $("caption").append(node("strong", "", track.title), artistLink(node("small", "", track.artist),track));
}

function updateNow() {
  elements.expand.disabled=!current;
  showSleeve(current);applyAccent();
  for (const row of document.querySelectorAll(".track-row")) {
    row.classList.toggle("current", row.dataset.url === current?.url);
  }
  if (current && !cycle.some(t=>t.url===current.url)) cycle=[current,...upcoming];
  elements["now-title"].textContent = current?.title || "Трек не выбран";
  elements["now-artist"].textContent = current?.artist || "";
  artistLink(elements["now-artist"],current);
  elements["now-artist"].hidden = !current?.artist;
  elements["now-title"].title = (current?.title || "")+" · Показать в списке";
  artwork(elements["now-cover"], current);
  elements["now-heart"].disabled = !current;
  elements.source.disabled = !current;
  elements.source.title=storage.webPlayer ? "Показать окно SoundCloud" : "Открыть на SoundCloud";
  elements.source.setAttribute("aria-label",elements.source.title);
  setFavoriteButton(elements["now-heart"], current);
}

function rememberTrack() {
  if (!current) return;
  storage.history = [current, ...storage.history.filter((item) => item.url !== current.url)].slice(0, 100);
  if (page === "home" || page === "history") render(page, elements.content.scrollTop);
  save();
}

function loadWidgetScript() {
  if (window.SC?.Widget) return Promise.resolve();
  if (!playerScript) {
    playerScript = new Promise((resolve, reject) => {
      const script = node("script");
      script.src = "https://w.soundcloud.com/player/api.js";
      const onError = () => {
        clearTimeout(timeout);
        script.remove();
        reject(new Error("Виджет SoundCloud недоступен. Трек можно открыть в браузере."));
      };
      const timeout = setTimeout(onError, 12_000);
      script.addEventListener("load", () => {
        clearTimeout(timeout);
        if (window.SC?.Widget) resolve();
        else onError();
      }, { once: true });
      script.addEventListener("error", onError, { once: true });
      document.head.append(script);
    }).catch((error) => { playerScript = null; throw error; });
  }
  return playerScript;
}

function readWidgetTrack(session, remember = false) {
  session.widget.getCurrentSound((sound) => {
    if (session !== active) return;
    if (sound) {
      const metadata = {
        ...session.track,
        urn: sound.urn || (sound.id ? "soundcloud:tracks:" + sound.id : session.track.urn),
        isSet: false,
        title: sound.title || session.track.title,
        artist: sound.user?.username || session.track.artist,
        artistUrn: sound.user?.urn || (sound.user?.id ? "soundcloud:users:"+sound.user.id : session.track.artistUrn),
        artistAvatar: sound.user?.avatar_url || session.track.artistAvatar,
        artwork: sound.artwork_url || session.track.artwork,
        duration: Number(sound.duration) || session.track.duration,
      };
      try {
        const permalink = new URL(sound.permalink_url);
        if (permalink.origin === "https://soundcloud.com") {
          permalink.search = "";
          permalink.hash = "";
          metadata.url = permalink.href;
        }
      } catch {}
      const changed = metadata.urn !== current.urn || metadata.title !== current.title || metadata.artist !== current.artist
        || metadata.artwork !== current.artwork || metadata.url !== current.url;
      current = metadata;
      if (changed) updateNow();
      if (remember) {rememberTrack();prefetchRadio();}
      if (!session.seeking) setTimeline(session.position, current.duration);
    } else if (remember) rememberTrack();
  });
  session.widget.getCurrentSoundIndex((index) => {
    if (session !== active) return;
    session.index = Number(index) || 0;
    refreshTransport();
  });
}

function detachWidget() {
  if (!active) return;
  clearTimeout(active.timer);
  if (active.audio) {
    const old = active;
    active = null;
    old.hls?.destroy();
    old.audio.pause();
    old.audio.removeAttribute("src");
    old.audio.load();
    return;
  }
  if (active.site) {
    clearTimeout(active.prepareTimer);
    clearInterval(active.poll);
    active=null;
    return;
  }
  if (active.widget) {
    const events = window.SC.Widget.Events;
    for (const event of [events.READY, events.PLAY, events.PAUSE, events.PLAY_PROGRESS, events.FINISH, events.ERROR]) {
      if (event) active.widget.unbind(event);
    }
  }
  active = null;
}

let siteTicket=0;
function stopSite() {
  if (!active?.site) return;
  detachWidget();
  if (current) {
    active={track:current,position:0,index:0,count:1,ready:false,failed:true};
    setPlaying(false);
    elements["player-state"].textContent="Окно закрыто";
    refreshTransport();
    elements.play.disabled=false;
  }
}


async function openSite(enable=false) {
  try {
    await request("site",{action:"open"});
    if (enable) {
      storage.webPlayer=true;
      toast("После входа закрой окно сайта крестиком и выбери трек.");
      save();
      if (page==="settings") render(page,elements.content.scrollTop);
    }
  } catch (error) {toast(error.message);}
}

function prepareNext(session) {
  if (!session?.site || !session.recorded || !session.playing) return;
  const next=storage.queue[0] || upcoming[0];
  const url=next && !next.isSet && !next.url.includes("/sets/") && next.url!==current.url ? next.url : null;
  if (url===(session.preparing || null)) return;
  session.preparing=url;
  clearTimeout(session.prepareTimer);
  session.prepareTimer=setTimeout(()=>{
    if (session!==active || !session.recorded || session.failed) return;
    request("site",{action:"prepare",ticket:session.ticket,url}).catch(()=>{});
  },280);
}

async function playWebsite(session,fail) {
  session.site=true;
  const ticket=session.ticket=++siteTicket;
  const call=(op,value)=>request("site",{action:"control",ticket,op,value},2000);
  const control=(op,value)=>call(op,value).catch(error=>{
    if (session===active && (op==="play" || op==="toggle")) {
      clearInterval(session.poll);
      fail(error.message);
    }
  });
  session.widget={
    play:()=>control("play"),toggle:()=>control("toggle"),
    seekTo:ms=>control("seek",ms),setVolume:v=>call("volume",v).catch(()=>{
      if(session===active && storage.volume===v)session.appliedVolume=undefined;
    })
  };
  await request("site",{action:"start",url:session.track.url,ticket,muted:storage.volume===0});
  if (session!==active) return;

  const startTime=Date.now();
  let pending=false;
  let notice="";
  let deadline=startTime+45000;
  function showSiteHelp(message) {
    if (notice===message) return;
    notice=message;
    const warning=$("playback-error");
    warning.hidden=!message;
    warning.replaceChildren();
    if (message) {
      warning.append(node("p","",message),actionButton("Показать SoundCloud",()=>openSite()),
        actionButton("Перезапустить",()=>{session.ready=false;playTrack(session.track,false);}));
      if (!warning.getClientRects().length) toast(message);
    }
  }
  const poll=async()=>{
    if (session!==active || pending || session.failed) return;
    pending=true;
    try {
      const auto=Date.now()<deadline;
      const state=await call("status",auto ? 1 : 0);
      if (session!==active) return;
      if (!session.slowPoll && (state?.started || state?.manual || Date.now()-startTime>12000)) {
        session.slowPoll=true;
        clearInterval(session.poll);
        session.poll=setInterval(poll,500);
      }
      session.prompt=!!state?.prompt;
      if (state?.prompt && !session.recorded) {
        deadline=Date.now()+30000;
        elements["player-state"].textContent="Нужно действие на сайте";
        showSiteHelp(state.prompt==="login" ? "Войди в аккаунт в окне SoundCloud." : "Заверши действие в окне SoundCloud, чтобы запустить трек.");
        return;
      }
      if (!session.recorded && !state?.manual && (!auto || state?.exhausted || Date.now()-startTime>18000)) {
        elements["player-state"].textContent="Ожидание запуска";
        showSiteHelp(state?.ready ? "Таймер не движется. Проверь воспроизведение в окне SoundCloud." : "Кнопка Play не найдена. Проверь страницу SoundCloud.");
      } else if (notice) showSiteHelp("");
      if (!state) return;
      if (state.ended) {
        clearInterval(session.poll);
        setPlaying(false);
        session.ready=false;
        session.ended=true;
        refreshTransport();
        finishTrack();
        return;
      }
      if (state.changed) {
        clearInterval(session.poll);
        session.ready=false;
        setPlaying(false);
        elements["player-state"].textContent="Трек изменён на сайте";
        refreshTransport();
        elements.play.disabled=false;
        return;
      }
      session.ready=!!state.ready;
      session.canSeek=!!state.seek;
      session.position=Number(state.position)||0;
      if (state.duration) current.duration=Number(state.duration);
      if (state.ready && session.appliedVolume!==storage.volume) {
        session.appliedVolume=storage.volume;
        session.widget.setVolume(storage.volume);
      }
      if (state.playing) resumePlayback(session);
      if (!session.seeking) setTimeline(session.position,current.duration);
      if (state.ready && (state.playing || session.recorded || state.manual)) setPlaying(!!state.playing);

      if (state.playing && state.started && !session.recorded) {
        showSiteHelp("");
        session.recorded=true;
        rememberTrack();
        session.widget.setVolume(storage.volume);
      }
      prepareNext(session);
      refreshTransport();
    } catch (error) {
      if(session===active && session.playing && !session.manualPause){
        if(Date.now()-session.progressAt<17000)return;
        if(!navigator.onLine){restoreOnConnect=session;return;}
        if(Date.now()-retryStamp>=30000){restartStream(session);return;}
      }
      if (session===active && Date.now()-startTime>20000) {
        clearInterval(session.poll);
        fail(error.message);
      }
    } finally {pending=false;}
  };
  session.poll=setInterval(poll,125);
  poll();
}

async function playSource(session, fail) {
  const track = session.track;
  const result = await account("playback", {url:track.url, urn:track.urn,web:storage.webPlayer});
  if (session !== active) return;
  if (result.denied) {
    if (session.skips>0 && upcoming.length && !storage.queue.length) {
      toast("Пропущен недоступный трек · "+track.title);
      return playTrack(upcoming.shift(),false,session.skips-1);
    }
    return fail(result.message+" Полные треки Go+ недоступны через публичный API даже с подпиской.",true);
  }
  if (result.unsupportedHost) throw Error("Неизвестный сервер аудио · " + result.unsupportedHost);
  if (result.tracks) {
    const tracks = result.tracks.filter(t => !t.isSet);
    if (!tracks.length) throw Error("В подборке нет доступных треков.");
    setContinuation(tracks.slice(1).concat(upcoming));
    return playTrack(tracks[0],false,3);
  }
  if (result.metadata || result.urn && !track.urn) {
    current = session.track = {...track,...result.metadata,urn:result.urn};
    updateNow();
    refreshTransport();
  }
  const audio = session.audio = new Audio();
  const valid = () => session === active && !session.failed;
  const start = () => audio.play().catch(error => {
    if (valid() && error.name !== "AbortError") fail("Не удалось запустить аудио. Повтори попытку.");
  });
  audio.volume = storage.volume / 100;
  session.widget = {
    play:start, toggle:() => audio.paused ? start() : audio.pause(),
    setVolume:value => {audio.volume = value / 100;},
    seekTo:ms => {audio.currentTime = ms / 1000;}
  };
  audio.onplaying = () => {
    if (!valid()) return;
    clearTimeout(session.timer);
    session.ready = true;
    resumePlayback(session);
    setPlaying(true);
    refreshTransport();
    if (!session.recorded) { session.recorded=true; rememberTrack(); }
  };
  audio.onpause = () => { if (valid()) setPlaying(false); };
  audio.ontimeupdate = () => {
    if (!valid()) return;
    session.position = audio.currentTime * 1000;
    if (Number.isFinite(audio.duration)) current.duration = audio.duration * 1000;
    if (!session.seeking) setTimeline(session.position,current.duration);
    refreshTransport();
  };
  audio.onended = () => { if (valid()) {setPlaying(false); finishTrack();} };
  audio.onerror = () => {
    if(!valid())return;
    if(audio.error?.code===2 && session.recorded && !session.manualPause && Date.now()-retryStamp>=30000 && navigator.onLine)restartStream(session);
    else fail("WebView2 не смог воспроизвести поток.");
  };
  session.timer = setTimeout(() => fail("Поток не отвечает. Проверь подключение или повтори попытку."),25000);
  if (window.Hls?.isSupported()) {
    const hls = session.hls = new Hls({enableWorker:false, maxBufferLength:30, maxMaxBufferLength:60});
    hls.on(Hls.Events.ERROR, (_,data) => {
      if (!data.fatal || !valid()) return;
      const code = data.response?.code;
      if(data.type===Hls.ErrorTypes.NETWORK_ERROR && (!code || code>=500) && session.recorded && navigator.onLine && !session.manualPause && Date.now()-retryStamp>=30000){
        restartStream(session);return;
      }
      fail(data.type === Hls.ErrorTypes.NETWORK_ERROR
        ? "Ошибка загрузки аудио" + (code ? " (HTTP " + code + ")" : "") + ". Повтори попытку или открой трек на сайте."
        : "Не удалось воспроизвести формат аудио.");
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => { if (valid()) start(); });
    hls.attachMedia(audio);
    hls.loadSource(result.stream);
  } else if (audio.canPlayType("application/vnd.apple.mpegurl")) {
    audio.src = result.stream;
    start();
  } else fail("Обнови Microsoft Edge WebView2 для воспроизведения HLS.");
}

async function playTrack(track, savePrevious = true, skips = 0, official = false) {
  const web=storage.webPlayer && !official && !track.isSet && !track.url.includes("/sets/");
  if (!active?.ended && (active?.track.url === track.url || current?.url === track.url) && active?.ready && !!active.site===web) {
    renderQueueCount();
    active.widget.play();
    return;
  }
  if(current?.url!==track.url)retryStamp=0;
  if (savePrevious && current && current.url !== track.url) {
    backStack.push(current);
    if(backStack.length>200)backStack.shift();
  }
  if (active?.site && !web) request("site",{action:"close"}).catch(()=>{});
  detachWidget();
  current = track;
  previewLimit=40;
  $("home-queue").scrollTop=0;
  document.body.classList.add("has-track");
  $("playback-error").hidden = true;
  renderQueueCount();
  if(restoreOnConnect && restoreOnConnect!==active)restoreOnConnect=null;
  const session = { track, skips, position: 0, index: 0, count: 1, ready: false, seeking: false, widget: null };
  session.resumeAt=resume?.track.url===track.url ? resume.position : 0;
  resume=null;
  active = session;
  setPlaying(false);
  setTimeline(session.resumeAt, track.duration);
  updateNow();
  refreshTransport();
  elements["widget-pane"].replaceChildren();
  elements["widget-pane"].hidden = true;

  const iframe = node("iframe");
  iframe.title = "Официальный плеер SoundCloud";
  if (track.isSet || new URL(track.url).pathname.includes("/sets/")) iframe.className = "playlist-widget";
  iframe.allow = "autoplay";
  const embed = new URL("https://w.soundcloud.com/player/");
  embed.search = new URLSearchParams({
    url: track.url, color: storage.accent, auto_play: "true", buying: "false",
    sharing: "false", download: "false", show_comments: "false", show_artwork: "false",
    show_reposts: "false", show_teaser: "false",
  });
  const showError = (message, denied = false) => {
    if (session !== active || session.failed) return;
    clearTimeout(session.timer);
    session.ready = false;
    if(!navigator.onLine && !session.manualPause && !denied)restoreOnConnect=session;
    session.failed = true;logEvent("Ошибка воспроизведения · "+(session.site?"сайт":session.audio?"аудио":"API или виджет"));
    session.hls?.destroy();
    session.audio?.pause();
    const warning = $("playback-error");
    warning.hidden = false;
    warning.replaceChildren(node("p","",message));
    if (denied && !official) {
      const fallback=actionButton("Плеер SoundCloud",()=>playTrack(track,false,0,true));
      fallback.id="official-player";
      warning.append(actionButton("Включить веб-плеер",()=>openSite(true)),fallback);
    }
    warning.append(actionButton("На сайте",()=>openBrowser(track.url)),
      actionButton("Повторить",()=>playTrack(track,false,0,official)));
    if (warning.getClientRects().length) warning.scrollIntoView({block:"nearest"});
    setPlaying(false);
    refreshTransport();
    if (!warning.getClientRects().length) toast(message);
  };
  try {
    if (web) return await playWebsite(session,showError);
    if (credentialStatus.usesApi && !official) return await playSource(session,showError);
    await loadWidgetScript();
    if (session !== active) return;
    iframe.src = embed.href;
    elements["widget-pane"].append(iframe);
    elements["widget-pane"].hidden = false;
    if (official) elements["widget-pane"].scrollIntoView({block:"nearest"});
    const widget = window.SC.Widget(iframe);
    const events = window.SC.Widget.Events;
    session.widget = widget;
    session.timer = setTimeout(() => showError("SoundCloud долго загружается. Трек можно открыть в браузере."), 19_000);
    widget.bind(events.READY, () => {
      if (session !== active || session.failed) return;
      clearTimeout(session.timer);
      session.ready = true;
      session.failed = false;
      setPlaying(!!session.playing);
      widget.setVolume(storage.volume);
      widget.getSounds((sounds) => {
        if (session !== active) return;
        session.count = sounds?.length || 1;
        refreshTransport();
      });
      readWidgetTrack(session);
      refreshTransport();
    });
    widget.bind(events.PLAY, () => {
      if (session !== active || session.failed) return;
      resumePlayback(session);
      setPlaying(true);
      readWidgetTrack(session, true);
    });
    widget.bind(events.PAUSE, () => { if (session === active) setPlaying(false); });
    widget.bind(events.PLAY_PROGRESS, (progress) => {
      if (session !== active) return;
      session.position = Number(progress.currentPosition) || 0;
      if (!session.seeking) setTimeline(session.position, current.duration);
      refreshTransport();
    });
    widget.bind(events.FINISH, () => {
      if (session !== active) return;
      if (session.index + 1 < session.count) return;
      setPlaying(false);
      finishTrack();
    });
    if (events.ERROR) widget.bind(events.ERROR, () => showError("Этот трек недоступен во встроенном плеере."));
  } catch (error) {
    showError(error.message);
  }
}

async function playNext(allowPlaylist = true) {
  if (allowPlaylist && !storage.queue.length && active?.ready && active.index + 1 < active.count) {
    active.widget.next();
    return;
  }
  if (!storage.queue.length && !upcoming.length && (allowPlaylist || canContinue())) {
    const session=active || resume, owner=station;
    if (!session || session.finding) return;
    session.finding=true;
    refreshTransport();
    try {
      await fillRadio(allowPlaylist);
    } finally {session.finding=false;refreshTransport();}
    if (session!==(active || resume) || owner!==station || (!allowPlaylist && (!canContinue() || session.playing))) return;
    if (!upcoming.length && !storage.queue.length && owner.error) toast(owner.error);
  }
  const manual = storage.queue.length > 0;
  const track = manual ? storage.queue.shift() : upcoming.shift();
  if (!track) return;
  if (manual) save();
  if (active?.ready && current?.url === track.url) active.widget.seekTo(0);
  playTrack(track,true,!allowPlaylist && !manual ? 3 : 0);
}

function playPrevious() {
  if (active?.ready && active.position > 3000) { active.widget.seekTo(0); return; }
  if (active?.ready && active.index > 0) { active.widget.prev(); return; }
  const track = backStack.pop();
  if (track) {
    if (current && !storage.queue.some(t=>t.url===current.url)) {
      for(let i=upcoming.length-1;i>=0;i--) if(upcoming[i].url===current.url) upcoming.splice(i,1);
      if(storage.queue.length) {storage.queue.unshift(current);save();}
      else upcoming.unshift(current);
    }
    playTrack(track, false);
  }
}

function updateVolume(value, persist = true) {
  storage.volume = Number(value);
  if (storage.volume > 0) lastVolume = storage.previousVolume = storage.volume;

  elements.mute.replaceChildren(icon(storage.volume ? "volume" : "mute"));
  elements.mute.title = storage.volume ? "Выключить звук" : "Включить звук";
  elements.mute.setAttribute("aria-label", elements.mute.title);
  if (active?.ready || (active?.site && !storage.volume)) {active.appliedVolume=storage.volume;active.widget.setVolume(storage.volume);}
  if (persist) save();
}

$("toolbar-link").addEventListener("click", () => showLink());
$("close-dialog").addEventListener("click", () => elements["link-dialog"].close());
elements["link-dialog"].addEventListener("click", (event) => {
  if (event.target !== elements["link-dialog"]) return;
  const rect = event.target.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
    elements["link-dialog"].close();
  }
});
document.addEventListener("click", (event) => {
  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    clearTimeout(searchTimer);
    $("query-history").hidden=true;
    if (page!=="favorites") elements.search.value="";
    render(viewButton.dataset.view);
  }
});
let pointerButton = null;
document.addEventListener("pointerdown", event => { pointerButton=event.target.closest("button"); },true);
document.addEventListener("keydown", (event) => {
  if (event.key==="Tab") pointerButton=null;
  if (!document.querySelector("dialog[open]") && (event.key==="F11" || (event.key==="Escape" && document.body.classList.contains("immersive")))) {
    event.preventDefault();
    if (!event.repeat) toggleScreen();
    return;
  }
  if (document.querySelector("dialog[open]") || event.isComposing || event.defaultPrevented) return;
  if (event.ctrlKey && !event.altKey && !event.shiftKey && ["ArrowRight","ArrowLeft"].includes(event.key)
      && !event.target.closest("input, textarea, select, [contenteditable]")) {
    event.preventDefault();
    if (!event.repeat) (event.key==="ArrowRight" ? elements.next : elements.previous).click();
    return;
  }
  if (event.key==="Escape" && (page==="artist" || page==="search")) {
    if (page==="artist" && artistView.filter) {event.preventDefault();resetSearch();}
    else if (page==="artist") (elements.content.querySelector(".release-back") || elements.content.querySelector(".artist-back"))?.click();
    else resetSearch();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && (event.code === "KeyK" || event.key.toLowerCase() === "k")) {
    event.preventDefault();
    if (!elements["link-dialog"].open) { elements.search.focus(); elements.search.select(); }
  } else if ((event.ctrlKey || event.metaKey) && (event.code === "KeyL" || event.key.toLowerCase() === "l")) {
    event.preventDefault();
    if (!elements["link-dialog"].open) showLink();
  } else if (event.code === "Space" && !event.ctrlKey && !event.altKey && !event.metaKey
      && !event.target.closest("input, textarea, select, [contenteditable]")
      && (!event.target.closest("button") || pointerButton===event.target.closest("button")) && (active?.ready || resume)) {
    event.preventDefault();
    if (!event.repeat) elements.play.click();
  }
});
document.addEventListener("paste", (event) => {
  if (elements["link-dialog"].open || event.target.closest("input, textarea, [contenteditable]")) return;
  const text = event.clipboardData?.getData("text")?.trim();
  if (text && looksLikeLink(text)) { event.preventDefault(); showLink(text); }
});

elements.play.addEventListener("click", () => {
  if (active?.ready) {active.manualPause=!!active.playing;if(active.manualPause)restoreOnConnect=null;active.widget.toggle();}
  else if (current) playTrack(current,false);
});
elements.next.addEventListener("click", () => playNext());
elements.previous.addEventListener("click", playPrevious);
elements.source.addEventListener("click", () => {
  if (active?.site) openSite();
  else if (current) openBrowser(current.url);
});
elements["now-heart"].addEventListener("click", () => {
  if (!current) return;
  toggleFavorite(current);
  if (!credentialStatus.connected && ["favorites","home"].includes(page)) render(page, elements.content.scrollTop);
  for (const row of document.querySelectorAll(".track-row")) {
    if (row.dataset.url === current?.url) setFavoriteButton(row.querySelector("[aria-pressed]"), current);
  }
});
elements.seek.addEventListener("input", () => {
  if (!active?.ready) return;
  active.seeking = true;
  setTimeline(Number(elements.seek.value), current.duration);
});
elements.seek.addEventListener("change", () => {
  if (!active?.ready) return;
  active.position = Number(elements.seek.value);
  active.widget.seekTo(active.position);
  active.seeking = false;
  checkpoint();
});
elements.mute.addEventListener("click", () => updateVolume(storage.volume ? 0 : lastVolume));

for (const control of document.querySelectorAll("button[aria-label]")) {
  if (!control.title) control.title=control.getAttribute("aria-label");
}
$("shuffle").addEventListener("click",toggleShuffle);
initDesktop();
initFeatures();
showShuffle();
updateVolume(storage.volume);
restoreSession();
render("home");
request("ready").then((status) => {
  credentialStatus = status;
  restoreLibrary();renderPins();
  if(storage.tray)request("window_mode",{mode:"tray",enabled:true}).then(ok=>{if(!ok){storage.tray=false;save();toast("Не удалось включить трей");}}).catch(()=>{});
  if(storage.checkUpdates)checkRelease(true);
  refreshTransport();
  refillRestoredQueue();
  if (status.connected) {
    sync();
    if (page === "home") render("home");
  } else repaintAccount();
}).catch(error => toast(error.message));
window.addEventListener("focus", () => {
  if (Date.now() - lastSync > 300000) sync();
});
