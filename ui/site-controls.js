// Executed only in the official site's main frame. Interact with its visible
// transport controls; do not read account data, URLs of media or player internals.
({op, ticket, path, value}) => {
  if (location.origin !== "https://soundcloud.com") return null;
  const one = selector => document.querySelector(selector);
  const clean = text => (text || "").replace(/\/+$/, "").replace(/%[a-f0-9]{2}/gi,c=>c.toUpperCase());
  const atTarget = clean(location.pathname)===clean(path);
  const title = one(".playbackSoundBadge__titleLink, .playbackSoundBadge a[href].sc-link-primary, .playbackSoundBadge__title a[href]");
  const currentPath = clean(title?.pathname);
  const selected = currentPath && currentPath===clean(path);
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility!=="hidden" && getComputedStyle(el).opacity!=="0";
  const available = el => visible(el) && !el.disabled && el.getAttribute("aria-disabled")!=="true" && !el.classList.contains("disabled");
  const label = el => el?.getAttribute("aria-label") || el?.title || "";
  const isPlaying = el => !!el && (el.classList.contains("playing") || el.classList.contains("sc-button-pause") ||
    el.getAttribute("data-state")==="playing" || /^(pause|пауза|приостановить)/i.test(label(el)));
  // Signed-in SoundCloud can render Track header in a same-origin frame
  // while keeping the previous track in the outer transport.
  const frame = [...document.querySelectorAll("iframe.webiIframe")].find(visible);
  const inner = frame?.contentDocument;
  const headerButton = inner && [...inner.querySelectorAll("section[aria-label] button[aria-label]")].find(el=>{
    if (!available(el) || !/^(play|pause|слушать|воспроизвести|пауза|приостановить)(?:$|\s)/i.test(label(el))) return false;
    const rect=el.getBoundingClientRect();
    return el.closest('section[aria-label="Track header"]') ||
      (rect.width>=48 && rect.height>=48 && rect.top>=0 && rect.top<340);
  });
  const top = headerButton || [...document.querySelectorAll(
    ".soundTitle__playButton :is(.playButton,button,a[role=button]), button.soundTitle__playButton, .soundTitle .playButton, .soundTitle__playButtonHero .sc-button-play, .playButton.sc-button-xxlarge, .fullHero button[aria-label], [data-testid='hero-play-button']"
  )].find(el=>available(el) && (el.matches(".playButton,.sc-button-play,.sc-button-pause,.soundTitle__playButton,[data-testid='hero-play-button']") ||
    /^(play|pause|слушать|воспроизвести|пауза|приостановить)/i.test(label(el)))) ||
    [...document.querySelectorAll("button[aria-label],a[role=button],[role=button][title]")].find(el=>{
      if (!available(el) || !/^(play|pause|слушать|воспроизвести|пауза|приостановить)(?:$|\s)/i.test(label(el))) return false;
      const r=el.getBoundingClientRect();
      return r.width>=48 && r.height>=48 && r.top>=0 && r.top<340 && !el.closest(".playControls,.soundList,.sidebar,nav,footer");
    });
  const transport = one(".playControls__play");
  const player = selected && available(transport) ? transport : atTarget ? top : null;
  const time = selector => {
    const el = one(selector);
    const s = el?.querySelector('[aria-hidden="true"]')?.textContent || el?.textContent || "";
    const parts = s.match(/\d+(?::\d\d){1,2}/)?.[0];
    return parts ? parts.split(":").reduce((n,p) => n*60 + Number(p),0)*1000 : 0;
  };
  if (window.__aftertoneTransport?.ticket !== ticket) {
    window.__aftertoneTransport = {ticket, started:false, attempts:0, next:0, last:0, length:0, manual:false};
  }
  const state = window.__aftertoneTransport;
  const now=performance.now();
  const playing = isPlaying(player) || (atTarget && isPlaying(top));
  const timeline = one(".playbackTimeline__progressWrapper, .playbackTimeline .progressBar, .playbackTimeline [role=slider]");
  const volume = one(".volume__sliderBackground") || one(".volume__slider") || one(".volume__sliderWrapper, .volume [role=slider]");
  const same = !!(selected || (atTarget && (!currentPath || isPlaying(top)) && (playing || state.started)));
  const position = same ? time(".playbackTimeline__timePassed") : 0;
  const duration = same ? time(".playbackTimeline__duration") : 0;
  const modal = '[role=dialog],.modal.auth-modal,.modal.showBackground,#onetrust-banner-sdk';
  const blocker = [...document.querySelectorAll(modal), ...(inner?.querySelectorAll(modal) || [])].find(visible);
  const prompt = blocker ? (blocker.matches(".auth-modal") ? "login" : "dialog") : null;
  if (prompt) state.blocked=true;
  else if (state.blocked) {
    state.blocked=false;
    state.next=now+600;
    state.button=null;
  }
  const ended = state.started && state.length > 0 && state.last >= state.length-1800 &&
    (currentPath && !selected || !playing && (position < 1100 || position >= state.length-1000));
  if (ended) {
    if (isPlaying(transport)) transport.click();
    state.started=false;
    return {ended:true};
  }
  const drag = (el,fraction,vertical) => {
    if (!el || !Number.isFinite(fraction)) return false;
    if (vertical) el.closest(".volume")?.dispatchEvent(new MouseEvent("mouseover",{bubbles:true}));
    const rect=el.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const f=Math.max(0,Math.min(1,fraction));
    const point={bubbles:true,cancelable:true,view:window,
      clientX:rect.left+rect.width*(vertical ? .5 : f),clientY:rect.top+rect.height*(vertical ? 1-f : .5)};
    for (const type of ["mousedown","mousemove","mouseup","click"]) {
      el.dispatchEvent(new MouseEvent(type,{...point,buttons:type==="mousedown"||type==="mousemove"?1:0}));
    }
    if (vertical) el.closest(".volume")?.dispatchEvent(new MouseEvent("mouseout",{bubbles:true}));
    return true;
  };
  let ok=true;
  if (state.button!==player) {
    state.button=player;
    state.stableAfter=now+90;
  }
  if (op==="status" && value===1 && atTarget && player && !prompt && !state.started && !state.manual &&
      !playing && state.attempts<3 && now>=state.stableAfter && now>=state.next) {
    state.attempts++;
    state.next=now+3200;
    player.click();
  }
  if (op==="play" || op==="toggle" || op==="pause") {
    if (!player || prompt) ok=false;
    else {
      const want = op==="toggle" ? !playing : op==="play";
      state.manual=!want;
      state.next=now+3200;
      if (want!==playing) player.click();
    }
  }
  if (op==="volume" && value>0) {
    // Mute belongs to WebView2. Repair an old site mute only when explicitly indicated.
    const knob=one(".volume__button");
    const muted=knob?.classList.contains("muted") || one(".volume")?.classList.contains("muted") ||
      /unmute|включить звук/i.test(label(knob));
    if (muted && knob) knob.click();
    ok=drag(volume,Math.min(1,value/100),true);
  }
  if (op==="seek") ok=!!duration && same && drag(timeline,value/duration,false);
  if (same && playing && position>0 && position!==state.last) state.started=true;
  if (same && duration && (playing || state.started)) {state.last=position;state.length=duration;}
  return {ok,ready:!!player,playing:playing && same,started:state.started,manual:state.manual,prompt,
    exhausted:state.attempts>=3 && now>=state.next && !playing,position,duration,seek:!!timeline && !!duration,
    changed:!!(state.started && currentPath && !selected && !isPlaying(top))};
}
