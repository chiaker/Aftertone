import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
const port = Number(process.argv[2]);
let endpoint;
for (let attempt = 0; attempt < 60 && !endpoint; attempt++) {
  try {
    const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
    endpoint = tabs.find((tab) => tab.url.startsWith("https://aftertone.localhost/"))?.webSocketDebuggerUrl;
  } catch {}
  if (!endpoint) await sleep(250);
}
assert.ok(endpoint, "Native Aftertone WebView did not load");
const socket = new WebSocket(endpoint);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let next = 0;
const pending = new Map();
const errors = [];
socket.addEventListener("message", ({ data }) => {
  const message = JSON.parse(data);
  if (message.method === "Runtime.exceptionThrown") {
    errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  }
  const handler = pending.get(message.id);
  if (!handler) return;
  pending.delete(message.id);
  if (message.error) handler.reject(message.error);
  else handler.resolve(message.result);
});
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
  return result.result.value;
}
async function waitFor(expression) {
  for (let attempt = 0; attempt < 65; attempt++) {
    const result = await evaluate(expression);
    if (result) return result;
    await sleep(100);
  }
  console.log(errors,await evaluate('[page,active?.failed,active?.ready,credentialStatus.usesApi,$("toast").textContent]')); throw new Error("Timed out: " + expression);
}
const capture = async (label) => {
  const { data } = await call("Page.captureScreenshot", { format: "png" });
  await writeFile("target/smoke-" + label + ".png", Buffer.from(data, "base64"));
};

try {
  await call("Runtime.enable");
  await call("Page.enable");
  await waitFor('typeof credentialStatus!=="undefined" && credentialStatus.version');
  assert.equal(await evaluate('credentialStatus.connected || credentialStatus.usesApi'),false);
  await waitFor('document.querySelector("h1")?.textContent === "Главная"');
  assert.equal(await evaluate('document.querySelector("#player").dataset.state'), "empty");
  assert.equal(await evaluate('document.querySelector("#now-title").textContent'), "Трек не выбран");
  assert.equal(await evaluate('document.querySelector("aside, .hero") === null'), true);
  await evaluate('document.fonts.ready.then(()=>true)');
  assert.deepEqual(await evaluate('[getComputedStyle(document.querySelector(".brand")).fontFamily,getComputedStyle(document.querySelector(".brand")).fontWeight,document.fonts.check("720 26px Onest"),document.querySelector(".brand-mark").getBoundingClientRect().width,document.querySelector(".brand").scrollWidth<=document.querySelector(".masthead").clientWidth]'),["Onest","720",true,34,true]);
  await evaluate(`render("settings");$("pref-tray").click();`);
  await waitFor('storage.tray');
  await evaluate('render("library");$("nav-back").click()');
  assert.equal(await evaluate('page'),"settings");
  await evaluate('$("nav-forward").click()');
  assert.equal(await evaluate('page'),"library");
  await evaluate(`window.list=Array.from({length:8},(_,i)=>({title:"Song "+i,artist:"Demo",url:"https://soundcloud.com/demo/t"+i,urn:"soundcloud:tracks:"+(i+1),duration:60000}));
    credentialStatus={connected:true,cacheId:"fixture",usesApi:true};library.likes={tracks:list};indexLikes();cacheLibrary();render("favorites");
    const rows=document.querySelectorAll("#content .track-main");
    rows[0].dispatchEvent(new MouseEvent("click",{ctrlKey:true,bubbles:true}));rows[3].dispatchEvent(new MouseEvent("click",{shiftKey:true,bubbles:true}));
  `);
  assert.equal(await evaluate("picked.size"),4);
  await evaluate('$("selection").querySelector("button").click();render("queue");document.querySelector("#page-list .track-row button:last-child").click()');
  assert.equal(await evaluate("storage.queue.length"),3);
  await evaluate('$("undo-bar").querySelector("button").click()');
  assert.equal(await evaluate("storage.queue.length"),4);
  await waitFor('localStorage.getItem(libraryKey)!==null');  assert.equal(await evaluate("library={};restoreLibrary();library.likes.tracks.length"),8);
  assert.equal(await evaluate("credentialStatus.cacheId='another';library={};restoreLibrary();!!library.likes"),false);
  await evaluate('current=list[0];document.body.classList.add("has-track");updateNow();setMini(true)');
  await waitFor('mini && innerWidth<500');
  await sleep(200);await capture("mini");
  console.log("mini",await evaluate('[innerWidth,innerHeight,...["now-cover","play","now-heart","seek","mini-exit"].map(id=>{const r=$(id).getBoundingClientRect();return [id,r.left,r.top,r.right,r.bottom]})]'));
  assert.ok(await evaluate('["now-cover","play","now-heart","seek","mini-exit"].every(id=>{const r=$(id).getBoundingClientRect();return r.width>0 && r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight})'));
  await evaluate('$("mini-exit").click()');
  await waitFor("!mini && innerWidth>=580");
  await evaluate('setSleep(-1);finishTrack()');
  assert.equal(await evaluate("sleepUntil"),0);
  assert.equal(await evaluate('newerVersion("v0.10.0","0.9.2") && !newerVersion("v0.9.0","0.9.2")'),true);
  await evaluate('render("settings");$("pref-tray").click()');
  await waitFor('!storage.tray');
  await evaluate('render("settings");document.querySelectorAll(".swatch")[5].click()');
  assert.equal(await evaluate("storage.accent"),"#86b6ff");
  await evaluate('render("favorites");library.likes={tracks:list};indexLikes();render("favorites");document.querySelector("#content .track-row").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:240,clientY:120}))');
  assert.equal(await evaluate('document.querySelectorAll("#content .track-row:first-child .icon-button").length'),1);
  assert.equal(await evaluate('document.querySelector(".track-menu").innerText.includes("Настроение")'),true);
  await evaluate('closeMenu();editPlaylist(null,list.slice(0,3))');
  await waitFor('document.querySelectorAll(".edit-row").length===3');
  assert.equal(await evaluate('const filter=document.querySelector(".song-filter");filter.value="Song 2";filter.dispatchEvent(new Event("input"));document.querySelectorAll(".edit-row").length'),1);
  await evaluate('document.querySelector("dialog[open]").close();setSleep(0)');
  await evaluate(`window.longList=Array.from({length:1061},(_,i)=>({...list[0],title:"Track "+i,url:list[0].url+"-"+i}));
    library.likes={tracks:longList};indexLikes();render("favorites");
    document.querySelector("#content .track-main").dispatchEvent(new MouseEvent("click",{ctrlKey:true,bubbles:true}));
    elements.content.scrollTop=elements.content.scrollHeight;`);
  await waitFor('document.querySelector("#content .window-tracks")?.lastElementChild?.track===longList.at(-1)');
  assert.equal(await evaluate('document.querySelectorAll("#content .track-row").length<80'),true);
  await evaluate('document.querySelector("#content .window-tracks").lastElementChild.querySelector(".track-main").dispatchEvent(new MouseEvent("click",{shiftKey:true,bubbles:true}))');
  assert.equal(await evaluate('picked.size'),1061);
  await evaluate('clearSelection();render("settings");navigateHistory(-1)');
  assert.equal(await evaluate('elements.content.scrollTop>60000'),true);
  await evaluate('render("settings");aboutApp()');
  assert.equal(await evaluate('document.querySelector("dialog[open]").innerText.includes("0.9.7")'),true);
  await evaluate('document.querySelector("dialog[open]").close();preferencesDialog()');
  assert.equal(await evaluate('Object.keys(JSON.parse(document.querySelector(".prefs").value)).every(k=>portablePrefs.includes(k))'),true);
  await evaluate('document.querySelector("dialog[open]").close();applyPreferences({theme:"flat",accent:"#86b6ff"})');
  assert.equal(await evaluate('document.documentElement.dataset.theme'),"flat");
  assert.equal(await evaluate('newerVersion("v1.0.0","1.0.0-rc.1") && !newerVersion("v1.0.0","1.0.0")'),true);
  await evaluate('latestVersion="v1.0.1";confirmUpdate();document.querySelector("dialog[open]").close()');
  await evaluate(`window.levels=[];active={ready:true,playing:true,widget:{setVolume:v=>levels.push(v)}};
    storage.volume=0;restoreDevice();storage.volume=68;restoreDevice();active.manualPause=true;restoreDevice();`);
  assert.deepEqual(await evaluate('levels'),[0,68]);
  await evaluate(`active=null;storage.queries=["Demo"];elements.search.value="";
    artistCache.set("11",{at:Date.now(),artist:{urn:"11",name:"Artist",url:"https://soundcloud.com/demo"},tracks:list});
    historySuggestions();`);
  assert.equal(await evaluate('document.querySelector("#query-history .recent-artist").textContent'),"Artist");
  await evaluate('$("query-history").lastChild.click()');
  assert.equal(await evaluate('artistCache.size+storage.queries.length'),0);
  await evaluate(`section="playlists";library.playlists={tracks:[{...list[0],addedAt:"2025-01-01"},{...list[1],addedAt:"2026-01-01"}]};
    storage.libraryOrder="newest";render("library")`);
  assert.equal(await evaluate('document.querySelector("#content .track-row").track.title'),"Song 1");
  await evaluate('storage.libraryOrder="oldest";render("library")');
  assert.equal(await evaluate('document.querySelector("#content .track-row").track.title'),"Song 0");
  assert.equal(await evaluate('request("updates",{open:false,install:"v1.0.1"}).then(()=>false,e=>e.message.includes("тестовом профиле"))'),true);
  await call("Network.enable");
  await call("Network.setBlockedURLs",{urls:["*sndcdn.com/*"]});
  const small="https://i1.sndcdn.com/artworks-fixture-large.jpg";
  const hd=small.replace("-large.","-t500x500.");
  assert.deepEqual(await evaluate(`(()=>{
    const small="${small}", t={...list[0],artwork:small};
    storage.history=[t];library.likes={tracks:[]};indexLikes();render("home");
    const cover=document.querySelector(".albums .cover img");
    const first=cover.src;
    cover.dispatchEvent(new Event("error"));
    const fallback=cover.src;
    cover.dispatchEvent(new Event("error"));
    const gone=!cover.isConnected;
    artistView={artist:{name:"Demo",url:"https://soundcloud.com/demo",avatar:small},tracks:[],tab:"releases",releases:{items:[{...t,isSet:true}]}};
    render("artist");
    return [first,fallback,gone,document.querySelector(".release-grid img").src,document.querySelector(".artist-head img").src,
      coverSource(new URL(small+"?v=1"),true)];
  })()`),[hd,small,true,hd,hd,small+"?v=1"]);
  assert.deepEqual(errors,[]);
  console.log("PASS instance, tray, mini, navigation, multi, undo, scoped cache, sleep, version");
} finally {socket.close();}
