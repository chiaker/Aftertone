// Appended to app.js only in the isolated desktop-tests build.
(async()=>{
  const errors=[];
  window.addEventListener("error",event=>errors.push(event.message));
  window.addEventListener("unhandledrejection",event=>errors.push(String(event.reason)));
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const assert={
    equal(actual,expected){
      if(actual!==expected)throw Error("Expected "+expected+", received "+actual);
    },
    deepEqual(actual,expected){this.equal(JSON.stringify(actual),JSON.stringify(expected));},
    ok(actual){this.equal(!!actual,true);}
  };
  async function waitFor(condition){
    for(let i=0;i<100;i++){
      if(condition())return;
      await sleep(100);
    }
    throw Error("Timed out waiting for "+condition);
  }
  await new Promise(resolve=>window.addEventListener("load",resolve,{once:true}));
  await waitFor(()=>typeof credentialStatus!=="undefined" && credentialStatus.version);

  assert.equal(credentialStatus.connected || credentialStatus.usesApi,false);
  await waitFor(()=>document.querySelector("h1")?.textContent === "Главная");
  assert.equal(document.querySelector("#player").dataset.state, "empty");
  assert.equal(document.querySelector("#now-title").textContent, "Трек не выбран");
  assert.equal(document.querySelector("aside, .hero") === null, true);
  await document.fonts.ready;
  assert.deepEqual([getComputedStyle(document.querySelector(".brand")).fontFamily,getComputedStyle(document.querySelector(".brand")).fontWeight,document.fonts.check("720 26px Onest"),document.querySelector(".brand-mark").getBoundingClientRect().width,document.querySelector(".brand").scrollWidth<=document.querySelector(".masthead").clientWidth],["Onest","720",true,34,true]);
  render("settings");$("pref-tray").click();
  await waitFor(()=>storage.tray);
  render("library");$("nav-back").click();
  assert.equal(page,"settings");
  $("nav-forward").click();
  assert.equal(page,"library");
  const list=Array.from({length:8},(_,i)=>({title:"Song "+i,artist:"Demo",url:"https://soundcloud.com/demo/t"+i,urn:"soundcloud:tracks:"+(i+1),duration:60000}));
    credentialStatus={connected:true,cacheId:"fixture",usesApi:true};library.likes={tracks:list};indexLikes();cacheLibrary();render("favorites");
    const rows=document.querySelectorAll("#content .track-main");
    rows[0].dispatchEvent(new MouseEvent("click",{ctrlKey:true,bubbles:true}));rows[3].dispatchEvent(new MouseEvent("click",{shiftKey:true,bubbles:true}));
  assert.equal(picked.size,4);
  $("selection").querySelector("button").click();render("queue");document.querySelector("#page-list .track-row button:last-child").click();
  assert.equal(storage.queue.length,3);
  $("undo-bar").querySelector("button").click();
  assert.equal(storage.queue.length,4);
  await waitFor(()=>localStorage.getItem(libraryKey)!==null);
  library={};restoreLibrary();assert.equal(library.likes.tracks.length,8);
  credentialStatus.cacheId="another";library={};restoreLibrary();assert.equal(!!library.likes,false);
  current=list[0];document.body.classList.add("has-track");updateNow();setMini(true);
  await waitFor(()=>mini && innerWidth<500);
  await sleep(200);
  assert.ok(["now-cover","play","now-heart","seek","mini-exit"].every(id=>{const r=$(id).getBoundingClientRect();return r.width>0 && r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight}));
  $("mini-exit").click();
  await waitFor(()=>!mini && innerWidth>=580);
  setSleep(-1);finishTrack();
  assert.equal(sleepUntil,0);
  assert.equal(newerVersion("v0.10.0","0.9.2") && !newerVersion("v0.9.0","0.9.2"),true);
  render("settings");$("pref-tray").click();
  await waitFor(()=>!storage.tray);
  render("settings");document.querySelectorAll(".swatch")[5].click();
  assert.equal(storage.accent,"#86b6ff");
  render("favorites");library.likes={tracks:list};indexLikes();render("favorites");document.querySelector("#content .track-row").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:240,clientY:120}));
  assert.equal(document.querySelectorAll("#content .track-row:first-child .icon-button").length,1);
  assert.equal(document.querySelector(".track-menu").innerText.includes("Настроение"),true);
  closeMenu();editPlaylist(null,list.slice(0,3));
  await waitFor(()=>document.querySelectorAll(".edit-row").length===3);
  const filter=document.querySelector(".song-filter");
  filter.value="Song 2";filter.dispatchEvent(new Event("input"));
  assert.equal(document.querySelectorAll(".edit-row").length,1);
  document.querySelector("dialog[open]").close();setSleep(0);
  const longList=Array.from({length:1061},(_,i)=>({...list[0],title:"Track "+i,url:list[0].url+"-"+i}));
    library.likes={tracks:longList};indexLikes();render("favorites");
    document.querySelector("#content .track-main").dispatchEvent(new MouseEvent("click",{ctrlKey:true,bubbles:true}));
    elements.content.scrollTop=elements.content.scrollHeight;
  await waitFor(()=>document.querySelector("#content .window-tracks")?.lastElementChild?.track===longList.at(-1));
  assert.equal(document.querySelectorAll("#content .track-row").length<80,true);
  document.querySelector("#content .window-tracks").lastElementChild.querySelector(".track-main").dispatchEvent(new MouseEvent("click",{shiftKey:true,bubbles:true}));
  assert.equal(picked.size,1061);
  clearSelection();render("settings");navigateHistory(-1);
  assert.equal(elements.content.scrollTop>60000,true);
  render("settings");aboutApp();
  assert.equal(document.querySelector("dialog[open]").innerText.includes("0.9.7"),true);
  document.querySelector("dialog[open]").close();preferencesDialog();
  assert.equal(Object.keys(JSON.parse(document.querySelector(".prefs").value)).every(k=>portablePrefs.includes(k)),true);
  document.querySelector("dialog[open]").close();applyPreferences({theme:"flat",accent:"#86b6ff"});
  assert.equal(document.documentElement.dataset.theme,"flat");
  assert.equal(newerVersion("v1.0.0","1.0.0-rc.1") && !newerVersion("v1.0.0","1.0.0"),true);
  latestVersion="v1.0.1";confirmUpdate();document.querySelector("dialog[open]").close();
  const levels=[];active={ready:true,playing:true,widget:{setVolume:v=>levels.push(v)}};
    storage.volume=0;restoreDevice();storage.volume=68;restoreDevice();active.manualPause=true;restoreDevice();
  assert.deepEqual(levels,[0,68]);
  active=null;storage.queries=["Demo"];elements.search.value="";
    artistCache.set("11",{at:Date.now(),artist:{urn:"11",name:"Artist",url:"https://soundcloud.com/demo"},tracks:list});
    historySuggestions();
  assert.equal(document.querySelector("#query-history .recent-artist").textContent,"Artist");
  $("query-history").lastChild.click();
  assert.equal(artistCache.size+storage.queries.length,0);
  section="playlists";library.playlists={tracks:[{...list[0],addedAt:"2025-01-01"},{...list[1],addedAt:"2026-01-01"}]};
    storage.libraryOrder="newest";render("library");
  assert.equal(document.querySelector("#content .track-row").track.title,"Song 1");
  storage.libraryOrder="oldest";render("library");
  assert.equal(document.querySelector("#content .track-row").track.title,"Song 0");
  assert.equal(await request("updates",{open:false,install:"v1.0.1"}).then(()=>false,e=>e.message.includes("тестовом профиле")),true);
  // Test URL selection without fetching any assets.
  const source=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,"src");
  Object.defineProperty(HTMLImageElement.prototype,"src",{
    configurable:true,
    get(){return this.dataset.fixtureSrc||"";},
    set(url){this.dataset.fixtureSrc=url;}
  });
  const small="https://i1.sndcdn.com/artworks-fixture-large.jpg";
  const hd=small.replace("-large.","-t500x500.");
  assert.deepEqual((()=>{
    const t={...list[0],artwork:small};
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
  })(),[hd,small,true,hd,hd,small+"?v=1"]);
  Object.defineProperty(HTMLImageElement.prototype,"src",source);
  assert.deepEqual(errors,[]);
})().then(
  ()=>window.ipc.postMessage("desktop-test:PASS"),
  error=>window.ipc.postMessage("desktop-test:"+String(error.stack||error))
);
