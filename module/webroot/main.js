(function(){
  "use strict";
  // reveal + play the entrance animation after the first paint, so the content
  // is shown immediately rather than waiting behind an animation that the KSU
  // webview may never run while it is still rendering hidden.
  try{ var _app=document.querySelector(".app"); if(_app) requestAnimationFrame(function(){ _app.classList.add("ready"); }); }catch(e){}
  // ============================================================
  //  AlwaysStrong WebUI engine, wired under the new design.
  //  Element selection is by the mock's own data-k / id / class, so
  //  the markup stays pixel-identical; only behaviour is added.
  // ============================================================
  var MOD="/data/adb/modules/tricky_store";
  var CFG="/data/adb/tricky_store";
  var KEYBOX=CFG+"/keybox.xml";
  var AS=CFG+"/alwaysstrong";
  var AS_CONF=AS+"/config";
  var STORE=MOD+"/as_store.sh";
  var SPOOF_CONF=AS+"/spoof.conf";
  function shq(s){ return "'"+String(s).replace(/'/g,"'\\''")+"'"; }
  function q(sel,root){ return (root||document).querySelector(sel); }
  function qa(sel,root){ return Array.prototype.slice.call((root||document).querySelectorAll(sel)); }
  // input inside the row carrying this data-k
  function dkInput(dk){ var r=q('[data-k="'+dk+'"]'); return r?r.querySelector('input[type=checkbox]'):null; }
  function dkRow(dk){ return q('[data-k="'+dk+'"]'); }

  // ---- KSU/APatch/Magisk root bridge ----
  function ksuExec(cmd){
    return new Promise(function(resolve){
      if(typeof ksu==="undefined"||!ksu.exec){ resolve({errno:-1,stdout:"",stderr:"no bridge"}); return; }
      var cb="__cb"+Date.now()+Math.floor(Math.random()*1e6);
      window[cb]=function(errno,stdout,stderr){ delete window[cb]; resolve({errno:errno,stdout:stdout||"",stderr:stderr||""}); };
      try{ ksu.exec(cmd,"{}",cb); }catch(e){ delete window[cb]; resolve({errno:-1,stdout:"",stderr:String(e)}); }
    });
  }
  function ksuBg(cmd){ return ksuExec("({ "+cmd+" ; } >/dev/null 2>&1 &) ; echo ok"); }
  // exec blocks the page until its command is done (about 60 ms at the least), so
  // what the tap changed is painted first and the command goes out after that frame.
  function afterPaint(fn){ if(document.hidden){ fn(); return; }
    requestAnimationFrame(function(){ setTimeout(fn,0); }); }
  function deferBg(cmd){ afterPaint(function(){ ksuBg(cmd); }); }
  // Anything that takes long, a download above all, has to run detached: its output
  // goes to a file, and the page only asks now and then whether it is there yet.
  function ksuLong(cmd){
    var f=AS+"/tmp/long."+Date.now()+Math.floor(Math.random()*1e4), wait=150;
    return ksuExec("mkdir -p "+shq(AS+"/tmp")+"; ( ( "+cmd+" ) > "+shq(f+".p")+" 2>/dev/null </dev/null; mv -f "+shq(f+".p")+" "+shq(f)+" ) >/dev/null 2>&1 & echo go").then(function(r0){
      if(r0.errno===-1) return r0;
      return new Promise(function(resolve){ var end=Date.now()+300000;
        (function ask(){ setTimeout(function(){
          ksuExec("[ -e "+shq(f)+" ] && { echo __done__; cat "+shq(f)+"; rm -f "+shq(f)+"; }").then(function(r){
            var o=r.stdout||"";
            if(o.indexOf("__done__")===0) resolve({errno:0,stdout:o.slice(9).replace(/^\r?\n/,""),stderr:""});
            else if(Date.now()>end) resolve({errno:-1,stdout:"",stderr:"timeout"});
            else { wait=Math.min(wait*1.4,2000); ask(); } }); },wait); })(); }); }); }

  // ---- a deadline for every network-backed exec ----
  // The host answers one exec at a time (the WebView bridge is a single channel
  // into one root service), so a download that hangs holds every call made after
  // it, including the config write behind the next tap: the page is painted and
  // completely dead until the fetch gives up. The exec itself cannot be cancelled
  // from here, the host owns it, so the deadline is the UI's own: past it the
  // caller shows a real state instead of waiting on something invisible, and a
  // late answer is still used if it ever arrives.
  var NET_MS=20000;
  function withDeadline(p,ms,fallback){
    return new Promise(function(resolve){
      var done=false;
      var t=setTimeout(function(){ if(done) return; done=true;
        resolve(typeof fallback==="function"?fallback():fallback); },ms||NET_MS);
      p.then(function(v){ if(done) return; done=true; clearTimeout(t); resolve(v); });
    });
  }

  // ---- nothing the user did not ask for runs on the open path ----
  // Same single channel: an exec issued while the page is opening sits in front of
  // whatever the user taps first. Everything that is not the first paint is queued
  // here and released once the fresh state is on screen, cheap local reads first
  // and the network last. The backstop covers a bridge that never answers the
  // first read, so the deferred work cannot be lost with it.
  var __openQ=[], __opened=false;
  function afterOpen(fn,delay){ if(__opened){ setTimeout(fn,delay||0); return; } __openQ.push([fn,delay||0]); }
  function openDone(){ if(__opened) return; __opened=true;
    var q=__openQ; __openQ=[]; q.forEach(function(e){ setTimeout(e[0],e[1]); }); }
  // Long on purpose: a host whose root service starts lazily can take ten seconds
  // to answer the very first call, and releasing this queue into that wait would
  // put the deferred work back in front of the first paint.
  setTimeout(openDone,30000);

  // ---- fire readAll shell NOW so it runs while JS below sets up event listeners ----
  // Builtins only (while/read/case), no per-key sed|grep|head|cut|awk spawns: each
  // file is read once in-process, so the WebUI opens without the ~25 subprocess
  // spawns that made it lag (and sometimes hang) on open. Output stays flat
  // key=value (then --spoof-- + the active pif's spoof/DEBUG lines) for parseReadAll.
  var __earlyReadCmd=[
    'MOD='+shq(MOD)+'; AS='+shq(AS)+'; CONF='+shq(AS_CONF)+'; KB='+shq(KEYBOX)+'; CFG='+shq(CFG),
    // module.prop: version + description (first whitespace-delimited token, which
    // carries the status emoji prefix status_fetch.sh writes).
    'VER=; DESC=; [ -f "$MOD/module.prop" ] && while IFS="=" read -r k v; do case "$k" in version) VER=$v;; description) DESC=${v%% *};; esac; done < "$MOD/module.prop"',
    // engine.sh ENGINE= (PIF variant) / attest.sh ATTEST= (keystore engine).
    'EG=; [ -f "$MOD/engine.sh" ] && while IFS="=" read -r k v; do [ "$k" = ENGINE ] && { EG=$v; break; }; done < "$MOD/engine.sh"',
    'AT=; [ -f "$MOD/attest.sh" ] && while IFS="=" read -r k v; do [ "$k" = ATTEST ] && { AT=$v; break; }; done < "$MOD/attest.sh"',
    // engines.prop: the versions of both, written by build.sh.
    'PV=; AV=; [ -f "$MOD/engines.prop" ] && while IFS="=" read -r k v; do case "$k" in pif) PV=$v;; attest) AV=$v;; esac; done < "$MOD/engines.prop"',
    // state: the keys the WebUI reads.
    'UL=; SL=; KN=; BR=; KX=; SN=; PN=; PM=; FM=; EN=; [ -f "$AS/state" ] && while IFS="=" read -r k v; do case "$k" in status_last) SL=$v;; keybox_name) KN=$v;; kb_brand) BR=$v;; kb_exp) KX=$v;; kb_server_name) SN=$v;; pif_name) PN=$v;; pif_model) PM=$v;; fm_path) FM=$v;; ek_name) EN=$v;; ui_lang) UL=$v;; esac; done < "$AS/state"',
    // active pif: module dir first (it holds the engine's live pif); the config-dir
    // custom.pif.prop is only the saved source of the last import, so reading it
    // ahead of the module-dir pif.prop would show that file's old flags.
    'PF=; for f in "$MOD/custom.pif.prop" "$MOD/pif.prop" "$CFG/custom.pif.prop" "$CFG/pif.prop"; do [ -s "$f" ] && { PF=$f; break; }; done',
    'MODEL=; [ -n "$PF" ] && while IFS="=" read -r k v; do case "$k" in MODEL|model) MODEL=$v; break;; esac; done < "$PF"',
    'MODEL=${MODEL%\\"}; MODEL=${MODEL#\\"}',
    'echo "ver=$VER"; echo "eng=$EG"; echo "att=$AT"; echo "pifver=$PV"; echo "attver=$AV"; echo "desc=$DESC"; echo "status_last=$SL"',
    'echo "keybox_name=$KN"; echo "kbbrand=$BR"; echo "kbexp=$KX"; echo "kbservername=$SN"; echo "pif_name=$PN"; echo "pif_model=$PM"; echo "fm_path=$FM"; echo "model=$MODEL"; echo "ek_name=$EN"; echo "ui_lang=$UL"',
    // Magisk with the KsuWebUI app: the only pair that shows the root message
    'MG=0; [ -d /data/data/io.github.a13e300.ksuwebui ] && command -v magisk >/dev/null 2>&1 && MG=1; echo "mg=$MG"',
    'echo "kb=$([ -s "$KB" ] && echo 1 || echo 0)|"',
    // Manufacturer Matcher, a separate module: whether it is active, the three keys
    // of its config our sheet shows, and what it reports. Its files are the only
    // copy of these settings, so its own page and ours cannot disagree.
    'MM=0; MMM=/data/adb/modules/manufacturer_matcher; MMD=/data/adb/manufacturer_matcher',
    '[ -f "$MMM/mmatch.sh" ] && [ ! -e "$MMM/disable" ] && [ ! -e "$MMM/remove" ] && MM=1',
    'ME=; MR=; MN=; MA=; MO=; [ "$MM" = 1 ] && [ -f "$MMD/config" ] && while IFS="=" read -r k v; do case "$k" in enabled) ME=$v;; recycle_auto) MR=$v;; manufacturer) MN=$v;; esac; done < "$MMD/config"',
    '[ "$MM" = 1 ] && [ -f "$MMD/state" ] && while IFS="=" read -r k v; do case "$k" in applied) MA=$v;; real_mfr) MO=$v;; esac; done < "$MMD/state"',
    'echo "mm=$MM"; echo "mm_enabled=$ME"; echo "mm_recycle_auto=$MR"; echo "mm_manufacturer=$MN"; echo "mm_applied=$MA"; echo "mm_real=$MO"',
    '[ -f "$CONF" ] && while IFS= read -r l || [ -n "$l" ]; do printf "%s\\n" "$l"; done < "$CONF"',
    'echo "--spoof--"',
    '[ -n "$PF" ] && while IFS= read -r l; do case "$l" in spoof*|Spoof*|SPOOF*|DEBUG*|debug*|Debug*) echo "$l";; esac; done < "$PF"'
  ].join("\n");
  var __earlyReadP=ksuExec(__earlyReadCmd);

  // ---- debounced config writes (one shell for a burst of toggles) ----
  var _pend={}, _timer=null;
  function flush(){ _timer=null; var parts=[],k; for(k in _pend) parts.push("sh "+shq(STORE)+" set "+shq(k)+" "+shq(_pend[k])); for(k in _pend) delete _pend[k]; if(parts.length) ksuBg(parts.join("; ")); }
  // The whole UI repaints from __lastS (a live language switch does exactly that),
  // so a setting the user just changed has to move with it. Without this every
  // toggle flipped since the page opened snapped back to its open-time value on
  // the next repaint while the config file kept the new one. The values a failed
  // apply reverts to are taken from a snapshot made BEFORE the tap (snapS), never
  // from __lastS, so mirroring here cannot overwrite them.
  function setting(k,v){ _pend[k]=String(v); if(!_timer) _timer=setTimeout(flush,180);
    if(__lastS){ __lastS[k]=String(v); saveCache(__lastS); } }
  function snapS(){ var o={},k; if(__lastS) for(k in __lastS) o[k]=__lastS[k]; return o; }
  function settingOn(k,on){ setting(k,on?1:0); }
  // mirror(k,v) is setting() without the config write: for a key whose own apply
  // command already writes it, in the right order, inside one shell. Without it
  // the same key would be written twice for every tap, once here and once there.
  function mirror(k,v){ if(__lastS){ __lastS[k]=String(v); saveCache(__lastS); } }
  function flushNow(){ if(_timer){ clearTimeout(_timer); flush(); } }
  document.addEventListener("visibilitychange",function(){ if(document.hidden) flushNow(); });
  window.addEventListener("pagehide",flushNow);

  var DEFAULTS={auto_fp:"1",auto_keybox:"1",status_indicator:"1",status_notify:"0",rom_spoof_block:"1",clean_rom_traces:"1",
    spoof_patch_props:"0",custom_keybox:"0",custom_pif:"0",interval_sec:"3600",hide_rom_markers:"0",auto_target:"1",exclude_nonpi:"0",hide_webui_notice:"1",
    // Manufacturer Matcher's own defaults, from its README
    mm_enabled:"1",mm_recycle_auto:"1"};
  function conf(S,k){ return (S[k]!==undefined&&S[k]!=="")?S[k]:DEFAULTS[k]; }

  // ---- toast (mock element) ----
  var toastEl=document.getElementById("toast"),tt;
  function toast(m,ms){ if(!toastEl) return; toastEl.textContent=m; toastEl.classList.add("show"); clearTimeout(tt); tt=setTimeout(function(){ toastEl.classList.remove("show"); }, ms||1900); }

  // ---- external links open through the host (am-intent) ----
  function openExternal(url){ var safe=String(url).replace(/'/g,"'\\''"); if(typeof ksu!=="undefined"&&ksu.exec){ ksuExec("am start -a android.intent.action.VIEW -d '"+safe+"' >/dev/null 2>&1"); return true; } return false; }
  qa("a.linkrow,.fix a").forEach(function(a){ a.addEventListener("click",function(e){ if(openExternal(a.href)) e.preventDefault(); }); });

  // ---- one shell for the whole first paint (fired early, see __earlyReadP) ----
  function parseReadAll(r){
    var o={spoof:[]}, inSpoof=false;
    (r.stdout||"").split("\n").forEach(function(l){
      if(l.trim()==="--spoof--"){ inSpoof=true; return; }
      if(inSpoof){ if(l.trim()) o.spoof.push(l); return; }
      var i=l.indexOf("="); if(i>0) o[l.slice(0,i).trim()]=l.slice(i+1).trim();
    });
    return o;
  }
  function readAll(fresh){
    if(fresh) __earlyReadP=ksuExec(__earlyReadCmd);
    return __earlyReadP.then(parseReadAll);
  }

  // ---- auto keybox name from the server mirror (/meta.json), like v1.0.4 ----
  // The status card shows WHICH keybox the server currently serves, independent
  // of any custom keybox the user picked (the custom name shows in its own row).
  // Fetched once; engines are tried in turn since no one downloader works on all.
  var metaKeyName="", metaNameP=null, metaAt=0;
  var META_TTL=6*3600*1000;   // how long a fetched name is good for (it changes rarely)
  function fetchMetaName(){
    if(metaNameP) return metaNameP;          // one request, reused by any later caller
    var U="http://evoker.qzz.io/meta.json";
    var cmd='A=$(ls '+shq(MOD)+'/bin/*/asfetch 2>/dev/null | head -1); '
      +'B=""; for b in /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox; do [ -x "$b" ] && { B="$b"; break; }; done; '
      +'O=""; [ -n "$A" ] && O=$("$A" -T 8 '+shq(U)+' 2>/dev/null); '
      +'[ -z "$O" ] && [ -n "$B" ] && O=$("$B" wget -q -T 10 -O - '+shq(U)+' 2>/dev/null); '
      +'[ -z "$O" ] && command -v curl >/dev/null 2>&1 && O=$(curl -fsSL --max-time 12 '+shq(U)+' 2>/dev/null); '
      +'echo "$O" | grep -o \'"filename"[^,]*\' | head -1';
    var live=ksuLong(cmd).then(function(r){ var m=(r.stdout||"").match(/"([^"]+)\.xml"/); return m?m[1]:""; });
    // One place puts the name on screen, so an answer that arrives past the
    // deadline below still lands instead of being dropped.
    live.then(function(n){ if(!n) return; metaKeyName=n; metaAt=Date.now(); applyMetaName();
      if(__lastS){ __lastS.meta_name=n; __lastS.meta_at=String(metaAt); saveCache(__lastS); } });
    metaNameP=withDeadline(live,NET_MS,"");
    return metaNameP;
  }
  // A custom keybox that is one of the Evoker keys (status_fetch.sh recognises it by
  // its serial numbers) is what the status speaks for, so the card names that key.
  function ekOwn(S){ return S&&conf(S,"custom_keybox")==="1"?(S.ek_name||""):""; }
  // any other custom keybox goes by its file name, never by the server's key
  function ckOwn(S){ return S&&conf(S,"custom_keybox")==="1"?String(S.keybox_name||"").replace(/\.xml$/i,""):""; }
  // kbBusy: "" at rest, "key" while the key itself is being replaced, "status" while
  // only the verdict of the new one is still out. The card never shows the name, the
  // type or the verdict of a key that is no longer the one on the device.
  var kbBusy="", kbNext="";
  function kbNone(S){ return !!S && S.kb!==undefined && !((parseInt(String(S.kb||"0|").split("|")[0],10)||0)>0); }
  function heroKey(){ var el=document.getElementById("kbName"); if(!el) return;
    var n=kbBusy==="key"?(kbNext||tr("ek_load","Loading\u2026")):kbNone(__lastS)?"":(ekOwn(__lastS)||ckOwn(__lastS)||metaKeyName||(kbGen?"keybox.xml":""));
    if(n||kbNone(__lastS)) el.textContent=n; }
  // An empty status_last is "not known yet" for the key in use. The module.prop prefix
  // stands in only where there is no record at all: it may be the previous key's.
  function verdict(S){ return S.status_last!==undefined?S.status_last:(S.desc||""); }
  function heroChecks(v){ renderChecks(kbBusy||kbNone(__lastS)?"":v); }
  // the line under the chosen file: "Selected keybox", or in amber which Evoker key
  // it is when the file is called something else
  function ckSub(el,file){ var n=ekOwn(__lastS), m=!!n&&n!==String(file||"").replace(/\.xml$/i,"");
    el.textContent=m?tr("ck_match","Matches %").replace("%",n):tr("ck_selk","Selected keybox");
    el.classList.toggle("match",m); }
  function applyMetaName(){
    if(!metaKeyName) return;
    heroKey();
    var kbRowS=q('[data-k="keybox auto check"] .s'); if(kbRowS) kbRowS.textContent=tr("kb_auto","Auto check")+" · "+metaKeyName;
  }

  // ---- status card: binary verdict checks + keybox name ----
  var RING="M24,44q-4.1,0 -7.75,-1.575 -3.65,-1.575 -6.375,-4.3 -2.725,-2.725 -4.3,-6.375Q4,28.1 4,24q0,-4.15 1.575,-7.8 1.575,-3.65 4.3,-6.35 2.725,-2.7 6.375,-4.275Q19.9,4 24,4q4.15,0 7.8,1.575 3.65,1.575 6.35,4.275 2.7,2.7 4.275,6.35Q44,19.85 44,24q0,4.1 -1.575,7.75 -1.575,3.65 -4.275,6.375t-6.35,4.3Q28.15,44 24,44Z";
  // pass: disk with a check-shaped hole (green). fail: disk with an X-shaped hole (red).
  var CHK='<path fill-rule="evenodd" d="M21.05,33.1 L35.2,18.95l-2.3,-2.25 -11.85,11.85 -6,-6 -2.25,2.25Z'+RING+'"/>';
  var CROSS='<path fill-rule="evenodd" d="M28.81,16.08 L31.92,19.19 L27.11,24 L31.92,28.81 L28.81,31.92 L24,27.11 L19.19,31.92 L16.08,28.81 L20.89,24 L16.08,19.19 L19.19,16.08 L24,20.89 Z'+RING+'"/>';
  function renderChecks(s){
    var checks=q(".statusbar .checks"); if(!checks) return;
    // the same dots status_fetch.sh accepts; anything but green renders as a fail
    var VERD=["🟢","🔴","🟡","🟠","🔵","🟣","🟤","⚫","⚪"];
    // Array.from iterates by code point, so multi-unit emoji match (filter.call
    // over the string split each emoji into surrogate halves and never matched).
    var emos=Array.from(String(s||"")).filter(function(ch){ return VERD.indexOf(ch)>=0; });
    // Nothing known yet (fresh install, offline): show the checks dimmed instead
    // of the markup's three green ones, which read as a STRONG nobody reported.
    if(!emos.length){ qa(".vico",checks).forEach(function(v){ v.setAttribute("class","vico unk"); }); return; }
    checks.innerHTML=emos.map(function(ch){ var pass=ch==="🟢";
      return '<svg class="vico '+(pass?"pass":"fail")+'" viewBox="0 0 48 48" fill="currentColor" aria-hidden="true">'+(pass?CHK:CROSS)+'</svg>'; }).join("");
  }

  // ---- paint everything from one state object ----
  var curModel="";
  // Set the spoofed model everywhere it shows. The Configuration tab's data-sub
  // is what the tab-switch handler writes back into the hero, so keep it in sync
  // or switching tabs reverts the hero to the mock's static "Spoofing Pixel 6a".
  function setHeroModel(m){ m=(m||"").trim(); if(!m) return; curModel=m;
    var mainTab=q('.tab[data-pg="pgMain"]'); if(mainTab) mainTab.dataset.sub=tr("spoofing","Spoofing")+" "+m;
    var hs=document.getElementById("heroState");
    if(hs && mainTab && mainTab.classList.contains("on")) hs.textContent=tr("spoofing","Spoofing")+" "+m; }
  function setToggle(dk,on){ var i=dkInput(dk); if(i) i.checked=!!on; }
  // "Expires in 5 days" / "Expires in 7 hours" for a time in ms, "" when it has passed
  function expIn(t){ var h=(t-Date.now())/36e5; if(!(h>0)) return "";
    var d=h>=48, n=Math.max(1,Math.floor(d?h/24:h)), v;
    try{ v=new Intl.NumberFormat(CUR_LANG,{style:"unit",unit:d?"day":"hour",unitDisplay:"long"}).format(n); }catch(e){ v=n+" "+(d?"d":"h"); }
    return tr("kb_exp","Expires in %").replace("%",v); }
  // keybox type pill: RKP (OEM-provisioned) vs Hardware (device-bound), for auto and
  // custom keyboxes. An RKP one lives for weeks, so it also says how long it has left
  // (state kb_exp, UTC yyyymmddhhmmss, written by matcher_sync.sh).
  function kbPill(S){
    var kbt=document.getElementById("kbType"), kx=document.getElementById("kbExp"); if(!kbt) return;
    var br=(S.kbbrand||"").trim(), has=kbBusy!=="key" && (parseInt(String(S.kb||"0|").split("|")[0],10)||0)>0;
    kbt.hidden=!has; kbt.className="kbt"+(has&&br?" rkp":"");
    kbt.textContent=!has?"":(br?"RKP":tr("kb_hw","Hardware")); kbt.title=has&&br?"RKP · "+br:kbt.textContent;
    if(!kx) return;
    var m=has&&br&&String(S.kbexp||"").match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/);
    kx.hidden=!m; if(!m){ kx.textContent=""; return; }
    var t=Date.UTC(+m[1],m[2]-1,+m[3],+m[4],+m[5],+m[6]), left=t-Date.now();
    kx.textContent=expIn(t)||tr("ek_s_expired","expired"); kx.className="kbt"+(left<=0?" bad":left<2592e5?" warn":""); }
  function paint(S,fresh){
    // hero: spoofed device. Only ever set from fresh readAll data, never from
    // the instant cache paint: the cache is the KSU WebUI app's localStorage and
    // survives a reinstall/upgrade, so a model cached by an earlier install (e.g.
    // a beta the user once picked) must not be shown as the current one. When
    // painting from cache the hero keeps the markup default until readAll fills it.
    if(fresh!==false) setHeroModel((S.pif_model||S.model||"").trim());
    // status
    // status_last = the last answer from the server (state file). The module.prop
    // prefix is only a fallback: it is absent after an update and with the
    // indicator off.
    heroChecks(verdict(S));
    // footer: live version + attestation engine + pif variant (no longer hardcoded).
    // ver = module.prop version, att = ATTEST= (attest.sh), eng = ENGINE= (engine.sh).
    var footEl=document.getElementById("footLabel");
    if(footEl){
      var _ver=(S.ver||"").trim();
      var _attL=({tee:"TEE-Simulator-RS",trickystoreoss:"TrickyStore-OSS",teesim:"TEESimulator",cmk:"CustomMyKeymint",omk:"OhMyKeymint"})[(S.att||"").trim()]||"TEE-Simulator-RS";
      if((S.attver||"").trim()) _attL+=" "+S.attver.trim();
      var _engL=({fork:"PlayIntegrityFork",inject:"PlayIntegrityFix",none:"Lite"})[(S.eng||"").trim()]||"";
      if(_engL&&(S.pifver||"").trim()) _engL+=" "+S.pifver.trim();
      var _tail=_engL?(_attL+" + "+_engL):_attL;
      footEl.textContent="AlwaysStrong"+(_ver?(" "+_ver):"")+" · "+_tail;
    }
    lastBrand=(S.kbbrand||"").trim(); mmReflect(S);
    var kbn=S.keybox_name||"";
    heroKey(); var kbRowS=q('[data-k="keybox auto check"] .s'); if(kbRowS) kbRowS.textContent=tr("kb_auto","Auto check")+" · "+(metaKeyName||kbn||"keybox.xml");
    kbPill(S);
    // Automatic
    // fingerprint toggle + Import row + its trash + the beta tick, all from the
    // one fingerprint the device actually has (see pifReflect)
    pifReflect(S);
    setToggle("keybox auto check", conf(S,"auto_keybox")==="1");
    setToggle("status indicator prefix", conf(S,"status_indicator")==="1");
    setToggle("status notification", conf(S,"status_notify")==="1");
    // Keybox
    var ckSw=document.getElementById("ckSw"); if(ckSw){ ckSw.checked=conf(S,"custom_keybox")==="1"; var cp=document.getElementById("ckPick"); if(cp) cp.classList.toggle("reveal",ckSw.checked); }
    // keybox file row label
    var ckn=q('#ckPick .txt .h'), cks=q('#ckPick .txt .s');
    var bytes=parseInt(String(S.kb||"0|").split("|")[0],10)||0;
    if(ckn && cks){ if(bytes>0){ ckn.textContent=(kbn||"keybox.xml").replace(/\.xml$/i,""); ckSub(cks,kbn); } }
    // custom keybox overwrites the auto-fetched one, so grey out auto-keybox
    setAutoKbDisabled(!!(ckSw && ckSw.checked));
    var ckDelEl=document.getElementById("ckDel"); if(ckDelEl) ckDelEl.hidden=!(ckSw && ckSw.checked && bytes>0);
    // Settings: interval value
    var sec=parseInt(conf(S,"interval_sec"),10); var mins=(isFinite(sec)&&sec>=60)?Math.round(sec/60):60;
    var iv=q('[data-k="check every interval"] .val'); if(iv) iv.textContent=fmtMins(mins);
    curInterval=mins;
    // Advanced: ROM + targeting
    setToggle("block rom spoof pixelprops pihooks", conf(S,"rom_spoof_block")==="1");
    setToggle("clean rom traces build name", conf(S,"clean_rom_traces")==="1");
    setToggle("hide rom identity version", conf(S,"hide_rom_markers")==="1");
    setToggle("auto targeting target list", conf(S,"auto_target")==="1");
    setToggle("exclude non pi apps", conf(S,"exclude_nonpi")==="1");
    var mgG=document.getElementById("mgGrp"); if(mgG) mgG.hidden=S.mg!=="1";
    setToggle("magisk root message ksuwebui", conf(S,"hide_webui_notice")==="1");
    // spoof flags (Advanced): value from the active pif's prop lines
    paintSpoof(S.spoof||[]);
    // security patch modal: spp toggle + fields
    var sppT=q('#patchModal .srow input[type=checkbox]'); if(sppT) sppT.checked=conf(S,"spoof_patch_props")==="1";
    var inps=qa('#patchModal .inp');
    if(inps[0]) inps[0].value=(S.patch_system||"")||AUTO_STR;
    if(inps[1]) inps[1].value=(S.patch_vendor||"")||AUTO_STR;
    if(inps[2]) inps[2].value=(S.patch_boot||"")||AUTO_STR;
  }
  // spoof flags: the mock shows a fixed set; reflect the real on/off from the prop
  function isFalseVal(v){ v=String(v).trim().toLowerCase(); return v==="0"||v==="false"||v==="off"||v==="no"; }
  var FLAG_ON={spoofVendingFinger:1,spoofBuild:1,spoofProps:1,spoofVendingBuild:1};
  function paintSpoof(lines){
    var cur={};
    lines.forEach(function(l){ l=String(l).trim(); var i=l.indexOf("="); if(i<1) return; cur[l.slice(0,i).trim().toLowerCase()]=!isFalseVal(l.slice(i+1).trim()); });
    qa("#pgAdv .flag[data-k]").forEach(function(f){
      var code=(f.querySelector("code")?f.querySelector("code").textContent:"").trim();
      var inp=f.querySelector("input[type=checkbox]"); if(!inp) return;
      var key=code.toLowerCase();
      inp.checked = (key in cur) ? cur[key] : !!FLAG_ON[code];
    });
  }
  // The spoof flags differ by Play Integrity engine, so the Advanced rows follow
  // the active engine: Fork uses numeric 1/0 + spoofVendingFinger; inject-s uses
  // true/false + spoofVendingBuild and an extra DEBUG flag. The Lite line has no
  // bundled engine, so it mirrors whichever PIF the user installed (fork|inject).
  var SPOOF_DIALECT="fork";
  var SPOOF_SETS={
    fork:["spoofBuild","spoofProps","spoofProvider","spoofVendingFinger","spoofSignature","spoofVendingSdk"],
    inject:["spoofBuild","spoofProps","spoofProvider","spoofSignature","spoofVendingBuild","spoofVendingSdk","DEBUG"]
  };
  function spoofFmt(on){ return SPOOF_DIALECT==="inject" ? (on?"true":"false") : (on?"1":"0"); }
  function spoofRowHtml(code){ return '<div class="flag" data-k="'+code.toLowerCase()+'"><code>'+code+'</code><label class="sw"><input type="checkbox"><span class="sl"></span></label></div>'; }
  function adaptSpoofFlags(dialect){
    var grp=document.getElementById("spoofGrp"), card=document.getElementById("spoofCard");
    if(!grp||!card) return;
    if(!dialect){ grp.hidden=true; return; }   // Lite with no PIF: nothing to spoof
    grp.hidden=false;
    var set=SPOOF_SETS[dialect]||SPOOF_SETS.fork;
    var cur=qa(".flag[data-k] code",card).map(function(c){ return c.textContent.trim(); });
    // only rebuild when the set actually changed, so Fork stays byte-identical to the mock
    if(cur.join(",")!==set.join(",")) card.innerHTML=set.map(spoofRowHtml).join("");
  }
  // Lite only: read the installed PIF's own spoof/DEBUG lines so the toggles reflect it
  function fetchExtSpoof(){
    var P="/data/adb/modules/playintegrityfix", Q="/data/adb/modules/playintegrityfork";
    // inject-s reads /data/adb/pif.prop first
    var cmd='for f in '+(SPOOF_DIALECT==="inject"?'/data/adb/pif.prop ':'')+'"'+P+'/custom.pif.prop" "'+P+'/pif.prop" "'+Q+'/custom.pif.prop" "'+Q+'/pif.prop"; do [ -s "$f" ] && grep -qiE "^(spoof|DEBUG)" "$f" && { grep -iE "^(spoof|DEBUG)" "$f"; break; }; done';
    return ksuExec(cmd).then(function(r){ return (r.stdout||"").split("\n").filter(Boolean); });
  }

  // ======================= bindings =======================
  // Automatic
  // Return to automatic fingerprint: the exact reset the Import-row trash does
  // (clear custom pif, drop the imported/beta name, reset the Import row, hide the
  // trash), so turning the Fingerprint toggle back ON also deletes the selected pif.
  function pifClear(){ setting("auto_fp",1); setting("custom_pif",0);
    // the saved source of the import goes too: nothing restores it once custom_pif
    // is off, and left behind it kept shadowing the automatic fingerprint
    deferBg("sh "+shq(STORE)+" state-del pif_name; sh "+shq(STORE)+" state-del pif_model; rm -f "+shq(CFG+"/custom.pif.prop"));
    qa("#betaAcc .beta").forEach(function(x){ x.classList.remove("sel"); });
    setImpRowSel("",""); var id=document.getElementById("impDel"); if(id) id.hidden=true;
    // The device has no custom pif from here on, so the state the UI reflects
    // says so too: without this a live language switch (paint from __lastS) and
    // the next open's instant cache paint both bring the deleted pif back, row
    // tick and all, as if it were still selected.
    if(__lastS){ __lastS.custom_pif="0"; __lastS.auto_fp="1"; __lastS.pif_name="";
      delete __lastS.pif_model; delete __lastS.model; saveCache(__lastS); } }
  var fpI=dkInput("fingerprint pixel refresh");
  if(fpI) fpI.addEventListener("change",function(e){
    // A pick is still downloading: it lands custom_pif=1 / auto_fp=0 AFTER anything
    // written here, so the switch would sit ON while the config says custom. Say so
    // and put the switch back where it was, rather than let it tell a lie.
    if(applyBusyToast()){ e.target.checked=!e.target.checked; return; }
    if(e.target.checked){ pifClear(); toast(tr("t_back_fp","Back to automatic fingerprint"),2500); } else setting("auto_fp",0); });
  var kbI=dkInput("keybox auto check");
  if(kbI) kbI.addEventListener("change",function(e){ settingOn("auto_keybox",e.target.checked);
    if(e.target.checked && kbNone(__lastS) && conf(__lastS,"custom_keybox")!=="1") kbFetch(); });
  var indI=dkInput("status indicator prefix");
  if(indI) indI.addEventListener("change",function(e){
    settingOn("status_indicator",e.target.checked);
    if(!e.target.checked){ deferBg('sh "'+MOD+'/status_fetch.sh" strip'); setTimeout(function(){ refreshStatus(); },1500); }
    else { toast(tr("ind_fetch","Fetching status…"),3000); deferBg('sh "'+MOD+'/status_fetch.sh" manual'); setTimeout(function(){ refreshStatus(); },4000); }
  });
  var snI=dkInput("status notification");
  if(snI) snI.addEventListener("change",function(e){
    settingOn("status_notify",e.target.checked);
    if(e.target.checked){
      toast(tr("notif_on","Status notification on"),2600);
      // fire one right away via the dedicated notify mode: it posts without
      // re-stamping the module.prop prefix (works even with the indicator off)
      deferBg('sh "'+MOD+'/status_fetch.sh" notify');
    } else toast(tr("notif_off","Status notification off"),2000);
  });
  // Keybox
  var ckSwEl=document.getElementById("ckSw");
  if(ckSwEl) ckSwEl.addEventListener("change",function(e){ settingOn("custom_keybox",e.target.checked);
    var cp=document.getElementById("ckPick"); if(cp) cp.classList.toggle("reveal",e.target.checked);
    setAutoKbDisabled(e.target.checked);
    var cd=document.getElementById("ckDel"); if(cd && !e.target.checked) cd.hidden=true;
    // back to the automatic keybox: get it now. The next hourly pass used to, and until
    // then the device kept the custom key, or none at all when that had been deleted.
    // With the auto check off as well: that is about looking for a newer one by itself.
    if(e.target.checked) kbCustom(); else kbFetch(); });
  // a key was picked, wherever from: it is a custom keybox now
  function ckOn(){ mirror("custom_keybox",1); delete _pend.custom_keybox;
    if(ckSwEl) ckSwEl.checked=true;
    var cp=document.getElementById("ckPick"); if(cp) cp.classList.add("reveal");
    setAutoKbDisabled(true); }
  // Advanced toggles
  var rsI=dkInput("block rom spoof pixelprops pihooks");
  // Off used to change the setting only: the props and Settings.Secure values the
  // block had written stayed, so the ROM's own spoof never came back. revert undoes
  // them (props from the next boot). On is applied by the next boot as before.
  if(rsI) rsI.addEventListener("change",function(e){ settingOn("rom_spoof_block",e.target.checked);
    if(!e.target.checked) deferBg("sh "+shq(MOD+"/rom_spoof_block.sh")+" revert"); });
  var crI=dkInput("clean rom traces build name");
  if(crI) crI.addEventListener("change",function(e){ settingOn("clean_rom_traces",e.target.checked); toast(tr("t_reboot_apply","Applied after a reboot"),2200); });
  var hrI=dkInput("hide rom identity version");
  if(hrI) hrI.addEventListener("change",function(e){ settingOn("hide_rom_markers",e.target.checked); toast(tr("t_applied_next","Applied on next refresh"),2200); });
  // both decide what goes into the target list, so it is rebuilt with them
  function retarget(k,on){ mirror(k,on?1:0); deferBg("sh "+shq(STORE)+" set "+k+" "+(on?1:0)+"; sh "+shq(MOD+"/build_target_txt.sh")+" "+shq(CFG+"/target.txt")); }
  var atI=dkInput("auto targeting target list");
  if(atI) atI.addEventListener("change",function(e){ retarget("auto_target",e.target.checked); });
  var enI=dkInput("exclude non pi apps");
  if(enI) enI.addEventListener("change",function(e){ retarget("exclude_nonpi",e.target.checked); });
  // Magisk's own per-app switch, flipped for the KsuWebUI app (as_store.sh)
  var mgI=dkInput("magisk root message ksuwebui");
  if(mgI) mgI.addEventListener("change",function(e){ settingOn("hide_webui_notice",e.target.checked);
    deferBg("sh "+shq(STORE)+" webui-notice "+(e.target.checked?0:1)); });
  // the app may have been given root only just now, and boot is when it was last set
  afterOpen(function(){ if(__lastS&&__lastS.mg==="1"&&conf(__lastS,"hide_webui_notice")==="1") ksuBg("sh "+shq(STORE)+" webui-notice"); },1500);

  // Manufacturer Matcher (separate module): the row carries its on/off switch when
  // it is installed, and leads to its download when it is not.
  var lastBrand="", MM_URL="https://gitlab.com/Evokerr/ManufacturerMatcher/-/releases";
  function mmOn(S){ return conf(S||__lastS||{},"mm_enabled")==="1"; }
  // What it reports: the forced name, else the keybox's brand. What it last applied
  // answers when neither is known (its own keybox path, or no parser for this ABI).
  function mmValue(S){ var a=mmBrand(S.mm_applied||"");
    return mmBrand(S.mm_manufacturer||"")||lastBrand||((a&&a!==(S.mm_real||""))?a:""); }
  function mfrSub(){ var sub=document.getElementById("mmMatchSub"); if(!sub) return;
    if(!mmHave){ sub.textContent=tr("mm_none","Not installed, tap to get the module"); return; }
    var v=mmValue(__lastS||{});
    sub.textContent = mmOn() ? (v ? tr("mm_matched","Matched to")+" "+v : tr("mm_nokb","No RKP keybox to match"))
                             : tr("mm_match_s","Report your OEM as the keybox brand"); }
  // Every change goes through matcher_sync.sh, which writes the module's config and
  // has it apply the result, then Play Integrity is recycled in the same shell.
  function mmSync(arg,recycle){ deferBg("MODPATH="+shq(MOD)+" sh "+shq(MOD+"/matcher_sync.sh")+" "+shq(arg)+(recycle?"; sh "+shq(STORE)+" killpi":"")); }
  // The row's switch and the sheet's both come through this one function.
  function mmEnable(on){
    setToggle("rkp match manufacturer",on);
    if(mmMatchI) mmMatchI.checked=on;
    mirror("mm_enabled",on?1:0); mfrSub(); mmNow();
    toast(tr(on?"mm_on":"mm_off", on?"Matching manufacturer\u2026":"Manufacturer match off"),2600);
    mmSync("enabled="+(on?"1":"0"),true);
  }
  // Two gestures on ONE row: the switch toggles matching, anywhere else opens the
  // settings sheet. Split the way #ckPick / #ckDel already are, with the inner
  // control stopping the event so the row's own handler cannot also fire. The
  // <label class="sw"> is the checkbox's ancestor, so one listener there catches
  // both the label's click and the one the browser forwards to the input, which is
  // what keeps a tap on the switch from flashing the modal open. keydown is the
  // keyboard twin: Space on a focused switch must not reach the row either.
  var mmMI=dkInput("rkp match manufacturer");
  if(mmMI) mmMI.addEventListener("change",function(e){ mmEnable(e.target.checked); });
  var mmSwEl=q('[data-k="rkp match manufacturer"] .sw');
  if(mmSwEl){ mmSwEl.addEventListener("click",function(e){ e.stopPropagation(); });
    mmSwEl.addEventListener("keydown",function(e){ e.stopPropagation(); }); }
  var mmRowTap=dkRow("rkp match manufacturer");
  if(mmRowTap){ mmRowTap.addEventListener("click",function(){ mmOpen(); });
    mmRowTap.addEventListener("keydown",function(e){
      if(e.key==="Enter"||e.key===" "||e.key==="Spacebar"){ e.preventDefault(); mmOpen(); } }); }
  // spoof flags: per-key override in spoof.conf, written in the active engine's
  // dialect (Fork 1/0, inject-s true/false), then re-enforce. Delegated so rows
  // re-rendered for a different engine keep working without re-binding.
  var spoofCardEl=document.getElementById("spoofCard");
  if(spoofCardEl) spoofCardEl.addEventListener("change",function(e){
    var inp=e.target; if(!inp||inp.type!=="checkbox") return;
    var row=inp.closest?inp.closest(".flag[data-k]"):null; if(!row) return;
    var code=(row.querySelector("code")?row.querySelector("code").textContent:"").trim();
    var k=code.replace(/[^A-Za-z0-9_]/g,""); if(!k) return;
    var val=spoofFmt(inp.checked);
    if(__lastS){ __lastS.spoof=(__lastS.spoof||[]).filter(function(l){ return String(l).split("=")[0].trim().toLowerCase()!==k.toLowerCase(); }).concat(k+"="+val); saveCache(__lastS); }
    deferBg('mkdir -p "'+AS+'"; f="'+SPOOF_CONF+'"; touch "$f"; grep -v "^'+k+'=" "$f" 2>/dev/null > "$f.tmp"; mv "$f.tmp" "$f"; printf \'%s=%s\n\' "'+k+'" "'+val+'" >> "$f"; sh "'+MOD+'/reapply_spoof.sh"');
    toast(tr("applied","Applied, restarting Play Integrity"),2500);
  });

  // ---- security patch modal fields ----
  function normPatch(v){ var d=(v||"").replace(/[^0-9]/g,""); if(!d) return ""; if(d.length===6) return d.slice(0,4)+"-"+d.slice(4,6)+"-05"; if(d.length===8) return d.slice(0,4)+"-"+d.slice(4,6)+"-"+d.slice(6,8); return null; }
  var patchKeys=["patch_system","patch_vendor","patch_boot"];
  function savePatch(key,el){ var raw=el.value.trim(); if(raw===AUTO_STR) raw=""; var n=normPatch(raw);
    if(n===null){ toast(tr("patch_bad","Use YYYY-MM-DD, or auto"),3500); return; } el.value=n||AUTO_STR; mirror(key,n);
    deferBg('sh '+shq(STORE)+' set '+shq(key)+' '+shq(n)+'; sh '+shq(MOD+"/sync_patch.sh")+' boot'); }
  qa('#patchModal .inp').forEach(function(el,i){
    el.addEventListener("focus",function(){ if(el.value===AUTO_STR) el.value=""; });
    el.addEventListener("blur",function(){ savePatch(patchKeys[i],el); });
    el.addEventListener("keydown",function(e){ if(e.key==="Enter") e.target.blur(); });
  });
  var sppToggle=q('#patchModal .srow input[type=checkbox]');
  if(sppToggle) sppToggle.addEventListener("change",function(e){
    if(e.target.checked){ mirror("spoof_patch_props",1); delete _pend.spoof_patch_props; }
    if(e.target.checked) deferBg('sh '+shq(STORE)+' set spoof_patch_props 1; sh "'+MOD+'/sync_patch.sh" boot');
    else settingOn("spoof_patch_props",0);
  });

  // ---- Collect logs ----
  var logRow=dkRow("collect logs diagnostic");
  if(logRow){ var logBusy=false; logRow.addEventListener("click",function(){
    if(logBusy) return; logBusy=true; toast(tr("logs_run","Collecting logs…"),3000);
    ksuExec("sh "+shq(STORE)+" state-del last_log; (sh "+MOD+"/collect_logs.sh >/dev/null 2>&1 &) ; echo ok").then(function(){
      var tries=0; (function poll(){ ksuExec("sh "+shq(STORE)+" state-get last_log").then(function(r){
        var p=(r.stdout||"").trim(); if(p){ logBusy=false; toast(tr("logs_done","Saved:")+" "+p,5000); }
        else if(++tries<20) setTimeout(poll,800); else { logBusy=false; toast(tr("t_log_timeout","Log collection timed out"),3000); } }); })();
    });
  }); }

  // ---- Widevine L1 fix (real, gated, confirmed) ----
  var wvRow=document.getElementById("wvRow"),wvBtn=document.getElementById("wvBtn"),wvSub=document.getElementById("wvSub");
  var wvSupported=null, wvConfirm=false;
  if(wvRow){
    // Off the open path: the row lives in Advanced and nothing before the first
    // paint needs its answer, but the probe is still a root call in front of the
    // user's first tap.
    afterOpen(function(){ ksuExec("sh "+shq(MOD+"/widevine_l1.sh")+" --check").then(function(r){
      wvSupported=/^supported:/.test((r.stdout||"").trim());
      if(!wvSupported && wvSub){ wvSub.textContent=tr("wv_unsup","Not supported on this device"); if(wvBtn){ wvBtn.textContent="N/A"; wvBtn.className="pill"; wvBtn.style.opacity=".5"; } }
    }); });
    wvRow.addEventListener("click",function(){
      if(wvSupported===false){ toast(tr("wv_unsup2","KmInstallKeybox not present, this device is not supported"),3500); return; }
      if(!wvConfirm){ wvConfirm=true; if(wvBtn) wvBtn.textContent=tr("wv_tap_again","Tap again"); if(wvSub) wvSub.textContent=tr("wv_perm","PERMANENT and cannot be reverted. Tap again to confirm.");
        setTimeout(function(){ if(wvConfirm){ wvConfirm=false; if(wvBtn) wvBtn.textContent=tr("wv_run","Run"); if(wvSub) wvSub.textContent=tr("wv_s","Qualcomm only · tap to restore L1"); } },4000); return; }
      wvConfirm=false; if(wvBtn) wvBtn.textContent=tr("wv_running","Running…");
      ksuExec("sh "+shq(MOD+"/widevine_l1.sh")+" --run").then(function(r){
        var out=(r.stdout||"")+(r.stderr||"");
        if(/RESULT: ok/.test(out)){ if(wvBtn){ wvBtn.textContent=tr("done","Done"); wvBtn.className="pill ok"; } if(wvSub) wvSub.textContent=tr("wv_installed","L1 keybox installed. Reinstall Netflix to apply."); toast(tr("wv_ok","Widevine L1 keybox installed"),4000); }
        else { if(wvBtn) wvBtn.textContent=tr("wv_run","Run"); if(wvSub) wvSub.textContent=tr("wv_failed","Failed, see logs"); toast(tr("wv_fail_toast","Widevine fix failed"),3500); }
      });
    });
  }

  // ======================= visual behaviours (kept from the mock) =======================
  var bar=document.getElementById("bar"),hStateEl=document.getElementById("heroState");
  window.addEventListener("scroll",function(){ bar.classList.toggle("stuck",window.scrollY>58); },{passive:true});

  qa(".tab").forEach(function(t){ t.addEventListener("click",function(){
    qa(".tab").forEach(function(x){ x.classList.remove("on"); }); t.classList.add("on");
    ["pgMain","pgAdv","pgFix"].forEach(function(id){ document.getElementById(id).hidden=t.dataset.pg!==id; });
    if(t.dataset.pg==="pgFix"){ tsCheck(); phPlay(phAt); }
    if(hStateEl) hStateEl.textContent=t.dataset.sub; window.scrollTo(0,0);
  }); });

  // ================= Troubleshoot tab =================
  // Known problems open one at a time, like the beta list. The three checks run
  // when the tab is opened, never on the page's open path (pm alone takes a while).
  function keyTap(el,fn){ if(!el) return; el.addEventListener("click",fn);
    el.addEventListener("keydown",function(e){ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); fn(e); } }); }
  function tsOpen(head,on){ var acc=head.nextElementSibling; head.classList.toggle("open",on); head.setAttribute("aria-expanded",on?"true":"false");
    acc.inert=!on; acc.style.maxHeight=acc.scrollHeight+"px";
    // once open the height is let go, so a language switch or a rotation cannot clip it
    if(on) setTimeout(function(){ if(head.classList.contains("open")) acc.style.maxHeight="none"; },400);
    else { void acc.offsetHeight; acc.style.maxHeight="0px"; } }
  qa(".fixhead").forEach(function(h){ keyTap(h,function(){ var on=!h.classList.contains("open");
    qa(".fixhead.open").forEach(function(o){ if(o!==h) tsOpen(o,false); }); tsOpen(h,on); }); });
  function tsShow(id){ var h=document.getElementById(id); if(!h) return; if(!h.classList.contains("open")) h.click();
    setTimeout(function(){ h.scrollIntoView({behavior:"smooth",block:"center"}); },380); }
  var TS_ICON={ok:'<path d="m5 12 5 5L20 7"/>',bad:'<path d="M6 6 18 18M18 6 6 18"/>',na:'<path d="M6 12h12"/>'}, tsLast=null;
  function tsRow(id,st,text){ var r=document.getElementById(id); if(!r) return; q(".s",r).textContent=text;
    var e=q(".st",r), cls="st "+st; if(e.className===cls) return; e.className=cls;
    e.innerHTML=TS_ICON[st]?'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">'+TS_ICON[st]+'</svg>':""; }
  // A Canary print holds for about ten weeks. Its file may say until when; if not,
  // the build id carries the build date (ZP11.261120.006 = 2026-11-20).
  function fpOld(fp){ var t=Date.parse(fp[3]||""), m=/^Z[A-Z0-9]{3}\.(\d\d)(\d\d)(\d\d)\./.exec(fp[1]||"");
    if(isNaN(t)&&m) t=Date.UTC(2000+ +m[1],m[2]-1,+m[3]+70);
    return t<Date.now()-864e5; }
  function tsPaint(){ var c=tsLast, rb=document.getElementById("tsRbAt");
    if(rb) rb.textContent=!c?tr("ts_wait","Checking"):c.rb?tr("rb_in","It is now here:")+" \u2066"+c.rb+"\u2069":tr("rb_no","No folder has been moved on this phone"); if(!c){ ["tsZy","tsFp","tsKb","tsAp"].forEach(function(i){ tsRow(i,"wait",tr("ts_wait","Checking")); }); return; }
    if(c.need!=="1") tsRow("tsZy","na",tr("ts_zy_na","Not needed on this build"));
    else if(c.zy) tsRow("tsZy","ok",c.zy); else tsRow("tsZy","bad",tr("ts_zy_no","Not found, tap to see the fix"));
    var fp=(c.fp||"").split("|"); // model|build id|security patch|expiry
    if(c.need!=="1") tsRow("tsFp","na",tr("ts_zy_na","Not needed on this build"));
    else if(!fp[0]) tsRow("tsFp","bad",tr("ts_fp_no","None yet, tap Action to fetch one"));
    else if(fpOld(fp)) tsRow("tsFp","bad",tr("ts_fp_old","Probably expired, pick another one"));
    else tsRow("tsFp","ok",fp[0]+(fp[2]?" · "+fp[2]:""));
    if(c.kb==="1") tsRow("tsKb","ok",tr("ts_kb_ok","In place")); else tsRow("tsKb","bad",tr("ts_kb_no","None yet, tap Action to fetch one"));
    if(!c.app) tsRow("tsAp","na",tr("ts_ap_none","Not installed"));
    else if(c.app==="com.android.vending") tsRow("tsAp","ok",tr("ts_ap_ok","Installed from the Play Store"));
    else tsRow("tsAp","bad",tr("ts_ap_bad","Not from the Play Store, reinstall it")); }
  function tsCheck(){ tsPaint();
    ksuExec('N=0; for f in '+shq(MOD)+'/zygisk/*.so; do [ -f "$f" ] && N=1; done; echo "need=$N"; echo "zy=$(sh '+shq(STORE)+' zygisk 2>/dev/null)"; '
      +'P=; for f in '+shq(MOD)+'/custom.pif.prop '+shq(MOD)+'/pif.prop '+shq(CFG)+'/custom.pif.prop '+shq(CFG)+'/pif.prop; do [ -s "$f" ] && { P=$f; break; }; done; '
      +'g(){ [ -n "$P" ] && sed -n "s/^$1//p" "$P" | head -1 | tr -d "\\r"; }; echo "fp=$(g MODEL=)|$(g ID=)|$(g SECURITY_PATCH=)|$(g "# *Estimated Expiry: *")"; '
      +'echo "kb=$([ -s '+shq(KEYBOX)+' ] && echo 1 || echo 0)"; '
      +'R=; for f in /data/adb/.moved_folders/*; do [ -d "$f" ] && R=${f%/*}; done; echo "rb=$R"; '
      +'echo "app=$(pm list packages -i gr.nikolasspyr.integritycheck 2>/dev/null | sed -n "s/^package:gr.nikolasspyr.integritycheck  *installer=//p" | head -1)"').then(function(r){
        if(!/^need=/m.test(r.stdout||"")) return;
        var o={}; r.stdout.split("\n").forEach(function(l){ var i=l.indexOf("="); if(i>0) o[l.slice(0,i)]=l.slice(i+1).trim(); }); tsLast=o; tsPaint(); }); }
  keyTap(document.getElementById("tsZy"),function(){ tsShow("tsP2"); });
  keyTap(document.getElementById("tsFp"),function(){ tsShow("tsR1"); });
  keyTap(document.getElementById("tsKb"),function(){ tsShow("tsR0"); });
  keyTap(document.getElementById("tsAp"),function(){ tsShow("tsR2"); });
  // the rows that already exist on the first tab do the work
  keyTap(document.getElementById("tsLogs"),function(){ var l=dkRow("collect logs diagnostic"); if(l) l.click(); });
  qa(".tsEk").forEach(function(b){ b.addEventListener("click",function(){ openM(document.getElementById("kcModal")); }); });
  document.getElementById("tsBeta").addEventListener("click",function(){ q('.tab[data-pg="pgAdv"]').click();
    if(!betaHead.classList.contains("open")) betaHead.click(); betaHead.scrollIntoView({behavior:"smooth",block:"start"}); });
  // The Play Store walk-through: one small screen per step, * marks what to tap.
  // It plays only while it is open and on screen; tapping a step jumps to it.
  var PH=["","|Manage apps & device|Notifications & offers|Play Protect|Library|*Settings","Settings|General|Network preferences|Family|*About",
    "Settings|General|Network preferences|About|*Play Store version","Settings|*General|Network preferences|Family|About",
    "Settings|Notifications|Theme|Use device location|*Developer options","Developer options|Internal app sharing|Play Integrity|*Check integrity"];
  // The real screenshots live in the repo, not in the module: they are fetched when
  // the guide is opened, and the drawn screens stand in until then or offline.
  var PSRC="https://gitlab.com/Evokerr/AlwaysStrong/-/raw/main/screenshots/playstore/";
  var PIC=[1,2,3,3,3,4,5], PXY=[[491,34],[300,1006],[440,493],[318,768],[440,121],[196,1053],[112,350]]; // 543x1128 pictures
  var phAt=0, phT=null, phN=null, phS=null, phImg={};
  function phLoad(){ for(var n=1;n<6;n++) if(!phImg[n]) (function(n){ var im=phImg[n]=new Image();
    im.onload=function(){ if(PIC[phAt]===n) phShow(phAt); }; im.onerror=function(){ phImg[n]=null; }; im.src=PSRC+n+".webp"; })(n); }
  function phShow(i){ var h="", box=document.getElementById("tsPh"); phAt=i; clearInterval(phN); clearTimeout(phS); var far=false;
    var im=phImg[PIC[i]], pic=!!(im&&im.naturalWidth), was=box.lastElementChild, d=was;
    // the new screen goes on top and fades in; the old one leaves once it is covered
    function put(html){ box.insertAdjacentHTML("beforeend",html); d=box.lastElementChild; if(was) setTimeout(function(){ was.remove(); },1200); }
    if(pic){ var k=box.clientWidth/543, x=PXY[i][0], y=PXY[i][1];
      var old=was&&q("img",was);
      if(!old||old.src!==im.src) put('<div class="pi"><img alt="" src="'+im.src+'"><span></span></div>');
      var m=d.lastChild; m.className="hit"+(i===3?" n":""); m.innerHTML=i===3?"<b>1</b>":"";
      m.style.left=x/5.43+"%"; m.style.top=y/11.28+"%";
      // a new page opens at its top, as in the store, and only then scrolls down
      var to=Math.max(box.clientHeight-1128*k,Math.min(0,box.clientHeight/2-y*k)), go=function(){ d.style.transform="translateY("+to+"px)"; };
      far=d!==was&&to<0&&!matchMedia("(prefers-reduced-motion:reduce)").matches;
      if(far){ m.style.animationDelay="3.1s"; phS=setTimeout(go,1300); } else go(); }
    else if(!i) h='<s class="av hit"></s><u></u><u></u><u></u>';
    else PH[i].split("|").forEach(function(r,n){ var hit=r.charAt(0)==="*"; if(hit) r=r.slice(1);
      h+=n?'<s class="'+(hit?"hit":"")+(i===6&&hit?" bt":"")+(i===3&&hit?" n":"")+'">'+esc(r)+(i===3&&hit?"<b>1</b>":"")+"</s>":r?"<p>"+esc(r)+"</p>":""; });
    if(!pic) put("<div>"+h+"</div>");
    if(i===3){ var c=-1, b=q("b",d); phN=setInterval(function(){ if(++c>=7) clearInterval(phN); b.textContent=Math.max(1,c); },520); }
    qa("#tsPl li").forEach(function(l,n){ l.classList.toggle("on",n===i); }); return i===3?6600:far?6800:4600; }
  function phPlay(i){ clearTimeout(phT); clearInterval(phN);
    if(document.hidden||document.getElementById("pgFix").hidden||!document.getElementById("tsPc").classList.contains("open")) return;
    var ms=phShow(i); if(matchMedia("(prefers-reduced-motion:reduce)").matches) return;
    phT=setTimeout(function(){ phPlay((phAt+1)%7); },ms); }
  document.getElementById("tsPc").addEventListener("click",function(){ if(this.classList.contains("open")) phLoad(); phPlay(0); });
  document.getElementById("tsPc").addEventListener("keydown",function(){ if(this.classList.contains("open")) phLoad(); phPlay(0); });
  document.addEventListener("visibilitychange",function(){ phPlay(phAt); });
  qa("#tsPl li").forEach(function(l,n){ l.addEventListener("click",function(){ phPlay(n); }); });

  // ================= Stage 2: fingerprints, target apps, pickers =================
  var curInterval=60;
  function esc(s){ return String(s).replace(/[&<>"]/g,function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]; }); }
  function isPkg(s){ return /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(s); }
  var CHK2='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 7"/></svg>';
  function openM(m){ if(!m) return; m.hidden=false; requestAnimationFrame(function(){ m.classList.add("show"); }); }
  function closeM(m){ if(!m) return; m.classList.remove("show"); setTimeout(function(){ m.hidden=true; },220); }
  // custom keybox overwrites the auto-fetched one, so auto-keybox is greyed out
  // (disabled) while a custom keybox is in use.
  function setAutoKbDisabled(d){ var row=dkRow("keybox auto check"), inp=dkInput("keybox auto check"); if(inp) inp.disabled=!!d; if(row) row.classList.toggle("off",!!d); }
  // Import fingerprint row subtitle: show the active fingerprint (model · name)
  // when one is imported/applied, else the default hint.
  function prettyPif(n){ return String(n||"").replace(/\.(pif\.)?prop$/i,"").replace(/\.json$/i,""); }
  function setImpRowSel(model,name){ var r=dkRow("import fingerprint pif json prop"); if(!r) return; var is=r.querySelector(".txt .s"); if(!is) return;
    var pn=prettyPif(name), pm=(model||"").trim();
    is.textContent=(pm||pn) ? (pm?(pm+(pn?" · "+pn:"")):pn) : tr("imp_s","Load a pif.json or pif.prop file"); }
  // The fingerprint toggle, the Import row, its trash and the beta tick all say
  // the same thing - WHICH fingerprint is active - so they are painted from one
  // place. They used to be three separate copies of that logic, and the beta copy
  // ran only when pif_name looked like "<codename>.pif.prop" and only ever ADDED
  // a tick: the fingerprint customize.sh pins on a fresh install is recorded as
  // "Pixel 6a (shipped default)", so the active bluejay row stayed unticked (a tap
  // on it then looked like it did nothing), and a tick left from an earlier pick
  // was never cleared when the device had moved on. Call it with the state the
  // device reports, never with what a tap hopes for.
  function pifReflect(S){
    var on=conf(S,"custom_pif")==="1";
    setToggle("fingerprint pixel refresh", !on && conf(S,"auto_fp")==="1");
    if(on) setImpRowSel(S.pif_model,S.pif_name); else setImpRowSel("","");
    var d=document.getElementById("impDel"); if(d) d.hidden=!on;
    betaTick(on?S:null);
  }
  var impDel=document.getElementById("impDel"), ckDel=document.getElementById("ckDel");
  // trash: drop the current custom keybox -> back to the auto-fetched one
  // trash: delete only the selected keybox file. Custom-keybox mode stays ON
  // (toggle checked, picker open, auto-keybox still disabled) so the user can
  // pick a different keybox without re-enabling the setting.
  if(ckDel) ckDel.addEventListener("click",function(e){ e.stopPropagation();
    kbGen++; kbBusy=""; kbNext="";      // whatever was being waited for is about the old key
    deferBg("rm -f "+shq(KEYBOX)+"; sh "+shq(STORE)+" state-multi status_last '' keybox_name '' ek_name '' kb_brand '' kb_exp ''");
    if(__lastS){ __lastS.kb="0|"; ["keybox_name","ek_name","kbbrand","kbexp","status_last"].forEach(function(k){ __lastS[k]=""; }); saveCache(__lastS);
      kbPill(__lastS); }
    heroKey(); heroChecks("");
    var h=q('#ckPick .txt .h'), s=q('#ckPick .txt .s'); if(h) h.textContent=tr("ck_pick","Select keybox file"); if(s){ s.textContent=tr("ck_none","No file selected"); s.classList.remove("match"); }
    ckDel.hidden=true; toast(tr("t_kb_deleted","Keybox deleted"),3000);
  });
  // trash: drop the imported / beta fingerprint -> back to automatic
  if(impDel) impDel.addEventListener("click",function(e){ e.stopPropagation();
    if(applyBusyToast()) return;      // it would land after this and be custom again
    var fp=dkInput("fingerprint pixel refresh"); if(fp) fp.checked=true;
    pifClear(); toast(tr("t_back_fp","Back to automatic fingerprint"),3000);
  });
  // Honest "Applying… -> Applied ✅ / Failed" for a pif apply. Keyed off a
  // per-apply result file the apply writes (import_pif.sh / beta_pif.sh print
  // "OK" or "ERR:<reason>"), NOT pif_name: pif_name PERSISTS between applies,
  // so polling it fired an instant stale "Applied ✅" before the new apply had
  // even run. applyPif clears the marker AND launches the apply in ONE awaited
  // root call (apply detached inside it, so the WebUI never blocks on the
  // download), guaranteeing the first poll can't read a previous result.
  var APPLY_RES=AS+"/tmp/apply.res";
  function refreshPifRow(fbModel,fbName){
    ksuExec('echo "n=$(sh '+shq(STORE)+' state-get pif_name)"; echo "m=$(sh '+shq(STORE)+' state-get pif_model)"').then(function(r){
      var o={}; (r.stdout||"").split("\n").forEach(function(l){ var i=l.indexOf("="); if(i>0) o[l.slice(0,i)]=l.slice(i+1).trim(); });
      var m=o.m||fbModel, n=o.n||fbName; if(m) setHeroModel(m); if(n) setImpRowSel(m,n); if(impDel) impDel.hidden=false;
      // The apply moved the device on, so move the state the rest of the UI
      // reflects with it (o.n/o.m come from the state file, not from the tap).
      // Without this the beta tick, a live language switch and the next open's
      // cached paint all still answer from the pif that was active on open.
      if(__lastS&&o.n){ __lastS.pif_name=o.n; if(o.m) __lastS.pif_model=o.m;
        __lastS.custom_pif="1"; __lastS.auto_fp="0"; saveCache(__lastS); betaTick(__lastS); }
    });
  }
  // One apply at a time: it owns $AS/tmp (import.pif.prop, apply.res) and the
  // engine's prop files, so a second pick started over it would race the first
  // and both polls would then read the same result file. A tap during one is
  // ANSWERED, never swallowed: a dead tap is exactly what "I picked it and it
  // did not get selected" looks like. The age check is a safety valve, so a
  // bridge that never answers a poll cannot wedge the picker for good.
  var applyBusy="", applyAt=0;
  function applyBusyToast(){
    if(!applyBusy) return false;
    if(Date.now()-applyAt>90000){ applyBusy=""; return false; }
    toast(tr("t_applying","Applying")+" "+applyBusy+"…",2500); return true;
  }
  // One result-file mechanism for every apply that runs detached (a fingerprint
  // pick, a fingerprint file import, a keybox download). hooks.ok / hooks.err
  // say what that particular apply shows when it lands.
  function applyPoll(label,tries,hooks){
    ksuExec("cat "+shq(APPLY_RES)+" 2>/dev/null").then(function(r){
      var out=(r.stdout||"").trim();
      if(/(^|\n)OK\b/.test(out)||/ERR/.test(out)) applyBusy=""; else if(applyBusy===label) applyAt=Date.now();
      if(/(^|\n)OK\b/.test(out)){ toast(tr("t_applied","Applied ✅"),4000); if(hooks.ok) hooks.ok(out); }
      else if(/ERR/.test(out)){ var msg=out.replace(/^[\s\S]*?ERR:?\s*/,"").split("\n")[0].slice(0,80);
        toast(tr("t_apply_fail","Apply failed")+(msg?": "+msg:""),5000); if(hooks.err) hooks.err(msg); }
      else if(tries>0){ setTimeout(function(){ applyPoll(label,tries-1,hooks); },300); }
      // A download can take minutes on a bad network. It is over when it says so: until
      // then nothing is claimed, and no second pick may write to the same files.
      else if(tries>-300){ if(tries===0) toast(tr("t_apply_slow","Still applying…"),3000);
        setTimeout(function(){ applyPoll(label,tries-1,hooks); },3000); }
      else { applyBusy=""; if(hooks.err) hooks.err(""); }
    });
  }
  function applyExec(cmd,label,tries,hooks){
    applyBusy=label; applyAt=Date.now();
    toast(tr("t_applying","Applying")+" "+label+"…",60000);
    ksuExec("mkdir -p "+shq(AS+"/tmp")+"; rm -f "+shq(APPLY_RES)+"; ( { "+cmd+" ; } > "+shq(APPLY_RES)+" 2>&1 & ) ; echo go").then(function(){ applyPoll(label,tries||40,hooks||{}); });
  }
  // prev = the state as it was BEFORE the tap wrote anything (snapS), so a failed
  // apply can put the UI and the two config keys back where they were. It cannot
  // be read off __lastS at failure time: the tap's own setting() calls have moved
  // that on already (see setting).
  function applyPif(cmd,label,tries,fbModel,fbName,prev){
    applyExec(cmd,label,tries,{
      ok:function(){ betaPending=""; refreshPifRow(fbModel,fbName); },
      // Nothing landed, so take the optimistic pick back: the tapped row, the
      // Import row, the toggle and the two keys the tap wrote ahead of the apply
      // all claim a fingerprint the device never got (blocked download, bad
      // file), and left standing they read as a selection that did apply.
      err:function(){ betaPending=""; if(!prev) return;
        setting("custom_pif",conf(prev,"custom_pif")); setting("auto_fp",conf(prev,"auto_fp"));
        if(__lastS){ __lastS.pif_name=prev.pif_name||"";
          if(prev.pif_model) __lastS.pif_model=prev.pif_model; else delete __lastS.pif_model;
          saveCache(__lastS); }
        pifReflect(prev); setHeroModel(prev.pif_model||prev.model||""); }
    });
  }

  // ---- Beta Pixel fingerprints (Advanced accordion) ----
  // The list is fetched live from the canary-miner repo (beta_pif.sh list) on the
  // first open, so new devices appear automatically; it falls back to the full
  // known set when offline. Picking one imports it as a custom pif.
  var BETA_MODELS={akita:"Pixel 8a",blazer:"Pixel 10 Pro",bluejay:"Pixel 6a",cubs:"Pixel 11",grizzly:"Pixel 11 Pro",kodiak:"Pixel 11 Pro XL",yogi:"Pixel 11 Pro Fold",caiman:"Pixel 9 Pro",cheetah:"Pixel 7 Pro",comet:"Pixel 9 Pro Fold",felix:"Pixel Fold",frankel:"Pixel 10",husky:"Pixel 8 Pro",komodo:"Pixel 9 Pro XL",lynx:"Pixel 7a",mustang:"Pixel 10 Pro XL",oriole:"Pixel 6",panther:"Pixel 7",rango:"Pixel 10 Pro Fold",raven:"Pixel 6 Pro",shiba:"Pixel 8",stallion:"Pixel 10a",tangorpro:"Pixel Tablet",tegu:"Pixel 9a",tokay:"Pixel 9"};
  var BETA_BEST={bluejay:1,cubs:1,tangorpro:1}; // recommended: listed first, starred
  var betaHead=document.getElementById("betaHead"),betaAcc=document.getElementById("betaAcc");
  var betaBusy=false, betaLoaded=false;
  // Which row IS the active fingerprint. pif_name carries the codename when the
  // pick came from this list ("bluejay.pif.prop"); when it does not - the shipped
  // default customize.sh pins, or a file the user imported under its own name -
  // the pif's own model still names the device, so "Google Pixel 6a" lights the
  // bluejay row instead of leaving the active identity unticked.
  var BETA_BY_MODEL={};
  function betaNorm(s){ return String(s||"").toLowerCase().replace(/[^a-z0-9]+/g,"").replace(/^google/,""); }
  (function(){ for(var _c in BETA_MODELS) BETA_BY_MODEL[betaNorm(BETA_MODELS[_c])]=_c; })();
  function betaCodeOf(S){ if(!S) return "";
    var m=String(S.pif_name||"").match(/^([A-Za-z0-9_]+)\.pif\.prop$/); if(m) return m[1];
    return BETA_BY_MODEL[betaNorm(S.pif_model||S.model||"")]||""; }
  // Clearing matters as much as ticking: a row ticked from the state the WebUI
  // opened with, or optimistically by a tap whose apply then failed, has to go
  // when the device reports something else.
  // betaPending is the row a tap just lit while its download runs: the state still
  // names the old fingerprint, so without it any repaint in that window (a late
  // list answer, a language switch) would move the tick back to the old row.
  var betaPending="";
  function betaTick(S){ var c=betaPending||betaCodeOf(S);
    qa("#betaAcc .beta").forEach(function(b){ b.classList.toggle("sel", !!c && b.dataset.c===c); }); }
  function betaCurCode(){ return betaCodeOf((__lastS&&conf(__lastS,"custom_pif")==="1")?__lastS:null); }
  function betaRow(code){ var m=BETA_MODELS[code]||code, sel=betaCurCode()===code;
    return '<div class="beta'+(sel?" sel":"")+'" data-c="'+esc(code)+'"><div class="bn"><div class="m">'+esc(m)+'</div><div class="c">'+esc(code)+'</div></div>'+(BETA_BEST[code]?'<span class="badge">★</span>':"")+'<span class="ck">'+CHK2+'</span></div>'; }
  function betaRender(codes){ if(!betaAcc) return; betaAcc.innerHTML=codes.map(betaRow).join("");
    if(betaPending) qa(".beta",betaAcc).forEach(function(b){ b.classList.toggle("sel",b.dataset.c===betaPending); });
    if(betaHead&&betaHead.classList.contains("open")) betaAcc.style.maxHeight=betaAcc.scrollHeight+"px"; }
  var betaLiveCodes=null, betaFetchP=null;
  function betaSort(codes){ return codes.slice().sort(function(a,b){ return (BETA_BEST[b]||0)-(BETA_BEST[a]||0)||(BETA_MODELS[a]||a).localeCompare(BETA_MODELS[b]||b); }); }
  function betaKnown(){ return betaSort(Object.keys(BETA_MODELS)); }
  // The list comes off the network (beta_pif.sh pulls the canary-miner index), so
  // it is fetched ONLY when the accordion is actually opened, never on the open
  // path: fired on every open it put a download in front of the user's first tap,
  // and beta_pif.sh's own chain can sit on a blocked link for a minute. One request
  // per page, reused by every later open; past the deadline the rows show the
  // built-in set instead of a spinner, and a late answer still replaces them.
  function betaFetch(){
    if(betaFetchP) return betaFetchP;
    var live=ksuLong("sh "+shq(MOD+"/beta_pif.sh")+" list").then(function(r){
      var codes=(r.stdout||"").split("\n").map(function(s){ return s.trim(); }).filter(function(c){ return /^[A-Za-z0-9_]+$/.test(c); });
      return codes.length?betaSort(codes):null;
    });
    live.then(function(codes){ if(codes){ betaLiveCodes=codes; if(betaLoaded) betaRender(codes); } });
    betaFetchP=withDeadline(live,NET_MS,null).then(function(codes){ return codes||betaKnown(); });
    return betaFetchP;
  }
  function betaLoad(){ if(betaLoaded) return; betaLoaded=true;
    if(betaLiveCodes){ betaRender(betaLiveCodes); return; }
    if(betaAcc) betaAcc.innerHTML='<div class="beta-loading"><div class="spin"></div><span>'+esc(tr("beta_fetching","Fetching fingerprints..."))+'</span></div>';
    if(betaHead&&betaHead.classList.contains("open")) betaAcc.style.maxHeight=betaAcc.scrollHeight+"px";
    betaFetch().then(function(codes){ betaRender(codes); });
  }
  if(betaHead&&betaAcc){
    betaHead.addEventListener("click",function(){ var o=betaHead.classList.toggle("open"); if(o) betaLoad(); betaAcc.style.maxHeight=o?betaAcc.scrollHeight+"px":"0px"; });
    // delegated: the rows are rendered dynamically after the list fetch
    betaAcc.addEventListener("click",function(e){ var b=e.target&&e.target.closest?e.target.closest(".beta[data-c]"):null; if(!b) return;
      if(betaBusy) return; var code=b.dataset.c; if(!code) return;
      // the pick ahead is still running: say so before anything here ticks a row
      if(applyBusyToast()) return;
      betaBusy=true;
      // the fingerprint as it is right now, before this tap writes a thing: what
      // a failed download has to be put back to
      var prev=snapS();
      betaPending=code;
      qa(".beta",betaAcc).forEach(function(x){ x.classList.remove("sel"); }); b.classList.add("sel");
      setting("auto_fp",0); setting("custom_pif",1);
      var fp=dkInput("fingerprint pixel refresh"); if(fp) fp.checked=false;
      var label=BETA_MODELS[code]||code; setHeroModel(label);
      if(impDel) impDel.hidden=false; setImpRowSel(label,code+".pif.prop");
      // Download + install in the background, with honest Applying -> Applied/Failed
      // feedback (applyPif). Beta pulls over the network, so allow ~60s (50 polls)
      // vs the local file-import's ~17s before the "still applying" note.
      applyPif("sh "+shq(MOD+"/beta_pif.sh")+" get "+shq(code), label, 200, label, code+".pif.prop", prev);
      setTimeout(function(){ betaBusy=false; },1200);
    });
  }

  // ---- Target apps: real installed list, per-app tick + mode + keybox ----
  var appsModal=document.getElementById("appsModal");
  var patchModal=document.getElementById("patchModal");
  var menu=document.getElementById("appsMenu");
  var appsList=document.getElementById("appsList");
  var appq=document.getElementById("appq");
  var FORCED={"com.android.vending":1,"com.google.android.gms":1,"com.google.android.gsf":1};
  // Known Play Integrity / root / attestation detector apps. They stay targeted
  // whenever installed (a name that is not installed is inert). The value is the
  // default mode: 1 = generate ("!") like the Google trio, since they probe the
  // keybox chain directly; "auto" = no suffix (Duck Detector flags the generated
  // chain). Keep in sync with build_target_txt.sh DETECTORS_LIST / DETECTORS_AUTO.
  var DETECTORS={"com.eltavine.duckdetector":"auto","com.studio.duckdetector":"auto","gr.nikolasspyr.integritycheck":1,"com.henrikherzig.playintegritychecker":1,"rikka.safetynetchecker":1,"icu.nullptr.nativetest":1,"com.android.nativetest":1,"com.reveny.nativecheck":1,"io.github.vvb2060.mahoshojo":1,"io.github.vvb2060.keyattestation":1,"io.github.qwq233.keyattestation":1,"com.zhenxi.hunter":1,"luna.safe.luna":1,"io.liankong.riskdetector":1,"com.anu.developers3k.rootchecker":1,"com.joeykrim.rootcheck":1,"com.scottyab.rootbeer.sample":1};
  // The mode an app has with no apps.map entry (must match build_target_txt.sh).
  function defMode(pkg){ return (FORCED[pkg]||DETECTORS[pkg]===1)?"gen":"auto"; }
  var EXCLUDE={}; ["com.topjohnwu.magisk","io.github.vvb2060.magisk","io.github.huskydg.magisk","me.weishu.kernelsu","com.rifsxd.ksunext","com.sukisu.ultra","me.bmax.apatch","me.garfieldhan.apatch.next","org.lsposed.manager","com.termux","bin.mt.plus","bin.mt.plus.canary","xzr.konabess","io.github.a13e300.ksuwebui","moe.shizuku.privileged.api","com.dergoogler.mmrl","com.dergoogler.mmrl.wx","org.swiftapps.swiftbackup","com.google.android.apps.maps","com.google.android.apps.translate","com.google.android.apps.youtube.music","com.google.android.keep","com.google.android.youtube","com.google.earth","org.zwanoo.android.speedtest","com.android.chrome"].forEach(function(p){ EXCLUDE[p]=1; });
  var MAPF=AS+"/apps.map", PKGS=AS+"/packages";
  var apps=[], labels={}, appMap={}, pkgSet={}, pkgAdd=[], nonPi={};
  // Auto targeting OFF: build_target_txt.sh then targets only the Google trio, the
  // installed detectors, the packages file and apps given their own keybox, so the
  // list must show exactly that, and ticking an app adds it to the packages file
  // (a missing apps.map entry alone no longer means "targeted").
  function autoOn(){ return atI?!!atI.checked:true; }
  // "Only Play Integrity apps" leaves the ones on its list out, unless added by hand.
  function baseTargeted(pkg){ return (autoOn()&&!(enI&&enI.checked&&nonPi[pkg]))||!!FORCED[pkg]||!!DETECTORS[pkg]||!!pkgSet[pkg]; }
  // queue a package for the packages file; saveMap writes it before the rebuild
  function ensurePkg(pkg){ if(FORCED[pkg]||pkgSet[pkg]) return; pkgSet[pkg]=1; pkgAdd.push(pkg); }
  function loadNonPi(){ return ksuExec("cat "+shq(MOD+"/exclude_nonpi.txt")+" 2>/dev/null").then(function(r){ nonPi={}; (r.stdout||"").split("\n").forEach(function(l){ l=l.trim(); if(l&&l.charAt(0)!=="#") nonPi[l]=1; }); }); }
  function loadPkgs(){ return ksuExec("cat "+shq(PKGS)+" 2>/dev/null").then(function(r){ pkgSet={}; (r.stdout||"").split("\n").forEach(function(l){ l=l.replace(/\s/g,""); if(l&&l.charAt(0)!=="#") pkgSet[l]=1; }); }); }
  // real app icon via the KSU-Next WebUI scheme ksu://icon/<pkg>: the manager serves it as a
  // 512px PNG, lazy-loaded by the browser and LRU-cached (no base64, no blocking), like
  // Tricky-Addon. On a manager without the scheme the image fails and onerror swaps in the
  // first-letter avatar.
  function avatarHtml(p){ var l=esc(avatarFor(p,labels[p]));
    return '<span class="appav" data-ltr="'+l+'"><img src="ksu://icon/'+encodeURIComponent(p)+'" alt="" loading="lazy" onerror="this.parentNode.textContent=this.parentNode.getAttribute(\'data-ltr\')"></span>'; }
  function specOf(pkg){ var v=appMap[pkg]; if(v==="off") return {off:true}; var s; if(!v) s={kb:"-",mode:defMode(pkg)}; else { var b=v.split("|"); s={kb:b[0]||"-",mode:b[1]||"auto"}; } if(s.kb==="-"&&!baseTargeted(pkg)) { s.off=true; } return s; }
  // No label (a host without getPackagesInfo, e.g. the a13e300 KSUWebUI): take the
  // letter from the app-specific LAST package segment, not the vendor segment, so
  // com.eltavine.duckdetector shows "D" (duckdetector) instead of "E" (eltavine).
  function avatarFor(pkg,lbl){ var src=lbl; if(!src){ var parts=String(pkg||"").split(".").filter(Boolean); src=parts.length?parts[parts.length-1]:pkg; } src=String(src).replace(/^[^A-Za-z0-9]+/,""); return (src.charAt(0)||"?").toUpperCase(); }
  function loadMap(){ return ksuExec("cat "+shq(MAPF)+" 2>/dev/null").then(function(r){ appMap={}; (r.stdout||"").split("\n").forEach(function(l){ if(!l) return; var i=l.indexOf("\t"); if(i<1) return; appMap[l.slice(0,i).trim()]=l.slice(i+1).trim(); }); }); }
  function saveMap(){ var body=""; Object.keys(appMap).sort().forEach(function(p){ if(appMap[p]) body+=p+"\t"+appMap[p]+"\n"; }); var add=""; pkgAdd.forEach(function(p){ add+=" && ( grep -qxF "+shq(p)+" "+shq(PKGS)+" 2>/dev/null || printf '%s\\n' "+shq(p)+" >> "+shq(PKGS)+" )"; }); pkgAdd=[]; deferBg("mkdir -p "+shq(AS)+add+" && printf %s "+shq(body)+" > "+shq(MAPF)+"; sh "+shq(MOD+"/build_target_txt.sh")+" "+shq(CFG+"/target.txt")); }
  function loadApps(){ return ksuExec("{ pm list packages -3; echo com.google.android.gms; echo com.google.android.gsf; echo com.android.vending; cat "+shq(PKGS)+" 2>/dev/null; } 2>/dev/null | sed 's/^package://' | sort -u").then(function(r){ apps=(r.stdout||"").split("\n").map(function(s){ return s.trim(); }).filter(Boolean); labels={};
    try{ if(typeof ksu!=="undefined"&&ksu.getPackagesInfo){ var info=JSON.parse(ksu.getPackagesInfo(JSON.stringify(apps))); (info||[]).forEach(function(x){ if(x&&x.packageName) labels[x.packageName]=x.appLabel||""; }); } }catch(e){}
    }); }
  // mode is shown by the tick colour (like Tricky-Addon), so the badge carries
  // only a non-default keybox name, never the mode.
  function appBadge(pkg){ var s=specOf(pkg); if(s.off||!s.kb||s.kb==="-") return ""; return '<span class="badge">'+esc(s.kb.replace(/\.xml$/i,""))+'</span>'; }
  function renderApps(){
    if(!appsList) return;
    var raw=((appq&&appq.value)||"").trim(), ql=raw.toLowerCase();
    var list=ql?apps.filter(function(p){ return p.toLowerCase().indexOf(ql)>=0 || (labels[p]||"").toLowerCase().indexOf(ql)>=0; }):apps;
    var html="";
    if(raw&&isPkg(raw)&&!apps.some(function(p){ return p.toLowerCase()===ql; })){
      html+='<div class="appitem" data-add="'+esc(raw)+'"><span class="appav">+</span><span class="an"><span class="n">'+esc(tr("pak_add","Add package"))+'</span><span class="p">'+esc(raw)+'</span></span></div>';
    }
    if(!list.length&&!html){ appsList.innerHTML='<div class="card"><div class="empty" style="display:block">'+esc(tr("t_no_apps","No apps"))+'</div></div>'; return; }
    list.forEach(function(p){ var s=specOf(p); var lbl=labels[p]||p; var cls="appitem"; if(!s.off){ cls+=" on"; if(s.mode==="gen") cls+=" gen"; else if(s.mode==="hack") cls+=" hack"; }
      html+='<div class="'+cls+'" data-pkg="'+esc(p)+'">'+avatarHtml(p)+'<span class="an"><span class="n">'+esc(lbl)+'</span><span class="p">'+esc(p)+'</span></span>'+appBadge(p)+'<span class="cb">'+CHK2+'</span></div>';
    });
    appsList.innerHTML='<div class="card">'+html+'</div>';
  }
  function appsOpen(){ openM(appsModal); if(appq) appq.value=""; if(appsList) appsList.innerHTML='<div class="card"><div class="empty" style="display:block">…</div></div>';
    Promise.all([loadMap(),loadApps(),loadPkgs(),loadNonPi()]).then(function(){ renderApps(); }); }
  function toggleTick(pkg){ if(!specOf(pkg).off){ appMap[pkg]="off"; } else { if(appMap[pkg]==="off") delete appMap[pkg]; if(!baseTargeted(pkg)) ensurePkg(pkg); } renderApps(); saveMap(); }
  function addCustomPkg(pkg){ pkg=(pkg||"").trim(); if(!isPkg(pkg)){ toast(tr("pak_add_bad","Enter a valid package name"),3000); return; }
    ksuExec("mkdir -p "+shq(AS)+" && ( grep -qxF "+shq(pkg)+" "+shq(PKGS)+" 2>/dev/null || printf '%s\\n' "+shq(pkg)+" >> "+shq(PKGS)+" )");
    if(!apps.some(function(p){ return p.toLowerCase()===pkg.toLowerCase(); })){ apps.push(pkg); apps.sort(); }
    delete appMap[pkg]; if(appq) appq.value=""; renderApps(); saveMap(); toast("+ "+pkg,2500); }
  var targetRow=document.getElementById("targetRow"); if(targetRow) targetRow.addEventListener("click",appsOpen);
  var appsClose=document.getElementById("appsClose"); if(appsClose) appsClose.addEventListener("click",function(){ if(menu) menu.hidden=true; closeM(appsModal); });
  if(appq) appq.addEventListener("input",renderApps);
  // tap = toggle tick; long-press = per-app config. click is the reliable tap
  // event on every WebUI host (the basic KSU host predates Pointer Events).
  var lpTimer=null, downPkg=null, dX=0, dY=0, lpFired=false, SLOP=12;
  function pkgOfEl(t){ var it=t&&t.closest?t.closest(".appitem"):null; return it?it.getAttribute("data-pkg"):null; }
  if(appsList){
    appsList.addEventListener("pointerdown",function(e){ lpFired=false; downPkg=pkgOfEl(e.target); if(!downPkg) return; dX=e.clientX; dY=e.clientY; lpTimer=setTimeout(function(){ lpTimer=null; lpFired=true; openCfg(downPkg); },420); });
    appsList.addEventListener("pointermove",function(e){ if(!lpTimer) return; if(Math.abs(e.clientX-dX)>SLOP||Math.abs(e.clientY-dY)>SLOP){ clearTimeout(lpTimer); lpTimer=null; } });
    appsList.addEventListener("pointercancel",function(){ if(lpTimer){ clearTimeout(lpTimer); lpTimer=null; } });
    appsList.addEventListener("pointerup",function(){ if(lpTimer){ clearTimeout(lpTimer); lpTimer=null; } });
    appsList.addEventListener("click",function(e){ var add=e.target.closest(".appitem[data-add]"); if(add){ addCustomPkg(add.getAttribute("data-add")); return; } if(lpFired) return; var pkg=pkgOfEl(e.target); if(pkg) toggleTick(pkg); });
  }
  // kebab: security patch / select all / deselect unnecessary / add package
  var kebab=document.getElementById("kebab"); if(kebab) kebab.addEventListener("click",function(e){ e.stopPropagation(); if(menu) menu.hidden=!menu.hidden; });
  document.addEventListener("click",function(e){ if(menu&&!menu.hidden&&!e.target.closest("#appsMenu")&&!e.target.closest("#kebab")) menu.hidden=true; });
  if(menu) qa("button",menu).forEach(function(b){ b.addEventListener("click",function(){ menu.hidden=true; var m=b.dataset.m;
    if(m==="patch"){ openM(patchModal); }
    else if(m==="all"){ apps.forEach(function(p){ if(appMap[p]==="off") delete appMap[p]; if(!baseTargeted(p)) ensurePkg(p); }); renderApps(); saveMap(); toast(tr("pak_selall_done","All apps selected"),2000); }
    else if(m==="unnec"){ var n=0; apps.forEach(function(p){ if(EXCLUDE[p]&&!FORCED[p]&&appMap[p]!=="off"){ appMap[p]="off"; n++; } }); renderApps(); saveMap(); toast(tr("pak_unnec_done","Deselected unnecessary")+(n?" ("+n+")":""),2500); }
    else if(m==="add"){ if(pkgInput) pkgInput.value=""; openM(pkgModal); setTimeout(function(){ if(pkgInput) pkgInput.focus(); },80); }
  }); });

  // ---- per-app config dialog (mode + keybox) ----
  var cfgModal=document.getElementById("cfgModal"),cfgModes=document.getElementById("cfgModes"),cfgKbName=document.getElementById("cfgKbName");
  var cfgPkg=null,cfgMode="auto",cfgKb="-";
  function cfgSetMode(m){ cfgMode=m; if(cfgModes) qa(".appitem",cfgModes).forEach(function(x){ var on=x.dataset.m===m; x.classList.toggle("on",on); x.classList.toggle("gen",on&&x.dataset.m==="gen"); x.classList.toggle("hack",on&&x.dataset.m==="hack"); }); }
  function cfgUpdKb(){ if(cfgKbName) cfgKbName.textContent=(cfgKb==="-")?tr("cfg_default","Default"):cfgKb.replace(/\.xml$/i,""); }
  function openCfg(pkg){ cfgPkg=pkg; var s=specOf(pkg); cfgMode=s.off?"auto":(s.mode||"auto"); cfgKb=(s.off||!s.kb)?"-":s.kb;
    document.getElementById("cfgName").textContent=labels[pkg]||pkg; document.getElementById("cfgPkg").textContent=pkg;
    cfgSetMode(cfgMode); cfgUpdKb(); openM(cfgModal); }
  if(cfgModes) qa(".appitem",cfgModes).forEach(function(x){ x.addEventListener("click",function(){ cfgSetMode(x.dataset.m); }); });
  document.getElementById("cfgClose").addEventListener("click",function(){ closeM(cfgModal); });
  cfgModal.addEventListener("click",function(e){ if(e.target===cfgModal) closeM(cfgModal); });
  document.getElementById("cfgApply").addEventListener("click",function(){ var spec=(cfgKb==="-"&&cfgMode===defMode(cfgPkg))?null:(cfgKb+"|"+cfgMode); if(spec) appMap[cfgPkg]=spec; else delete appMap[cfgPkg]; if(cfgKb==="-"&&!baseTargeted(cfgPkg)) ensurePkg(cfgPkg); closeM(cfgModal); renderApps(); saveMap(); });
  document.getElementById("cfgKbRow").addEventListener("click",function(){ openKbp(); });

  // ---- keybox picker (within per-app config) ----
  var kbpModal=document.getElementById("kbpModal"),kbpList=document.getElementById("kbpList"),kbpSel="-",kbpFiles=[];
  function availKeyboxes(){ return ksuExec("ls -1 "+shq(CFG)+" 2>/dev/null | grep -i '\\.xml$'").then(function(r){ return (r.stdout||"").split("\n").map(function(s){ return s.trim(); }).filter(function(f){ return f&&f.toLowerCase()!=="keybox.xml"; }); }); }
  function kbpRow(v,t,sub){ var sel=kbpSel===v; return '<div class="appitem'+(sel?" on":"")+'" data-v="'+esc(v)+'"><span class="appav"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="M10.8 12.2 20 3"/><path d="m17 6 2 2"/><path d="m14.5 8.5 2 2"/></svg></span><span class="an"><span class="n">'+esc(t)+'</span>'+(sub?'<span class="p">'+esc(sub)+'</span>':'')+'</span><span class="cb">'+CHK2+'</span></div>'; }
  function renderKbp(){ var html=kbpRow("-",tr("pak_default","Default keybox"),"keybox.xml"); kbpFiles.forEach(function(f){ html+=kbpRow(f,f.replace(/\.xml$/i,""),f); });
    html+='<div class="appitem" data-v="__import"><span class="appav">+</span><span class="an"><span class="n">'+esc(tr("pak_import","Import keybox file…"))+'</span></span></div>';
    kbpList.innerHTML='<div class="card">'+html+'</div>'; }
  function openKbp(){ kbpSel=cfgKb; availKeyboxes().then(function(f){ kbpFiles=f; renderKbp(); openM(kbpModal); }); }
  document.getElementById("kbpClose").addEventListener("click",function(){ closeM(kbpModal); });
  document.getElementById("kbpCancel").addEventListener("click",function(){ closeM(kbpModal); });
  document.getElementById("kbpOk").addEventListener("click",function(){ cfgKb=kbpSel; cfgUpdKb(); closeM(kbpModal); });
  kbpModal.addEventListener("click",function(e){ if(e.target===kbpModal) closeM(kbpModal); });
  kbpList.addEventListener("click",function(e){ var it=e.target.closest(".appitem"); if(!it) return; var v=it.getAttribute("data-v");
    if(v==="__import"){ fmImportCb=function(fn){ availKeyboxes().then(function(f){ kbpFiles=f; kbpSel=fn; renderKbp(); }); }; fmOpen("import"); return; }
    kbpSel=v; renderKbp(); });

  // ---- add-package dialog ----
  var pkgModal=document.getElementById("pkgModal"),pkgInput=document.getElementById("pkgInput");
  function pkgSubmit(){ var v=(pkgInput.value||"").trim(); if(!isPkg(v)){ toast(tr("pak_add_bad","Enter a valid package name"),3000); return; } closeM(pkgModal); addCustomPkg(v); }
  document.getElementById("pkgClose").addEventListener("click",function(){ closeM(pkgModal); });
  document.getElementById("pkgCancel").addEventListener("click",function(){ closeM(pkgModal); });
  document.getElementById("pkgOk").addEventListener("click",pkgSubmit);
  pkgModal.addEventListener("click",function(e){ if(e.target===pkgModal) closeM(pkgModal); });
  pkgInput.addEventListener("keydown",function(e){ if(e.key==="Enter") pkgSubmit(); });

  // ---- security patch modal (kept) ----
  var patchClose=document.getElementById("patchClose"); if(patchClose) patchClose.addEventListener("click",function(){ closeM(patchModal); });
  var patchDone=document.getElementById("patchDone"); if(patchDone) patchDone.addEventListener("click",function(){ closeM(patchModal); });
  var patchFill=document.getElementById("patchFill"); if(patchFill) patchFill.addEventListener("click",function(){
    ksuExec('for f in '+shq(MOD+"/custom.pif.prop")+' '+shq(MOD+"/pif.prop")+' '+shq(CFG+"/custom.pif.prop")+' '+shq(CFG+"/pif.prop")+'; do [ -s "$f" ] && { v=$(grep -m1 \'^SECURITY_PATCH=\' "$f" | cut -d= -f2-); [ -n "$v" ] && { echo "$v"; break; }; }; done').then(function(r){
      var n=normPatch((r.stdout||"").trim()); if(!n){ toast(tr("getp_none","No patch in the active fingerprint"),3500); return; }
      qa('#patchModal .inp').forEach(function(i){ i.value=n; }); patchKeys.forEach(function(k){ mirror(k,n); });
      deferBg('sh '+shq(STORE)+' set patch_system '+shq(n)+'; sh '+shq(STORE)+' set patch_vendor '+shq(n)+'; sh '+shq(STORE)+' set patch_boot '+shq(n)+'; sh '+shq(MOD+"/sync_patch.sh")+' boot');
      toast(tr("getp_ok","Security patch set:")+" "+n,3500);
    });
  });
  [appsModal,patchModal].forEach(function(md){ if(md) md.addEventListener("click",function(e){ if(e.target===md){ if(menu) menu.hidden=true; closeM(md); } }); });

  // ---- check interval editor ----
  var ivModal=document.getElementById("ivModal"),ivInput=document.getElementById("ivInput");
  var ivRow=dkRow("check every interval"); if(ivRow) ivRow.addEventListener("click",function(){ if(ivInput) ivInput.value=curInterval; openM(ivModal); });
  document.getElementById("ivClose").addEventListener("click",function(){ closeM(ivModal); });
  ivModal.addEventListener("click",function(e){ if(e.target===ivModal) closeM(ivModal); });
  qa("#ivPresets .pill").forEach(function(b){ b.addEventListener("click",function(){ ivInput.value=b.dataset.min; }); });
  function ivSave(){ var m=parseInt(ivInput.value,10); if(!isFinite(m)||m<1) m=60; curInterval=m; ivInput.value=m;
    var iv=q('[data-k="check every interval"] .val'); if(iv) iv.textContent=fmtMins(m);
    setting("interval_sec",m*60); flushNow(); }
  document.getElementById("ivDone").addEventListener("click",function(){ ivSave(); closeM(ivModal); });
  ivInput.addEventListener("keydown",function(e){ if(e.key==="Enter"){ ivSave(); closeM(ivModal); } });

  // ---- file picker (keybox / fingerprint import) ----
  var fmModal=document.getElementById("fmModal"),fmList=document.getElementById("fmList"),fmPathEl=document.getElementById("fmPath"),fmTitle=document.getElementById("fmTitle");
  var FM_START="/storage/emulated/0",fmPath=FM_START,fmMode="ck",fmImportCb=null;
  // last folder (survives reboots: stored in the module state file, loaded on init)
  var fmSaved="", fmItems=[];
  // sort field + direction + .xml-only filter, remembered per viewer in localStorage
  var fmSortKey=(function(){ try{ var s=localStorage.getItem("fm_skey"); return /^(name|date|size|type)$/.test(s||"")?s:"name"; }catch(e){ return "name"; } })();
  var fmSortDir=(function(){ try{ var s=localStorage.getItem("fm_sdir"); return (s==="asc"||s==="desc")?s:"asc"; }catch(e){ return "asc"; } })();
  var fmXml=(function(){ try{ return localStorage.getItem("fm_xml")!=="0"; }catch(e){ return true; } })();
  function fmExts(){ return (fmMode==="pif")?[".json",".prop",".txt"]:[".xml"]; }
  function fmMatchExt(nm){ nm=String(nm).toLowerCase(); var e=fmExts(); for(var i=0;i<e.length;i++){ if(nm.slice(-e[i].length)===e[i]) return true; } return false; }
  function fmExtOf(n){ n=String(n); var i=n.lastIndexOf("."); return i>0?n.slice(i+1).toLowerCase():""; }
  function fmCmp(a,b){ var r;
    if(fmSortKey==="date") r=a.mtime-b.mtime;
    else if(fmSortKey==="size") r=a.size-b.size;
    else if(fmSortKey==="type") r=fmExtOf(a.name).localeCompare(fmExtOf(b.name));
    else r=a.name.localeCompare(b.name);
    if(!r && fmSortKey!=="name") r=a.name.localeCompare(b.name);
    return fmSortDir==="desc"?-r:r; }
  var DIR_SVG='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1h-8l-2-2H4a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1z"/></svg>';
  var FILE_SVG='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/></svg>';
  function fmtSize(n){ if(n<1024) return n+" B"; if(n<1048576) return Math.round(n/1024)+" KB"; return (n/1048576).toFixed(1)+" MB"; }
  function fmtDate(t){ if(!t) return ""; try{ return new Date(t*1000).toISOString().slice(0,10); }catch(e){ return ""; } }
  function fmCrumb(){ var parts=fmPath.split("/").filter(Boolean),acc=""; var segs=parts.map(function(seg){ acc+="/"+seg; return '<span class="fmseg" data-p="'+esc(acc)+'" style="cursor:pointer">'+esc(seg)+'</span>'; }); fmPathEl.innerHTML=segs.length?segs.join(' <span style="opacity:.45">&rsaquo;</span> '):'<span class="fmseg" data-p="/">/</span>'; fmPathEl.scrollLeft=fmPathEl.scrollWidth; }
  function fetchDir(path){ return ksuExec("cd "+shq(path)+" 2>/dev/null && stat -c '%F\t%s\t%Y\t%n' * 2>/dev/null").then(function(r){ var items=[]; (r.stdout||"").split("\n").forEach(function(l){ if(!l) return; var p=l.split("\t"); if(p.length<4) return; var isDir=p[0]==="directory"; if(!isDir&&p[0].indexOf("regular")<0) return; items.push({dir:isDir,size:parseInt(p[1],10)||0,mtime:parseInt(p[2],10)||0,name:p.slice(3).join("\t")}); }); return items; }); }
  var BACK_SVG='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>';
  var fmShortEl=document.getElementById("fmShort");
  var FM_SHORTS=[{l:"Internal storage",p:"/sdcard"},{l:"Download",p:"/sdcard/Download"}];
  function fmShorts(){ var cur=fmPath; var sh=FM_SHORTS.filter(function(s){ return s.p!==cur; }); if(!sh.length){ fmShortEl.style.display="none"; return; } fmShortEl.style.display="flex"; fmShortEl.innerHTML=sh.map(function(s){ return '<button class="fmsc" data-fp="'+esc(s.p)+'">'+esc(s.l)+'</button>'; }).join(""); }
  fmShortEl.addEventListener("click",function(e){ var b=e.target.closest(".fmsc"); if(!b) return; fmPath=b.getAttribute("data-fp"); fmNav(); });
  function fmRender(items){ fmCrumb(); fmShorts(); var dirs=items.filter(function(i){ return i.dir; }).sort(fmCmp); var files=items.filter(function(i){ return !i.dir && (!fmXml || fmMatchExt(i.name)); }).sort(fmCmp); var html=""; if(fmPath!=="/") html+='<div class="appitem" data-dir="1" data-name=".."><span class="appav">'+BACK_SVG+'</span><span class="an"><span class="n">..</span></span></div>'; dirs.concat(files).forEach(function(it){ var sub=it.dir?fmtDate(it.mtime):(fmtSize(it.size)+" · "+fmtDate(it.mtime)); html+='<div class="appitem" data-dir="'+(it.dir?1:0)+'" data-name="'+esc(it.name)+'"><span class="appav">'+(it.dir?DIR_SVG:FILE_SVG)+'</span><span class="an"><span class="n">'+esc(it.name)+'</span><span class="p">'+esc(sub)+'</span></span></div>'; }); if(!dirs.length&&!files.length&&fmPath==="/") html='<div class="empty" style="display:block">'+esc(tr("fm_empty","Empty folder"))+'</div>'; fmList.innerHTML='<div class="card">'+html+'</div>'; fmList.scrollTop=0; }
  // remember the folder across reboots (debounced; detached root write)
  var _fmPathT=null;
  function fmSavePath(){ if(_fmPathT) clearTimeout(_fmPathT); _fmPathT=setTimeout(function(){ fmSaved=fmPath; deferBg("sh "+shq(STORE)+" state-set fm_path "+shq(fmPath)); },300); }
  function fmNav(){ fmSavePath(); fetchDir(fmPath).then(function(items){ fmItems=items; fmRender(items); }); }
  function fmBack(){ if(fmPath==="/") return; fmPath=fmPath.replace(/\/[^/]*$/,"")||"/"; fmNav(); }
  // ---- sort + filter popups (dropdowns) ----
  var FM_ASC='<path d="M7 20V7m0 0-4 4m4-4 4 4"/><path d="M14 8h6M14 13h4M14 18h2"/>';
  var FM_DESC='<path d="M7 4v13m0 0-4-4m4 4 4-4"/><path d="M14 8h6M14 13h4M14 18h2"/>';
  var CARET_UP='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 15 6-6 6 6"/></svg>';
  var CARET_DN='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
  var fmSortMenu=document.getElementById("fmSortMenu"), fmFilterMenu=document.getElementById("fmFilterMenu");
  function fmSyncSort(){ var ico=document.getElementById("fmSortIco"); if(ico) ico.innerHTML=(fmSortDir==="asc")?FM_ASC:FM_DESC;
    qa("button[data-k]",fmSortMenu).forEach(function(b){ var on=b.dataset.k===fmSortKey; b.classList.toggle("on",on);
      var d=b.querySelector(".fmdir"); if(d) d.innerHTML=on?((fmSortDir==="asc")?CARET_UP:CARET_DN):""; }); }
  function fmSyncFilter(){ var lb=document.getElementById("fmFLbl"); if(lb) lb.textContent=fmExts().join("/");
    var fb=document.getElementById("fmFilterBtn"); if(fb) fb.style.color=fmXml?"var(--accent)":"";
    qa("button[data-f]",fmFilterMenu).forEach(function(b){ var on=(b.dataset.f==="ext")===fmXml; b.classList.toggle("on",on);
      var c=b.querySelector(".fmck"); if(c) c.innerHTML=on?CHK2:""; }); }
  function fmCloseMenus(){ if(fmSortMenu) fmSortMenu.hidden=true; if(fmFilterMenu) fmFilterMenu.hidden=true; }
  function fmOpen(mode){ fmMode=(typeof mode==="string")?mode:"ck"; fmTitle.textContent=(fmMode==="pif")?tr("fm_sel_fp","Select fingerprint"):tr("fm_sel_kb","Select keybox"); fmCloseMenus(); fmSyncSort(); fmSyncFilter(); fmPath=fmSaved||FM_START; openM(fmModal); fmList.innerHTML='<div class="card"><div class="empty" style="display:block">…</div></div>'; fmNav(); }
  // header icons: tap to drop each popup (only one open at a time)
  var fmSortBtn=document.getElementById("fmSortBtn"); if(fmSortBtn) fmSortBtn.addEventListener("click",function(e){ e.stopPropagation(); if(fmFilterMenu) fmFilterMenu.hidden=true; if(fmSortMenu) fmSortMenu.hidden=!fmSortMenu.hidden; });
  var fmFilterBtn=document.getElementById("fmFilterBtn"); if(fmFilterBtn) fmFilterBtn.addEventListener("click",function(e){ e.stopPropagation(); if(fmSortMenu) fmSortMenu.hidden=true; if(fmFilterMenu) fmFilterMenu.hidden=!fmFilterMenu.hidden; });
  // sort: tap a field to sort by it; tap the active field again to flip direction
  if(fmSortMenu) qa("button[data-k]",fmSortMenu).forEach(function(b){ b.addEventListener("click",function(){
    var k=b.dataset.k; if(k===fmSortKey) fmSortDir=(fmSortDir==="asc")?"desc":"asc"; else fmSortKey=k;
    try{ localStorage.setItem("fm_skey",fmSortKey); localStorage.setItem("fm_sdir",fmSortDir); }catch(e){}
    fmSyncSort(); fmRender(fmItems); }); });
  // filter: only this mode's extension, or all files
  if(fmFilterMenu) qa("button[data-f]",fmFilterMenu).forEach(function(b){ b.addEventListener("click",function(){
    fmXml=(b.dataset.f==="ext"); try{ localStorage.setItem("fm_xml",fmXml?"1":"0"); }catch(e){}
    fmSyncFilter(); fmFilterMenu.hidden=true; fmRender(fmItems); }); });
  document.addEventListener("click",function(e){ if((fmSortMenu&&!fmSortMenu.hidden)||(fmFilterMenu&&!fmFilterMenu.hidden)){ if(!e.target.closest("#fmSortMenu")&&!e.target.closest("#fmFilterMenu")&&!e.target.closest("#fmSortBtn")&&!e.target.closest("#fmFilterBtn")) fmCloseMenus(); } });
  document.getElementById("fmUp").addEventListener("click",fmBack);
  document.getElementById("fmClose").addEventListener("click",function(){ closeM(fmModal); });
  fmModal.addEventListener("click",function(e){ if(e.target===fmModal) closeM(fmModal); });
  fmPathEl.addEventListener("click",function(e){ var s=e.target.closest(".fmseg"); if(s&&s.getAttribute("data-p")!==fmPath){ fmPath=s.getAttribute("data-p"); fmNav(); } });
  fmList.addEventListener("click",function(e){ var it=e.target.closest(".appitem"); if(!it) return; var name=it.getAttribute("data-name"); if(name===".."){ fmBack(); return; } var np=(fmPath==="/"?"":fmPath)+"/"+name; if(it.getAttribute("data-dir")==="1"){ fmPath=np; fmNav(); } else fmChoose(np,name); });
  function fmChoose(path,name){
    if(fmMode==="pif"){
      // one apply at a time, same as the beta picker (both land in the same files)
      if(applyBusyToast()){ closeM(fmModal); return; }
      var prevPif=snapS();   // what a failed import has to be put back to
      ksuExec("head -c 256 "+shq(path)+" 2>/dev/null | tr -d ' \\t\\r\\n' | cut -c1").then(function(a){ var first=(a.stdout||"").trim();
        ksuExec("grep -qE '^[[:space:]]*(FINGERPRINT|ro\\.build\\.fingerprint)=[^[:space:]]' "+shq(path)+" && echo 1 || echo 0").then(function(b){ var hasFp=(b.stdout||"").trim()==="1";
          if(first!=="{"&&!hasFp){ toast(tr("imp_none","Not a pif.json / pif.prop file"),4000); closeM(fmModal); return; }
          closeM(fmModal);
          ksuExec("grep -m1 '^MODEL=' "+shq(path)+" 2>/dev/null | cut -d= -f2- | tr -d '\"\\r'").then(function(mr){ var mdl=(mr.stdout||"").trim(); setHeroModel(mdl); setImpRowSel(mdl,name); });
          setting("custom_pif",1); setting("auto_fp",0); var fp=dkInput("fingerprint pixel refresh"); if(fp) fp.checked=false;
          if(impDel) impDel.hidden=false;
          // Honest Applying -> Applied/Failed (applyPif); local file, so ~17s (14 polls).
          applyPif("sh "+shq(MOD+"/import_pif.sh")+" "+shq(path), name, 56, "", name, prevPif);
        }); });
      return;
    }
    ksuExec("head -c 4096 "+shq(path)+" 2>/dev/null | grep -qi -e Keybox -e AndroidAttestation && echo ok || echo bad").then(function(c){
      if((c.stdout||"").trim()!=="ok"){ toast(tr("ck_bad","Not a valid keybox"),3500); closeM(fmModal); return; }
      if(fmMode==="import"){
        var fn=name.replace(/[^A-Za-z0-9._-]/g,"_"); if(!/\.xml$/i.test(fn)) fn+=".xml"; if(fn.toLowerCase()==="keybox.xml") fn="imported_"+fn;
        var MAN=AS+"/imported";
        ksuExec("mkdir -p "+shq(CFG)+" && cp -f "+shq(path)+" "+shq(CFG+"/"+fn)+" && chmod 600 "+shq(CFG+"/"+fn)+" && ( grep -qxF "+shq(fn)+" "+shq(MAN)+" 2>/dev/null || printf '%s\\n' "+shq(fn)+" >> "+shq(MAN)+" )").then(function(){ closeM(fmModal); var cb=fmImportCb; fmImportCb=null; if(cb) cb(fn); toast(tr("t_kb_imported","Keybox imported:")+" "+fn.replace(/\.xml$/i,""),3000); });
        return;
      }
      // the switch first: with it off, a refresh would put the automatic key back over this
      ckOn();
      ksuExec("mkdir -p "+shq(CFG)+" && sh "+shq(STORE)+" set custom_keybox 1; cp -f "+shq(path)+" "+shq(KEYBOX)+" && chmod 600 "+shq(KEYBOX)+" && sh "+shq(STORE)+" state-set keybox_name "+shq(name)+"; sh "+shq(STORE)+" state-del ek_name").then(function(){ closeM(fmModal);
        if(__lastS){ __lastS.kb="1|"; __lastS.keybox_name=name; __lastS.ek_name=""; }
        var h=q('#ckPick .txt .h'), c=q('#ckPick .txt .s'); if(h) h.textContent=name.replace(/\.xml$/i,""); if(c) ckSub(c,name);
        if(ckDel) ckDel.hidden=false;
        toast(tr("t_kb_selected","Keybox selected:")+" "+name,3000);
        kbJob(kbAfterInstall(),"",name.replace(/\.xml$/i,"")); });
    });
  }
  // The keybox as it is on the device now, in one read: size, file name, brand, expiry,
  // server name, Evoker name, verdict, and how far the job with this number has got.
  function kbRead(job){
    return ksuExec("[ -s "+shq(KEYBOX)+" ] && echo \"kb=$(wc -c < "+shq(KEYBOX)+")|\" || echo 'kb=0|'; "
      +"echo \"job=$(cat "+shq(AS+"/tmp/kbjob."+(job||0))+" 2>/dev/null)\"; "
      +"grep -E '^(keybox_name|kb_brand|kb_exp|kb_server_name|ek_name|status_last)=' "+shq(AS+"/state")+" 2>/dev/null").then(function(r){
      var o={}; (r.stdout||"").split("\n").forEach(function(l){ var i=l.indexOf("="); if(i>0) o[l.slice(0,i)]=l.slice(i+1).trim(); });
      return o.kb===undefined?null:o; }); }
  function kbTake(o){
    if(!o||!__lastS) return;
    __lastS.kb=o.kb; __lastS.keybox_name=o.keybox_name||""; __lastS.kbbrand=o.kb_brand||""; __lastS.kbexp=o.kb_exp||"";
    __lastS.ek_name=o.ek_name||""; __lastS.kbservername=o.kb_server_name||""; if(o.status_last!==undefined) __lastS.status_last=o.status_last;
    if(o.kb_server_name && o.kb_server_name!==metaKeyName){ metaKeyName=o.kb_server_name; metaAt=Date.now(); __lastS.meta_name=metaKeyName; __lastS.meta_at=String(metaAt); applyMetaName(); }
    // the new key came without a name: the one on screen is the previous key's
    else if(!o.kb_server_name && conf(__lastS,"custom_keybox")!=="1"){ metaKeyName=""; metaAt=0; __lastS.meta_name=""; __lastS.meta_at="0"; }
    saveCache(__lastS); kbShow(); }
  function kbShow(){
    if(!__lastS) return;
    var none=kbNone(__lastS), nm=__lastS.keybox_name||"", h=q('#ckPick .txt .h'), s=q('#ckPick .txt .s');
    if(!none&&h&&s){ h.textContent=(nm||"keybox.xml").replace(/\.xml$/i,""); ckSub(s,nm); }
    if(ckDel) ckDel.hidden=none||conf(__lastS,"custom_keybox")!=="1";
    lastBrand=(__lastS.kbbrand||"").trim(); mmReflect(__lastS);
    heroKey(); kbPill(__lastS); heroChecks(verdict(__lastS)); }
  function ckRefresh(){ var g=kbGen; kbRead().then(function(o){ if(g===kbGen&&!kbBusy) kbTake(o); }); }

  // kbJob(cmd, after, name): replace the key in use with a detached cmd, and have the
  // card follow it: what is on the way at once, the key as soon as cmd is through, its
  // verdict when the server has answered. A later job, or the trash, outdates it.
  // `after` runs last, nothing on the page waits for it. The old brand, expiry and
  // verdict are dropped first: matcher_sync.sh writes the first two back early on, so
  // the moment kb_exp is there again the new key can be shown, while the detectors are
  // still being reopened. Play Integrity is recycled as soon as the key is in, not
  // after a status check that may take minutes on a bad network. The marker's name is
  // unique: a job started before the page was reopened may still be running.
  var kbGen=0;
  function kbJob(cmd,after,name){
    var g=++kbGen, id=Date.now()+"."+Math.floor(Math.random()*1e6), f=shq(AS+"/tmp/kbjob."+id), ST="sh "+shq(STORE), wait=250, end=Date.now()+9e5;
    kbBusy="key"; kbNext=name||""; if(__lastS) __lastS.status_last=""; heroKey(); if(__lastS) kbPill(__lastS); heroChecks("");
    function done(o){ kbBusy=""; kbNext=""; if(o) kbTake(o); else kbShow(); }
    // as long as the job runs: a download that tries every engine can take minutes
    function ask(){ setTimeout(function(){ if(g!==kbGen) return;
      kbRead(id).then(function(o){ if(g!==kbGen) return;
        if((o&&!o.job)||Date.now()>end){ done(o); return; }
        if(o&&kbBusy==="key"&&(o.job==="status"||(o.kb_exp&&!kbNone(o)))){ kbBusy="status"; kbNext=""; kbTake(o); }
        wait=Math.min(wait*1.3,3000); ask(); }); },wait); }
    afterPaint(function(){ ksuExec("mkdir -p "+shq(AS+"/tmp")+"; echo key > "+f+"; "+ST+" state-multi kb_brand '' kb_exp '' status_last ''; "
      +"( { "+cmd+" ; echo status > "+f+"; "+ST+" killpi & sh "+shq(MOD+"/status_fetch.sh")+" webui; rm -f "+f+"; "+(after||":")+" ; } >/dev/null 2>&1 </dev/null & ) ; echo ok").then(ask); });
  }
  // Back to the automatic keybox. keybox_switch.sh puts the saved copy of the last one
  // in at once, and the server is asked afterwards whether it has a newer key. Without
  // a copy the download is what the card waits for.
  function kbFetch(){
    var SW="sh "+shq(MOD+"/keybox_switch.sh"), F="MODPATH="+shq(MOD)+" sh "+shq(MOD+"/keybox_fetch.sh");
    var again=conf(__lastS||{},"auto_keybox")==="1", f=shq(AS+"/tmp/kbagain."+Date.now());
    kbJob("echo 1 > "+f+"; kept=; if "+SW+" auto; then kept=1; "+kbAfterInstall()+"; "
        +"else "+F+"; rc=$?; [ $rc = 1 ] || "+SW+" fetched; [ $rc = 0 ] || MODPATH="+shq(MOD)+" sh "+shq(MOD+"/matcher_sync.sh")+"; fi",
      (again?"if [ -n \"$kept\" ]; then "+F+" && { sh "+shq(MOD+"/status_fetch.sh")+" webui; sh "+shq(STORE)+" killpi; }; fi; ":"")+"rm -f "+f);
    // that second look may have brought a newer key: read again once it is over
    var g=kbGen, end=Date.now()+9e5;
    (function ask(){ setTimeout(function(){ if(g!==kbGen) return;
      ksuExec("[ -e "+f+" ] && echo 1 || echo 0").then(function(r){ if(g!==kbGen) return;
        if((r.stdout||"").trim()==="1"&&Date.now()<end) ask(); else ckRefresh(); }); },5000); })(); }
  // Custom keybox on: the file that was in use before comes back, if there was one.
  // Otherwise nothing changes on the device until a file is picked.
  function kbCustom(){
    var g=++kbGen; kbBusy=""; kbNext="";
    ksuLong("sh "+shq(MOD+"/keybox_switch.sh")+" custom").then(function(r){ var n=(r.stdout||"").trim(); if(g!==kbGen) return;
      if(n) kbJob(kbAfterInstall(),"",n.replace(/\.xml$/i,"")); else { ckRefresh(); liveStatus(); } }); }

  // What the WebUI runs once a new keybox is in place: have the Manufacturer Matcher
  // module follow it, then recycle Play Integrity. One definition, shared by the
  // file pick and the evoker key picker.
  // The attest.sh hop is the same one keybox_fetch.sh makes after it replaces this
  // exact file: TEE-Simulator-RS and TrickyStoreOSS watch the directory themselves,
  // but JingMatrix TEESimulator watches /data/adb/teesim, where our keybox is only a
  // symlink, and inotify never sees a write to a symlink's target. No-op elsewhere.
  function kbAfterInstall(){
    return "[ -f "+shq(MOD+"/attest.sh")+" ] && ( MODPATH="+shq(MOD)+"; . "+shq(MOD+"/attest.sh")+" 2>/dev/null; "
      +"command -v attest_notify >/dev/null 2>&1 && attest_notify ) >/dev/null 2>&1; "
      +"MODPATH="+shq(MOD)+" sh "+shq(MOD+"/matcher_sync.sh"); }
  // ...and what the Keybox card says about it afterwards.
  function kbReflect(name){
    var h=q('#ckPick .txt .h'), s=q('#ckPick .txt .s');
    if(h) h.textContent=String(name||"").replace(/\.xml$/i,"");
    if(s) ckSub(s,name);
    if(ckDel) ckDel.hidden=false; ckRefresh();
  }

  // custom-keybox file pick (Keybox card row)
  // Custom keybox: ask where it comes from, a file here or the Evoker keys site.
  var kcModal=document.getElementById("kcModal");
  function kcOpen(){ openM(kcModal); }
  dkRow("custom keybox own").addEventListener("click",function(e){ if(!e.target.closest(".sw")) kcOpen(); });
  document.getElementById("kcClose").addEventListener("click",function(){ closeM(kcModal); });
  kcModal.addEventListener("click",function(e){ if(e.target===kcModal) closeM(kcModal); });
  keyTap(document.getElementById("kcDev"),function(){ closeM(kcModal); fmOpen("ck"); });
  var ckPickRow=document.getElementById("ckPick"); if(ckPickRow) ckPickRow.addEventListener("click",kcOpen);

  // ---- evoker.qzz.io key picker (Keybox card) ----
  // The index is one network exec, made when the sheet is opened and never on the
  // open path, with the same WebUI deadline as every other network call. That one
  // call also hashes the installed keybox, so the key in use can be ticked without
  // a second round trip and without putting a sha256 on the first paint.
  var EK_BASE="https://evoker.qzz.io/", EK_URL=EK_BASE+"keys.json";
  var ekModal=document.getElementById("ekModal"), ekListEl=document.getElementById("ekList"), ekAllSw=document.getElementById("ekAll");
  var ekEntries=null, ekFetchP=null, ekFlight=false, ekSha="", ekState="", ekConfirm="", ekConfirmT=null;
  var EK_TMP=AS+"/tmp/ek.xml", EK_IDX=AS+"/tmp/ek.json";
  var ekSort="exp"; try{ if(localStorage.getItem("ekSort")==="name") ekSort="name"; }catch(e){}
  function ekSortPaint(){ qa("#ekSort .pill").forEach(function(b){ b.classList.toggle("solid",b.dataset.v===ekSort); }); }
  ekSortPaint();
  qa("#ekSort .pill").forEach(function(b){ b.addEventListener("click",function(){ ekSort=b.dataset.v;
    try{ localStorage.setItem("ekSort",ekSort); }catch(e){} ekSortPaint(); ekRender(); }); });
  // the longest-lived first, or by name with 9 before 85
  function ekCmp(a,b){
    if(ekSort==="exp"){ var d=(Date.parse(b.expires_at)||0)-(Date.parse(a.expires_at)||0); if(d) return d; }
    return String(a.filename).localeCompare(String(b.filename),"en",{numeric:true}); }
  var KEY_SVG='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="M10.8 12.2 20 3"/><path d="m17 6 2 2"/><path d="m14.5 8.5 2 2"/></svg>';

  // No single downloader works on every device, so each is tried in turn, in the
  // same order and with the same idle timeouts as keybox_fetch.sh: asfetch (the
  // bundled rustls fetcher), busybox wget, curl, system wget. Leaves $A and $B set.
  function dlPrefix(){
    return 'A=$(ls '+shq(MOD)+'/bin/*/asfetch 2>/dev/null | head -1); '
      +'[ -n "$A" ] && { [ -x "$A" ] || chmod 0755 "$A" 2>/dev/null; }; '
      +'B=""; for b in /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox; do [ -x "$b" ] && { B="$b"; break; }; done; ';
  }
  function dlToFile(url,out){ var U=shq(url), O=shq(out);
    return 'rm -f '+O+'; [ -n "$A" ] && "$A" -T 15 -o '+O+' '+U+' >/dev/null 2>&1; '
      +'[ -s '+O+' ] || { [ -n "$B" ] && "$B" wget -q -T 20 -O '+O+' '+U+' 2>/dev/null; }; '
      +'[ -s '+O+' ] || { command -v curl >/dev/null 2>&1 && curl -fsSL --connect-timeout 15 --max-time 55 -o '+O+' '+U+' 2>/dev/null; }; '
      +'[ -s '+O+' ] || { command -v wget >/dev/null 2>&1 && wget -q -T 20 -O '+O+' '+U+' 2>/dev/null; }; ';
  }
  // sha256sum from toybox, else the root manager's busybox ($B). Leaves it in $H.
  function shaOf(file){ var F=shq(file);
    return 'H=""; if command -v sha256sum >/dev/null 2>&1; then H=$(sha256sum < '+F+' 2>/dev/null); '
      +'elif [ -n "$B" ]; then H=$("$B" sha256sum < '+F+' 2>/dev/null); fi; H=${H%% *}; ';
  }

  function ekShown(){ return !!(ekModal && !ekModal.hidden); }
  function ekFetch(){
    if(ekFetchP) return ekFetchP;                  // one request, reused, never doubled
    // Through a file, never a shell argument: printf is an external program in
    // Android's sh, and one argument is capped at 128 KB, which the index nears.
    var cmd="mkdir -p "+shq(AS+"/tmp")+"; "+dlPrefix()+shaOf(KEYBOX)+'echo "sha=$H"; echo "--keys--"; '+dlToFile(EK_URL,EK_IDX)+'cat '+shq(EK_IDX)+' 2>/dev/null; rm -f '+shq(EK_IDX);
    ekFlight=true;
    var live=ksuLong(cmd).then(function(r){
      var out=r.stdout||"", i=out.indexOf("--keys--");
      var m=(i>=0?out.slice(0,i):out).match(/sha=([0-9a-fA-F]{64})/);
      ekSha=m?m[1].toLowerCase():"";
      var arr=null; try{ arr=JSON.parse((i>=0?out.slice(i+8):"").trim()||"null"); }catch(e){ arr=null; }
      return (arr&&arr.length)?arr:null;
    });
    live.then(function(arr){ ekFlight=false;
      if(arr){ ekEntries=arr; ekState="ok"; }
      else { ekFetchP=null; ekState="fail"; }      // nothing came back: let a later open retry
      if(ekShown()) ekRender(); });
    ekFetchP=withDeadline(live,NET_MS,null);
    return ekFetchP;
  }
  // "#usable" on the site: what is worth installing. Everything else is listed only
  // behind the switch, marked, and takes a second tap.
  function ekUsable(e){ return !!e && (e.status==="strong"||e.status==="valid") && !e.crl_revoked; }
  function ekBits(a){ return a.map(function(b){ return "<i>"+esc(b)+"</i>"; }).join(""); }
  // The brand an RKP keybox was provisioned for, as its emblem, the chip for a hardware
  // one and the plain key for a brand that is not here. All inside the page: nothing is
  // downloaded for them.
  var EK_LOGO={
    samsung:'<svg viewBox="-3 -3 30 30"><path fill="#1428a0" d="M-4 -4h32v32h-32z"/><path fill="#fff" d="M19.8166 10.2808l.0459 2.6934h-.023l-.7793-2.6934h-1.2837v3.3925h.8481l-.0458-2.785h.023l.8366 2.785h1.2264v-3.3925zm-16.149 0l-.6418 3.427h.9284l.4699-3.1175h.0229l.4585 3.1174h.9169l-.6304-3.4269zm5.1805 0l-.424 2.6132h-.023l-.424-2.6132H6.5788l-.0688 3.427h.8596l.023-3.0832h.0114l.573 3.0831h.8711l.5731-3.083h.023l.0228 3.083h.8596l-.0802-3.4269zm-7.2664 2.4527c.0343.0802.0229.1949.0114.2522-.0229.1146-.1031.2292-.3324.2292-.2177 0-.3438-.126-.3438-.3095v-.3323H0v.2636c0 .7679.6074.9971 1.2493.9971.6189 0 1.1346-.2178 1.2149-.7794.0458-.298.0114-.4928 0-.5616-.1605-.722-1.467-.9283-1.5588-1.3295-.0114-.0688-.0114-.1375 0-.1834.023-.1146.1032-.2292.3095-.2292.2063 0 .321.126.321.3095v.2063h.8595v-.2407c0-.745-.6762-.8596-1.1576-.8596-.6074 0-1.1117.2063-1.2034.7564-.023.149-.0344.2866.0114.4585.1376.7106 1.364.9169 1.5358 1.3524m11.152 0c.0343.0803.0228.1834.0114.2522-.023.1146-.1032.2292-.3324.2292-.2178 0-.3438-.126-.3438-.3095v-.3323h-.917v.2636c0 .7564.596.9857 1.2379.9857.6189 0 1.1232-.2063 1.2034-.7794.0459-.298.0115-.4814 0-.5616-.1375-.7106-1.4327-.9284-1.5243-1.318-.0115-.0688-.0115-.1376 0-.1835.0229-.1146.1031-.2292.3094-.2292.1948 0 .321.126.321.3095v.2063h.848v-.2407c0-.745-.6647-.8596-1.146-.8596-.6075 0-1.1004.1948-1.192.7564-.023.149-.023.2866.0114.4585.1376.7106 1.341.9054 1.513 1.3524m2.8882.4585c.2407 0 .3094-.1605.3323-.2522.0115-.0343.0115-.0917.0115-.126v-2.533h.871v2.4642c0 .0688 0 .1948-.0114.2292-.0573.6419-.5616.8482-1.192.8482-.6303 0-1.1346-.2063-1.192-.8482 0-.0344-.0114-.1604-.0114-.2292v-2.4642h.871v2.533c0 .0458 0 .0916.0115.126 0 .0917.0688.2522.3095.2522m7.1518-.0344c.2522 0 .3324-.1605.3553-.2522.0115-.0343.0115-.0917.0115-.126v-.4929h-.3553v-.5043H24v.917c0 .0687 0 .1145-.0115.2292-.0573.6303-.596.8481-1.2034.8481-.6075 0-1.1461-.2178-1.2034-.8481-.0115-.1147-.0115-.1605-.0115-.2293v-1.444c0-.0574.0115-.172.0115-.2293.0802-.6419.596-.8482 1.2034-.8482s1.1347.2063 1.2034.8482c.0115.1031.0115.2292.0115.2292v.1146h-.8596v-.1948s0-.0803-.0115-.1261c-.0114-.0802-.0802-.2521-.3438-.2521-.2521 0-.321.1604-.3438.2521-.0115.0458-.0115.1032-.0115.1605v1.5702c0 .0458 0 .0916.0115.126 0 .0917.0917.2522.3323.2522"/></svg>',
    oppo:'<svg viewBox="-3 -3.69 30 30"><path fill="#2d683d" d="M-4 -4.69h32v32h-32z"/><path fill="#fff" d="M2.85 12.786h-.001C1.639 12.774.858 12.2.858 11.321s.781-1.452 1.99-1.465c1.21.013 1.992.588 1.992 1.465s-.782 1.453-1.99 1.465zm.034-3.638h-.073C1.156 9.175 0 10.068 0 11.32s1.156 2.147 2.811 2.174h.073c1.655-.027 2.811-.921 2.811-2.174S4.54 9.175 2.885 9.148zm18.27 3.638c-1.21-.012-1.992-.587-1.992-1.465s.782-1.452 1.991-1.465c1.21.013 1.991.588 1.991 1.465s-.781 1.453-1.99 1.465zm.035-3.638h-.073c-1.655.027-2.811.92-2.811 2.173s1.156 2.147 2.81 2.174h.074C22.844 13.468 24 12.574 24 11.32s-1.156-2.146-2.811-2.173zm-6.126 3.638c-1.21-.012-1.99-.587-1.99-1.465s.78-1.452 1.99-1.465c1.21.013 1.991.588 1.991 1.465s-.781 1.453-1.99 1.465zm.036-3.638h-.073c-.789.013-1.464.222-1.955.574v-.37h-.857v5.5h.857v-1.931c.49.351 1.166.56 1.954.574h.074c1.655-.027 2.81-.921 2.81-2.174s-1.155-2.146-2.81-2.173zm-6.144 3.638c-1.21-.012-1.99-.587-1.99-1.465s.78-1.452 1.99-1.465c1.21.013 1.991.588 1.991 1.465s-.781 1.453-1.99 1.465zm.037-3.638H8.92c-.789.013-1.464.222-1.955.574v-.37h-.856v5.5h.856v-1.931c.491.351 1.166.56 1.955.574a3.728 3.728 0 0 0 .073 0c1.655-.027 2.811-.921 2.811-2.174s-1.156-2.146-2.81-2.173z"/></svg>',
    vivo:'<svg viewBox="-3 -2.18 30 30"><path fill="#415fff" d="M-4 -3.18h32v32h-32z"/><path fill="#fff" d="M19.604 14.101c-1.159 0-1.262-.95-1.262-1.24 0-.29.103-1.242 1.262-1.242h2.062c1.16 0 1.263.951 1.263 1.242 0 .29-.104 1.24-1.263 1.24m-2.062-3.527c-2.142 0-2.333 1.752-2.333 2.287 0 .535.19 2.286 2.333 2.286h2.062c2.143 0 2.334-1.751 2.334-2.286 0-.535-.19-2.287-2.334-2.287m-5.477.107c-.286 0-.345.05-.456.213-.11.164-2.022 3.082-2.022 3.082-.06.09-.126.126-.206.126-.08 0-.145-.036-.206-.126 0 0-1.912-2.918-2.022-3.082-.11-.164-.17-.213-.456-.213h-.668c-.154 0-.224.12-.127.267l2.283 3.467c.354.521.614.732 1.196.732s.842-.21 1.196-.732l2.284-3.467c.096-.146.026-.267-.128-.267m-8.876.284c0-.203.08-.284.283-.284h.505c.203 0 .283.08.283.283v3.9c0 .202-.08.283-.283.283h-.505c-.203 0-.283-.08-.283-.283zm-1.769-.285c-.287 0-.346.05-.456.213-.11.164-2.022 3.082-2.022 3.082-.061.09-.126.126-.206.126-.08 0-.145-.036-.206-.126 0 0-1.912-2.918-2.023-3.082-.11-.164-.169-.213-.455-.213H.175c-.171 0-.224.12-.127.267l2.283 3.467c.355.521.615.732 1.197.732.582 0 .842-.21 1.196-.732l2.283-3.467c.097-.146.044-.267-.127-.267m1.055-.893c-.165-.164-.165-.295 0-.46l.351-.351c.165-.165.296-.165.46 0l.352.351c.165.165.165.296 0 .46l-.352.352c-.164.165-.295.165-.46 0z"/></svg>',
    honor:'<svg viewBox="-3 -3 30 30"><path fill="#000" d="M-4 -4h32v32h-32z"/><path fill="#fff" d="M2.601 9.753v1.823H.807V9.753H0v4.498h.807v-1.874h1.794v1.874h.807V9.753h-.807Zm18.671.801h.898c.369 0 .667.297.667.662a.665.665 0 0 1-.667.663h-.898v-1.325Zm-.806-.801v4.498h.806v-2.002l1.68 2.002H24l-1.376-1.64a1.462 1.462 0 0 0-.444-2.858h-1.716.002Zm-7.63-.014v2.807l-1.959-2.807h-.644v4.498h.807v-2.82l1.968 2.82h.633V9.739h-.805Zm-7.532 2.26c0-.832.68-1.506 1.517-1.506A1.51 1.51 0 0 1 8.337 12c0 .832-.679 1.506-1.516 1.506-.403 0-.789-.159-1.073-.441A1.504 1.504 0 0 1 5.304 12v-.001ZM4.497 12c0 .933.566 1.774 1.434 2.132.869.357 1.868.16 2.533-.5.664-.66.863-1.653.503-2.515a2.324 2.324 0 0 0-2.146-1.425 2.316 2.316 0 0 0-2.323 2.307L4.497 12Zm11.04-.001a1.513 1.513 0 0 1 1.518-1.506c.838 0 1.516.675 1.516 1.507a1.513 1.513 0 0 1-1.518 1.506c-.402 0-.788-.159-1.072-.441a1.5 1.5 0 0 1-.444-1.066ZM14.73 12c0 .933.566 1.774 1.434 2.132.868.357 1.868.16 2.532-.5.665-.66.864-1.653.504-2.515a2.325 2.325 0 0 0-2.147-1.425 2.316 2.316 0 0 0-2.323 2.307V12Z"/></svg>',
    huawei:'<svg viewBox="-6.18 -6.18 36.36 36.36"><path fill="#cf0a2c" d="M-7.18 -7.18h38.36v38.36h-38.36z"/><path fill="#fff" d="M3.67 6.14S1.82 7.91 1.72 9.78v.35c.08 1.51 1.22 2.4 1.22 2.4 1.83 1.79 6.26 4.04 7.3 4.55 0 0 .06.03.1-.01l.02-.04v-.04C7.52 10.8 3.67 6.14 3.67 6.14zM9.65 18.6c-.02-.08-.1-.08-.1-.08l-7.38.26c.8 1.43 2.15 2.53 3.56 2.2.96-.25 3.16-1.78 3.88-2.3.06-.05.04-.09.04-.09zm.08-.78C6.49 15.63.21 12.28.21 12.28c-.15.46-.2.9-.21 1.3v.07c0 1.07.4 1.82.4 1.82.8 1.69 2.34 2.2 2.34 2.2.7.3 1.4.31 1.4.31.12.02 4.4 0 5.54 0 .05 0 .08-.05.08-.05v-.06c0-.03-.03-.05-.03-.05zM9.06 3.19a3.42 3.42 0 00-2.57 3.15v.41c.03.6.16 1.05.16 1.05.66 2.9 3.86 7.65 4.55 8.65.05.05.1.03.1.03a.1.1 0 00.06-.1c1.06-10.6-1.11-13.42-1.11-13.42-.32.02-1.19.23-1.19.23zm8.299 2.27s-.49-1.8-2.44-2.28c0 0-.57-.14-1.17-.22 0 0-2.18 2.81-1.12 13.43.01.07.06.08.06.08.07.03.1-.03.1-.03.72-1.03 3.9-5.76 4.55-8.64 0 0 .36-1.4.02-2.34zm-2.92 13.07s-.07 0-.09.05c0 0-.01.07.03.1.7.51 2.85 2 3.88 2.3 0 0 .16.05.43.06h.14c.69-.02 1.9-.37 3-2.26l-7.4-.25zm7.83-8.41c.14-2.06-1.94-3.97-1.94-3.98 0 0-3.85 4.66-6.67 10.8 0 0-.03.08.02.13l.04.01h.06c1.06-.53 5.46-2.77 7.28-4.54 0 0 1.15-.93 1.21-2.42zm1.52 2.14s-6.28 3.37-9.52 5.55c0 0-.05.04-.03.11 0 0 .03.06.07.06 1.16 0 5.56 0 5.67-.02 0 0 .57-.02 1.27-.29 0 0 1.56-.5 2.37-2.27 0 0 .73-1.45.17-3.14z"/></svg>',
    asus:'<svg viewBox="-3 -3 30 30"><path fill="#000" d="M-4 -4h32v32h-32z"/><path fill="#fff" d="M23.904 10.788V9.522h-4.656c-.972 0-1.41.6-1.482 1.182v.018-1.2h-1.368v1.266h1.362zm-6.144.456l-1.368-.078v1.458c0 .456-.228.594-1.02.594H14.28c-.654 0-.93-.186-.93-.594v-1.596l-1.386-.102v1.812h-.03c-.078-.528-.276-1.14-1.596-1.23L6 11.22c0 .666.474 1.062 1.218 1.14l3.024.306c.24.018.414.09.414.288 0 .216-.18.24-.456.24H5.946V11.22l-1.386-.09v3.348h5.646c1.26 0 1.662-.654 1.722-1.2h.03c.156.864.912 1.2 2.19 1.2h1.41c1.494 0 2.202-.456 2.202-1.524zm4.398.258l-4.338-.258c0 .666.438 1.11 1.182 1.17l3.09.24c.24.018.384.078.384.276 0 .186-.168.258-.516.258h-4.212v1.29h4.302c1.356 0 1.95-.474 1.95-1.554 0-.972-.534-1.338-1.842-1.422zm-10.194-1.98h1.386v1.266h-1.386zM3.798 11.07l-1.506-.15L0 14.478h1.686zm7.914-1.548h-4.23c-.984 0-1.416.612-1.518 1.2v-1.2H3.618c-.33 0-.486.102-.642.33l-.648.936h9.384Z"/></svg>',
    sony:'<svg viewBox="-3 -3 30 30"><path fill="#000" d="M-4 -4h32v32h-32z"/><path fill="#fff" d="M8.5505 9.8881c.921 0 1.6574.2303 2.2209.7423.3848.3485.5999.8454.5939 1.3665a1.9081 1.9081 0 0 1-.5939 1.3726c-.5272.4848-1.3483.7423-2.221.7423-.8725 0-1.6785-.2575-2.2148-.7423-.3908-.3485-.609-.8484-.603-1.3726 0-.518.2182-1.015.603-1.3665.5-.4545 1.3847-.7423 2.2149-.7423zm.003 3.6692c.4606 0 .8878-.1606 1.1878-.4575.2999-.2999.4332-.6605.4332-1.1029 0-.4242-.1484-.821-.4333-1.1029-.2938-.2908-.7332-.4545-1.1877-.4545s-.8938.1637-1.1907.4545c-.2848.2818-.4333.6787-.4333 1.103-.006.409.1485.806.4333 1.1029.2969.2939.7332.4575 1.1907.4575zm-4.8418-1.9665c.1605.0424.315.094.4666.1636a1.352 1.352 0 0 1 .3787.2576c.197.206.309.4817.306.7665a.9643.9643 0 0 1-.3787.7788 2.0662 2.0662 0 0 1-.709.3485 3.7231 3.7231 0 0 1-1.1938.1697c-.352 0-.5467-.0406-.8138-.0962l-.077-.016c-.294-.0666-.5817-.1575-.8575-.2787a.0695.0695 0 0 0-.0424-.0121c-.0454 0-.0818.0394-.0818.0848v.203H.1212v-1.4786h.5242a.7559.7559 0 0 0 .1363.418c.2121.2607.4394.3607.6575.4395.3666.1212.7514.1848 1.1362.1969.5526 0 .8756-.134.9455-.163l.009-.0037.0062-.0023c.0616-.0226.3119-.1143.3119-.3916 0-.2743-.2338-.334-.387-.373l-.022-.0058c-.1708-.046-.562-.0872-.9897-.1323l-.1526-.016c-.4848-.0515-.9696-.1273-1.1968-.1758-.4977-.1097-.6942-.2917-.816-.4045l-.0082-.0076A1.0192 1.0192 0 0 1 0 11.1608c0-.497.3394-.797.7575-.9817.4454-.2.9756-.288 1.4392-.288.8211.0031 1.4877.2697 1.727.394.097.0515.1455-.0121.1455-.0606v-.1484h.5272v1.2876h-.4727a.9056.9056 0 0 0-.2939-.4909 1.289 1.289 0 0 0-.297-.1787c-.3968-.1667-.821-.2515-1.2513-.2455-.4423 0-.8665.085-1.0786.2153-.1333.0818-.2.1848-.2.306 0 .1727.1454.2424.2182.2636.1967.0597.6328.103.972.1369.0736.0073.1426.0142.2036.0206.3272.0334 1.012.1243 1.315.2zm18.1673-.9966v-.4787H24v.4696h-.4757c-.1727 0-.2424.0334-.3727.1788l-1.4271 1.63a.098.098 0 0 0-.0182.0698v.7423a1.106 1.106 0 0 0 .0121.103.1496.1496 0 0 0 .1.0909.9368.9368 0 0 0 .1303.009h.4848v.4698h-2.5724v-.4697h.4606a.9343.9343 0 0 0 .1302-.0091.1627.1627 0 0 0 .1031-.091.5626.5626 0 0 0 .009-.1v-.7422c0-.0242 0-.0242-.0333-.0636a606.7592 606.7592 0 0 0-1.4119-1.6028c-.0758-.0788-.2061-.2061-.406-.2061h-.4576v-.4696h2.5876v.4696h-.3121c-.0697 0-.1182.0697-.0576.1455 0 0 .8696 1.0392.8787 1.0513.0091.0122.0152.0122.0273.003.0121-.009.8938-1.0453.8999-1.0543a.0912.0912 0 0 0-.0182-.1273.1095.1095 0 0 0-.0606-.0182zm-6.284-.0031h.4848c.2212 0 .2606.0848.2636.2909l.0273 1.5664-2.5815-2.324H11.944v.4697h.412c.297 0 .3182.1636.3182.309v2.2138c.0004.1285.0009.295-.1818.295h-.506v.4667h2.1634v-.4697h-.5273c-.212 0-.2211-.097-.2242-.303v-1.8816l2.9724 2.6511h.7575l-.0394-2.9966c.003-.218.0182-.2908.2424-.2908h.4726v-.4697H15.595Z"/></svg>',
    zte:'<svg viewBox="-1248.53 1641.95 500 500"><path fill="#008ed3" d="M-1249.53 1640.95h502v502h-502z"/><path fill="#fff" d="m -1187.0303,1988.4104 c -4.1857,-0.543 -8.0074,-3.1921 -9.9568,-6.9017 -1.8771,-3.5722 -2.0572,-7.9181 -0.4756,-11.4751 0.2812,-0.6323 13.6608,-21.7944 29.7326,-47.0269 16.0717,-25.2326 35.1514,-55.1887 42.3993,-66.5692 7.2479,-11.3806 13.4021,-21.2434 13.6759,-21.9175 1.0131,-2.4939 0.7876,-5.5751 -0.5833,-7.9712 -0.734,-1.283 -2.5088,-3.0179 -3.7186,-3.6351 -2.1708,-1.1075 -0.8924,-1.0669 -33.6853,-1.0708 -33.9475,0 -31.9307,0.081 -35.1147,-1.4882 -5.5738,-2.7477 -8.5309,-9.4933 -6.7773,-15.4603 0.9809,-3.3376 3.7642,-6.6994 6.7702,-8.1773 3.1253,-1.5365 -1.6514,-1.4246 58.25,-1.3644 l 53.8831,0.054 1.3586,0.4647 c 4.0504,1.3856 7.3628,4.7377 8.6283,8.7316 0.3718,1.1736 0.4635,1.9593 0.4632,3.9712 -5e-4,2.7393 -0.4123,4.47 -1.517,6.3748 -0.3,0.5173 -19.5425,30.7556 -42.7611,67.1962 -23.2186,36.4406 -42.398,66.6675 -42.6208,67.1707 -0.5261,1.1884 -0.7067,3.8029 -0.3644,5.2738 0.6515,2.7989 2.5715,5.1706 5.2031,6.4274 l 1.5922,0.7604 34.5909,0.1079 c 38.6504,0.1207 35.3844,-0.016 38.6666,1.6151 2.0755,1.0312 4.4017,3.3271 5.4966,5.4249 3.2354,6.199 1.4029,13.5379 -4.3392,17.3785 -1.77,1.1839 -3.5133,1.8245 -5.7556,2.1151 -1.9326,0.2505 -111.1076,0.2418 -113.0409,-0.01 z m 285.72356,-0.087 c -1.70921,-0.3118 -4.16915,-1.3993 -5.54932,-2.4531 -1.41865,-1.0832 -3.01171,-3.0304 -3.8017,-4.6468 -1.47631,-3.0208 -1.3582,5.1429 -1.29899,-89.7867 l 0.0535,-85.788 0.57036,-1.5629 c 0.71076,-1.9475 2.15572,-4.0869 3.68972,-5.4629 1.40901,-1.264 4.44832,-2.7884 6.17649,-3.098 0.85054,-0.1523 15.40146,-0.2221 46.3142,-0.2221 44.20311,0 45.10521,0.01 46.68839,0.4129 2.44578,0.6255 3.95398,1.5195 5.98858,3.55 1.36932,1.3666 1.96627,2.1521 2.54762,3.3524 1.53797,3.1752 1.78625,6.8619 0.6834,10.1473 -0.702,2.0912 -1.36957,3.2079 -2.88821,4.8313 -1.58088,1.69 -3.36815,2.8571 -5.47529,3.5755 l -1.67207,0.5701 -31.03777,0.1066 c -29.39928,0.1009 -31.09844,0.1268 -32.18731,0.4904 -4.61466,1.541 -8.25569,5.3698 -9.29359,9.7728 -0.46669,1.9798 -0.46991,34.1174 -0.004,36.0953 1.12008,4.7511 4.98502,8.6262 9.84261,9.8686 1.55939,0.3988 2.42042,0.4123 26.60689,0.4158 27.92647,0 26.53934,-0.066 29.69096,1.4882 3.17881,1.567 5.75873,4.6766 6.8257,8.2271 0.60476,2.0123 0.51506,5.5965 -0.19355,7.7333 -1.28926,3.8878 -4.5832,7.1889 -8.50616,8.5245 l -1.35856,0.4626 -26.12606,0.1046 -26.12607,0.1046 -1.8012,0.6449 c -3.53092,1.2641 -6.19649,3.5674 -7.71977,6.6704 -1.50891,3.0739 -1.45198,2.2498 -1.45198,21.0159 0,15.9782 0.021,16.9343 0.40435,18.4333 1.21701,4.7585 4.75202,8.2796 9.73256,9.6945 1.15873,0.3291 3.4782,0.3522 30.51525,0.3031 20.89187,-0.038 29.79356,0.015 31.12246,0.1843 5.83217,0.7436 10.35058,4.87 11.50002,10.5023 0.41445,2.0309 0.41487,3.3196 0.002,5.3198 -0.98744,4.7806 -4.26895,8.4636 -8.95741,10.0534 l -1.68846,0.5725 -45.14584,0.035 c -36.81292,0.029 -45.4275,-0.016 -46.67184,-0.2431 z m -88.45218,-0.041 c -1.14474,-0.1914 -3.3112,-0.9873 -4.59819,-1.6893 -1.79258,-0.9779 -4.7057,-3.8883 -5.69589,-5.6907 -0.4105,-0.7472 -0.9663,-2.0169 -1.2352,-2.8216 l -0.4887,-1.463 -0.1085,-71.7945 c -0.099,-65.3543 -0.1387,-71.8912 -0.4464,-72.8732 -1.4898,-4.7545 -4.3824,-7.8289 -8.8525,-9.4085 l -1.6701,-0.5902 -14.2125,-0.1131 c -13.002,-0.1036 -14.3105,-0.1456 -15.3622,-0.4938 -4.715,-1.561 -8.171,-5.2682 -9.2026,-9.8713 -0.3231,-1.4419 -0.2649,-4.7864 0.1088,-6.2424 1.0741,-4.186 4.2034,-7.5953 8.4668,-9.2244 l 1.5676,-0.599 53.61066,-0.06 c 37.82095,-0.042 54.01081,0.01 54.96924,0.1672 1.82948,0.3053 4.82051,1.7855 6.31275,3.1239 1.56815,1.4065 3.09951,3.7296 3.73229,5.6618 0.43967,1.3426 0.50935,1.9458 0.50599,4.3787 -0.003,2.4149 -0.0738,3.0174 -0.48865,4.1802 -1.39826,3.9187 -4.61748,7.0678 -8.59932,8.412 -1.33044,0.4491 -1.65267,0.4611 -15.57113,0.5779 -15.81764,0.1328 -14.94186,0.053 -17.95961,1.6305 -2.99448,1.5652 -5.43257,4.54 -6.6268,8.0858 -0.23311,0.6921 -0.30001,13.1986 -0.38857,72.6305 -0.10153,68.1469 -0.12595,71.8581 -0.48034,73.0485 -1.62419,5.4554 -5.6152,9.4626 -10.72605,10.7698 -1.5239,0.3897 -4.98648,0.5311 -6.56088,0.2678 z"/></svg>',
    tecno:'<svg viewBox="-18.81 -78.23 186.19 186.19"><path fill="#0064fe" d="M-19.81 -79.23h188.19v188.19h-188.19z"/><path fill="#fff" d="M109.57-.04H87.88v29.79h7.91V3.97h8.97c2.14 0 3.9 1.75 3.9 3.9v21.88h7.91V6.95c0-3.84-3.15-6.99-6.99-6.99zm32.2 0h-14.7c-3.84 0-6.99 3.15-6.99 6.99v15.81c0 3.84 3.15 6.99 6.99 6.99h14.7c3.85 0 6.99-3.15 6.99-6.99V6.95c0-3.84-3.15-6.99-7-6.99zm-4.81 4.01c2.14 0 3.9 1.75 3.9 3.9v13.98c0 2.14-1.75 3.9-3.9 3.9h-5.07c-2.14 0-3.9-1.75-3.9-3.9V7.87c0-2.14 1.75-3.9 3.9-3.9zM39-.04l17.42 0v4.01H43.81c-2.14 0-3.89 1.75-3.89 3.9v.76c0 2.14 1.75 3.9 3.89 3.9h12.61v4.01h-16.5v5.31c0 2.14 1.75 3.9 3.89 3.9h12.61v4.01H39c-3.84 0-6.99-3.15-6.99-6.99V6.95C32.01 3.11 35.16-.04 39-.04zm27.94 0h17.42v4.01H71.75c-2.14 0-3.9 1.75-3.9 3.9v13.98c0 2.14 1.75 3.9 3.9 3.9h12.61v4.01H66.94c-3.85 0-6.99-3.15-6.99-6.99V6.95c0-3.84 3.14-6.99 6.99-6.99zM28.48-.04H-.19v4.01h10.39v25.78h7.91V7.87c0-2.14 1.75-3.89 3.89-3.9h6.5z"/></svg>',
    nokia:'<svg viewBox="-3 -3 30 30"><path fill="#005aff" d="M-4 -4h32v32h-32z"/><path fill="#fff" d="M16.59 9.348v5.304h.796V9.348Zm-8.497-.09c-1.55 0-2.752 1.127-2.752 2.742 0 1.687 1.202 2.742 2.752 2.742 1.55 0 2.754-1.055 2.751-2.742a2.72 2.72 0 0 0-2.751-2.742ZM10.05 12c0 1.195-.876 1.987-1.957 1.987-1.082 0-1.958-.792-1.958-1.987 0-1.174.876-1.987 1.958-1.987 1.08 0 1.957.813 1.957 1.987zM0 9.176v5.476h.812v-3.619l4.218 3.79v-1.135zM11.442 12l2.952 2.652h1.184L12.622 12l2.956-2.652h-1.184ZM24 14.652h-.875l-.64-1.175h-2.898l-.64 1.175h-.875l1.06-1.958h2.937l-1.465-2.72.432-.798Z"/></svg>',
    meizu:'<svg viewBox="-8 -8 40 40"><path fill="#ff4132" d="M-9 -9h42v42h-42z"/><path fill="#fff" d="M20.045 18.818h3.546A.41.41 0 0 0 24 18.41v-3.545a.41.41 0 0 0-.41-.41h-3.545a.41.41 0 0 0-.409.41v3.545c0 .226.184.41.41.41zM13.8 12.11a.095.095 0 0 1-.163-.068V5.591a.41.41 0 0 0-.409-.41H10.59a.545.545 0 0 0-.385.16L.16 15.387a.545.545 0 0 0-.16.385v2.638c0 .226.183.41.41.41h2.637a.547.547 0 0 0 .385-.16l6.769-6.769a.096.096 0 0 1 .163.068v6.451c0 .226.183.41.409.41h2.638a.547.547 0 0 0 .385-.16L23.84 8.613A.545.545 0 0 0 24 8.23V5.59a.41.41 0 0 0-.41-.41h-2.637a.546.546 0 0 0-.386.16z"/></svg>',
    xiaomi:'<svg viewBox="0 0 24 24"><path fill="#ff6900" d="M0 0h999v999H0z"/><path fill="#fff" d="M4 6h16v12H4z"/><path fill="#ff6900" d="M12 0C8.016 0 4.756.255 2.493 2.516.23 4.776 0 8.033 0 12.012c0 3.98.23 7.235 2.494 9.497C4.757 23.77 8.017 24 12 24c3.983 0 7.243-.23 9.506-2.491C23.77 19.247 24 15.99 24 12.012c0-3.984-.233-7.243-2.502-9.504C19.234.252 15.978 0 12 0zM4.906 7.405h5.624c1.47 0 3.007.068 3.764.827.746.746.827 2.233.83 3.676v4.54a.15.15 0 0 1-.152.147h-1.947a.15.15 0 0 1-.152-.148V11.83c-.002-.806-.048-1.634-.464-2.051-.358-.36-1.026-.441-1.72-.458H7.158a.15.15 0 0 0-.151.147v6.98a.15.15 0 0 1-.152.148H4.906a.15.15 0 0 1-.15-.148V7.554a.15.15 0 0 1 .15-.149zm12.131 0h1.949a.15.15 0 0 1 .15.15v8.892a.15.15 0 0 1-.15.148h-1.949a.15.15 0 0 1-.151-.148V7.554a.15.15 0 0 1 .151-.149zM8.92 10.948h2.046c.083 0 .15.066.15.147v5.352a.15.15 0 0 1-.15.148H8.92a.15.15 0 0 1-.152-.148v-5.352a.15.15 0 0 1 .152-.147Z"/></svg>',
    oneplus:'<svg viewBox="-9.9 -6.1 40 40"><path fill="#f50514" d="M-11-8h44v44h-44z"/><path fill="#fff" d="M0 3.74V24h20.26V12.428h-2.256v9.317H2.254V5.995h9.318V3.742zM18.004 0v3.74h-3.758v2.256h3.758v3.758h2.255V5.996H24V3.74h-3.758V0zm-6.45 18.756V8.862H9.562c0 .682-.228 1.189-.577 1.504-.367.297-.91.437-1.556.437h-.245v1.625h2.133v6.31h2.237z"/></svg>',
    google:'<svg viewBox="0 0 24 24"><path fill="#fff" d="M0 0h999v999H0z"/><image href="data:image/webp;base64,UklGRtoMAABXRUJQVlA4WAoAAAAQAAAAUwAAUwAAQUxQSKoFAAAB8LVtm2nbtm3v6P3ii6pm2za6bdu27d6Pmu3Wuptt27bdqm2bOb743oOSW4rIKUXEBGCQIQLAJu/+5b/ueGn60sS8bsnkp2869QcHjwAgMaCDGgC89R93zmR5b9wVP98TgIa2KYC9D3uJQ7Pl7D7EPZtlkuw9/qedAA1tUgE+f/Naksmc5Z7NSC47/y2ASltEga8+TTJl1ndLpF1zKKDtUODDj5HZnAN2I9P/t0OQwYliy3NJy2ylkfN+DuigguDz05iNrU3k9VshDkYhp5GJbfbEKR9EHIRi87tomS1P7P0UoV7EPqPZY/uz8/gQakUcOpeJXezxjGqKty6ksYuJxyKgruKABTR2MfFYKOoGbDuNxuqezVIyy14h8RhEqSM67HEmVs4ps6GlXJB4DKKgbsQ5TKzqiSTXTnv69muuu/WpqetIunmDxKMRBXUV32JiTTeSL5702V1Hou/I3b501uskrZ8nHo0oqBvCdotyrmHksn+/E0NFVVUAQD94yRp6JumJRyEKKiuuo7HcjWvO3AVA1CDoK0EjgH0uJY2eeBSioLLiszSWZ/Lu/QENKBVV4OOjmRKPRBRUljBirOcyY+/PQAyoGhQbXUUegSioHfFzGouN8z+IEFBdgTOORxTUFhkx0XORcfr+GIZBigAB9SO+S2Np5ow9EDHgEDDAIM97keelByOiw4r3MLPQjZ9GRLcuYCoxnoph6LJgg7nMBeZvjFDpVMTnmFnCj0PRsf95KjDeBUW3RUczF2S+X7qGPYzezPgMAupKa4Ev09g88Y+Ildp8DFMBe3sh1AjY+Yknn3iyhY899U3gmpLMl0RQZz+29VzgWeZmif9BrLRPz5K1cJ3diVFTy35UL9PZwsyXZZvF9GbOd0M75Zyx4T5rC5y9XRA6tnS7g4zNnYs2g3Rszd5v86I5G3aMtIPfzqKFm3aObz8o0QuWbN69d+y1pqi3C0LX3rb1ogI63wXtmB0yagpzs8QfIHbKuXxnPFP2z87N3RTXMDUzPgeptPe61Es1c0nmawHHljjX7YZQZ3+203gv8BVaMyb+AbGGYOPv/+D7Pyj/0Q9upDVLPBvYw+jNjC+K1BjgOUwlf4LoGOZmzPwQtIrEuqOmMDfL/BgizvFUYLy/Ul2V9zKzsXPVNoj4Iq2AmR+HtgbnMTUzPi8i2Gg+vcD89eEq7QiyzXL3ZsnPRITiEk8FNJ6EYe2IOIuJzY2fgULxQeYSN/8EYhsUB/eyN3PO2xACSHjFrYDZF+4BHZzosBeZ2Tz5ZVAAET9kETPHb484KIk4l8bCzE/2ERkxyXMJjaN3xLDBBMUxTCzMPmG4YGjEL2hFNE55OzQMQIETmVia+DfEPhKGv+FWROOqnwFRKgXFJlczsdR90RYifaD4NCswkzfsA8RQJqrAp8fRWJx4NCLeVHEtrYxuXHniVoBEDdJPRKMCeMt1pLE453mbirxZCNss8FxGGjnvzLdgqKiqCoZu/KVbjJ5ZnvgrKBoqvsJUg24knz7ukzsNQ9+49bt+e90sksaKxmdUpQkizmSvBumJJFdPevL2G6+//amJy0kym7OiW+9gBDQWjQ8zVSHdUmZDT+asm/hXRBQG2WI8rc5Qz2aWzLKzeuKNUBQr9pxNq9ZC4ysbBCmD4tCFtK4YZ+yMgJqKg2cydcO44CAo6kbs/hpTFxLnHwpFbcVmdzDn1iVO3B8R9QNwLJnalTPv2waKQYrgI2Pp1h5P5AkBigFHbHSmMed2eCJHfxwSMHAF3nk3mc0HlhO59Mj1oWijKPD5x0mm7ANwM3LFf3cDFC0NAnzqpnUkk+UanpORnHzMbkAUtFcF2Ofw5zk0W87ezz2bOUkuueFr6wMa0G4NAA78041TMssXPXnWl7YGEAPaHyIAbPD2n5xxxxuzV2V6WjV79L1n//Xj2wOAqqA6VlA4IAoHAABQIQCdASpUAFQAPj0YikMiIaKYe14cKAPEtgBc6QCsfxd/Afi17NFV/qn3l/c7/TdVPHP9u9MbmH/hfcl8HP477H/MA/Tr/N/2HsN+Yj+a/2z/l/6fsJegB/Nv7z6R3sDegT+xfpW/tV8DP7O/tR8BX8u/t//w6wDGSeRAraB9wsdjKZJHJehM+n7ne+qvYA/VLq5fsB7Cv7ODNTm59N7xSs8W9IAsstdben1QmL6Zz2E9sJSOM2bHf+rQt2vueEkWYfbibmiZqva3lg+uN/XoGdH2ZicN6C3ugjoF5dBv+sCBv8NUA+XDBXfYgiV8A4hAjL6FbHqcxeeD04LW/nVC74bG4Hi3mO8yizwlwp2EFLHIYAD8e//jx//8OB7/9/nG2He0NYQQtSupT7w8qtbLKAAPzfwdNstXaF4wTZEvnkHBqMieu68I+Apt80LGo8PO6bwn1fR1xtXUzEVfl0nSSyA77o0RIRNnyoZjXOc8HkAlrl4rwtTINR30/VW9bI4/C7CjlpuJvB+WziDNQ5z+FeMbTJu/CTsU1JIs83g3ijMpjhrXMaKoiKccNSIWRlTZvEQFqWeKCu7eJWf1yWM5BAD/sluRf/F8dPtqgFlnLHAw7WYR6i/yBu6eGYUlM+SX7EdDXvQV1lIV6AB5osffXPq+boxiEprcTO52AQwSuNVVAIm5MVAcEfWXGXV6b6+TvwtjbqgQLADQ8WIEt+QE/UPVVxrgObvdOivyFVmU5fFw11t59/aHsFwECDLglzMxrJDKSi46j9jeZb7h16dLU9rHXzwjpxpuTJNVt/HxsCXPXU9ct0XUgoKWGY+PKf1gihyuhn3rZcHxkOiQB5wQny/EUcAQpOIKUuzeC7QuwT5NNF8r3F1ioGi9DuEMwphNQyjng4lHasRqdeW1ci6a+aHKtRZwK6Hd1Vj1qtaaS2Jy+QRpI4KLaeGJSx8QAi+1BWMQ7L6fWkcgCqrUdBUlm841Rnn4ZIUwluAUTa9x29Dpt5WupU8kTSXGj/GzpMA3HTPXNy2crDWMRfylwELXzc9zNeTfw3xeW1YYUEj8A2Cn1Xd3XCXeC7gk2rHXivQCV9silzkTOnJwT/DNMfdbit7EFfeqqjBsxwA9Pz5dLRibJhAeAhEeJd//4PeP9fPGD+HJZ/hI5ft23TjsPa+/Q3L35OGvzkXFRAO8GjcBa7f/4Wlteqg5dk1Tf0otlyhdVu11UW8u8wnirvjyT3RbiR9qnMY2OsIZXG2vH6WwtlEiTsnOK55tAAE1aaPqgJRjEoWiikb75TfUBz7+iZ/8qSDax+NxLGyzIdfunWKAnMMM8djm/BlbbxT4Tcbw/6DwNjXTKvcgj7dE+ujuAw00rDS+IkBviJfW/8KUg0T9hSSGK8DpCqsPUpC0Ug9QkpWIDGQBswpAi8IPeXaLatjRbJYWwR3p1XVYzytdHaMLWzT3Qdr5za4dFB8MPwof09m8DXLH+r5Fq51Hy5LscbG9JsS1Hwh99wyBkHupnowITMhLgNj69v1DQXs/OmU8YhP7BGAGBVW/jAn9NeSQcUdyFxWeaX64xZXF6Ccvhb8PI36yZ9itfp7/yfnMzVvclI2PMBT106UZjlIraj7XGnaPSmUMPYCWV1533v2b64kcGQwUneRF9x3qWjfZ1x4kjo0vOLTvB8yo1Fq4NH0AMwVHAv1xQ0Zi2EZRNnFTuxdFvrCHkoLlC6/DBNfQOT4tMol8XNXikJu1+WiuUSJwFcXd2xhm+k6cYi++lY0Pf8Pcp8k0VYAUZaWfd8Gx8rjwvLqeoyX4VckA/BjQ0j85fKdH51q69jQ50WtDL3fHK2o2SRQ6PWmCnzqkjAdr2ShcH/+xFi0qZHX4JFsmPBlwBe5964suySiC8kuHfzpZ2oycu2A5sv6vqno4c71CZSxpKdO8th5Z1Wdj1WRJmd0qpIa1glca59/QO42KAgj3SM+qMv5SrawQZiSp3sQcq/1p/DZ2052+B2V+R2T1D6BwFCPN/XA/mZql9QrDY3dOoQh3JQtQNmo6x8szotL93t/cI6GyDdEpxHuCieOnuuy2cg8mHMs8M1/T7ZRDNROstHsKZf8tZ7y4D4wZiIaX3dZbN6SiPS2CzoEOEa9PKHQT7/R3PLsTda3p0taxlRLXADwymjQaCet5sjtkqCPXKKTpEkL/wG4////tpaKkTfhsXA+8RwCf9JP3oK02wQg+B2AXHyRsuqnUbNnMVzfaJRwkj/oD8rFypmHPEQcYbpT1hCWj4O9RtTx0V5OEs9iPC4O+NYI5nFv2Rcfbdy3EMhwvW28vl4QdZkF5nYd1E9avelBGsfSz4DJjq7Yv0AmrCK5qGrIgYUjnwdA+7F/9nx//+DseT8YvMvYWPkwveo3qQ9ugYhUbGgqAAAAAAA==" x="4.5" y="4.5" width="15" height="15"/></svg>',
    motorola:'<svg viewBox="-1.5 -1.5 27 27"><path fill="#005daa" d="M-2-2h30v30H-2z"/><path fill="#fff" d="M4 3h16v15.5H4z"/><path fill="#005daa" d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12C24.002 5.375 18.632.002 12.007 0H12zm7.327 18.065s-.581-2.627-1.528-4.197c-.514-.857-1.308-1.553-2.368-1.532-.745 0-1.399.423-2.2 1.553-.469.77-.882 1.573-1.235 2.403 0 0-.29-.675-.63-1.343a8.038 8.038 0 0 0-.605-1.049c-.804-1.13-1.455-1.539-2.2-1.553-1.049-.021-1.854.675-2.364 1.528-.948 1.574-1.528 4.197-1.528 4.197h-.864l4.606-15.12 3.56 11.804.024.021.024-.021 3.56-11.804 4.61 15.113h-.862z"/><path fill="none" stroke="#005daa" stroke-width="4" d="M-1.5-1.5h27v27h-27z"/></svg>',
    realme:'<svg viewBox="0 0 512 512"><path fill="#ffc916" d="M0 0h999v999H0z"/><path d="M145 99h136a85 85 0 0 1 11 170h-44l119 144h-32L219 281v-36h62a61 61 0 0 0 0-122H145zM145 173h130v24H169v216h-24z"/></svg>',
    lenovo:'<svg viewBox="0 0 1024 1024"><path fill="#e1251b" d="M0 0h1024v1024H0z"/><path fill="#fff" d="M713.74 663.09h-240.3V260H366.25v500h347.49z"/></svg>',
    nubia:'<svg viewBox="16 23 368 368"><path fill="#e60122" d="M0 0h400v400H0z"/><path fill="#fff" fill-rule="evenodd" d="M141.6 238.7C141.2 238.6 138.4 238 137.2 237.8C129.6 236.4 122.5 227.2 122 218C121.7 213.6 121.9 180 122.2 179.5C122.6 178.6 122.7 178.6 128.5 178.6C135.9 178.6 134.9 175.7 135 197.6C135.1 216.9 135.1 216.3 135.9 219.5C136.9 223.7 137.5 224.5 140.8 226.1C143.6 227.5 150.9 227.7 153.9 226.5C154.4 226.3 155.1 226.1 155.6 225.9C161.2 224.3 166.9 219.4 167.9 215.3C168.9 211.7 168.9 210.7 169 194.8C169.1 178 169 179.2 170 178.8C171.3 178.2 181 178.5 181.6 179.1C182.2 179.6 182.4 236 181.8 237.1C181.5 237.8 181.4 237.8 175.6 237.8C168.6 237.8 169.1 238.1 169 234.4C168.9 233.2 168.9 232.2 168.9 232.2C168.6 231.6 167.8 231.8 165.8 233C161.8 235.4 155.4 237.7 152 237.9C151.3 238 150 238.2 149 238.3C147.3 238.6 142.4 238.9 141.6 238.7zM228.3 238.7C228.1 238.6 227.2 238.5 226.2 238.3C225.2 238.2 224.1 238 223.8 237.9C221.2 237.6 217.4 235.9 213.3 233.3C209.9 231 209.8 231 209.7 234.6C209.5 238 209.8 237.8 204.1 237.8C197.7 237.9 197 237.8 196.7 236.7C196.4 236 196.4 162.8 196.7 162.1C197 161 196.8 161.1 202.8 161C210.4 161 209.9 160.2 209.7 172.3C209.5 181.3 209.8 182.1 212.4 180.7C212.8 180.4 213.6 180.1 214.2 179.9C214.7 179.7 216 179.2 217 178.9C218.1 178.5 219.3 178.2 220 178.1C220.7 178 221.7 177.8 222.3 177.6C227.4 176.4 234.4 177.2 241.2 179.9C246.3 181.8 251.9 187.5 254.1 193C256.2 198 256.9 201.7 256.7 207.3C256.5 213.3 255.5 218.4 253.2 223.7C252.9 224.5 250.8 228.1 250.2 228.8C246.2 233.9 241.2 237.3 236.6 237.9C235.9 238 234.8 238.2 234 238.3C232.6 238.6 229.4 238.8 228.3 238.7zM314.4 238.5C314.2 238.5 313.6 238.4 312.9 238.3C312.3 238.2 311.2 238 310.4 237.9C305.2 237.3 299.2 233 296.7 228.1C292.2 219.1 296.8 207 305.8 204.1C306.1 203.9 306.8 203.7 307.2 203.5C308.4 202.8 312.5 201.5 314.2 201.2C314.8 201.1 315.7 200.8 316.3 200.6C316.9 200.3 317.9 200.1 318.5 200C319 199.9 320 199.7 320.5 199.5C321.1 199.4 322.3 199.1 323.1 198.9C328.4 197.7 330.5 197.1 331.6 196.5C331.9 196.3 332.6 196 333 195.8C337.7 193.9 339.1 189.8 336 187.3C333.5 185.3 325.3 184.4 320.4 185.5C319.8 185.6 318.6 185.9 317.6 186C315.5 186.3 313.5 186.8 311.7 187.3C310.9 187.5 309.8 187.8 309.2 187.9C308.7 188.1 307.8 188.3 307.3 188.5C306.9 188.7 306.1 189 305.7 189.1C305.3 189.2 304.5 189.4 304 189.6C302.1 190.2 301.8 189.8 302.1 186.3C302.2 185.5 302.3 184.2 302.4 183.3C302.5 181.4 302.7 180.8 303.1 180.4C303.4 180.1 308.4 178.4 310.3 178C310.8 177.9 311.7 177.7 312.2 177.5C312.8 177.4 314 177.2 315 177.1C316 177 317.3 176.8 317.9 176.6C320.2 176.1 322 176 328 176C333.9 176.1 334.7 176.2 336.1 176.7C336.4 176.8 337.3 177 338 177.1C338.7 177.2 339.4 177.3 339.5 177.4C339.6 177.4 340.4 177.7 341.2 178C344.3 179.1 347 181.1 348.7 183.5C349.5 184.7 349.7 185.2 350.3 187.1L350.8 188.6 350.8 212.6C350.8 239.9 350.9 237.2 349.8 237.6C349 237.9 339.1 237.9 338.5 237.6C337.7 237.1 337.7 238.1 337.7 221.5C337.7 207.6 337.7 206.5 337.5 206.2C337.1 205.5 336.6 205.5 334.5 206.1C333.6 206.4 332.4 206.7 331.7 206.9C331 207 330.1 207.3 329.6 207.5C329.2 207.6 328.3 207.9 327.8 208C327.2 208.1 326.1 208.3 325.4 208.6C324.7 208.8 323.1 209.2 321.8 209.6C318 210.6 314.5 212 312.2 213.5C309.9 215.1 307.8 218.6 308 220.6C308.1 221.2 308.8 223.3 309.3 224.2C309.8 225.3 311.7 226.9 313.5 227.8C315.5 228.8 324 228.7 327.5 227.5C331.6 226.3 332.5 226.9 331.3 229.8C331.1 230.5 330.9 231.1 330.9 231.2C330.9 231.5 329.9 234.4 329.5 235.1C328.9 236.2 325.2 237.6 322.1 237.9C321.3 238 320.1 238.1 319.3 238.3C318 238.5 315.2 238.7 314.4 238.5zM98.9 237.9C95.8 237.7 96.1 240.4 96.1 217C96 194.4 96 193.8 94.5 190.8C92.9 187.3 86.9 185.9 80.4 187.5C79.5 187.7 78.4 187.9 77.8 187.9C77.2 188 76.5 188.1 76.1 188.3C75.7 188.5 74.9 188.8 74.3 189C71.8 190 68.6 191.9 67.3 193.2C64.3 196.3 63.4 198.1 62.7 201.8C62.1 205.3 62.1 206.2 62 221.9C61.9 232.6 61.9 236.8 61.8 237C61.4 237.8 61.5 237.8 55.6 237.8C49.5 237.8 49.6 237.8 49.2 236.9C48.9 236.1 49 179.8 49.3 179.3C49.7 178.6 49.9 178.6 55.7 178.6C62.1 178.6 61.7 178.5 62 181C62.2 183.5 62.5 183.5 65.7 181.4C68.8 179.4 73.8 177.5 76.9 177.1C77.6 177 78.6 176.9 79.3 176.7C81.6 176.1 82.1 176.1 86.3 176C90.9 176 92 176.1 93.7 176.6C94.3 176.8 95.3 177.1 95.9 177.2C100.8 178 105.1 181.6 107.3 186.6C108 188.3 108.1 188.5 108.5 190.8L108.9 193.1 109 213.6C109 235.8 109 237 108.5 237.4C108 237.9 103.5 238.1 98.9 237.9zM271.7 237.8C270.3 237.7 269.9 237.5 269.6 236.9C269.3 236.4 269.2 180.6 269.5 179.8C269.9 178.5 270.2 178.4 276.6 178.4C282.5 178.4 282.6 178.4 283.1 179.4C283.4 180.2 283.5 236.1 283.1 236.9C282.6 237.8 277.2 238.2 271.7 237.8zM230.5 226.7C231.7 226.4 234.5 225.1 235.4 224.3C236.5 223.6 238.1 221.6 239.4 219.6C240.5 217.8 241.7 214.9 242.1 212.8C242.2 212.3 242.4 211.3 242.6 210.7C242.9 209.6 242.9 209.4 243 206.6C243 203.4 243 203 242.3 200.4C242.2 199.7 241.9 198.7 241.9 198.3C241.7 197.4 240.1 194.2 239.3 193.1C238.3 191.7 234.8 189.4 233.2 189.1C232.9 189 231.9 188.8 231.2 188.5C229.2 187.9 223.6 187.8 221.6 188.5C221 188.7 220 189 219.4 189.1C216.1 189.9 210.9 192.9 210.1 194.5C209.4 195.8 209.5 212.4 210.2 214.8C211.4 218.8 214.8 223 218.8 225.2C220.9 226.3 222.6 226.8 225.8 227C227.2 227.2 229.6 227 230.5 226.7zM270.4 170C269.5 169.6 269.4 169.3 269.4 165.6C269.4 160.6 268.8 161.1 276.4 161.1C284 161.1 283.3 160.6 283.3 165.7C283.3 170.6 284 170.2 276.4 170.2C271.3 170.3 270.8 170.2 270.4 170z"/></svg>',
    nothing:'<svg viewBox="0 0 24 24"><path fill="#000" d="M0 0h999v999H0z"/><path stroke="#fff" stroke-width="1.9" stroke-linecap="round" d="M8.2 6.3h0M15.8 6.3h0M8.2 9.15h0M10.1 9.15h0M15.8 9.15h0M8.2 12h0M12 12h0M15.8 12h0M8.2 14.85h0M13.9 14.85h0M15.8 14.85h0M8.2 17.7h0M15.8 17.7h0"/></svg>',
    evoker:'<svg viewBox="128.5 62.5 380 380"><path fill="#000" d="M0 0h640v640H0z"/><g fill="none" stroke="#fff"><rect x="260" y="194" width="117" height="117" rx="16" stroke-width="21"/><path stroke-width="21" stroke-linecap="round" d="M299.5 162v22m38 0v-22m-38 159v22m38 0v-22M228 233h22m-22 38h22m137-38h22m-22 38h22"/></g><path fill="#fff" d="M294 228h49v49h-49z"/></svg>'
  };
  function ekLogo(e){
    var k=(e.manufacturer||"").trim().toLowerCase().split(/\s+/)[0];   // "TECNO MOBILE LIMITED"
    if(k==="redmi"||k==="poco") k="xiaomi"; else if(k==="hmd") k="nokia";
    if(!k && e.root && e.root.kind==="hardware") k="evoker";
    return Object.prototype.hasOwnProperty.call(EK_LOGO,k)?EK_LOGO[k]:""; }
  function ekRowHtml(e){
    var sel=!!(ekSha && String(e.sha256_xml||"").toLowerCase()===ekSha);
    var mfr=(e.manufacturer||"").trim()||tr("ek_nomfr","no RKP brand");
    var logo=ekLogo(e);
    var bits=[], exp=String(e.expires_at||"").slice(0,10);
    if(e.dots) bits.push(e.dots);
    // the dots say it for a graded key; one that has none says it in words
    if(!e.dots||!ekUsable(e)) bits.push(tr("ek_s_"+e.status,String(e.status||"")));
    // "expired · 2026-09-02", not "expired · expires 2026-09-02"
    bits.push(e.status==="expired"?exp:(expIn(Date.parse(e.expires_at))||(tr("ek_exp","expires")+" "+exp)));
    return '<div class="appitem'+(sel?" on":"")+'" data-f="'+esc(e.filename)+'" data-h="'+esc(e.sha256_xml)+'">'
      +'<span class="appav'+(logo?' logo':'')+'" aria-hidden="true">'+(logo||KEY_SVG)+'</span>'
      +'<span class="an"><span class="n bits">'+ekBits([String(e.filename||"").replace(/\.xml$/i,""),mfr])+'</span>'
      +'<span class="p bits">'+ekBits(bits)+'</span></span>'
      +'<span class="cb">'+CHK2+'</span></div>';
  }
  function ekEmpty(msg){ if(ekListEl) ekListEl.innerHTML='<div class="card"><div class="empty" style="display:block">'+esc(msg)+'</div></div>'; }
  function ekRender(){
    if(!ekListEl) return;
    if(!ekEntries){ ekEmpty(ekState==="fail"?tr("ek_fail","Could not reach evoker.qzz.io"):tr("ek_load","Loading…")); return; }
    var all=!!(ekAllSw && ekAllSw.checked);
    var rows=ekEntries.filter(function(e){ return e && e.filename && (all||ekUsable(e)); });
    // usable first when everything is shown, in the chosen order within each group
    rows.sort(function(a,b){ return (ekUsable(b)?1:0)-(ekUsable(a)?1:0) || ekCmp(a,b); });
    if(!rows.length){ ekEmpty(tr("ek_none","No usable keys right now")); return; }
    ekListEl.innerHTML='<div class="card">'+rows.map(ekRowHtml).join("")+'</div>';
  }
  // the grade as dots, as custom_status in status_fetch.sh has it; none for a key the
  // site has not graded yet, which leaves the checks dimmed
  function ekDots(e){ return e.dots||(e.status==="strong"?"🟢🟢🟢":e.status==="valid"?"":"🔴🔴🔴"); }
  function ekApply(e){
    var nm=String(e.filename||"").replace(/\.xml$/i,""), dots=ekDots(e);
    var fn=String(e.filename||""), sha=String(e.sha256_xml||"").toLowerCase();
    var n=parseInt(e.xml_bytes,10)||0, url=EK_BASE+String(e.file||"");
    if(!/^[0-9a-f]{64}$/.test(sha)||!n||!/^keys\/[A-Za-z0-9._-]+\.xml$/.test(String(e.file||""))){
      toast(tr("ek_bad","That entry looks wrong, skipping it"),3500); return; }
    // Download to a temp file, prove it is the file the index describes (exact
    // size AND sha256), prove it parses as a keybox, and only then replace the
    // keybox in use: a truncated download must never overwrite a working key.
    var cmd="mkdir -p "+shq(AS+"/tmp")+"; "+dlPrefix()+dlToFile(url,EK_TMP)
      +'[ -s '+shq(EK_TMP)+' ] || { echo "ERR: download failed"; exit 0; }; '
      +'N=$(wc -c < '+shq(EK_TMP)+' 2>/dev/null | tr -d " "); '
      +'[ "$N" = "'+n+'" ] || { echo "ERR: short download"; rm -f '+shq(EK_TMP)+'; exit 0; }; '
      +shaOf(EK_TMP)
      +'[ -n "$H" ] || { echo "ERR: no sha256sum on this device"; rm -f '+shq(EK_TMP)+'; exit 0; }; '
      +'[ "$H" = "'+sha+'" ] || { echo "ERR: checksum mismatch"; rm -f '+shq(EK_TMP)+'; exit 0; }; '
      +'grep -qi -e Keybox -e AndroidAttestation '+shq(EK_TMP)+' || { echo "ERR: not a keybox"; rm -f '+shq(EK_TMP)+'; exit 0; }; '
      +'sh '+shq(STORE)+' set custom_keybox 1; mkdir -p '+shq(CFG)+' && cp -f '+shq(EK_TMP)+' '+shq(KEYBOX)+' && chmod 600 '+shq(KEYBOX)+' || { echo "ERR: install failed"; rm -f '+shq(EK_TMP)+'; exit 0; }; '
      +'rm -f '+shq(EK_TMP)+'; '
      +'sh '+shq(STORE)+' state-set keybox_name '+shq(fn)+'; '
      +'sh '+shq(STORE)+' state-set ek_name '+shq(nm)+'; sh '+shq(STORE)+' state-set status_last '+shq(dots)+'; '
      +kbAfterInstall()+'; sh '+shq(STORE)+' killpi; echo OK';
    applyExec(cmd, fn.replace(/\.xml$/i,""), 200, {
      ok:function(){
        ekSha=sha;
        // the key is in place: this IS a custom keybox now, so the card says so
        kbGen++; kbBusy=""; kbNext="";
        if(__lastS){ __lastS.kb="1|"; __lastS.custom_keybox="1"; __lastS.keybox_name=fn; __lastS.ek_name=nm; __lastS.status_last=dots; saveCache(__lastS); }
        heroKey(); renderChecks(dots); deferBg('sh "'+MOD+'/status_fetch.sh" webui');
        ckOn();
        kbReflect(fn); ekRender();
      },
      // failed: nothing was replaced, so the sheet keeps pointing at the key in use
      err:function(){ ekRender(); }
    });
  }
  var ekRowEl=document.getElementById("ekRow");
  if(ekRowEl) keyTap(ekRowEl,function(){
    closeM(kcModal); openM(ekModal); ekState=ekEntries?"ok":"load"; ekRender();
    ekFetch().then(function(arr){ if(arr){ ekEntries=arr; ekState="ok"; }
      else if(!ekEntries) ekState="fail";
      ekRender(); });
  });
  if(ekAllSw) ekAllSw.addEventListener("change",function(){ ekRender(); });
  if(ekListEl) ekListEl.addEventListener("click",function(ev){
    var it=ev.target&&ev.target.closest?ev.target.closest(".appitem[data-f]"):null; if(!it) return;
    // by checksum: the site lists different keys under one file name
    var fn=it.getAttribute("data-h"), ent=null;
    (ekEntries||[]).forEach(function(x){ if(x&&x.sha256_xml===fn) ent=x; });
    if(!ent) return;
    if(applyBusyToast()) return;                  // an apply is running: answer, never swallow
    if(!ekUsable(ent)&&ekConfirm!==fn){           // one stray tap can never install a dead key
      ekConfirm=fn; clearTimeout(ekConfirmT); ekConfirmT=setTimeout(function(){ ekConfirm=""; },4000);
      toast(tr("ek_risk","Revoked or expired, tap again to use it anyway"),4000); return; }
    ekConfirm=""; ekApply(ent);
  });
  var ekCloseBtn=document.getElementById("ekClose"); if(ekCloseBtn) ekCloseBtn.addEventListener("click",function(){ closeM(ekModal); });
  if(ekModal) ekModal.addEventListener("click",function(e){ if(e.target===ekModal) closeM(ekModal); });

  // ---- Manufacturer Matcher: the sheet behind the row ----
  // The module's own settings, read from and written to its config.
  var mmModal=document.getElementById("mmModal"), mmNowEl=document.getElementById("mmNowS");
  var mmMatchI=document.getElementById("mmMatch"), mmManI=document.getElementById("mmManual");
  var mmRecI=document.getElementById("mmRecycle");
  var mmHave=false, mmManLast="";
  // the same rule matcher_sync.sh enforces before a name reaches the config:
  // letters, digits, dot, underscore, space and hyphen, 48 characters at most
  function mmBrand(v){ return String(v||"").replace(/[^A-Za-z0-9._ -]/g,"").slice(0,48).trim(); }
  function mmNow(S){ S=S||__lastS||{};
    if(!mmNowEl) return;
    if(!mmOn(S)){ mmNowEl.textContent=tr("mm_now_off","Matching is off, your real manufacturer"); return; }
    var v=mmValue(S);
    if(!v){ mmNowEl.textContent=tr("mm_now_nokb","No RKP keybox, nothing to match"); return; }
    mmNowEl.textContent=v+" \u00b7 "+(mmBrand(S.mm_manufacturer||"")?tr("mm_now_forced","forced"):tr("mm_now_kb","from the keybox")); }
  function mmReflect(S){
    mmHave=String(S.mm||"")==="1";
    if(mmSwEl) mmSwEl.hidden=!mmHave;
    if(mmRowTap) mmRowTap.classList.toggle("none",!mmHave);   // greyed out, still a link to the module
    setToggle("rkp match manufacturer",mmOn(S)); mfrSub();
    if(mmMatchI) mmMatchI.checked=mmOn(S);
    mmManLast=mmBrand(S.mm_manufacturer||"");
    if(mmManI && document.activeElement!==mmManI) mmManI.value=mmManLast;
    if(mmRecI) mmRecI.checked=conf(S,"mm_recycle_auto")==="1";
    mmNow(S);
  }
  function mmOpen(){
    if(!mmHave){ openExternal(MM_URL); return; }
    mmReflect(__lastS||{}); openM(mmModal); }
  function mmManSave(){
    if(!mmManI) return;
    var raw=String(mmManI.value||"").trim(), v=mmBrand(raw);
    mmManI.value=v;
    if(v===mmManLast){ mmNow(); return; }        // a blur that changed nothing writes nothing
    mmManLast=v; mirror("mm_manufacturer",v); mmNow(); mfrSub();
    mmSync("manufacturer="+v,true);
    if(v!==raw) toast(tr("mm_man_bad","Letters, digits, dot, underscore, space and hyphen only"),3500);
    else toast(tr("mm_saved","Saved, Manufacturer Matcher reapplied"),2600);
  }
  if(mmMatchI) mmMatchI.addEventListener("change",function(e){ mmEnable(e.target.checked); });
  if(mmRecI) mmRecI.addEventListener("change",function(e){ mirror("mm_recycle_auto",e.target.checked?1:0);
    mmSync("recycle_auto="+(e.target.checked?"1":"0"),false);
    toast(tr("mm_saved","Saved, Manufacturer Matcher reapplied"),2600); });
  if(mmManI){
    mmManI.addEventListener("blur",mmManSave);
    mmManI.addEventListener("keydown",function(e){ if(e.key==="Enter") e.target.blur(); });
  }
  var mmCloseB=document.getElementById("mmClose"); if(mmCloseB) mmCloseB.addEventListener("click",function(){ closeM(mmModal); });
  var mmDoneB=document.getElementById("mmDone"); if(mmDoneB) mmDoneB.addEventListener("click",function(){ closeM(mmModal); });
  if(mmModal) mmModal.addEventListener("click",function(e){ if(e.target===mmModal) closeM(mmModal); });

  // import fingerprint (Advanced)
  var importRow=dkRow("import fingerprint pif json prop"); if(importRow) importRow.addEventListener("click",function(){ fmOpen("pif"); });

  // reset to defaults (Advanced)
  var rstModal=document.getElementById("rstModal");
  var resetRow=dkRow("reset defaults"); if(resetRow) resetRow.addEventListener("click",function(){ openM(rstModal); });
  document.getElementById("rstClose").addEventListener("click",function(){ closeM(rstModal); });
  document.getElementById("rstCancel").addEventListener("click",function(){ closeM(rstModal); });
  rstModal.addEventListener("click",function(e){ if(e.target===rstModal) closeM(rstModal); });
  document.getElementById("rstOk").addEventListener("click",function(){ var ok=document.getElementById("rstOk"); ok.disabled=true;
    ksuExec('sh '+shq(MOD+"/reset_defaults.sh")+' 2>&1').then(function(r){ closeM(rstModal); ok.disabled=false;
      if(r.errno===0&&/OK/.test(r.stdout||"")){ toast(tr("rst_done","Defaults restored, Action running"),2500); setTimeout(function(){ location.reload(); },1200); }
      else toast(tr("rst_fail","Reset failed, run reset_defaults.sh via root shell"),3500); }); });


  // ---- i18n: translate the UI labels; English keeps the mock text ----
  var AS_I={
    en:{t_reboot_apply:"Applied after a reboot",crt_t:"Clean ROM traces",crt_s:"Fewer traces: plain build name, tidy props",t_kb_deleted:"Keybox deleted",fm_s_name:"Name",fm_s_date:"Date",fm_s_size:"Size",fm_s_type:"Type",fm_all:"All files",u_min:"min",u_h:"h",v_auto:"auto",spoofing:"Spoofing",kb_auto:"Auto check",t_applied:"Applied ✅",t_applying:"Applying",t_back_kb:"Back to automatic keybox",t_back_fp:"Back to automatic fingerprint",t_applied_next:"Applied on next refresh",t_log_timeout:"Log collection timed out",t_kb_imported:"Keybox imported:",t_kb_selected:"Keybox selected:",ck_selk:"Selected keybox",t_no_apps:"No apps",fm_sel_fp:"Select fingerprint",fm_sel_kb:"Select keybox",wv_run:"Run",wv_running:"Running…",wv_tap_again:"Tap again",wv_perm:"PERMANENT and cannot be reverted. Tap again to confirm.",wv_installed:"L1 keybox installed. Reinstall Netflix to apply.",wv_failed:"Failed, see logs",wv_ok:"Widevine L1 keybox installed",wv_fail_toast:"Widevine fix failed",wv_unsup:"Not supported on this device",wv_unsup2:"KmInstallKeybox not present, this device is not supported",sec_auto:"Automatic",sec_set:"Settings",sec_comm:"Community & support",sec_fpsrc:"Fingerprint source",sec_media:"Media",sec_target:"Targeting",wv_t:"Widevine L1 fix",wv_s:"Qualcomm only · tap to restore L1",at_t:"Auto targeting",at_s:"Add newly installed apps to the target list automatically",ex_t:"Only Play Integrity apps",ex_s:"Drop apps that don't use Play Integrity (root managers, dev tools, some Google apps)",iv_title:"Check interval",iv_desc:"How often AlwaysStrong re-checks the keybox and fingerprint.",iv_min:"Minutes",done:"Done",cfg_mode:"Attestation mode",cfg_auto_s:"Let the keystore decide",cfg_gen_s:"Build the whole certificate chain",cfg_hack_s:"Patch only the leaf certificate",cfg_default:"Default",kbp_sel:"Select",add:"Add",pkg_desc:"Add a package that isn't listed, by its application id.",fm_title:"Select file",beta_t:"Beta fingerprints",beta_s:"Recommended: bluejay, cubs, tangorpro",patch_fill:"Fill from fingerprint",patch_desc:"The attested patch follows the fingerprint. Override a partition only if an app needs it.",spp_s2:"Set the system patch to the attested value",tgt_s:"Apps, mode, keybox & security patch",logs_s:"Save a diagnostic bundle",comm_s1:"Telegram channel · keyboxes & updates",comm_s2:"Telegram · news & support",coffee_t:"Buy me a coffee",coffee_s:"Support development",lang_title:"Language",auto:"Configuration",fp_t:"Fingerprint",fp_s:"Automatic Pixel Canary refresh",kb_t:"Keybox",kb_s:"Auto check, writes only if newer",status:"Keybox status",ind_t:"Status indicator",ind_s:"Show status prefix in description",rs_t:"Block ROM spoof",rs_s:"Disable PixelProps / pihooks engines",int_t:"Check every",donate:"Donate",ckbx:"Custom keybox",ck_t:"Custom keybox",ck_s:"Use your own keybox, auto-fetch off",ck_pick:"Select keybox file",ck_none:"No file selected",ck_have:"keybox.xml",ck_bad:"Not a valid keybox",ck_sel:"Selected keybox:",fm_new:"Newest",fm_old:"Oldest",fm_empty:"Empty folder",fm_cancel:"Cancel",pak:"Target apps",pak_t:"Target apps",pak_s:"Choose apps, mode & keybox",pak_search:"Search apps",pak_default:"Default keybox",pak_import:"Import keybox file…",pak_mode:"Mode",pak_auto:"Auto",pak_auto_s:"Let AlwaysStrong decide",pak_gen:"Generate",pak_gen_s:"Generate the full cert chain (!)",pak_hack:"Hack",pak_hack_s:"Hack the leaf cert (?)",pak_keybox:"Keybox",pak_apply:"Apply",pak_ok:"OK",logs:"Collect logs",logs_run:"Collecting…",logs_done:"Saved:",logs_fail:"Failed, run via root shell",logs_slow:"Still running, check /sdcard",tab_main:"Configuration",tab_adv:"Advanced",adv:"Advanced",spoofvars:"Spoof variables",pak_menu:"Menu",pak_selall:"Select all",pak_unnec:"Deselect unnecessary",pak_add_dlg:"Add custom package",pak_add_ph2:"package.name",pak_selall_done:"All apps selected",pak_unnec_done:"Deselected unnecessary apps",adv_note:"These are for edge cases. Leave them default unless an app needs it, the defaults are what pass STRONG.",theme:"Theme",th_sys:"System",th_light:"Light",th_dark:"Dark",ind_fetch:"Fetching status…",ind_ok:"Status indicator restored",ind_fail:"Status not fetched, no connection? The hourly check adds it back",spf_t:"Spoof system props",spf_s:"Turn off if a wallet/bank app fails",imp_t:"Import fingerprint",imp_s:"Load a pif.json or pif.prop file",hrm_t:"Hide ROM identity",hrm_s:"Also hides ROM version & fast-charge toggle",spp_t:"Spoof security patch",spp_s:"Also write the patch to the device props (Settings & apps); off keeps the real date",patch:"Security patch",psys_t:"System",pven_t:"Vendor",pboot_t:"Boot",patch_note:"Leave a field empty for the automatic latest date. Format YYYY-MM-DD.",patch_bad:"Use YYYY-MM-DD, or leave empty for automatic",getp_t:"Get security patch",getp_s:"Fill the fields from the active fingerprint",getp_ok:"Security patch set:",getp_none:"No patch in the active fingerprint, set one first",applied:"Applied, restarting Play Integrity",imp_run:"Importing…",imp_ok:"Fingerprint imported",imp_bad:"Import failed",imp_none:"Not a pif.json / pif.prop file",pak_add:"Add custom package",pak_add_ph:"com.example.app",pak_add_bad:"Enter a valid package name",rst:"Reset",rst_t:"Reset to defaults",rst_s:"Undo every toggle here and re-run Action",rst_dlg:"Reset to defaults?",rst_body:"All toggles, spoof variables, the check interval and custom packages go back to the fresh-install defaults, and the fetched fingerprint replaces an imported one. Your keybox and per-app keybox assignments are kept. Action then runs again.",rst_ok:"Reset",rst_done:"Defaults restored, Action running",rst_fail:"Reset failed, run reset_defaults.sh via root shell"},
    tr:{beta_fetching:"Parmak izleri alınıyor...",t_reboot_apply:"Yeniden başlatınca uygulanır",crt_t:"ROM izlerini temizle",crt_s:"İzleri azaltır: sade yapı adı, temiz prop'lar",t_kb_deleted:"Keybox silindi",fm_s_name:"Ad",fm_s_date:"Tarih",fm_s_size:"Boyut",fm_s_type:"Tür",fm_all:"Tüm dosyalar",u_min:"dk",u_h:"sa",v_auto:"oto",spoofing:"Taklit",kb_auto:"Otomatik kontrol",t_applied:"Uygulandı ✅",t_applying:"Uygulanıyor",t_back_kb:"Otomatik keybox'a dönüldü",t_back_fp:"Otomatik fingerprint'e dönüldü",t_applied_next:"Sonraki yenilemede uygulanır",t_log_timeout:"Log toplama zaman aşımına uğradı",t_kb_imported:"Keybox içe aktarıldı:",t_kb_selected:"Keybox seçildi:",ck_selk:"Seçili keybox",t_no_apps:"Uygulama yok",fm_sel_fp:"Fingerprint seç",fm_sel_kb:"Keybox seç",wv_run:"Çalıştır",wv_running:"Çalışıyor…",wv_tap_again:"Tekrar dokun",wv_perm:"KALICIDIR ve geri alınamaz. Onaylamak için tekrar dokun.",wv_installed:"L1 keybox kuruldu. Uygulamak için Netflix'i yeniden kur.",wv_failed:"Başarısız, loglara bak",wv_ok:"Widevine L1 keybox kuruldu",wv_fail_toast:"Widevine düzeltmesi başarısız",wv_unsup:"Bu cihazda desteklenmiyor",wv_unsup2:"KmInstallKeybox yok, bu cihaz desteklenmiyor",sec_auto:"Otomatik",sec_set:"Ayarlar",sec_comm:"Topluluk & destek",sec_fpsrc:"Fingerprint kaynağı",sec_media:"Medya",sec_target:"Hedefleme",wv_t:"Widevine L1 düzeltmesi",wv_s:"Yalnızca Qualcomm · L1 için dokun",at_t:"Otomatik hedefleme",at_s:"Yeni kurulan uygulamaları hedef listesine otomatik ekle",ex_t:"Sadece Play Integrity uygulamaları",ex_s:"Play Integrity kullanmayanları çıkar (root yöneticileri, geliştirici araçları, bazı Google uygulamaları)",iv_title:"Kontrol aralığı",iv_desc:"AlwaysStrong'un keybox ve fingerprint'i ne sıklıkla yeniden kontrol edeceği.",iv_min:"Dakika",done:"Tamam",cfg_mode:"Attestation modu",cfg_auto_s:"Kararı keystore versin",cfg_gen_s:"Tüm sertifika zincirini oluştur",cfg_hack_s:"Yalnızca leaf sertifikayı yamala",cfg_default:"Varsayılan",kbp_sel:"Seç",add:"Ekle",pkg_desc:"Listede olmayan bir paketi uygulama kimliğiyle ekle.",fm_title:"Dosya seç",beta_t:"Beta fingerprint'ler",beta_s:"Önerilen: bluejay, cubs, tangorpro",patch_fill:"Fingerprint'ten doldur",patch_desc:"Doğrulanan yama fingerprint'i izler. Bir bölümü yalnızca bir uygulama gerektirirse geçersiz kıl.",spp_s2:"Sistem yamasını attested değere eşitle",tgt_s:"Uygulama, mod, keybox & güvenlik yaması",logs_s:"Tanılama paketi kaydet",comm_s1:"Telegram kanalı · keybox'lar & güncellemeler",comm_s2:"Telegram · haber & destek",coffee_t:"Bana kahve ısmarla",coffee_s:"Geliştirmeyi destekle",lang_title:"Dil",auto:"Yapılandırma",fp_t:"Fingerprint",fp_s:"Otomatik Pixel Canary yenileme",kb_t:"Keybox",kb_s:"Otomatik kontrol, sadece yeniyse yazar",status:"Keybox durumu",ind_t:"Durum göstergesi",ind_s:"Açıklamada durum öneki göster",rs_t:"ROM spoofunu engelle",rs_s:"PixelProps / pihooks motorlarını kapat",int_t:"Kontrol aralığı",donate:"Bağış",ckbx:"Özel keybox",ck_t:"Özel keybox",ck_s:"Kendi keyboxını kullan, oto çekme kapalı",ck_pick:"Keybox dosyası seç",ck_none:"Dosya seçilmedi",ck_have:"keybox.xml",ck_bad:"Geçerli keybox değil",ck_sel:"Seçili keybox:",fm_new:"En yeni",fm_old:"En eski",fm_empty:"Boş klasör",fm_cancel:"İptal",pak:"Hedef uygulamalar",pak_t:"Hedef uygulamalar",pak_s:"Uygulama, mod & keybox seç",pak_search:"Uygulama ara",pak_default:"Varsayılan keybox",pak_import:"Keybox dosyası içe aktar…",pak_mode:"Mod",pak_auto:"Oto",pak_auto_s:"AlwaysStrong karar versin",pak_gen:"Üret (Generate)",pak_gen_s:"Tüm sertifika zincirini üret (!)",pak_hack:"Hack",pak_hack_s:"Leaf sertifikayı değiştir (?)",pak_keybox:"Keybox",pak_apply:"Uygula",pak_ok:"Tamam",logs:"Log topla",logs_run:"Toplanıyor…",logs_done:"Kaydedildi:",logs_fail:"Başarısız, root shell'den çalıştır",logs_slow:"Hâlâ çalışıyor, /sdcard klasörüne bak",tab_main:"Yapılandırma",tab_adv:"Gelişmiş",adv:"Gelişmiş",spoofvars:"Spoof değişkenleri",pak_menu:"Menü",pak_selall:"Tümünü seç",pak_unnec:"Gereksizleri kaldır",pak_add_dlg:"Özel paket ekle",pak_add_ph2:"paket.adi",pak_selall_done:"Tüm uygulamalar seçildi",pak_unnec_done:"Gereksiz uygulamalar kaldırıldı",adv_note:"Bunlar istisnai durumlar içindir. Bir uygulama gerektirmedikçe varsayılan bırakın, STRONG'u geçiren varsayılanlardır.",theme:"Tema",th_sys:"Sistem",th_light:"Açık",th_dark:"Koyu",ind_fetch:"Durum alınıyor…",ind_ok:"Durum göstergesi geri geldi",ind_fail:"Durum alınamadı, internet yok mu? Saatlik kontrol geri ekler",spf_t:"Sistem proplarını spoofla",spf_s:"Cüzdan/banka uygulaman çalışmıyorsa kapat",imp_t:"Fingerprint içe aktar",imp_s:"pif.json veya pif.prop dosyası yükle",hrm_t:"ROM kimliğini gizle",hrm_s:"ROM sürümünü ve hızlı şarj anahtarını da gizler",spp_t:"Güvenlik yamasını spoofla",spp_s:"Yamayı cihaz özelliklerine de yazar (Ayarlar & uygulamalar); kapalıyken gerçek tarih kalır",patch:"Güvenlik yaması",psys_t:"System",pven_t:"Vendor",pboot_t:"Boot",patch_note:"Otomatik en güncel tarih için alanı boş bırakın. Biçim: YYYY-AA-GG.",patch_bad:"YYYY-AA-GG kullanın veya otomatik için boş bırakın",getp_t:"Güvenlik yamasını al",getp_s:"Alanları aktif fingerprint'ten doldur",getp_ok:"Güvenlik yaması:",getp_none:"Aktif fingerprint'te yama yok, önce fingerprint ayarla",applied:"Uygulandı, Play Integrity yeniden başlatılıyor",imp_run:"İçe aktarılıyor…",imp_ok:"Fingerprint içe aktarıldı",imp_bad:"İçe aktarma başarısız",imp_none:"pif.json / pif.prop dosyası değil",pak_add:"Özel paket ekle",pak_add_ph:"com.example.app",pak_add_bad:"Geçerli bir paket adı gir",rst:"Sıfırla",rst_t:"Varsayılanlara dön",rst_s:"Buradaki tüm ayarları geri al ve Action'ı yeniden çalıştır",rst_dlg:"Varsayılanlara dönülsün mü?",rst_body:"Tüm anahtarlar, spoof değişkenleri, kontrol aralığı ve özel paketler ilk kurulum değerlerine döner; indirilen fingerprint içe aktarılanın yerini alır. Keybox'ın ve uygulama başına keybox atamaların korunur. Ardından Action yeniden çalışır.",rst_ok:"Sıfırla",rst_done:"Varsayılanlar geri yüklendi, Action çalışıyor",rst_fail:"Sıfırlama başarısız, reset_defaults.sh'ı root kabuğundan çalıştır"},
    ru:{beta_fetching:"Загрузка отпечатков...",t_reboot_apply:"Применится после перезагрузки",crt_t:"Очистить следы ROM",crt_s:"Меньше следов: чистое имя сборки и props",t_kb_deleted:"Keybox удалён",fm_s_name:"Имя",fm_s_date:"Дата",fm_s_size:"Размер",fm_s_type:"Тип",fm_all:"Все файлы",u_min:"мин",u_h:"ч",v_auto:"авто",spoofing:"Подмена",kb_auto:"Автопроверка",t_applied:"Применено ✅",t_applying:"Применение",t_back_kb:"Возврат к автоматическому keybox",t_back_fp:"Возврат к автоматическому fingerprint",t_applied_next:"Применится при следующем обновлении",t_log_timeout:"Сбор логов превысил время ожидания",t_kb_imported:"Keybox импортирован:",t_kb_selected:"Keybox выбран:",ck_selk:"Выбранный keybox",t_no_apps:"Нет приложений",fm_sel_fp:"Выбрать fingerprint",fm_sel_kb:"Выбрать keybox",wv_run:"Запустить",wv_running:"Выполняется…",wv_tap_again:"Нажмите ещё раз",wv_perm:"НЕОБРАТИМО, отменить нельзя. Нажмите ещё раз для подтверждения.",wv_installed:"L1 keybox установлен. Переустановите Netflix для применения.",wv_failed:"Ошибка, см. логи",wv_ok:"Widevine L1 keybox установлен",wv_fail_toast:"Исправление Widevine не удалось",wv_unsup:"Не поддерживается на этом устройстве",wv_unsup2:"KmInstallKeybox отсутствует, устройство не поддерживается",sec_auto:"Автоматически",sec_set:"Настройки",sec_comm:"Сообщество и поддержка",sec_fpsrc:"Источник fingerprint",sec_media:"Медиа",sec_target:"Таргетинг",wv_t:"Исправление Widevine L1",wv_s:"Только Qualcomm · нажмите для восстановления L1",at_t:"Авто-таргетинг",at_s:"Автоматически добавлять новые приложения в список целей",iv_title:"Интервал проверки",iv_desc:"Как часто AlwaysStrong перепроверяет keybox и fingerprint.",iv_min:"Минуты",done:"Готово",cfg_mode:"Режим аттестации",cfg_auto_s:"Пусть решает keystore",cfg_gen_s:"Построить всю цепочку сертификатов",cfg_hack_s:"Патчить только листовой сертификат",cfg_default:"По умолчанию",kbp_sel:"Выбрать",add:"Добавить",pkg_desc:"Добавьте пакет, которого нет в списке, по его app id.",fm_title:"Выбрать файл",beta_t:"Бета-fingerprint'ы",beta_s:"Рекомендуем: bluejay, cubs, tangorpro",patch_fill:"Заполнить из fingerprint",patch_desc:"Аттестованный патч следует за fingerprint. Переопределяйте раздел только если это нужно приложению.",spp_s2:"Записать системный патч как аттестованный",tgt_s:"Приложения, режим, keybox и патч",logs_s:"Сохранить диагностический пакет",comm_s1:"Telegram-канал · keybox'ы и обновления",comm_s2:"Telegram · новости и поддержка",coffee_t:"Купи мне кофе",coffee_s:"Поддержать разработку",lang_title:"Язык",auto:"Автообновление",fp_t:"Fingerprint",fp_s:"Ежечасно с Pixel Canary",kb_t:"Keybox",kb_s:"Ежечасно проверка, запись только если новее",status:"Статус keybox",ind_t:"Индикатор",ind_s:"Показывать префикс в описании",rs_t:"Блок ROM-спуфа",rs_s:"Отключить PixelProps / pihooks",int_t:"Интервал",donate:"Поддержать",ckbx:"Свой keybox",ck_t:"Свой keybox",ck_s:"Использовать свой keybox, автозагрузка выключена",ck_pick:"Выбрать файл keybox",ck_none:"Файл не выбран",ck_have:"keybox.xml",ck_bad:"Недействительный keybox",ck_sel:"Выбранный keybox:",fm_new:"Сначала новые",fm_old:"Сначала старые",fm_empty:"Пустая папка",fm_cancel:"Отмена",pak:"Целевые приложения",pak_t:"Целевые приложения",pak_s:"Приложения, режим и keybox",pak_search:"Поиск приложений",pak_default:"Keybox по умолчанию",pak_import:"Импорт файла keybox…",pak_mode:"Режим",pak_auto:"Авто",pak_auto_s:"Пусть решает AlwaysStrong",pak_gen:"Генерация",pak_gen_s:"Сгенерировать всю цепочку сертификатов (!)",pak_hack:"Hack",pak_hack_s:"Подменить листовой сертификат (?)",pak_keybox:"Keybox",pak_apply:"Применить",pak_ok:"ОК",logs:"Собрать логи",logs_run:"Сбор…",logs_done:"Сохранено:",logs_fail:"Ошибка, запустите через root shell",logs_slow:"Ещё выполняется, см. /sdcard",tab_main:"Настройки",tab_adv:"Дополнительно",adv:"Дополнительно",spoofvars:"Переменные spoof",pak_menu:"Меню",pak_selall:"Выбрать все",pak_unnec:"Снять ненужные",pak_add_dlg:"Добавить пакет",pak_add_ph2:"имя.пакета",pak_selall_done:"Все приложения выбраны",pak_unnec_done:"Ненужные приложения сняты",adv_note:"Это для особых случаев. Оставьте значения по умолчанию, пока приложению не нужно иное, именно они дают STRONG.",theme:"Тема",th_sys:"Системная",th_light:"Светлая",th_dark:"Тёмная",ind_fetch:"Получение статуса…",ind_ok:"Индикатор статуса восстановлен",ind_fail:"Статус не получен, нет сети? Ежечасная проверка вернёт его",spf_t:"Подменять системные props",spf_s:"Выключите, если кошелёк или банк не работает",imp_t:"Импорт fingerprint",imp_s:"Загрузить файл pif.json или pif.prop",hrm_t:"Скрыть идентичность ROM",hrm_s:"Также скрывает версию ROM и переключатель быстрой зарядки",spp_t:"Подменять патч безопасности",spp_s:"Держит дату системного патча равной аттестованной, при выключении после перезагрузки вернётся реальная",applied:"Применено, перезапуск Play Integrity",imp_run:"Импорт…",imp_ok:"Fingerprint импортирован",imp_bad:"Импорт не удался",imp_none:"Это не файл pif.json / pif.prop",pak_add:"Добавить пакет",pak_add_ph:"com.example.app",pak_add_bad:"Введите корректное имя пакета",rst:"Сброс",rst_t:"Сбросить настройки",rst_s:"Отменить все переключатели и снова запустить Action",rst_dlg:"Сбросить настройки?",rst_body:"Все переключатели, spoof-переменные, интервал проверки и пользовательские пакеты вернутся к значениям по умолчанию, а загруженный fingerprint заменит импортированный. Keybox и назначения keybox для приложений сохраняются. Затем Action запустится снова.",rst_ok:"Сбросить",rst_done:"Настройки сброшены, Action выполняется",rst_fail:"Сброс не удался, запустите reset_defaults.sh из root-shell"},
    es:{beta_fetching:"Obteniendo huellas...",t_reboot_apply:"Se aplica tras reiniciar",crt_t:"Limpiar rastros de la ROM",crt_s:"Menos rastros: nombre de compilación simple, props limpias",t_kb_deleted:"Keybox eliminado",fm_s_name:"Nombre",fm_s_date:"Fecha",fm_s_size:"Tamaño",fm_s_type:"Tipo",fm_all:"Todos los archivos",u_min:"min",u_h:"h",v_auto:"auto",spoofing:"Simulando",kb_auto:"Comprobación automática",t_applied:"Aplicado ✅",t_applying:"Aplicando",t_back_kb:"Vuelta al keybox automático",t_back_fp:"Vuelta al fingerprint automático",t_applied_next:"Se aplica en la próxima actualización",t_log_timeout:"La recogida de registros expiró",t_kb_imported:"Keybox importado:",t_kb_selected:"Keybox seleccionado:",ck_selk:"Keybox seleccionado",t_no_apps:"Sin apps",fm_sel_fp:"Seleccionar fingerprint",fm_sel_kb:"Seleccionar keybox",wv_run:"Ejecutar",wv_running:"Ejecutando…",wv_tap_again:"Toca otra vez",wv_perm:"PERMANENTE y no se puede revertir. Toca otra vez para confirmar.",wv_installed:"Keybox L1 instalado. Reinstala Netflix para aplicar.",wv_failed:"Falló, mira los registros",wv_ok:"Keybox Widevine L1 instalado",wv_fail_toast:"El arreglo de Widevine falló",wv_unsup:"No compatible con este dispositivo",wv_unsup2:"KmInstallKeybox no está presente; este dispositivo no es compatible",sec_auto:"Automático",sec_set:"Ajustes",sec_comm:"Comunidad y soporte",sec_fpsrc:"Fuente del fingerprint",sec_media:"Multimedia",sec_target:"Segmentación",wv_t:"Arreglo de Widevine L1",wv_s:"Solo Qualcomm · toca para restaurar L1",at_t:"Segmentación automática",at_s:"Añadir automáticamente las apps recién instaladas a la lista de objetivos",iv_title:"Intervalo de comprobación",iv_desc:"Con qué frecuencia AlwaysStrong revisa el keybox y el fingerprint.",iv_min:"Minutos",done:"Hecho",cfg_mode:"Modo de atestación",cfg_auto_s:"Deja que decida el keystore",cfg_gen_s:"Construir toda la cadena de certificados",cfg_hack_s:"Parchear solo el certificado hoja",cfg_default:"Predeterminado",kbp_sel:"Seleccionar",add:"Añadir",pkg_desc:"Añade un paquete que no esté en la lista, por su id de aplicación.",fm_title:"Seleccionar archivo",beta_t:"Fingerprints beta",beta_s:"Recomendados: bluejay, cubs, tangorpro",patch_fill:"Rellenar desde el fingerprint",patch_desc:"El parche atestiguado sigue al fingerprint. Anula una partición solo si una app lo necesita.",spp_s2:"Igualar la atestación al fingerprint",tgt_s:"Apps, modo, keybox y parche",logs_s:"Guardar un paquete de diagnóstico",comm_s1:"Canal de Telegram · keyboxes y novedades",comm_s2:"Telegram · noticias y soporte",coffee_t:"Invítame a un café",coffee_s:"Apoyar el desarrollo",lang_title:"Idioma",auto:"Actualización automática",fp_t:"Fingerprint",fp_s:"Refresco horario desde Pixel Canary",kb_t:"Keybox",kb_s:"Comprobación horaria, escribe solo si es nuevo",status:"Estado del keybox",ind_t:"Indicador",ind_s:"Mostrar prefijo de estado en la descripción",rs_t:"Bloquear ROM spoof",rs_s:"Desactivar PixelProps / pihooks",int_t:"Intervalo",donate:"Donar",ckbx:"Keybox propio",ck_t:"Keybox propio",ck_s:"Usa tu propio keybox, descarga automática desactivada",ck_pick:"Elegir archivo keybox",ck_none:"Ningún archivo seleccionado",ck_have:"keybox.xml",ck_bad:"No es un keybox válido",ck_sel:"Keybox seleccionado:",fm_new:"Más nuevos",fm_old:"Más antiguos",fm_empty:"Carpeta vacía",fm_cancel:"Cancelar",pak:"Apps objetivo",pak_t:"Apps objetivo",pak_s:"Elige apps, modo y keybox",pak_search:"Buscar apps",pak_default:"Keybox predeterminado",pak_import:"Importar archivo keybox…",pak_mode:"Modo",pak_auto:"Auto",pak_auto_s:"Que decida AlwaysStrong",pak_gen:"Generar",pak_gen_s:"Generar toda la cadena de certificados (!)",pak_hack:"Hack",pak_hack_s:"Modificar el certificado hoja (?)",pak_keybox:"Keybox",pak_apply:"Aplicar",pak_ok:"OK",logs:"Recoger registros",logs_run:"Recogiendo…",logs_done:"Guardado:",logs_fail:"Falló, ejecuta desde una shell root",logs_slow:"Aún en curso, mira en /sdcard",tab_main:"Configuración",tab_adv:"Avanzado",adv:"Avanzado",spoofvars:"Variables de spoof",pak_menu:"Menú",pak_selall:"Seleccionar todo",pak_unnec:"Quitar las innecesarias",pak_add_dlg:"Añadir paquete",pak_add_ph2:"nombre.paquete",pak_selall_done:"Todas las apps seleccionadas",pak_unnec_done:"Apps innecesarias deseleccionadas",adv_note:"Esto es para casos límite. Déjalo como está salvo que una app lo necesite, los valores predeterminados son los que pasan STRONG.",theme:"Tema",th_sys:"Sistema",th_light:"Claro",th_dark:"Oscuro",ind_fetch:"Obteniendo estado…",ind_ok:"Indicador de estado restaurado",ind_fail:"Estado no obtenido, ¿sin conexión? La comprobación horaria lo devuelve",spf_t:"Falsear props del sistema",spf_s:"Desactívalo si falla una app de banco o cartera",imp_t:"Importar fingerprint",imp_s:"Carga un archivo pif.json o pif.prop",hrm_t:"Ocultar identidad de la ROM",hrm_s:"También oculta la versión de la ROM y la carga rápida",spp_t:"Falsear parche de seguridad",spp_s:"Mantiene la fecha del parche igual a la atestiguada, al desactivarlo vuelve la real tras reiniciar",applied:"Aplicado, reiniciando Play Integrity",imp_run:"Importando…",imp_ok:"Fingerprint importado",imp_bad:"Fallo al importar",imp_none:"No es un archivo pif.json / pif.prop",pak_add:"Añadir paquete",pak_add_ph:"com.example.app",pak_add_bad:"Escribe un nombre de paquete válido",rst:"Restablecer",rst_t:"Restablecer valores predeterminados",rst_s:"Deshacer todos los ajustes de aquí y volver a ejecutar Action",rst_dlg:"¿Restablecer valores predeterminados?",rst_body:"Todos los interruptores, las variables de spoof, el intervalo de comprobación y los paquetes personalizados vuelven a los valores de instalación, y el fingerprint descargado reemplaza al importado. Tu keybox y las asignaciones por app se conservan. Después Action se ejecuta de nuevo.",rst_ok:"Restablecer",rst_done:"Valores restablecidos, Action en marcha",rst_fail:"Fallo al restablecer, ejecuta reset_defaults.sh desde una shell root"},
    pt:{beta_fetching:"Buscando fingerprints...",t_reboot_apply:"Aplicado após reiniciar",crt_t:"Limpar rastros da ROM",crt_s:"Menos rastros: nome de compilação simples, props limpas",t_kb_deleted:"Keybox excluído",fm_s_name:"Nome",fm_s_date:"Data",fm_s_size:"Tamanho",fm_s_type:"Tipo",fm_all:"Todos os arquivos",u_min:"min",u_h:"h",v_auto:"auto",spoofing:"A simular",kb_auto:"Verificação automática",t_applied:"Aplicado ✅",t_applying:"A aplicar",t_back_kb:"De volta ao keybox automático",t_back_fp:"De volta ao fingerprint automático",t_applied_next:"Aplicado na próxima atualização",t_log_timeout:"A recolha de logs expirou",t_kb_imported:"Keybox importado:",t_kb_selected:"Keybox selecionado:",ck_selk:"Keybox selecionado",t_no_apps:"Sem apps",fm_sel_fp:"Selecionar fingerprint",fm_sel_kb:"Selecionar keybox",wv_run:"Executar",wv_running:"A executar…",wv_tap_again:"Toque de novo",wv_perm:"PERMANENTE e não pode ser revertido. Toque de novo para confirmar.",wv_installed:"Keybox L1 instalado. Reinstala o Netflix para aplicar.",wv_failed:"Falhou, veja os logs",wv_ok:"Keybox Widevine L1 instalado",wv_fail_toast:"A correção do Widevine falhou",wv_unsup:"Não suportado neste dispositivo",wv_unsup2:"KmInstallKeybox ausente; este dispositivo não é suportado",sec_auto:"Automático",sec_set:"Definições",sec_comm:"Comunidade e suporte",sec_fpsrc:"Fonte do fingerprint",sec_media:"Multimédia",sec_target:"Segmentação",wv_t:"Correção Widevine L1",wv_s:"Apenas Qualcomm · toque para restaurar L1",at_t:"Segmentação automática",at_s:"Adicionar automaticamente apps recém-instaladas à lista de alvos",iv_title:"Intervalo de verificação",iv_desc:"Com que frequência o AlwaysStrong verifica o keybox e o fingerprint.",iv_min:"Minutos",done:"Concluído",cfg_mode:"Modo de atestação",cfg_auto_s:"Deixe o keystore decidir",cfg_gen_s:"Construir toda a cadeia de certificados",cfg_hack_s:"Corrigir apenas o certificado folha",cfg_default:"Padrão",kbp_sel:"Selecionar",add:"Adicionar",pkg_desc:"Adicione um pacote que não está na lista, pelo seu id de aplicação.",fm_title:"Selecionar ficheiro",beta_t:"Fingerprints beta",beta_s:"Recomendados: bluejay, cubs, tangorpro",patch_fill:"Preencher a partir do fingerprint",patch_desc:"O patch atestado segue o fingerprint. Substitua uma partição só se uma app precisar.",spp_s2:"Igualar a atestação ao fingerprint",tgt_s:"Apps, modo, keybox e patch",logs_s:"Guardar um pacote de diagnóstico",comm_s1:"Canal do Telegram · keyboxes e novidades",comm_s2:"Telegram · novidades e suporte",coffee_t:"Paga-me um café",coffee_s:"Apoiar o desenvolvimento",lang_title:"Idioma",auto:"Atualização automática",fp_t:"Fingerprint",fp_s:"Atualização horária do Pixel Canary",kb_t:"Keybox",kb_s:"Verificação horária, grava só se for novo",status:"Status do keybox",ind_t:"Indicador",ind_s:"Mostrar prefixo de status na descrição",rs_t:"Bloquear ROM spoof",rs_s:"Desativar PixelProps / pihooks",int_t:"Intervalo",donate:"Doar",ckbx:"Keybox próprio",ck_t:"Keybox próprio",ck_s:"Usa o teu keybox, download automático desligado",ck_pick:"Escolher ficheiro keybox",ck_none:"Nenhum ficheiro selecionado",ck_have:"keybox.xml",ck_bad:"Keybox inválido",ck_sel:"Keybox selecionado:",fm_new:"Mais recentes",fm_old:"Mais antigos",fm_empty:"Pasta vazia",fm_cancel:"Cancelar",pak:"Apps alvo",pak_t:"Apps alvo",pak_s:"Escolhe apps, modo e keybox",pak_search:"Procurar apps",pak_default:"Keybox padrão",pak_import:"Importar ficheiro keybox…",pak_mode:"Modo",pak_auto:"Auto",pak_auto_s:"Deixa o AlwaysStrong decidir",pak_gen:"Gerar",pak_gen_s:"Gerar toda a cadeia de certificados (!)",pak_hack:"Hack",pak_hack_s:"Alterar o certificado folha (?)",pak_keybox:"Keybox",pak_apply:"Aplicar",pak_ok:"OK",logs:"Coletar logs",logs_run:"Coletando…",logs_done:"Salvo:",logs_fail:"Falhou, execute via shell root",logs_slow:"Ainda em execução, veja /sdcard",tab_main:"Configuração",tab_adv:"Avançado",adv:"Avançado",spoofvars:"Variáveis de spoof",pak_menu:"Menu",pak_selall:"Selecionar tudo",pak_unnec:"Remover as desnecessárias",pak_add_dlg:"Adicionar pacote",pak_add_ph2:"nome.pacote",pak_selall_done:"Todas as apps selecionadas",pak_unnec_done:"Apps desnecessárias removidas",adv_note:"Isto é para casos raros. Deixa nos valores padrão a não ser que uma app precise, são os padrões que passam STRONG.",theme:"Tema",th_sys:"Sistema",th_light:"Claro",th_dark:"Escuro",ind_fetch:"A obter estado…",ind_ok:"Indicador de estado reposto",ind_fail:"Estado não obtido, sem ligação? A verificação horária repõe-o",spf_t:"Falsificar props do sistema",spf_s:"Desliga se uma app de banco ou carteira falhar",imp_t:"Importar fingerprint",imp_s:"Carrega um ficheiro pif.json ou pif.prop",hrm_t:"Ocultar identidade da ROM",hrm_s:"Oculta também a versão da ROM e o carregamento rápido",spp_t:"Falsificar patch de segurança",spp_s:"Mantém a data do patch igual à atestada, desligado mostra a real após reiniciar",applied:"Aplicado, a reiniciar o Play Integrity",imp_run:"A importar…",imp_ok:"Fingerprint importado",imp_bad:"Falha ao importar",imp_none:"Não é um ficheiro pif.json / pif.prop",pak_add:"Adicionar pacote",pak_add_ph:"com.example.app",pak_add_bad:"Escreve um nome de pacote válido",rst:"Redefinir",rst_t:"Restaurar padrões",rst_s:"Desfazer todos os ajustes daqui e executar o Action novamente",rst_dlg:"Restaurar padrões?",rst_body:"Todos os interruptores, variáveis de spoof, o intervalo de verificação e os pacotes personalizados voltam aos padrões de instalação, e o fingerprint baixado substitui um importado. Seu keybox e as atribuições por app são mantidos. Em seguida o Action roda de novo.",rst_ok:"Redefinir",rst_done:"Padrões restaurados, Action em execução",rst_fail:"Falha ao redefinir, execute reset_defaults.sh em um shell root"},
    de:{beta_fetching:"Fingerabdrücke werden geladen...",t_reboot_apply:"Wird nach einem Neustart angewendet",crt_t:"ROM-Spuren bereinigen",crt_s:"Weniger Spuren: schlichter Build-Name, saubere Props",t_kb_deleted:"Keybox gelöscht",fm_s_name:"Name",fm_s_date:"Datum",fm_s_size:"Größe",fm_s_type:"Typ",fm_all:"Alle Dateien",u_min:"Min",u_h:"Std",v_auto:"auto",spoofing:"Tarnt als",kb_auto:"Auto-Prüfung",t_applied:"Übernommen ✅",t_applying:"Wird übernommen",t_back_kb:"Zurück zur automatischen Keybox",t_back_fp:"Zurück zum automatischen Fingerprint",t_applied_next:"Wird bei der nächsten Aktualisierung übernommen",t_log_timeout:"Log-Sammlung hat das Zeitlimit überschritten",t_kb_imported:"Keybox importiert:",t_kb_selected:"Keybox ausgewählt:",ck_selk:"Gewählte Keybox",t_no_apps:"Keine Apps",fm_sel_fp:"Fingerprint wählen",fm_sel_kb:"Keybox wählen",wv_run:"Ausführen",wv_running:"Läuft…",wv_tap_again:"Nochmal tippen",wv_perm:"DAUERHAFT und nicht umkehrbar. Zum Bestätigen nochmal tippen.",wv_installed:"L1-Keybox installiert. Netflix neu installieren, um es anzuwenden.",wv_failed:"Fehlgeschlagen, siehe Logs",wv_ok:"Widevine-L1-Keybox installiert",wv_fail_toast:"Widevine-Fix fehlgeschlagen",wv_unsup:"Auf diesem Gerät nicht unterstützt",wv_unsup2:"KmInstallKeybox nicht vorhanden, dieses Gerät wird nicht unterstützt",sec_auto:"Automatisch",sec_set:"Einstellungen",sec_comm:"Community & Support",sec_fpsrc:"Fingerprint-Quelle",sec_media:"Medien",sec_target:"Zielauswahl",wv_t:"Widevine-L1-Fix",wv_s:"Nur Qualcomm · zum Wiederherstellen von L1 tippen",at_t:"Auto-Zielauswahl",at_s:"Neu installierte Apps automatisch zur Zielliste hinzufügen",iv_title:"Prüfintervall",iv_desc:"Wie oft AlwaysStrong Keybox und Fingerprint erneut prüft.",iv_min:"Minuten",done:"Fertig",cfg_mode:"Attestierungsmodus",cfg_auto_s:"Den Keystore entscheiden lassen",cfg_gen_s:"Ganze Zertifikatskette erstellen",cfg_hack_s:"Nur das Leaf-Zertifikat patchen",cfg_default:"Standard",kbp_sel:"Auswählen",add:"Hinzufügen",pkg_desc:"Ein nicht gelistetes Paket über seine App-ID hinzufügen.",fm_title:"Datei wählen",beta_t:"Beta-Fingerprints",beta_s:"Empfohlen: bluejay, cubs, tangorpro",patch_fill:"Aus Fingerprint füllen",patch_desc:"Der attestierte Patch folgt dem Fingerprint. Eine Partition nur überschreiben, wenn eine App es braucht.",spp_s2:"Attestierung an den Fingerprint angleichen",tgt_s:"Apps, Modus, Keybox & Patch",logs_s:"Ein Diagnosepaket speichern",comm_s1:"Telegram-Kanal · Keyboxes & Updates",comm_s2:"Telegram · News & Support",coffee_t:"Spendier mir einen Kaffee",coffee_s:"Entwicklung unterstützen",lang_title:"Sprache",auto:"Auto-Update",fp_t:"Fingerprint",fp_s:"Stündliche Pixel-Canary-Aktualisierung",kb_t:"Keybox",kb_s:"Stündlich prüfen, nur bei Neuerem schreiben",status:"Keybox-Status",ind_t:"Statusanzeige",ind_s:"Statuspräfix in der Beschreibung",rs_t:"ROM-Spoof blockieren",rs_s:"PixelProps / pihooks deaktivieren",int_t:"Intervall",donate:"Spenden",ckbx:"Eigene Keybox",ck_t:"Eigene Keybox",ck_s:"Eigene Keybox verwenden, Auto-Download aus",ck_pick:"Keybox-Datei wählen",ck_none:"Keine Datei gewählt",ck_have:"keybox.xml",ck_bad:"Keine gültige Keybox",ck_sel:"Gewählte Keybox:",fm_new:"Neueste",fm_old:"Älteste",fm_empty:"Leerer Ordner",fm_cancel:"Abbrechen",pak:"Ziel-Apps",pak_t:"Ziel-Apps",pak_s:"Apps, Modus & Keybox wählen",pak_search:"Apps suchen",pak_default:"Standard-Keybox",pak_import:"Keybox-Datei importieren…",pak_mode:"Modus",pak_auto:"Auto",pak_auto_s:"AlwaysStrong entscheiden lassen",pak_gen:"Erzeugen",pak_gen_s:"Ganze Zertifikatskette erzeugen (!)",pak_hack:"Hack",pak_hack_s:"Leaf-Zertifikat verändern (?)",pak_keybox:"Keybox",pak_apply:"Übernehmen",pak_ok:"OK",logs:"Logs sammeln",logs_run:"Sammle…",logs_done:"Gespeichert:",logs_fail:"Fehlgeschlagen, per Root-Shell ausführen",logs_slow:"Läuft noch, siehe /sdcard",tab_main:"Konfiguration",tab_adv:"Erweitert",adv:"Erweitert",spoofvars:"Spoof-Variablen",pak_menu:"Menü",pak_selall:"Alle auswählen",pak_unnec:"Unnötige abwählen",pak_add_dlg:"Paket hinzufügen",pak_add_ph2:"paket.name",pak_selall_done:"Alle Apps ausgewählt",pak_unnec_done:"Unnötige Apps abgewählt",adv_note:"Das ist für Sonderfälle. Lass die Standardwerte, solange keine App etwas anderes braucht, sie sind es, die STRONG bestehen.",theme:"Design",th_sys:"System",th_light:"Hell",th_dark:"Dunkel",ind_fetch:"Status wird geholt…",ind_ok:"Statusanzeige wiederhergestellt",ind_fail:"Status nicht geholt, keine Verbindung? Die stündliche Prüfung holt ihn nach",spf_t:"System-Props spoofen",spf_s:"Aus, wenn eine Wallet- oder Banking-App streikt",imp_t:"Fingerprint importieren",imp_s:"Eine pif.json- oder pif.prop-Datei laden",hrm_t:"ROM-Identität verbergen",hrm_s:"Verbirgt auch ROM-Version und Schnellladeschalter",spp_t:"Sicherheitspatch spoofen",spp_s:"Hält das System-Patchdatum gleich dem attestierten, aus zeigt nach einem Neustart das echte",applied:"Übernommen, Play Integrity wird neu gestartet",imp_run:"Importiere…",imp_ok:"Fingerprint importiert",imp_bad:"Import fehlgeschlagen",imp_none:"Keine pif.json- / pif.prop-Datei",pak_add:"Paket hinzufügen",pak_add_ph:"com.example.app",pak_add_bad:"Gib einen gültigen Paketnamen ein",rst:"Zurücksetzen",rst_t:"Auf Standard zurücksetzen",rst_s:"Alle Schalter hier zurücknehmen und Action erneut ausführen",rst_dlg:"Auf Standard zurücksetzen?",rst_body:"Alle Schalter, Spoof-Variablen, das Prüfintervall und eigene Pakete kehren zu den Installationsstandards zurück, der geladene Fingerprint ersetzt einen importierten. Deine Keybox und die Keybox-Zuweisungen pro App bleiben erhalten. Danach läuft Action erneut.",rst_ok:"Zurücksetzen",rst_done:"Standards wiederhergestellt, Action läuft",rst_fail:"Zurücksetzen fehlgeschlagen, reset_defaults.sh in einer Root-Shell ausführen"},
    fr:{beta_fetching:"Récupération des empreintes...",t_reboot_apply:"Appliqué après un redémarrage",crt_t:"Nettoyer les traces de la ROM",crt_s:"Moins de traces : nom de build simple, props propres",t_kb_deleted:"Keybox supprimé",fm_s_name:"Nom",fm_s_date:"Date",fm_s_size:"Taille",fm_s_type:"Type",fm_all:"Tous les fichiers",u_min:"min",u_h:"h",v_auto:"auto",spoofing:"Imitation",kb_auto:"Vérif. auto",t_applied:"Appliqué ✅",t_applying:"Application",t_back_kb:"Retour au keybox automatique",t_back_fp:"Retour au fingerprint automatique",t_applied_next:"Appliqué à la prochaine actualisation",t_log_timeout:"La collecte des journaux a expiré",t_kb_imported:"Keybox importé :",t_kb_selected:"Keybox sélectionné :",ck_selk:"Keybox sélectionné",t_no_apps:"Aucune appli",fm_sel_fp:"Choisir un fingerprint",fm_sel_kb:"Choisir un keybox",wv_run:"Lancer",wv_running:"En cours…",wv_tap_again:"Touchez encore",wv_perm:"PERMANENT et irréversible. Touchez encore pour confirmer.",wv_installed:"Keybox L1 installé. Réinstallez Netflix pour appliquer.",wv_failed:"Échec, voir les journaux",wv_ok:"Keybox Widevine L1 installé",wv_fail_toast:"Le correctif Widevine a échoué",wv_unsup:"Non pris en charge sur cet appareil",wv_unsup2:"KmInstallKeybox absent, cet appareil n'est pas pris en charge",sec_auto:"Automatique",sec_set:"Paramètres",sec_comm:"Communauté & support",sec_fpsrc:"Source du fingerprint",sec_media:"Média",sec_target:"Ciblage",wv_t:"Correctif Widevine L1",wv_s:"Qualcomm uniquement · touchez pour restaurer L1",at_t:"Ciblage automatique",at_s:"Ajouter automatiquement les applis nouvellement installées à la liste des cibles",iv_title:"Intervalle de vérification",iv_desc:"À quelle fréquence AlwaysStrong revérifie le keybox et le fingerprint.",iv_min:"Minutes",done:"Terminé",cfg_mode:"Mode d'attestation",cfg_auto_s:"Laisser le keystore décider",cfg_gen_s:"Construire toute la chaîne de certificats",cfg_hack_s:"Modifier seulement le certificat feuille",cfg_default:"Par défaut",kbp_sel:"Sélectionner",add:"Ajouter",pkg_desc:"Ajoutez un paquet absent de la liste, par son id d'application.",fm_title:"Choisir un fichier",beta_t:"Fingerprints beta",beta_s:"Recommandés : bluejay, cubs, tangorpro",patch_fill:"Remplir depuis le fingerprint",patch_desc:"Le correctif attesté suit le fingerprint. Ne remplacez une partition que si une appli l'exige.",spp_s2:"Aligner l'attestation sur le fingerprint",tgt_s:"Applis, mode, keybox & correctif",logs_s:"Enregistrer un lot de diagnostic",comm_s1:"Canal Telegram · keyboxes & mises à jour",comm_s2:"Telegram · actus & support",coffee_t:"Offre-moi un café",coffee_s:"Soutenir le développement",lang_title:"Langue",auto:"Mise à jour auto",fp_t:"Fingerprint",fp_s:"Rafraîchissement horaire depuis Pixel Canary",kb_t:"Keybox",kb_s:"Vérification horaire, écrit seulement si plus récent",status:"Statut keybox",ind_t:"Indicateur",ind_s:"Afficher le préfixe d'état",rs_t:"Bloquer le spoof ROM",rs_s:"Désactiver PixelProps / pihooks",int_t:"Intervalle",donate:"Faire un don",ckbx:"Keybox personnelle",ck_t:"Keybox personnelle",ck_s:"Utiliser votre keybox, téléchargement auto désactivé",ck_pick:"Choisir un fichier keybox",ck_none:"Aucun fichier sélectionné",ck_have:"keybox.xml",ck_bad:"Keybox invalide",ck_sel:"Keybox sélectionnée :",fm_new:"Plus récents",fm_old:"Plus anciens",fm_empty:"Dossier vide",fm_cancel:"Annuler",pak:"Applis ciblées",pak_t:"Applis ciblées",pak_s:"Choisir applis, mode et keybox",pak_search:"Rechercher des applis",pak_default:"Keybox par défaut",pak_import:"Importer un fichier keybox…",pak_mode:"Mode",pak_auto:"Auto",pak_auto_s:"Laisser AlwaysStrong décider",pak_gen:"Générer",pak_gen_s:"Générer toute la chaîne de certificats (!)",pak_hack:"Hack",pak_hack_s:"Modifier le certificat feuille (?)",pak_keybox:"Keybox",pak_apply:"Appliquer",pak_ok:"OK",logs:"Collecter les journaux",logs_run:"Collecte…",logs_done:"Enregistré :",logs_fail:"Échec, lancez via un shell root",logs_slow:"Toujours en cours, voir /sdcard",tab_main:"Configuration",tab_adv:"Avancé",adv:"Avancé",spoofvars:"Variables de spoof",pak_menu:"Menu",pak_selall:"Tout sélectionner",pak_unnec:"Décocher les inutiles",pak_add_dlg:"Ajouter un paquet",pak_add_ph2:"nom.du.paquet",pak_selall_done:"Toutes les applis sélectionnées",pak_unnec_done:"Applis inutiles décochées",adv_note:"C'est pour les cas particuliers. Laissez les valeurs par défaut sauf si une appli l'exige, ce sont elles qui passent STRONG.",theme:"Thème",th_sys:"Système",th_light:"Clair",th_dark:"Sombre",ind_fetch:"Récupération du statut…",ind_ok:"Indicateur de statut rétabli",ind_fail:"Statut non récupéré, pas de connexion ? La vérification horaire le remet",spf_t:"Falsifier les props système",spf_s:"Désactivez si une appli bancaire ou de paiement échoue",imp_t:"Importer un fingerprint",imp_s:"Charger un fichier pif.json ou pif.prop",hrm_t:"Masquer l'identité de la ROM",hrm_s:"Masque aussi la version de la ROM et la charge rapide",spp_t:"Falsifier le correctif de sécurité",spp_s:"Garde la date du correctif égale à celle attestée, désactivé, la vraie revient après un redémarrage",applied:"Appliqué, redémarrage de Play Integrity",imp_run:"Importation…",imp_ok:"Fingerprint importé",imp_bad:"Échec de l'import",imp_none:"Ce n'est pas un fichier pif.json / pif.prop",pak_add:"Ajouter un paquet",pak_add_ph:"com.example.app",pak_add_bad:"Saisissez un nom de paquet valide",rst:"Réinitialiser",rst_t:"Rétablir les valeurs par défaut",rst_s:"Annuler tous les réglages ici et relancer Action",rst_dlg:"Rétablir les valeurs par défaut ?",rst_body:"Tous les interrupteurs, les variables de spoof, l'intervalle de vérification et les paquets personnalisés reviennent aux valeurs d'installation, et le fingerprint téléchargé remplace celui importé. Votre keybox et les attributions par application sont conservées. Action est ensuite relancé.",rst_ok:"Réinitialiser",rst_done:"Valeurs rétablies, Action en cours",rst_fail:"Échec, lancez reset_defaults.sh depuis un shell root"},
    it:{beta_fetching:"Recupero dei fingerprint...",t_reboot_apply:"Applicato dopo il riavvio",crt_t:"Pulisci tracce ROM",crt_s:"Meno tracce: nome build semplice, prop pulite",t_kb_deleted:"Keybox eliminato",fm_s_name:"Nome",fm_s_date:"Data",fm_s_size:"Dimensione",fm_s_type:"Tipo",fm_all:"Tutti i file",u_min:"min",u_h:"h",v_auto:"auto",spoofing:"Spoofing",kb_auto:"Controllo automatico",t_applied:"Applicato ✅",t_applying:"Applicazione",t_back_kb:"Tornato al keybox automatico",t_back_fp:"Tornato al fingerprint automatico",t_applied_next:"Applicato al prossimo aggiornamento",t_log_timeout:"Raccolta log scaduta",t_kb_imported:"Keybox importato:",t_kb_selected:"Keybox selezionato:",ck_selk:"Keybox selezionata",t_no_apps:"Nessuna app",fm_sel_fp:"Seleziona fingerprint",fm_sel_kb:"Seleziona keybox",wv_run:"Esegui",wv_running:"In esecuzione…",wv_tap_again:"Tocca di nuovo",wv_perm:"PERMANENTE e non reversibile. Tocca di nuovo per confermare.",wv_installed:"Keybox L1 installato. Reinstalla Netflix per applicare.",wv_failed:"Non riuscito, vedi i log",wv_ok:"Keybox Widevine L1 installato",wv_fail_toast:"Correzione Widevine non riuscita",wv_unsup:"Non supportato su questo dispositivo",wv_unsup2:"KmInstallKeybox assente, dispositivo non supportato",sec_auto:"Automatico",sec_set:"Impostazioni",sec_comm:"Community e supporto",sec_fpsrc:"Origine del fingerprint",sec_media:"Media",sec_target:"Targeting",wv_t:"Correzione Widevine L1",wv_s:"Solo Qualcomm · tocca per ripristinare L1",at_t:"Targeting automatico",at_s:"Aggiungi automaticamente le app appena installate alla lista dei bersagli",iv_title:"Intervallo di controllo",iv_desc:"Con quale frequenza AlwaysStrong ricontrolla keybox e fingerprint.",iv_min:"Minuti",done:"Fatto",cfg_mode:"Modalità di attestazione",cfg_auto_s:"Lascia decidere al keystore",cfg_gen_s:"Costruisci l'intera catena di certificati",cfg_hack_s:"Modifica solo il certificato foglia",cfg_default:"Predefinito",kbp_sel:"Seleziona",add:"Aggiungi",pkg_desc:"Aggiungi un pacchetto non elencato tramite il suo id applicazione.",fm_title:"Seleziona file",beta_t:"Fingerprint beta",beta_s:"Consigliati: bluejay, cubs, tangorpro",patch_fill:"Compila dal fingerprint",patch_desc:"La patch attestata segue il fingerprint. Sovrascrivi una partizione solo se un'app lo richiede.",spp_s2:"Allinea l'attestazione al fingerprint",tgt_s:"App, modalità, keybox e patch",logs_s:"Salva un pacchetto diagnostico",comm_s1:"Canale Telegram · keybox e aggiornamenti",comm_s2:"Telegram · novità e supporto",coffee_t:"Offrimi un caffè",coffee_s:"Sostieni lo sviluppo",lang_title:"Lingua",auto:"Aggiornamento automatico",fp_t:"Fingerprint",fp_s:"Aggiornamento orario da Pixel Canary",kb_t:"Keybox",kb_s:"Controllo orario, scrive solo se più recente",status:"Stato keybox",ind_t:"Indicatore",ind_s:"Mostra prefisso di stato",rs_t:"Blocca spoof ROM",rs_s:"Disattiva PixelProps / pihooks",int_t:"Intervallo",donate:"Dona",ckbx:"Keybox personale",ck_t:"Keybox personale",ck_s:"Usa la tua keybox, download automatico disattivato",ck_pick:"Scegli file keybox",ck_none:"Nessun file selezionato",ck_have:"keybox.xml",ck_bad:"Keybox non valida",ck_sel:"Keybox selezionata:",fm_new:"Più recenti",fm_old:"Più vecchi",fm_empty:"Cartella vuota",fm_cancel:"Annulla",pak:"App bersaglio",pak_t:"App bersaglio",pak_s:"Scegli app, modo e keybox",pak_search:"Cerca app",pak_default:"Keybox predefinita",pak_import:"Importa file keybox…",pak_mode:"Modo",pak_auto:"Auto",pak_auto_s:"Lascia decidere ad AlwaysStrong",pak_gen:"Genera",pak_gen_s:"Genera l'intera catena di certificati (!)",pak_hack:"Hack",pak_hack_s:"Modifica il certificato foglia (?)",pak_keybox:"Keybox",pak_apply:"Applica",pak_ok:"OK",logs:"Raccogli log",logs_run:"Raccolta…",logs_done:"Salvato:",logs_fail:"Non riuscito, esegui da shell root",logs_slow:"Ancora in corso, controlla /sdcard",tab_main:"Configurazione",tab_adv:"Avanzate",adv:"Avanzate",spoofvars:"Variabili di spoof",pak_menu:"Menu",pak_selall:"Seleziona tutto",pak_unnec:"Deseleziona le superflue",pak_add_dlg:"Aggiungi pacchetto",pak_add_ph2:"nome.pacchetto",pak_selall_done:"Tutte le app selezionate",pak_unnec_done:"App superflue deselezionate",adv_note:"Sono per casi particolari. Lasciale ai valori predefiniti finché un'app non richiede altro, sono i predefiniti a passare STRONG.",theme:"Tema",th_sys:"Sistema",th_light:"Chiaro",th_dark:"Scuro",ind_fetch:"Recupero stato…",ind_ok:"Indicatore di stato ripristinato",ind_fail:"Stato non recuperato, nessuna connessione? Il controllo orario lo rimette",spf_t:"Falsifica le props di sistema",spf_s:"Disattiva se un'app bancaria o wallet non funziona",imp_t:"Importa fingerprint",imp_s:"Carica un file pif.json o pif.prop",hrm_t:"Nascondi identità ROM",hrm_s:"Nasconde anche versione ROM e ricarica rapida",spp_t:"Falsifica la patch di sicurezza",spp_s:"Tiene la data della patch di sistema uguale a quella attestata, disattivata mostra quella reale dopo un riavvio",applied:"Applicato, riavvio di Play Integrity",imp_run:"Importazione…",imp_ok:"Fingerprint importato",imp_bad:"Importazione non riuscita",imp_none:"Non è un file pif.json / pif.prop",pak_add:"Aggiungi pacchetto",pak_add_ph:"com.example.app",pak_add_bad:"Inserisci un nome pacchetto valido",rst:"Ripristino",rst_t:"Ripristina predefiniti",rst_s:"Annulla tutte le impostazioni qui e riesegui Action",rst_dlg:"Ripristinare i predefiniti?",rst_body:"Tutti gli interruttori, le variabili spoof, l'intervallo di controllo e i pacchetti personalizzati tornano ai valori di installazione e il fingerprint scaricato sostituisce quello importato. La keybox e le assegnazioni per app restano. Poi Action viene rieseguito.",rst_ok:"Ripristina",rst_done:"Predefiniti ripristinati, Action in esecuzione",rst_fail:"Ripristino fallito, esegui reset_defaults.sh da una shell root"},
    id:{beta_fetching:"Mengambil fingerprint...",t_reboot_apply:"Diterapkan setelah reboot",crt_t:"Bersihkan jejak ROM",crt_s:"Lebih sedikit jejak: nama build polos, prop rapi",t_kb_deleted:"Keybox dihapus",fm_s_name:"Nama",fm_s_date:"Tanggal",fm_s_size:"Ukuran",fm_s_type:"Tipe",fm_all:"Semua file",u_min:"mnt",u_h:"jam",v_auto:"otomatis",spoofing:"Menyamar",kb_auto:"Cek otomatis",t_applied:"Diterapkan ✅",t_applying:"Menerapkan",t_back_kb:"Kembali ke keybox otomatis",t_back_fp:"Kembali ke fingerprint otomatis",t_applied_next:"Diterapkan saat penyegaran berikutnya",t_log_timeout:"Pengumpulan log kehabisan waktu",t_kb_imported:"Keybox diimpor:",t_kb_selected:"Keybox dipilih:",ck_selk:"Keybox terpilih",t_no_apps:"Tidak ada aplikasi",fm_sel_fp:"Pilih fingerprint",fm_sel_kb:"Pilih keybox",wv_run:"Jalankan",wv_running:"Berjalan…",wv_tap_again:"Ketuk lagi",wv_perm:"PERMANEN dan tidak bisa dibatalkan. Ketuk lagi untuk konfirmasi.",wv_installed:"Keybox L1 terpasang. Pasang ulang Netflix untuk menerapkan.",wv_failed:"Gagal, lihat log",wv_ok:"Keybox Widevine L1 terpasang",wv_fail_toast:"Perbaikan Widevine gagal",wv_unsup:"Tidak didukung di perangkat ini",wv_unsup2:"KmInstallKeybox tidak ada, perangkat ini tidak didukung",sec_auto:"Otomatis",sec_set:"Pengaturan",sec_comm:"Komunitas & dukungan",sec_fpsrc:"Sumber fingerprint",sec_media:"Media",sec_target:"Penargetan",wv_t:"Perbaikan Widevine L1",wv_s:"Hanya Qualcomm · ketuk untuk memulihkan L1",at_t:"Penargetan otomatis",at_s:"Tambahkan aplikasi yang baru dipasang ke daftar target secara otomatis",iv_title:"Interval pemeriksaan",iv_desc:"Seberapa sering AlwaysStrong memeriksa ulang keybox dan fingerprint.",iv_min:"Menit",done:"Selesai",cfg_mode:"Mode atestasi",cfg_auto_s:"Biar keystore yang memutuskan",cfg_gen_s:"Bangun seluruh rantai sertifikat",cfg_hack_s:"Tambal hanya sertifikat leaf",cfg_default:"Bawaan",kbp_sel:"Pilih",add:"Tambah",pkg_desc:"Tambahkan paket yang tidak terdaftar lewat id aplikasinya.",fm_title:"Pilih berkas",beta_t:"Fingerprint beta",beta_s:"Disarankan: bluejay, cubs, tangorpro",patch_fill:"Isi dari fingerprint",patch_desc:"Patch yang diatestasi mengikuti fingerprint. Timpa partisi hanya jika ada aplikasi yang memerlukannya.",spp_s2:"Samakan atestasi dengan fingerprint",tgt_s:"Aplikasi, mode, keybox & patch",logs_s:"Simpan paket diagnostik",comm_s1:"Kanal Telegram · keybox & pembaruan",comm_s2:"Telegram · berita & dukungan",coffee_t:"Traktir saya kopi",coffee_s:"Dukung pengembangan",lang_title:"Bahasa",auto:"Pembaruan otomatis",fp_t:"Fingerprint",fp_s:"Penyegaran tiap jam dari Pixel Canary",kb_t:"Keybox",kb_s:"Cek tiap jam, hanya tulis jika lebih baru",status:"Status keybox",ind_t:"Indikator",ind_s:"Tampilkan awalan status di deskripsi",rs_t:"Blokir spoof ROM",rs_s:"Nonaktifkan PixelProps / pihooks",int_t:"Interval",donate:"Donasi",ckbx:"Keybox sendiri",ck_t:"Keybox sendiri",ck_s:"Pakai keybox milikmu, unduh otomatis mati",ck_pick:"Pilih berkas keybox",ck_none:"Belum ada berkas dipilih",ck_have:"keybox.xml",ck_bad:"Bukan keybox yang valid",ck_sel:"Keybox terpilih:",fm_new:"Terbaru",fm_old:"Terlama",fm_empty:"Folder kosong",fm_cancel:"Batal",pak:"Aplikasi target",pak_t:"Aplikasi target",pak_s:"Pilih aplikasi, mode & keybox",pak_search:"Cari aplikasi",pak_default:"Keybox bawaan",pak_import:"Impor berkas keybox…",pak_mode:"Mode",pak_auto:"Otomatis",pak_auto_s:"Biar AlwaysStrong yang memutuskan",pak_gen:"Generate",pak_gen_s:"Bangun seluruh rantai sertifikat (!)",pak_hack:"Hack",pak_hack_s:"Ubah sertifikat leaf (?)",pak_keybox:"Keybox",pak_apply:"Terapkan",pak_ok:"OK",logs:"Kumpulkan log",logs_run:"Mengumpulkan…",logs_done:"Disimpan:",logs_fail:"Gagal, jalankan lewat root shell",logs_slow:"Masih berjalan, cek /sdcard",tab_main:"Konfigurasi",tab_adv:"Lanjutan",adv:"Lanjutan",spoofvars:"Variabel spoof",pak_menu:"Menu",pak_selall:"Pilih semua",pak_unnec:"Hapus yang tak perlu",pak_add_dlg:"Tambah paket",pak_add_ph2:"nama.paket",pak_selall_done:"Semua aplikasi dipilih",pak_unnec_done:"Aplikasi yang tak perlu dilepas",adv_note:"Ini untuk kasus khusus. Biarkan bawaannya kecuali ada aplikasi yang butuh, nilai bawaan itulah yang lolos STRONG.",theme:"Tema",th_sys:"Sistem",th_light:"Terang",th_dark:"Gelap",ind_fetch:"Mengambil status…",ind_ok:"Indikator status dipulihkan",ind_fail:"Status gagal diambil, tidak ada koneksi? Pemeriksaan tiap jam akan mengembalikannya",spf_t:"Spoof props sistem",spf_s:"Matikan jika aplikasi dompet/bank gagal",imp_t:"Impor fingerprint",imp_s:"Muat berkas pif.json atau pif.prop",hrm_t:"Sembunyikan identitas ROM",hrm_s:"Menyembunyikan juga versi ROM dan sakelar pengisian cepat",spp_t:"Spoof patch keamanan",spp_s:"Menjaga tanggal patch sistem sama dengan yang diatestasi, jika mati, tanggal asli kembali setelah reboot",applied:"Diterapkan, memulai ulang Play Integrity",imp_run:"Mengimpor…",imp_ok:"Fingerprint diimpor",imp_bad:"Impor gagal",imp_none:"Bukan berkas pif.json / pif.prop",pak_add:"Tambah paket",pak_add_ph:"com.example.app",pak_add_bad:"Masukkan nama paket yang valid",rst:"Reset",rst_t:"Kembalikan ke bawaan",rst_s:"Batalkan semua pengaturan di sini dan jalankan Action lagi",rst_dlg:"Kembalikan ke bawaan?",rst_body:"Semua sakelar, variabel spoof, interval pemeriksaan dan paket kustom kembali ke nilai bawaan instalasi, dan fingerprint yang diunduh menggantikan yang diimpor. Keybox dan penetapan keybox per aplikasi tetap dipertahankan. Setelah itu Action dijalankan lagi.",rst_ok:"Reset",rst_done:"Bawaan dipulihkan, Action berjalan",rst_fail:"Reset gagal, jalankan reset_defaults.sh lewat shell root"},
    vi:{beta_fetching:"Đang tải fingerprint...",t_reboot_apply:"Áp dụng sau khi khởi động lại",crt_t:"Dọn dấu vết ROM",crt_s:"Ít dấu vết hơn: tên bản dựng gọn, prop sạch",t_kb_deleted:"Đã xóa keybox",fm_s_name:"Tên",fm_s_date:"Ngày",fm_s_size:"Kích thước",fm_s_type:"Loại",fm_all:"Tất cả tệp",u_min:"phút",u_h:"giờ",v_auto:"tự động",spoofing:"Giả lập",kb_auto:"Tự kiểm tra",t_applied:"Đã áp dụng ✅",t_applying:"Đang áp dụng",t_back_kb:"Trở lại keybox tự động",t_back_fp:"Trở lại fingerprint tự động",t_applied_next:"Áp dụng ở lần làm mới sau",t_log_timeout:"Thu thập nhật ký đã hết thời gian",t_kb_imported:"Đã nhập keybox:",t_kb_selected:"Đã chọn keybox:",ck_selk:"Keybox đã chọn",t_no_apps:"Không có ứng dụng",fm_sel_fp:"Chọn fingerprint",fm_sel_kb:"Chọn keybox",wv_run:"Chạy",wv_running:"Đang chạy…",wv_tap_again:"Chạm lần nữa",wv_perm:"VĨNH VIỄN và không thể hoàn tác. Chạm lần nữa để xác nhận.",wv_installed:"Đã cài keybox L1. Cài lại Netflix để áp dụng.",wv_failed:"Thất bại, xem nhật ký",wv_ok:"Đã cài keybox Widevine L1",wv_fail_toast:"Sửa Widevine thất bại",wv_unsup:"Không hỗ trợ trên thiết bị này",wv_unsup2:"Không có KmInstallKeybox, thiết bị này không được hỗ trợ",sec_auto:"Tự động",sec_set:"Cài đặt",sec_comm:"Cộng đồng & hỗ trợ",sec_fpsrc:"Nguồn fingerprint",sec_media:"Phương tiện",sec_target:"Nhắm mục tiêu",wv_t:"Sửa Widevine L1",wv_s:"Chỉ Qualcomm · chạm để khôi phục L1",at_t:"Tự động nhắm mục tiêu",at_s:"Tự động thêm ứng dụng mới cài vào danh sách mục tiêu",iv_title:"Khoảng kiểm tra",iv_desc:"Tần suất AlwaysStrong kiểm tra lại keybox và fingerprint.",iv_min:"Phút",done:"Xong",cfg_mode:"Chế độ chứng thực",cfg_auto_s:"Để keystore quyết định",cfg_gen_s:"Dựng toàn bộ chuỗi chứng chỉ",cfg_hack_s:"Chỉ vá chứng chỉ lá",cfg_default:"Mặc định",kbp_sel:"Chọn",add:"Thêm",pkg_desc:"Thêm gói không có trong danh sách bằng app id của nó.",fm_title:"Chọn tệp",beta_t:"Fingerprint beta",beta_s:"Nên dùng: bluejay, cubs, tangorpro",patch_fill:"Điền từ fingerprint",patch_desc:"Bản vá được chứng thực theo fingerprint. Chỉ ghi đè một phân vùng khi ứng dụng cần.",spp_s2:"Khớp chứng thực với fingerprint",tgt_s:"Ứng dụng, chế độ, keybox & bản vá",logs_s:"Lưu gói chẩn đoán",comm_s1:"Kênh Telegram · keybox & cập nhật",comm_s2:"Telegram · tin tức & hỗ trợ",coffee_t:"Mời tôi một ly cà phê",coffee_s:"Hỗ trợ phát triển",lang_title:"Ngôn ngữ",auto:"Tự cập nhật",fp_t:"Fingerprint",fp_s:"Làm mới mỗi giờ từ Pixel Canary",kb_t:"Keybox",kb_s:"Kiểm tra mỗi giờ, chỉ ghi khi mới hơn",status:"Trạng thái keybox",ind_t:"Chỉ báo",ind_s:"Hiện tiền tố trạng thái trong mô tả",rs_t:"Chặn giả mạo ROM",rs_s:"Vô hiệu hóa PixelProps / pihooks",int_t:"Khoảng kiểm tra",donate:"Quyên góp",ckbx:"Keybox riêng",ck_t:"Keybox riêng",ck_s:"Dùng keybox của bạn, tắt tải tự động",ck_pick:"Chọn tệp keybox",ck_none:"Chưa chọn tệp",ck_have:"keybox.xml",ck_bad:"Không phải keybox hợp lệ",ck_sel:"Keybox đã chọn:",fm_new:"Mới nhất",fm_old:"Cũ nhất",fm_empty:"Thư mục trống",fm_cancel:"Hủy",pak:"Ứng dụng mục tiêu",pak_t:"Ứng dụng mục tiêu",pak_s:"Chọn ứng dụng, chế độ & keybox",pak_search:"Tìm ứng dụng",pak_default:"Keybox mặc định",pak_import:"Nhập tệp keybox…",pak_mode:"Chế độ",pak_auto:"Tự động",pak_auto_s:"Để AlwaysStrong quyết định",pak_gen:"Tạo mới",pak_gen_s:"Tạo toàn bộ chuỗi chứng chỉ (!)",pak_hack:"Hack",pak_hack_s:"Sửa chứng chỉ lá (?)",pak_keybox:"Keybox",pak_apply:"Áp dụng",pak_ok:"OK",logs:"Thu thập nhật ký",logs_run:"Đang thu thập…",logs_done:"Đã lưu:",logs_fail:"Thất bại, chạy qua root shell",logs_slow:"Vẫn đang chạy, kiểm tra /sdcard",tab_main:"Cấu hình",tab_adv:"Nâng cao",adv:"Nâng cao",spoofvars:"Biến spoof",pak_menu:"Menu",pak_selall:"Chọn tất cả",pak_unnec:"Bỏ chọn ứng dụng không cần",pak_add_dlg:"Thêm gói",pak_add_ph2:"ten.goi",pak_selall_done:"Đã chọn tất cả ứng dụng",pak_unnec_done:"Đã bỏ chọn ứng dụng không cần",adv_note:"Dành cho trường hợp đặc biệt. Cứ để mặc định trừ khi một ứng dụng cần khác, chính mặc định mới đạt STRONG.",theme:"Giao diện",th_sys:"Hệ thống",th_light:"Sáng",th_dark:"Tối",ind_fetch:"Đang lấy trạng thái…",ind_ok:"Đã khôi phục chỉ báo trạng thái",ind_fail:"Không lấy được trạng thái, mất mạng? Lần kiểm tra mỗi giờ sẽ thêm lại",spf_t:"Giả mạo props hệ thống",spf_s:"Tắt nếu ứng dụng ví/ngân hàng lỗi",imp_t:"Nhập fingerprint",imp_s:"Tải tệp pif.json hoặc pif.prop",hrm_t:"Ẩn danh tính ROM",hrm_s:"Ẩn cả phiên bản ROM và công tắc sạc nhanh",spp_t:"Giả mạo bản vá bảo mật",spp_s:"Giữ ngày bản vá hệ thống bằng ngày được chứng thực, tắt thì ngày thật trở lại sau khi khởi động lại",applied:"Đã áp dụng, khởi động lại Play Integrity",imp_run:"Đang nhập…",imp_ok:"Đã nhập fingerprint",imp_bad:"Nhập thất bại",imp_none:"Không phải tệp pif.json / pif.prop",pak_add:"Thêm gói",pak_add_ph:"com.example.app",pak_add_bad:"Nhập tên gói hợp lệ",rst:"Đặt lại",rst_t:"Khôi phục mặc định",rst_s:"Hoàn tác mọi cài đặt ở đây và chạy lại Action",rst_dlg:"Khôi phục mặc định?",rst_body:"Mọi công tắc, biến spoof, khoảng kiểm tra và gói tùy chỉnh trở về giá trị cài đặt ban đầu, fingerprint tải về thay cho bản đã nhập. Keybox và gán keybox theo ứng dụng được giữ lại. Sau đó Action chạy lại.",rst_ok:"Đặt lại",rst_done:"Đã khôi phục mặc định, Action đang chạy",rst_fail:"Đặt lại thất bại, chạy reset_defaults.sh bằng shell root"},
    ar:{beta_fetching:"جارٍ جلب البصمات...",t_reboot_apply:"يُطبَّق بعد إعادة التشغيل",crt_t:"تنظيف آثار الروم",crt_s:"آثار أقل: اسم بناء بسيط وخصائص نظيفة",t_kb_deleted:"تم حذف الـ keybox",fm_s_name:"الاسم",fm_s_date:"التاريخ",fm_s_size:"الحجم",fm_s_type:"النوع",fm_all:"كل الملفات",u_min:"د",u_h:"س",v_auto:"تلقائي",spoofing:"انتحال",kb_auto:"فحص تلقائي",t_applied:"تم التطبيق ✅",t_applying:"جارٍ التطبيق",t_back_kb:"العودة إلى keybox التلقائي",t_back_fp:"العودة إلى fingerprint التلقائي",t_applied_next:"يُطبَّق عند التحديث التالي",t_log_timeout:"انتهت مهلة جمع السجلات",t_kb_imported:"تم استيراد keybox:",t_kb_selected:"تم اختيار keybox:",ck_selk:"الـ keybox المختار",t_no_apps:"لا توجد تطبيقات",fm_sel_fp:"اختر fingerprint",fm_sel_kb:"اختر keybox",wv_run:"تشغيل",wv_running:"يعمل…",wv_tap_again:"اضغط مجددًا",wv_perm:"دائم ولا يمكن التراجع عنه. اضغط مجددًا للتأكيد.",wv_installed:"تم تثبيت keybox L1. أعد تثبيت Netflix للتطبيق.",wv_failed:"فشل، راجع السجلات",wv_ok:"تم تثبيت keybox لـ Widevine L1",wv_fail_toast:"فشل إصلاح Widevine",wv_unsup:"غير مدعوم على هذا الجهاز",wv_unsup2:"KmInstallKeybox غير موجود، هذا الجهاز غير مدعوم",sec_auto:"تلقائي",sec_set:"الإعدادات",sec_comm:"المجتمع والدعم",sec_fpsrc:"مصدر fingerprint",sec_media:"الوسائط",sec_target:"الاستهداف",wv_t:"إصلاح Widevine L1",wv_s:"Qualcomm فقط · اضغط لاستعادة L1",at_t:"استهداف تلقائي",at_s:"إضافة التطبيقات المثبّتة حديثًا إلى قائمة الأهداف تلقائيًا",iv_title:"فترة الفحص",iv_desc:"كم مرة يعيد AlwaysStrong فحص keybox وfingerprint.",iv_min:"دقائق",done:"تم",cfg_mode:"وضع الإثبات",cfg_auto_s:"دع المخزن (keystore) يقرر",cfg_gen_s:"بناء سلسلة الشهادات كاملة",cfg_hack_s:"ترقيع الشهادة الطرفية فقط",cfg_default:"الافتراضي",kbp_sel:"اختيار",add:"إضافة",pkg_desc:"أضف حزمة غير مدرجة عبر معرّف تطبيقها.",fm_title:"اختر ملفًا",beta_t:"fingerprint التجريبية",beta_s:"الموصى به: bluejay, cubs, tangorpro",patch_fill:"املأ من fingerprint",patch_desc:"الترقيع المُصدَّق يتبع fingerprint. تجاوز قسمًا فقط إذا احتاج تطبيق ذلك.",spp_s2:"طابق الإثبات مع fingerprint",tgt_s:"التطبيقات والوضع وkeybox والترقيع",logs_s:"احفظ حزمة تشخيص",comm_s1:"قناة Telegram · keyboxes وتحديثات",comm_s2:"Telegram · أخبار ودعم",coffee_t:"اشترِ لي قهوة",coffee_s:"ادعم التطوير",lang_title:"اللغة",auto:"تحديث تلقائي",fp_t:"البصمة",fp_s:"تحديث كل ساعة من Pixel Canary",kb_t:"Keybox",kb_s:"فحص كل ساعة، يكتب فقط إذا كان أحدث",status:"حالة keybox",ind_t:"مؤشر الحالة",ind_s:"عرض بادئة الحالة في الوصف",rs_t:"حظر انتحال ROM",rs_s:"تعطيل PixelProps / pihooks",int_t:"التحقق كل",donate:"تبرع",ckbx:"keybox خاص",ck_t:"keybox خاص",ck_s:"استخدم keybox الخاص بك, التنزيل التلقائي متوقف",ck_pick:"اختر ملف keybox",ck_none:"لم يتم اختيار ملف",ck_have:"keybox.xml",ck_bad:"ليس keybox صالحًا",ck_sel:"الـ keybox المختار:",fm_new:"الأحدث",fm_old:"الأقدم",fm_empty:"مجلد فارغ",fm_cancel:"إلغاء",pak:"التطبيقات المستهدفة",pak_t:"التطبيقات المستهدفة",pak_s:"اختر التطبيقات والوضع وkeybox",pak_search:"ابحث عن تطبيق",pak_default:"keybox الافتراضي",pak_import:"استيراد ملف keybox…",pak_mode:"الوضع",pak_auto:"تلقائي",pak_auto_s:"دع AlwaysStrong يقرر",pak_gen:"توليد",pak_gen_s:"توليد سلسلة الشهادات كاملة (!)",pak_hack:"Hack",pak_hack_s:"تعديل الشهادة الطرفية (?)",pak_keybox:"Keybox",pak_apply:"تطبيق",pak_ok:"موافق",logs:"جمع السجلات",logs_run:"يجري الجمع…",logs_done:"تم الحفظ:",logs_fail:"فشل, شغّله عبر صدفة الجذر",logs_slow:"لا يزال يعمل, راجع /sdcard",tab_main:"الإعدادات",tab_adv:"متقدم",adv:"متقدم",spoofvars:"متغيرات spoof",pak_menu:"القائمة",pak_selall:"تحديد الكل",pak_unnec:"إلغاء غير الضروري",pak_add_dlg:"إضافة حزمة",pak_add_ph2:"اسم.الحزمة",pak_selall_done:"تم تحديد كل التطبيقات",pak_unnec_done:"تم إلغاء التطبيقات غير الضرورية",adv_note:"هذه لحالات خاصة. اتركها على الوضع الافتراضي ما لم يحتج تطبيق غير ذلك, الإعدادات الافتراضية هي التي تجتاز STRONG.",theme:"المظهر",th_sys:"النظام",th_light:"فاتح",th_dark:"داكن",ind_fetch:"جارٍ جلب الحالة…",ind_ok:"تمت استعادة مؤشر الحالة",ind_fail:"تعذر جلب الحالة, لا يوجد اتصال؟ الفحص كل ساعة سيعيدها",spf_t:"انتحال خصائص النظام",spf_s:"أوقفه إذا فشل تطبيق محفظة أو بنك",imp_t:"استيراد fingerprint",imp_s:"حمّل ملف pif.json أو pif.prop",hrm_t:"إخفاء هوية الروم",hrm_s:"يخفي أيضًا إصدار الروم ومفتاح الشحن السريع",spp_t:"انتحال ترقيع الأمان",spp_s:"يبقي تاريخ ترقيع النظام مطابقًا للمُصدَّق, عند الإيقاف يعود التاريخ الحقيقي بعد إعادة التشغيل",applied:"تم التطبيق, إعادة تشغيل Play Integrity",imp_run:"جارٍ الاستيراد…",imp_ok:"تم استيراد fingerprint",imp_bad:"فشل الاستيراد",imp_none:"ليس ملف pif.json / pif.prop",pak_add:"إضافة حزمة",pak_add_ph:"com.example.app",pak_add_bad:"أدخل اسم حزمة صالحًا",rst:"إعادة تعيين",rst_t:"استعادة الإعدادات الافتراضية",rst_s:"التراجع عن كل الإعدادات هنا وإعادة تشغيل Action",rst_dlg:"استعادة الإعدادات الافتراضية؟",rst_body:"تعود كل المفاتيح ومتغيرات spoof وفترة الفحص والحزم المخصصة إلى قيم التثبيت الأولى، ويحل fingerprint المُنزَّل محل المستورد. يُحتفظ بـ keybox وتعيينات keybox لكل تطبيق. ثم يعمل Action مجددًا.",rst_ok:"إعادة تعيين",rst_done:"تمت الاستعادة, Action يعمل",rst_fail:"فشلت الاستعادة, شغّل reset_defaults.sh من صدفة root"},
    zh:{beta_fetching:"正在获取指纹...",t_reboot_apply:"重启后生效",crt_t:"清理 ROM 痕迹",crt_s:"减少痕迹：简洁的版本名、干净的属性",t_kb_deleted:"已删除 keybox",fm_s_name:"名称",fm_s_date:"日期",fm_s_size:"大小",fm_s_type:"类型",fm_all:"所有文件",u_min:"分钟",u_h:"小时",v_auto:"自动",spoofing:"伪装为",kb_auto:"自动检查",t_applied:"已应用 ✅",t_applying:"正在应用",t_back_kb:"已恢复自动 keybox",t_back_fp:"已恢复自动指纹",t_applied_next:"将在下次刷新时应用",t_log_timeout:"日志收集超时",t_kb_imported:"已导入 keybox：",t_kb_selected:"已选择 keybox：",ck_selk:"已选 keybox",t_no_apps:"没有应用",fm_sel_fp:"选择指纹",fm_sel_kb:"选择 keybox",wv_run:"运行",wv_running:"运行中…",wv_tap_again:"再次点按",wv_perm:"永久且无法撤销。再次点按以确认。",wv_installed:"已安装 L1 keybox。重新安装 Netflix 以生效。",wv_failed:"失败，请查看日志",wv_ok:"已安装 Widevine L1 keybox",wv_fail_toast:"Widevine 修复失败",wv_unsup:"此设备不支持",wv_unsup2:"没有 KmInstallKeybox，此设备不受支持",sec_auto:"自动",sec_set:"设置",sec_comm:"社区与支持",sec_fpsrc:"指纹来源",sec_media:"媒体",sec_target:"目标选择",wv_t:"Widevine L1 修复",wv_s:"仅限 Qualcomm · 点按以恢复 L1",at_t:"自动目标",at_s:"自动将新安装的应用加入目标列表",iv_title:"检查间隔",iv_desc:"AlwaysStrong 重新检查 keybox 和指纹的频率。",iv_min:"分钟",done:"完成",cfg_mode:"认证模式",cfg_auto_s:"交给 keystore 决定",cfg_gen_s:"构建完整证书链",cfg_hack_s:"仅修补叶证书",cfg_default:"默认",kbp_sel:"选择",add:"添加",pkg_desc:"通过应用 id 添加未列出的包。",fm_title:"选择文件",beta_t:"Beta 指纹",beta_s:"推荐：bluejay、cubs、tangorpro",patch_fill:"从指纹填充",patch_desc:"认证的补丁随指纹而定。仅在应用需要时才覆盖某个分区。",spp_s2:"让认证与指纹一致",tgt_s:"应用、模式、keybox 和补丁",logs_s:"保存诊断包",comm_s1:"Telegram 频道 · keybox 与更新",comm_s2:"Telegram · 新闻与支持",coffee_t:"请我喝咖啡",coffee_s:"支持开发",lang_title:"语言",auto:"自动更新",fp_t:"指纹",fp_s:"每小时从 Pixel Canary 刷新",kb_t:"Keybox",kb_s:"每小时检查，仅在更新时写入",status:"Keybox 状态",ind_t:"状态指示",ind_s:"在描述中显示状态前缀",rs_t:"屏蔽 ROM 伪装",rs_s:"禁用 PixelProps / pihooks",int_t:"检查间隔",donate:"捐赠",ckbx:"自定义 keybox",ck_t:"自定义 keybox",ck_s:"使用你自己的 keybox, 关闭自动获取",ck_pick:"选择 keybox 文件",ck_none:"未选择文件",ck_have:"keybox.xml",ck_bad:"不是有效的 keybox",ck_sel:"已选 keybox：",fm_new:"最新",fm_old:"最旧",fm_empty:"文件夹为空",fm_cancel:"取消",pak:"目标应用",pak_t:"目标应用",pak_s:"选择应用、模式与 keybox",pak_search:"搜索应用",pak_default:"默认 keybox",pak_import:"导入 keybox 文件…",pak_mode:"模式",pak_auto:"自动",pak_auto_s:"交给 AlwaysStrong 决定",pak_gen:"生成",pak_gen_s:"生成完整证书链 (!)",pak_hack:"Hack",pak_hack_s:"修改叶证书 (?)",pak_keybox:"Keybox",pak_apply:"应用",pak_ok:"确定",logs:"收集日志",logs_run:"收集中…",logs_done:"已保存：",logs_fail:"失败, 请通过 root shell 运行",logs_slow:"仍在运行, 请查看 /sdcard",tab_main:"配置",tab_adv:"高级",adv:"高级",spoofvars:"Spoof 变量",pak_menu:"菜单",pak_selall:"全选",pak_unnec:"取消不必要的",pak_add_dlg:"添加自定义包名",pak_add_ph2:"包名",pak_selall_done:"已选择全部应用",pak_unnec_done:"已取消不必要的应用",adv_note:"这些用于特殊情况。除非某个应用需要，否则保持默认, 通过 STRONG 的正是默认值。",theme:"主题",th_sys:"跟随系统",th_light:"浅色",th_dark:"深色",ind_fetch:"正在获取状态…",ind_ok:"状态指示已恢复",ind_fail:"未获取到状态, 没有网络？每小时检查会补回来",spf_t:"伪装系统 props",spf_s:"若钱包/银行应用异常请关闭",imp_t:"导入指纹",imp_s:"加载 pif.json 或 pif.prop 文件",hrm_t:"隐藏 ROM 标识",hrm_s:"同时隐藏 ROM 版本与快充开关",spp_t:"伪装安全补丁",spp_s:"让系统补丁日期与认证值一致, 关闭后重启会显示真实日期",applied:"已应用, 正在重启 Play Integrity",imp_run:"正在导入…",imp_ok:"指纹已导入",imp_bad:"导入失败",imp_none:"不是 pif.json / pif.prop 文件",pak_add:"添加自定义包名",pak_add_ph:"com.example.app",pak_add_bad:"请输入有效的包名",rst:"重置",rst_t:"恢复默认设置",rst_s:"撤销此处所有设置并重新运行 Action",rst_dlg:"恢复默认设置？",rst_body:"所有开关、spoof 变量、检查间隔和自定义包都会恢复到初始安装值，下载的 fingerprint 会替换导入的。你的 keybox 和按应用的 keybox 分配会保留。随后 Action 会重新运行。",rst_ok:"重置",rst_done:"已恢复默认, Action 正在运行",rst_fail:"重置失败, 请在 root shell 中运行 reset_defaults.sh"},
    ja:{beta_fetching:"フィンガープリントを取得中...",t_reboot_apply:"再起動後に適用されます",crt_t:"ROMの痕跡を消す",crt_s:"痕跡を減らす: シンプルなビルド名、整ったprop",t_kb_deleted:"keybox を削除しました",fm_s_name:"名前",fm_s_date:"日付",fm_s_size:"サイズ",fm_s_type:"種類",fm_all:"すべてのファイル",u_min:"分",u_h:"時間",v_auto:"自動",spoofing:"偽装中",kb_auto:"自動チェック",t_applied:"適用しました ✅",t_applying:"適用中",t_back_kb:"自動 keybox に戻しました",t_back_fp:"自動フィンガープリントに戻しました",t_applied_next:"次回の更新で適用されます",t_log_timeout:"ログ収集がタイムアウトしました",t_kb_imported:"keybox を取り込みました:",t_kb_selected:"keybox を選択:",ck_selk:"選択中の keybox",t_no_apps:"アプリなし",fm_sel_fp:"フィンガープリントを選択",fm_sel_kb:"keybox を選択",wv_run:"実行",wv_running:"実行中…",wv_tap_again:"もう一度タップ",wv_perm:"永続的で元に戻せません。確認するにはもう一度タップ。",wv_installed:"L1 keybox をインストールしました。適用するには Netflix を再インストール。",wv_failed:"失敗、ログを確認",wv_ok:"Widevine L1 keybox をインストールしました",wv_fail_toast:"Widevine 修正に失敗",wv_unsup:"この端末では非対応",wv_unsup2:"KmInstallKeybox がなく、この端末は非対応です",sec_auto:"自動",sec_set:"設定",sec_comm:"コミュニティとサポート",sec_fpsrc:"フィンガープリントのソース",sec_media:"メディア",sec_target:"ターゲット",wv_t:"Widevine L1 修正",wv_s:"Qualcomm のみ · タップして L1 を復元",at_t:"自動ターゲット",at_s:"新しくインストールしたアプリを自動でターゲットに追加",iv_title:"チェック間隔",iv_desc:"AlwaysStrong が keybox と指紋を再確認する頻度。",iv_min:"分",done:"完了",cfg_mode:"アテステーションモード",cfg_auto_s:"keystore に任せる",cfg_gen_s:"証明書チェーン全体を構築",cfg_hack_s:"リーフ証明書のみを修正",cfg_default:"既定",kbp_sel:"選択",add:"追加",pkg_desc:"一覧にないパッケージをアプリ ID で追加します。",fm_title:"ファイルを選択",beta_t:"ベータのフィンガープリント",beta_s:"おすすめ: bluejay、cubs、tangorpro",patch_fill:"フィンガープリントから入力",patch_desc:"認証されたパッチはフィンガープリントに従います。アプリが必要とする場合のみパーティションを上書きします。",spp_s2:"アテステーションをフィンガープリントに合わせる",tgt_s:"アプリ・モード・keybox・パッチ",logs_s:"診断バンドルを保存",comm_s1:"Telegram チャンネル · keybox と更新",comm_s2:"Telegram · ニュースとサポート",coffee_t:"コーヒーをおごる",coffee_s:"開発を支援",lang_title:"言語",auto:"自動更新",fp_t:"フィンガープリント",fp_s:"Pixel Canaryから毎時更新",kb_t:"Keybox",kb_s:"毎時チェック、新しい場合のみ書き込み",status:"Keybox の状態",ind_t:"ステータス表示",ind_s:"説明にステータスプレフィックスを表示",rs_t:"ROM 偽装をブロック",rs_s:"PixelProps / pihooks を無効化",int_t:"チェック間隔",donate:"寄付",ckbx:"独自のkeybox",ck_t:"独自のkeybox",ck_s:"自分のkeyboxを使う, 自動取得はオフ",ck_pick:"keyboxファイルを選択",ck_none:"ファイル未選択",ck_have:"keybox.xml",ck_bad:"有効なkeyboxではありません",ck_sel:"選択中のkeybox:",fm_new:"新しい順",fm_old:"古い順",fm_empty:"空のフォルダ",fm_cancel:"キャンセル",pak:"対象アプリ",pak_t:"対象アプリ",pak_s:"アプリ・モード・keyboxを選ぶ",pak_search:"アプリを検索",pak_default:"既定のkeybox",pak_import:"keyboxファイルを取り込む…",pak_mode:"モード",pak_auto:"自動",pak_auto_s:"AlwaysStrongに任せる",pak_gen:"生成",pak_gen_s:"証明書チェーン全体を生成 (!)",pak_hack:"Hack",pak_hack_s:"リーフ証明書を書き換える (?)",pak_keybox:"Keybox",pak_apply:"適用",pak_ok:"OK",logs:"ログを収集",logs_run:"収集中…",logs_done:"保存しました:",logs_fail:"失敗, root シェルで実行してください",logs_slow:"実行中, /sdcard を確認",tab_main:"設定",tab_adv:"詳細設定",adv:"詳細設定",spoofvars:"spoof 変数",pak_menu:"メニュー",pak_selall:"すべて選択",pak_unnec:"不要なものを解除",pak_add_dlg:"パッケージを追加",pak_add_ph2:"パッケージ名",pak_selall_done:"すべてのアプリを選択しました",pak_unnec_done:"不要なアプリを解除しました",adv_note:"これは例外的なケース向けです。アプリが必要としない限り既定のままに, STRONG を通すのは既定値です。",theme:"テーマ",th_sys:"システム",th_light:"ライト",th_dark:"ダーク",ind_fetch:"状態を取得中…",ind_ok:"ステータス表示を復元しました",ind_fail:"状態を取得できません, 接続なし？毎時のチェックで戻ります",spf_t:"システムpropsを偽装",spf_s:"ウォレット/銀行アプリが失敗する場合はオフに",imp_t:"フィンガープリントを取り込む",imp_s:"pif.json または pif.prop を読み込む",hrm_t:"ROMの身元を隠す",hrm_s:"ROMバージョンと急速充電スイッチも隠します",spp_t:"セキュリティパッチを偽装",spp_s:"システムのパッチ日付を認証済みの値に合わせます, オフなら再起動後に実際の日付に戻ります",applied:"適用しました, Play Integrity を再起動中",imp_run:"取り込み中…",imp_ok:"フィンガープリントを取り込みました",imp_bad:"取り込みに失敗しました",imp_none:"pif.json / pif.prop ファイルではありません",pak_add:"パッケージを追加",pak_add_ph:"com.example.app",pak_add_bad:"有効なパッケージ名を入力してください",rst:"リセット",rst_t:"初期設定に戻す",rst_s:"ここでの設定をすべて元に戻し、Action を再実行",rst_dlg:"初期設定に戻しますか？",rst_body:"すべてのスイッチ、spoof 変数、チェック間隔、カスタムパッケージがインストール時の初期値に戻り、取得した fingerprint がインポート済みのものを置き換えます。keybox とアプリ別 keybox 割り当ては保持されます。その後 Action が再実行されます。",rst_ok:"リセット",rst_done:"初期設定に戻しました, Action 実行中",rst_fail:"リセット失敗, root シェルで reset_defaults.sh を実行してください"},
    ko:{beta_fetching:"지문을 가져오는 중...",t_reboot_apply:"재부팅 후 적용됩니다",crt_t:"ROM 흔적 정리",crt_s:"흔적 줄이기: 단순한 빌드 이름, 깔끔한 prop",t_kb_deleted:"keybox 삭제됨",fm_s_name:"이름",fm_s_date:"날짜",fm_s_size:"크기",fm_s_type:"유형",fm_all:"모든 파일",u_min:"분",u_h:"시간",v_auto:"자동",spoofing:"위장 중",kb_auto:"자동 확인",t_applied:"적용됨 ✅",t_applying:"적용 중",t_back_kb:"자동 keybox로 되돌림",t_back_fp:"자동 지문으로 되돌림",t_applied_next:"다음 새로고침에 적용됨",t_log_timeout:"로그 수집 시간 초과",t_kb_imported:"keybox 가져옴:",t_kb_selected:"keybox 선택됨:",ck_selk:"선택된 keybox",t_no_apps:"앱 없음",fm_sel_fp:"지문 선택",fm_sel_kb:"keybox 선택",wv_run:"실행",wv_running:"실행 중…",wv_tap_again:"다시 탭",wv_perm:"영구적이며 되돌릴 수 없습니다. 확인하려면 다시 탭하세요.",wv_installed:"L1 keybox 설치됨. 적용하려면 Netflix를 재설치하세요.",wv_failed:"실패, 로그 확인",wv_ok:"Widevine L1 keybox 설치됨",wv_fail_toast:"Widevine 수정 실패",wv_unsup:"이 기기에서 지원되지 않음",wv_unsup2:"KmInstallKeybox 없음, 이 기기는 지원되지 않음",sec_auto:"자동",sec_set:"설정",sec_comm:"커뮤니티 및 지원",sec_fpsrc:"지문 소스",sec_media:"미디어",sec_target:"대상 지정",wv_t:"Widevine L1 수정",wv_s:"Qualcomm 전용 · 탭하여 L1 복원",at_t:"자동 대상 지정",at_s:"새로 설치된 앱을 대상 목록에 자동 추가",iv_title:"확인 간격",iv_desc:"AlwaysStrong이 keybox와 지문을 다시 확인하는 주기.",iv_min:"분",done:"완료",cfg_mode:"증명 모드",cfg_auto_s:"keystore가 결정하도록",cfg_gen_s:"전체 인증서 체인 구성",cfg_hack_s:"리프 인증서만 패치",cfg_default:"기본값",kbp_sel:"선택",add:"추가",pkg_desc:"목록에 없는 패키지를 앱 ID로 추가합니다.",fm_title:"파일 선택",beta_t:"베타 지문",beta_s:"추천: bluejay, cubs, tangorpro",patch_fill:"지문에서 채우기",patch_desc:"증명된 패치는 지문을 따릅니다. 앱이 필요할 때만 파티션을 재정의하세요.",spp_s2:"증명을 지문에 맞추기",tgt_s:"앱, 모드, keybox 및 패치",logs_s:"진단 번들 저장",comm_s1:"Telegram 채널 · keybox 및 업데이트",comm_s2:"Telegram · 소식 및 지원",coffee_t:"커피 한 잔 사주기",coffee_s:"개발 지원",lang_title:"언어",auto:"자동 업데이트",fp_t:"지문",fp_s:"매시간 Pixel Canary에서 새로고침",kb_t:"Keybox",kb_s:"매시간 확인, 새 것일 때만 기록",status:"Keybox 상태",ind_t:"상태 표시",ind_s:"설명에 상태 접두사 표시",rs_t:"ROM 스푸핑 차단",rs_s:"PixelProps / pihooks 비활성화",int_t:"확인 간격",donate:"후원",ckbx:"사용자 keybox",ck_t:"사용자 keybox",ck_s:"내 keybox 사용, 자동 내려받기 끔",ck_pick:"keybox 파일 선택",ck_none:"선택된 파일 없음",ck_have:"keybox.xml",ck_bad:"유효한 keybox가 아님",ck_sel:"선택된 keybox:",fm_new:"최신순",fm_old:"오래된순",fm_empty:"빈 폴더",fm_cancel:"취소",pak:"대상 앱",pak_t:"대상 앱",pak_s:"앱, 모드, keybox 선택",pak_search:"앱 검색",pak_default:"기본 keybox",pak_import:"keybox 파일 가져오기…",pak_mode:"모드",pak_auto:"자동",pak_auto_s:"AlwaysStrong에 맡기기",pak_gen:"생성",pak_gen_s:"인증서 체인 전체 생성 (!)",pak_hack:"Hack",pak_hack_s:"리프 인증서 변조 (?)",pak_keybox:"Keybox",pak_apply:"적용",pak_ok:"확인",logs:"로그 수집",logs_run:"수집 중…",logs_done:"저장됨:",logs_fail:"실패, 루트 셸에서 실행하세요",logs_slow:"실행 중, /sdcard 확인",tab_main:"설정",tab_adv:"고급",adv:"고급",spoofvars:"spoof 변수",pak_menu:"메뉴",pak_selall:"전체 선택",pak_unnec:"불필요한 항목 해제",pak_add_dlg:"패키지 추가",pak_add_ph2:"패키지.이름",pak_selall_done:"모든 앱을 선택했습니다",pak_unnec_done:"불필요한 앱을 해제했습니다",adv_note:"예외적인 경우를 위한 설정입니다. 앱이 요구하지 않는 한 기본값으로 두세요, STRONG을 통과시키는 것이 기본값입니다.",theme:"테마",th_sys:"시스템",th_light:"밝게",th_dark:"어둡게",ind_fetch:"상태 가져오는 중…",ind_ok:"상태 표시를 복원했습니다",ind_fail:"상태를 가져오지 못했습니다, 연결이 없나요? 매시간 확인이 다시 채웁니다",spf_t:"시스템 props 스푸핑",spf_s:"지갑/은행 앱이 실패하면 끄세요",imp_t:"지문 가져오기",imp_s:"pif.json 또는 pif.prop 파일 불러오기",hrm_t:"ROM 정체 숨기기",hrm_s:"ROM 버전과 고속 충전 스위치도 숨깁니다",spp_t:"보안 패치 스푸핑",spp_s:"시스템 패치 날짜를 인증된 값과 같게 유지, 끄면 재부팅 후 실제 날짜가 보입니다",applied:"적용됨, Play Integrity 재시작 중",imp_run:"가져오는 중…",imp_ok:"지문을 가져왔습니다",imp_bad:"가져오기 실패",imp_none:"pif.json / pif.prop 파일이 아닙니다",pak_add:"패키지 추가",pak_add_ph:"com.example.app",pak_add_bad:"올바른 패키지 이름을 입력하세요",rst:"초기화",rst_t:"기본값으로 되돌리기",rst_s:"여기의 모든 설정을 되돌리고 Action을 다시 실행",rst_dlg:"기본값으로 되돌릴까요?",rst_body:"모든 스위치, spoof 변수, 확인 간격, 사용자 패키지가 설치 초기값으로 돌아가고, 내려받은 fingerprint가 가져온 것을 대체합니다. keybox와 앱별 keybox 지정은 유지됩니다. 이후 Action이 다시 실행됩니다.",rst_ok:"초기화",rst_done:"기본값 복원됨, Action 실행 중",rst_fail:"초기화 실패, root 셸에서 reset_defaults.sh를 실행하세요"},
    hi:{beta_fetching:"फ़िंगरप्रिंट लाए जा रहे हैं...",t_reboot_apply:"रीबूट के बाद लागू होगा",crt_t:"ROM के निशान साफ़ करें",crt_s:"कम निशान: सादा बिल्ड नाम, साफ़ props",t_kb_deleted:"keybox हटाया गया",fm_s_name:"नाम",fm_s_date:"तिथि",fm_s_size:"आकार",fm_s_type:"प्रकार",fm_all:"सभी फ़ाइलें",u_min:"मि",u_h:"घं",v_auto:"स्वतः",spoofing:"स्पूफ़िंग",kb_auto:"स्वतः जाँच",t_applied:"लागू हुआ ✅",t_applying:"लागू हो रहा",t_back_kb:"स्वचालित keybox पर वापस",t_back_fp:"स्वचालित fingerprint पर वापस",t_applied_next:"अगली रिफ़्रेश पर लागू",t_log_timeout:"लॉग संग्रह का समय समाप्त",t_kb_imported:"keybox आयात हुआ:",t_kb_selected:"keybox चुना गया:",ck_selk:"चुना गया keybox",t_no_apps:"कोई ऐप नहीं",fm_sel_fp:"fingerprint चुनें",fm_sel_kb:"keybox चुनें",wv_run:"चलाएँ",wv_running:"चल रहा…",wv_tap_again:"फिर टैप करें",wv_perm:"स्थायी है और वापस नहीं लिया जा सकता। पुष्टि के लिए फिर टैप करें।",wv_installed:"L1 keybox इंस्टॉल हुआ। लागू करने के लिए Netflix फिर इंस्टॉल करें।",wv_failed:"विफल, लॉग देखें",wv_ok:"Widevine L1 keybox इंस्टॉल हुआ",wv_fail_toast:"Widevine सुधार विफल",wv_unsup:"इस डिवाइस पर समर्थित नहीं",wv_unsup2:"KmInstallKeybox मौजूद नहीं, यह डिवाइस समर्थित नहीं",sec_auto:"स्वचालित",sec_set:"सेटिंग्स",sec_comm:"समुदाय और सहायता",sec_fpsrc:"फिंगरप्रिंट स्रोत",sec_media:"मीडिया",sec_target:"लक्ष्यीकरण",wv_t:"Widevine L1 सुधार",wv_s:"केवल Qualcomm · L1 बहाल करने के लिए टैप करें",at_t:"स्वतः लक्ष्यीकरण",at_s:"नई इंस्टॉल ऐप्स को लक्ष्य सूची में स्वतः जोड़ें",iv_title:"जाँच अंतराल",iv_desc:"AlwaysStrong keybox और fingerprint को कितनी बार दोबारा जाँचता है।",iv_min:"मिनट",done:"हो गया",cfg_mode:"अटेस्टेशन मोड",cfg_auto_s:"keystore को तय करने दें",cfg_gen_s:"पूरी सर्टिफ़िकेट चेन बनाएँ",cfg_hack_s:"केवल लीफ़ सर्टिफ़िकेट पैच करें",cfg_default:"डिफ़ॉल्ट",kbp_sel:"चुनें",add:"जोड़ें",pkg_desc:"सूची में न होने वाला पैकेज उसकी ऐप आईडी से जोड़ें।",fm_title:"फ़ाइल चुनें",beta_t:"बीटा फिंगरप्रिंट",beta_s:"सुझाव: bluejay, cubs, tangorpro",patch_fill:"fingerprint से भरें",patch_desc:"अटेस्टेड पैच fingerprint का अनुसरण करता है। किसी ऐप को ज़रूरत हो तभी किसी पार्टिशन को ओवरराइड करें।",spp_s2:"अटेस्टेशन को fingerprint से मिलाएँ",tgt_s:"ऐप्स, मोड, keybox और पैच",logs_s:"डायग्नॉस्टिक बंडल सहेजें",comm_s1:"Telegram चैनल · keybox और अपडेट",comm_s2:"Telegram · समाचार और सहायता",coffee_t:"मुझे एक कॉफ़ी पिलाएँ",coffee_s:"विकास का समर्थन करें",lang_title:"भाषा",auto:"स्वतः अपडेट",fp_t:"फिंगरप्रिंट",fp_s:"हर घंटे Pixel Canary से ताज़ा",kb_t:"Keybox",kb_s:"हर घंटे जाँच, नया होने पर ही लिखें",status:"Keybox स्थिति",ind_t:"स्थिति संकेतक",ind_s:"विवरण में स्थिति उपसर्ग दिखाएं",rs_t:"ROM स्पूफ ब्लॉक करें",rs_s:"PixelProps / pihooks बंद करें",int_t:"हर बार जाँच",donate:"दान",ckbx:"अपना keybox",ck_t:"अपना keybox",ck_s:"अपना keybox इस्तेमाल करें, ऑटो-डाउनलोड बंद",ck_pick:"keybox फ़ाइल चुनें",ck_none:"कोई फ़ाइल नहीं चुनी",ck_have:"keybox.xml",ck_bad:"यह वैध keybox नहीं है",ck_sel:"चुना गया keybox:",fm_new:"नए पहले",fm_old:"पुराने पहले",fm_empty:"खाली फ़ोल्डर",fm_cancel:"रद्द करें",pak:"लक्ष्य ऐप्स",pak_t:"लक्ष्य ऐप्स",pak_s:"ऐप, मोड और keybox चुनें",pak_search:"ऐप खोजें",pak_default:"डिफ़ॉल्ट keybox",pak_import:"keybox फ़ाइल आयात करें…",pak_mode:"मोड",pak_auto:"ऑटो",pak_auto_s:"AlwaysStrong को तय करने दें",pak_gen:"जनरेट",pak_gen_s:"पूरी सर्टिफ़िकेट चेन बनाएँ (!)",pak_hack:"Hack",pak_hack_s:"लीफ़ सर्टिफ़िकेट बदलें (?)",pak_keybox:"Keybox",pak_apply:"लागू करें",pak_ok:"ठीक है",logs:"लॉग एकत्र करें",logs_run:"एकत्र हो रहा…",logs_done:"सहेजा गया:",logs_fail:"विफल, रूट शेल से चलाएँ",logs_slow:"अभी भी चल रहा, /sdcard देखें",tab_main:"कॉन्फ़िगरेशन",tab_adv:"उन्नत",adv:"उन्नत",spoofvars:"spoof वेरिएबल",pak_menu:"मेन्यू",pak_selall:"सभी चुनें",pak_unnec:"अनावश्यक हटाएँ",pak_add_dlg:"पैकेज जोड़ें",pak_add_ph2:"पैकेज.नाम",pak_selall_done:"सभी ऐप चुने गए",pak_unnec_done:"अनावश्यक ऐप हटाए गए",adv_note:"ये विशेष स्थितियों के लिए हैं। जब तक कोई ऐप न कहे, डिफ़ॉल्ट ही रहने दें, STRONG डिफ़ॉल्ट मानों से ही पास होता है।",theme:"थीम",th_sys:"सिस्टम",th_light:"हल्का",th_dark:"गहरा",ind_fetch:"स्थिति ली जा रही…",ind_ok:"स्थिति संकेतक वापस आ गया",ind_fail:"स्थिति नहीं मिली, कनेक्शन नहीं? हर घंटे की जाँच इसे वापस जोड़ देगी",spf_t:"सिस्टम props स्पूफ़ करें",spf_s:"वॉलेट/बैंक ऐप फेल हो तो बंद करें",imp_t:"फिंगरप्रिंट आयात करें",imp_s:"pif.json या pif.prop फ़ाइल लोड करें",hrm_t:"ROM पहचान छिपाएँ",hrm_s:"ROM संस्करण और फ़ास्ट-चार्ज स्विच भी छिपाता है",spp_t:"सुरक्षा पैच स्पूफ़ करें",spp_s:"सिस्टम पैच तिथि को अटेस्टेड तिथि के बराबर रखता है, बंद करने पर रीबूट के बाद असली तिथि दिखेगी",applied:"लागू हुआ, Play Integrity पुनः चालू हो रहा है",imp_run:"आयात हो रहा…",imp_ok:"फिंगरप्रिंट आयात हुआ",imp_bad:"आयात विफल",imp_none:"यह pif.json / pif.prop फ़ाइल नहीं है",pak_add:"पैकेज जोड़ें",pak_add_ph:"com.example.app",pak_add_bad:"मान्य पैकेज नाम दर्ज करें",rst:"रीसेट",rst_t:"डिफ़ॉल्ट पर लौटें",rst_s:"यहाँ की सभी सेटिंग वापस लें और Action फिर चलाएँ",rst_dlg:"डिफ़ॉल्ट पर लौटें?",rst_body:"सभी स्विच, spoof वेरिएबल, जाँच अंतराल और कस्टम पैकेज इंस्टॉल के डिफ़ॉल्ट पर लौट जाते हैं, और डाउनलोड किया fingerprint आयातित की जगह लेता है। आपका keybox और प्रति-ऐप keybox असाइनमेंट बने रहते हैं। फिर Action दोबारा चलता है।",rst_ok:"रीसेट",rst_done:"डिफ़ॉल्ट बहाल, Action चल रहा है",rst_fail:"रीसेट विफल, root शेल से reset_defaults.sh चलाएँ"},
  };
  // keybox type pill label (RKP stays verbatim; only "Hardware" is translated)
  (function(){ var H={tr:"Donanım",ru:"Аппаратный",es:"Hardware",pt:"Hardware",de:"Hardware",fr:"Matériel",it:"Hardware",id:"Perangkat keras",vi:"Phần cứng",ar:"عتاد",zh:"硬件",ja:"ハードウェア",ko:"하드웨어",hi:"हार्डवेयर"}; for(var _k in H){ if(AS_I[_k]) AS_I[_k].kb_hw=H[_k]; } })();
  // manufacturer matcher strings (section, toggle, live status), every language
  (function(){ var T={
    tr:{sec_mfr:"Üretici eşleme",mm_none:"Kurulu değil, modülü almak için dokun",mm_match_t:"Üreticiyi eşle",mm_match_s:"Cihazı keybox'ın markası olarak göster",mm_matched:"Eşlendi:",mm_nokb:"Eşlenecek RKP keybox yok",mm_on:"Üretici eşleniyor…",mm_off:"Üretici eşleme kapalı"},
    ru:{sec_mfr:"Сопоставление производителя",mm_none:"Не установлен, нажмите, чтобы скачать модуль",mm_match_t:"Сопоставить производителя",mm_match_s:"Представлять устройство как бренд keybox",mm_matched:"Сопоставлено с",mm_nokb:"Нет RKP keybox для сопоставления",mm_on:"Сопоставляю производителя…",mm_off:"Сопоставление производителя выключено"},
    es:{sec_mfr:"Coincidencia de fabricante",mm_none:"No instalado, toca para obtener el módulo",mm_match_t:"Igualar fabricante",mm_match_s:"Muestra tu OEM como la marca del keybox",mm_matched:"Igualado a",mm_nokb:"No hay keybox RKP para igualar",mm_on:"Igualando fabricante…",mm_off:"Coincidencia de fabricante desactivada"},
    pt:{sec_mfr:"Correspondência de fabricante",mm_none:"Não instalado, toque para obter o módulo",mm_match_t:"Igualar fabricante",mm_match_s:"Mostra seu OEM como a marca do keybox",mm_matched:"Igualado a",mm_nokb:"Nenhum keybox RKP para igualar",mm_on:"Igualando fabricante…",mm_off:"Correspondência de fabricante desativada"},
    de:{sec_mfr:"Herstellerabgleich",mm_none:"Nicht installiert, tippen, um das Modul zu holen",mm_match_t:"Hersteller angleichen",mm_match_s:"Zeigt dein OEM als Marke des keybox",mm_matched:"Abgeglichen mit",mm_nokb:"Kein RKP-keybox zum Abgleichen",mm_on:"Hersteller wird angeglichen…",mm_off:"Herstellerabgleich aus"},
    fr:{sec_mfr:"Correspondance fabricant",mm_none:"Non installé, touchez pour obtenir le module",mm_match_t:"Aligner le fabricant",mm_match_s:"Affiche votre OEM comme la marque du keybox",mm_matched:"Aligné sur",mm_nokb:"Aucun keybox RKP à aligner",mm_on:"Alignement du fabricant…",mm_off:"Correspondance fabricant désactivée"},
    it:{sec_mfr:"Abbinamento produttore",mm_none:"Non installato, tocca per ottenere il modulo",mm_match_t:"Allinea produttore",mm_match_s:"Mostra il tuo OEM come marca del keybox",mm_matched:"Abbinato a",mm_nokb:"Nessun keybox RKP da abbinare",mm_on:"Abbinamento produttore…",mm_off:"Abbinamento produttore disattivato"},
    id:{sec_mfr:"Pencocokan produsen",mm_none:"Belum terpasang, ketuk untuk mengambil modulnya",mm_match_t:"Cocokkan produsen",mm_match_s:"Tampilkan OEM sebagai merek keybox",mm_matched:"Dicocokkan ke",mm_nokb:"Tidak ada keybox RKP untuk dicocokkan",mm_on:"Mencocokkan produsen…",mm_off:"Pencocokan produsen nonaktif"},
    vi:{sec_mfr:"Khớp nhà sản xuất",mm_none:"Chưa cài, chạm để lấy mô-đun",mm_match_t:"Khớp nhà sản xuất",mm_match_s:"Hiển thị OEM theo thương hiệu keybox",mm_matched:"Đã khớp với",mm_nokb:"Không có keybox RKP để khớp",mm_on:"Đang khớp nhà sản xuất…",mm_off:"Đã tắt khớp nhà sản xuất"},
    ar:{sec_mfr:"مطابقة الشركة المصنّعة",mm_none:"غير مثبّت، اضغط للحصول على الوحدة",mm_match_t:"طابق الشركة المصنّعة",mm_match_s:"اعرض جهازك كعلامة keybox",mm_matched:"مطابق لـ",mm_nokb:"لا يوجد keybox RKP للمطابقة",mm_on:"جارٍ مطابقة الشركة المصنّعة…",mm_off:"مطابقة الشركة المصنّعة متوقفة"},
    zh:{sec_mfr:"厂商匹配",mm_none:"未安装，点按获取模块",mm_match_t:"匹配厂商",mm_match_s:"将厂商显示为 keybox 的品牌",mm_matched:"已匹配为",mm_nokb:"没有可匹配的 RKP keybox",mm_on:"正在匹配厂商…",mm_off:"厂商匹配已关闭"},
    ja:{sec_mfr:"メーカー一致",mm_none:"未インストール。タップしてモジュールを入手",mm_match_t:"メーカーを合わせる",mm_match_s:"端末を keybox のブランドとして表示",mm_matched:"一致:",mm_nokb:"一致させる RKP keybox がありません",mm_on:"メーカーを合わせています…",mm_off:"メーカー一致はオフ"},
    ko:{sec_mfr:"제조사 매칭",mm_none:"설치되지 않음, 탭하여 모듈 받기",mm_match_t:"제조사 맞추기",mm_match_s:"기기를 keybox 브랜드로 표시",mm_matched:"매칭됨:",mm_nokb:"매칭할 RKP keybox 없음",mm_on:"제조사를 맞추는 중…",mm_off:"제조사 매칭 꺼짐"},
    hi:{sec_mfr:"निर्माता मिलान",mm_none:"इंस्टॉल नहीं है, मॉड्यूल पाने के लिए टैप करें",mm_match_t:"निर्माता मिलाएँ",mm_match_s:"डिवाइस को keybox के ब्रांड के रूप में दिखाएँ",mm_matched:"मिलान:",mm_nokb:"मिलान के लिए कोई RKP keybox नहीं",mm_on:"निर्माता मिलाया जा रहा है…",mm_off:"निर्माता मिलान बंद"}
  };
  for(var _k in T){ if(AS_I[_k]){ var _o=T[_k],_p; for(_p in _o) AS_I[_k][_p]=_o[_p]; } } })();
  // troubleshoot tab, every language
  (function(){ var K="tab sub chk wait zy_na zy_no kb_ok kb_no ap ap_none ap_ok ap_bad 1a 1b play p2 p2s 2c stuck logs res gd r0 r0s r0a nk r0c r1 r1s r1a r1b r1c r2 r2s r2a r3 r3s r3a r3c r4 r4s r4a r4b r4c r4d pc pcs g1 g2 g3 g4 g5 g6 g7 2a 2b kd kds fp_no fp_old sc scs sca scb scc scd".split(" "), T={
    tr:"Sorun çözme|Sık görülen sorunlar ve çözümleri|Hızlı kontrol|Kontrol ediliyor|Bu sürümde gerekmiyor|Bulunamadı, çözüm için dokun|Yerinde|Henüz yok, indirmek için Action'a bas|Integrity uygulaması|Kurulu değil|Play Store'dan kurulmuş|Play Store'dan değil, yeniden kur|Play Integrity API Checker'ı kaldır|Play Store'dan yeniden kur|Play Store'da aç|Zygisk yok|Parmak izi hiç uygulanmaz|Yeniden başlat, sonra Action'a bas|Hâlâ olmadı mı?|Dosyayı sorunla birlikte gönder|Sonucun ne anlama geliyor|Rehberler|Hepsi kırmızı|Keybox büyük ihtimalle iptal edilmiş|Key Attestation uygulamasıyla kontrol et|Yeni keybox yok mu? Beklemekten başka yapacak bir şey yok|Yeni keybox'la da kırmızı mı? Logları gönder|Sadece BASIC|Sorun büyük ihtimalle parmak izinde|Gelişmiş'i, sonra Beta parmak izlerini aç|bluejay, cubs veya tangorpro dene|Hâlâ aynı mı? Root yeterince gizlenmemiş|Sadece DEVICE|Telefonunda bir sorun yok|Play Store'dan çıkış mı yaptın? Tekrar giriş yap|BASIC ve DEVICE var, STRONG yok|Keybox büyük ihtimalle banlanmış|Yeni bir keybox seç|Bir yıldan eski vendor veya boot yaması da buna yol açar|Üçü de yeşil|Keybox, parmak izi ve gizleme çalışıyor|Düzeltilecek bir şey yok, ayarlara dokunma|Beğendiysen GitLab'da yıldız verebilir, istersen projenin devam etmesi için destek olabilirsin|Yıldız ver|Destek ol|Integrity'yi Play Store'dan kontrol et|Ayrı uygulama gerekmez|Play Store'u aç, profil simgene dokun|Ayarlar'a dokun|Hakkında'yı aç|Play Store sürümüne 7 kez dokun|Yukarı dön, Genel'i aç|Geliştirici seçenekleri'ne dokun|Bütünlüğü kontrol et'e dokun|Zygisk Next veya herhangi bir Zygisk fork'u kur, sadece birini|Magisk kullanıyorsan: Magisk uygulamasını aç, sağ üstteki dişliye dokun, Zygisk'i kapat. KernelSU ve APatch'te bu adımı atla|Local|Telefonundaki bir keybox dosyası|Henüz yok, almak için Action'a bas|Muhtemelen süresi dolmuş, başkasını seç|Temiz başla|Hiçbir şey işe yaramıyorsa|Bütün modüllerini kaldır, yeniden başlat|Sadece Zygisk Next (veya herhangi bir Zygisk fork'u) ve AlwaysStrong kur, yeniden başlat|Action'a bas ve tekrar kontrol et|Düzeldi mi? Diğerlerini tek tek geri ekle",
    ru:"Решения|Частые проблемы и их решение|Быстрая проверка|Проверка|Не нужен в этой сборке|Не найден, нажмите, чтобы увидеть решение|На месте|Пока нет, нажмите Action, чтобы загрузить|Проверка Integrity|Не установлена|Установлена из Play Store|Не из Play Store, переустановите|Удалите Play Integrity API Checker|Установите его снова из Play Store|Открыть в Play Store|Нет Zygisk|Отпечаток не применяется|Перезагрузите и нажмите Action|Всё ещё не работает?|Отправьте файл вместе с вопросом|Что значит ваш результат|Инструкции|Всё красное|Keybox, скорее всего, отозван|Проверьте его в приложении Key Attestation|Нового keybox пока нет? Остаётся только ждать|Новый keybox, но всё красное? Отправьте логи|Только BASIC|Скорее всего, дело в отпечатке|Откройте «Дополнительно», затем бета-отпечатки|Попробуйте bluejay, cubs или tangorpro|Без изменений? Root скрыт недостаточно хорошо|Только DEVICE|С телефоном всё в порядке|Вышли из Play Store? Войдите снова|BASIC и DEVICE есть, STRONG нет|Keybox, скорее всего, забанен|Выберите новый keybox|Причиной бывает и патч vendor или boot старше года|Все три зелёные|Keybox, отпечаток и скрытие работают|Исправлять нечего, не меняйте настройки|Если понравилось, поставьте звезду на GitLab, а при желании поддержите проект, чтобы он развивался дальше|Поставить звезду|Поддержать|Проверка Integrity в Play Store|Отдельное приложение не нужно|Откройте Play Store, нажмите значок профиля|Нажмите «Настройки»|Откройте «Сведения»|Нажмите на версию Play Store 7 раз|Вернитесь вверх и откройте «Общие»|Нажмите «Для разработчиков»|Нажмите Check integrity|Установите Zygisk Next или любой форк Zygisk, только один|Если у вас Magisk: откройте приложение Magisk, нажмите шестерёнку справа вверху и выключите Zygisk. На KernelSU и APatch пропустите этот шаг|Локально|Файл keybox с телефона|Пока нет, нажмите Action|Вероятно, истёк, выберите другой|Начать с чистого листа|Если ничего не помогает|Удалите все модули и перезагрузите|Установите только Zygisk Next (или любой форк Zygisk) и AlwaysStrong, перезагрузите|Нажмите Action и проверьте снова|Заработало? Возвращайте остальные по одному",
    es:"Soluciones|Problemas comunes y cómo resolverlos|Comprobación rápida|Comprobando|No hace falta en esta versión|No encontrado, toca para ver la solución|En su sitio|Aún no hay, toca Action para obtenerlo|Comprobador de Integrity|No instalado|Instalado desde Play Store|No es de Play Store, reinstálalo|Desinstala Play Integrity API Checker|Instálalo de nuevo desde Play Store|Abrir en Play Store|Falta Zygisk|La huella nunca se aplica|Reinicia y luego toca Action|¿Sigue sin funcionar?|Envía el archivo con tu pregunta|Qué significa tu resultado|Guías|Todo en rojo|Lo más probable es que el keybox esté revocado|Compruébalo con la app Key Attestation|¿Aún no hay uno nuevo? Solo queda esperar|¿Keybox nuevo y sigue en rojo? Envía los registros|Solo BASIC|Lo más probable es que sea la huella|Abre Avanzado y luego Huellas beta|Prueba bluejay, cubs o tangorpro|¿Sigue igual? El root no está bien oculto|Solo DEVICE|Tu teléfono no tiene ningún problema|¿Cerraste sesión en Play Store? Vuelve a entrar|BASIC y DEVICE, sin STRONG|Lo más probable es que el keybox esté baneado|Elige un keybox nuevo|También pasa si el parche vendor o boot tiene más de un año|Los tres en verde|Keybox, huella y ocultación funcionan|Nada que arreglar, deja los ajustes como están|Si te gusta, puedes darnos una estrella en GitLab y, si quieres, apoyar el proyecto para que siga adelante|Dar una estrella|Apoyar|Comprobar Integrity en Play Store|Sin apps adicionales|Abre Play Store y toca tu perfil|Toca Ajustes|Abre Información|Toca 7 veces la versión de Play Store|Vuelve arriba y abre General|Toca Opciones para desarrolladores|Toca Check integrity|Instala Zygisk Next o cualquier fork de Zygisk, solo uno|Si usas Magisk: abre la app Magisk, toca el engranaje arriba a la derecha y desactiva Zygisk. En KernelSU y APatch, salta este paso|Local|Un archivo keybox de tu teléfono|Aún no hay, toca Action|Probablemente caducada, elige otra|Empezar de cero|Cuando nada más funciona|Quita todos tus módulos y reinicia|Instala solo Zygisk Next (o cualquier fork de Zygisk) y AlwaysStrong, y reinicia|Toca Action y comprueba de nuevo|¿Funciona? Vuelve a añadir los demás uno a uno",
    pt:"Soluções|Problemas comuns e como resolver|Verificação rápida|Verificando|Não é necessário nesta versão|Não encontrado, toque para ver a solução|No lugar|Ainda não há, toque em Action para obter|Verificador de Integrity|Não instalado|Instalado pela Play Store|Não é da Play Store, reinstale|Desinstale o Play Integrity API Checker|Instale de novo pela Play Store|Abrir na Play Store|Falta o Zygisk|A impressão digital nunca é aplicada|Reinicie e toque em Action|Ainda não funciona?|Envie o arquivo com sua pergunta|O que significa seu resultado|Guias|Tudo vermelho|O keybox provavelmente foi revogado|Confira com o app Key Attestation|Ainda não há um novo? Só resta esperar|Keybox novo e ainda vermelho? Envie os logs|Só BASIC|O problema provavelmente é a impressão digital|Abra Avançado e depois Impressões beta|Tente bluejay, cubs ou tangorpro|Continua igual? O root não está bem escondido|Só DEVICE|Não há nada errado com seu telefone|Saiu da Play Store? Entre de novo|BASIC e DEVICE, sem STRONG|O keybox provavelmente foi banido|Escolha um keybox novo|Patch vendor ou boot com mais de um ano também causa isso|Os três verdes|Keybox, impressão e ocultação funcionam|Nada a corrigir, deixe as configurações assim|Se gostou, pode dar uma estrela no GitLab e, se quiser, apoiar o projeto para que ele continue|Dar uma estrela|Apoiar|Verificar Integrity na Play Store|Sem precisar de outro app|Abra a Play Store e toque no seu perfil|Toque em Configurações|Abra Sobre|Toque 7 vezes na versão da Play Store|Volte ao topo e abra Geral|Toque em Opções do desenvolvedor|Toque em Check integrity|Instale Zygisk Next ou qualquer fork do Zygisk, só um|Se usa Magisk: abra o app Magisk, toque na engrenagem no canto superior direito e desative o Zygisk. No KernelSU e no APatch, pule este passo|Local|Um arquivo keybox do seu telefone|Ainda não há, toque em Action|Provavelmente expirada, escolha outra|Começar do zero|Quando nada mais resolve|Remova todos os módulos e reinicie|Instale só Zygisk Next (ou qualquer fork do Zygisk) e AlwaysStrong e reinicie|Toque em Action e verifique de novo|Funcionou? Adicione os outros um por um",
    de:"Hilfe|Häufige Probleme und ihre Lösung|Schnellcheck|Wird geprüft|In dieser Version nicht nötig|Nicht gefunden, tippen für die Lösung|Vorhanden|Noch keiner, Action lädt einen|Integrity-Prüfer|Nicht installiert|Aus dem Play Store installiert|Nicht aus dem Play Store, neu installieren|Play Integrity API Checker deinstallieren|Aus dem Play Store neu installieren|Im Play Store öffnen|Zygisk fehlt|Der Fingerprint wird nie angewendet|Neu starten, dann auf Action tippen|Geht immer noch nicht?|Datei mit deiner Frage senden|Was dein Ergebnis bedeutet|Anleitungen|Alles rot|Der keybox ist wahrscheinlich gesperrt|Mit der App Key Attestation nachsehen|Noch kein neuer keybox? Dann hilft nur warten|Neuer keybox und noch rot? Protokolle senden|Nur BASIC|Wahrscheinlich liegt es am Fingerprint|Erweitert öffnen, dann Beta-Fingerprints|bluejay, cubs oder tangorpro probieren|Immer noch? Root ist nicht gut genug versteckt|Nur DEVICE|Mit deinem Handy ist alles in Ordnung|Im Play Store abgemeldet? Wieder anmelden|BASIC und DEVICE, kein STRONG|Der keybox ist wahrscheinlich gebannt|Einen neuen keybox wählen|Auch ein über ein Jahr alter Vendor- oder Boot-Patch führt dazu|Alle drei grün|keybox, Fingerprint und Verstecken funktionieren|Nichts zu tun, Einstellungen so lassen|Wenn es dir gefällt, gib uns einen Stern auf GitLab. Wenn du möchtest, kannst du das Projekt auch unterstützen, damit es weitergeht|Stern geben|Unterstützen|Integrity im Play Store prüfen|Keine extra App nötig|Play Store öffnen, auf das Profilbild tippen|Auf Einstellungen tippen|Info öffnen|7-mal auf die Play Store-Version tippen|Zurück nach oben, Allgemein öffnen|Auf Entwickleroptionen tippen|Auf Check integrity tippen|Zygisk Next oder einen anderen Zygisk-Fork installieren, nur eines|Mit Magisk: Magisk-App öffnen, oben rechts auf das Zahnrad tippen und Zygisk ausschalten. Bei KernelSU und APatch diesen Schritt überspringen|Lokal|Eine keybox-Datei von deinem Handy|Noch keiner, auf Action tippen|Wohl abgelaufen, einen anderen wählen|Sauber neu anfangen|Wenn sonst nichts hilft|Alle Module entfernen und neu starten|Nur Zygisk Next (oder einen anderen Zygisk-Fork) und AlwaysStrong installieren, neu starten|Auf Action tippen und erneut prüfen|Geht es? Die anderen einzeln wieder hinzufügen",
    fr:"Dépannage|Problèmes courants et leurs solutions|Vérification rapide|Vérification|Inutile sur cette version|Introuvable, touchez pour la solution|En place|Aucun pour l'instant, touchez Action|Vérificateur Integrity|Non installé|Installé depuis le Play Store|Pas du Play Store, réinstallez-le|Désinstallez Play Integrity API Checker|Réinstallez-le depuis le Play Store|Ouvrir dans le Play Store|Zygisk est absent|L'empreinte n'est jamais appliquée|Redémarrez, puis touchez Action|Toujours pas ?|Envoyez le fichier avec votre question|Ce que signifie votre résultat|Guides|Tout est rouge|Le keybox est sans doute révoqué|Vérifiez-le avec l'app Key Attestation|Pas encore de nouveau keybox ? Il n'y a qu'à attendre|Nouveau keybox et toujours rouge ? Envoyez les logs|BASIC seulement|Le problème vient sans doute de l'empreinte|Ouvrez Avancé, puis Empreintes bêta|Essayez bluejay, cubs ou tangorpro|Toujours pareil ? Le root n'est pas assez caché|DEVICE seulement|Votre téléphone n'a aucun problème|Déconnecté du Play Store ? Reconnectez-vous|BASIC et DEVICE, pas STRONG|Le keybox est sans doute banni|Choisissez un nouveau keybox|Un patch vendor ou boot de plus d'un an a le même effet|Les trois sont verts|Keybox, empreinte et masquage fonctionnent|Rien à corriger, ne changez rien|Si ça vous plaît, vous pouvez mettre une étoile sur GitLab et, si vous le souhaitez, soutenir le projet pour qu'il continue|Mettre une étoile|Soutenir|Vérifier Integrity dans le Play Store|Sans application en plus|Ouvrez le Play Store, touchez votre profil|Touchez Paramètres|Ouvrez À propos|Touchez 7 fois la version du Play Store|Remontez et ouvrez Général|Touchez Options pour les développeurs|Touchez Check integrity|Installez Zygisk Next ou n'importe quel fork de Zygisk, un seul|Avec Magisk : ouvrez l'appli Magisk, touchez l'engrenage en haut à droite et désactivez Zygisk. Avec KernelSU et APatch, passez cette étape|Local|Un fichier keybox de votre téléphone|Aucune pour l'instant, touchez Action|Sans doute expirée, choisissez-en une autre|Repartir de zéro|Quand rien d'autre ne marche|Supprimez tous vos modules et redémarrez|Installez seulement Zygisk Next (ou n'importe quel fork de Zygisk) et AlwaysStrong, redémarrez|Touchez Action et vérifiez à nouveau|Ça marche ? Remettez les autres un par un",
    it:"Soluzioni|Problemi comuni e come risolverli|Controllo rapido|Controllo in corso|Non serve in questa versione|Non trovato, tocca per la soluzione|Presente|Ancora nessuno, tocca Action per scaricarlo|Verifica Integrity|Non installata|Installata dal Play Store|Non dal Play Store, reinstallala|Disinstalla Play Integrity API Checker|Installala di nuovo dal Play Store|Apri nel Play Store|Manca Zygisk|L'impronta non viene mai applicata|Riavvia, poi tocca Action|Ancora non funziona?|Invia il file con la tua domanda|Cosa significa il risultato|Guide|Tutto rosso|Il keybox è probabilmente revocato|Controllalo con l'app Key Attestation|Non ce n'è ancora uno nuovo? Si può solo aspettare|Keybox nuovo e ancora rosso? Invia i log|Solo BASIC|Il problema è probabilmente l'impronta|Apri Avanzate, poi Impronte beta|Prova bluejay, cubs o tangorpro|Ancora uguale? Il root non è nascosto abbastanza|Solo DEVICE|Il telefono non ha nessun problema|Uscito dal Play Store? Accedi di nuovo|BASIC e DEVICE, niente STRONG|Il keybox è probabilmente bannato|Scegli un nuovo keybox|Succede anche con patch vendor o boot più vecchie di un anno|Tutti e tre verdi|Keybox, impronta e occultamento funzionano|Niente da sistemare, lascia tutto così|Se ti piace, puoi lasciare una stella su GitLab e, se vuoi, sostenere il progetto perché continui|Lascia una stella|Sostieni|Controlla Integrity nel Play Store|Non servono altre app|Apri il Play Store e tocca il tuo profilo|Tocca Impostazioni|Apri Informazioni|Tocca 7 volte la versione del Play Store|Torna su e apri Generali|Tocca Opzioni sviluppatore|Tocca Check integrity|Installa Zygisk Next o qualsiasi fork di Zygisk, uno solo|Con Magisk: apri l'app Magisk, tocca l'ingranaggio in alto a destra e disattiva Zygisk. Con KernelSU e APatch salta questo passaggio|Locale|Un file keybox dal tuo telefono|Ancora nessuna, tocca Action|Probabilmente scaduta, scegline un'altra|Ricomincia da zero|Quando nient'altro funziona|Rimuovi tutti i moduli e riavvia|Installa solo Zygisk Next (o qualsiasi fork di Zygisk) e AlwaysStrong, poi riavvia|Tocca Action e controlla di nuovo|Funziona? Rimetti gli altri uno alla volta",
    id:"Solusi|Masalah umum dan cara mengatasinya|Cek cepat|Memeriksa|Tidak diperlukan di versi ini|Tidak ditemukan, ketuk untuk solusinya|Tersedia|Belum ada, ketuk Action untuk mengambil|Pemeriksa Integrity|Tidak terpasang|Dipasang dari Play Store|Bukan dari Play Store, pasang ulang|Hapus Play Integrity API Checker|Pasang lagi dari Play Store|Buka di Play Store|Zygisk tidak ada|Fingerprint tidak pernah diterapkan|Mulai ulang, lalu ketuk Action|Masih belum berhasil?|Kirim filenya bersama pertanyaanmu|Arti hasilmu|Panduan|Semua merah|Keybox kemungkinan besar dicabut|Periksa dengan aplikasi Key Attestation|Belum ada keybox baru? Hanya bisa menunggu|Keybox baru tapi masih merah? Kirim log|Hanya BASIC|Masalahnya kemungkinan besar di fingerprint|Buka Lanjutan, lalu Fingerprint beta|Coba bluejay, cubs atau tangorpro|Masih sama? Root belum tersembunyi dengan baik|Hanya DEVICE|Ponselmu tidak bermasalah|Keluar dari Play Store? Masuk lagi|BASIC dan DEVICE, tanpa STRONG|Keybox kemungkinan besar diblokir|Pilih keybox baru|Patch vendor atau boot yang lebih dari setahun juga penyebabnya|Ketiganya hijau|Keybox, fingerprint dan penyembunyian berfungsi|Tidak ada yang perlu diperbaiki, biarkan setelannya|Kalau suka, beri bintang di GitLab. Kalau berkenan, dukung juga agar proyek ini terus berjalan|Beri bintang|Dukung|Cek Integrity di Play Store|Tanpa aplikasi tambahan|Buka Play Store, ketuk ikon profil|Ketuk Setelan|Buka Tentang|Ketuk versi Play Store 7 kali|Kembali ke atas, buka Umum|Ketuk Opsi developer|Ketuk Check integrity|Pasang Zygisk Next atau fork Zygisk apa pun, cukup satu|Jika memakai Magisk: buka aplikasi Magisk, ketuk ikon gerigi di kanan atas, lalu matikan Zygisk. Di KernelSU dan APatch, lewati langkah ini|Lokal|File keybox di ponselmu|Belum ada, ketuk Action|Kemungkinan kedaluwarsa, pilih yang lain|Mulai dari awal|Jika tidak ada yang berhasil|Hapus semua modul lalu mulai ulang|Pasang hanya Zygisk Next (atau fork Zygisk apa pun) dan AlwaysStrong, mulai ulang|Ketuk Action lalu periksa lagi|Berhasil? Pasang yang lain satu per satu",
    vi:"Khắc phục|Lỗi thường gặp và cách sửa|Kiểm tra nhanh|Đang kiểm tra|Bản này không cần|Không tìm thấy, chạm để xem cách sửa|Đã có|Chưa có, chạm Action để tải|Ứng dụng kiểm tra Integrity|Chưa cài|Đã cài từ Play Store|Không phải từ Play Store, hãy cài lại|Gỡ Play Integrity API Checker|Cài lại từ Play Store|Mở trong Play Store|Thiếu Zygisk|Fingerprint không được áp dụng|Khởi động lại rồi chạm Action|Vẫn chưa được?|Gửi tệp kèm câu hỏi của bạn|Kết quả của bạn nghĩa là gì|Hướng dẫn|Tất cả đều đỏ|Keybox nhiều khả năng đã bị thu hồi|Kiểm tra bằng ứng dụng Key Attestation|Chưa có keybox mới? Chỉ có thể chờ|Keybox mới mà vẫn đỏ? Gửi nhật ký|Chỉ có BASIC|Nhiều khả năng lỗi do fingerprint|Mở Nâng cao, rồi Fingerprint beta|Thử bluejay, cubs hoặc tangorpro|Vẫn vậy? Root chưa được ẩn đủ kỹ|Chỉ có DEVICE|Điện thoại của bạn không có lỗi gì|Đã đăng xuất Play Store? Đăng nhập lại|Có BASIC và DEVICE, không có STRONG|Keybox nhiều khả năng đã bị cấm|Chọn keybox mới|Bản vá vendor hoặc boot cũ hơn một năm cũng gây ra lỗi này|Cả ba đều xanh|Keybox, fingerprint và ẩn root đều ổn|Không cần sửa gì, giữ nguyên cài đặt|Nếu thích, bạn có thể tặng sao trên GitLab và, nếu muốn, ủng hộ để dự án được tiếp tục|Tặng sao|Ủng hộ|Kiểm tra Integrity trong Play Store|Không cần ứng dụng khác|Mở Play Store, chạm ảnh hồ sơ|Chạm Cài đặt|Mở Giới thiệu|Chạm phiên bản Play Store 7 lần|Quay lên trên, mở Chung|Chạm Tùy chọn cho nhà phát triển|Chạm Check integrity|Cài Zygisk Next hoặc bất kỳ fork Zygisk nào, chỉ một|Nếu dùng Magisk: mở ứng dụng Magisk, chạm biểu tượng bánh răng ở góc trên bên phải rồi tắt Zygisk. Với KernelSU và APatch, bỏ qua bước này|Cục bộ|Tệp keybox trên điện thoại|Chưa có, chạm Action|Có thể đã hết hạn, hãy chọn cái khác|Làm lại từ đầu|Khi không cách nào hiệu quả|Gỡ tất cả mô-đun rồi khởi động lại|Chỉ cài Zygisk Next (hoặc bất kỳ fork Zygisk nào) và AlwaysStrong, khởi động lại|Chạm Action rồi kiểm tra lại|Được rồi? Thêm lại từng mô-đun một",
    ar:"حل المشاكل|مشاكل شائعة وحلولها|فحص سريع|جارٍ الفحص|غير مطلوب في هذا الإصدار|غير موجود، اضغط لرؤية الحل|موجود|لا يوجد بعد، اضغط Action لجلبه|تطبيق فحص Integrity|غير مثبّت|مثبّت من Play Store|ليس من Play Store، أعد تثبيته|أزل Play Integrity API Checker|ثبّته من جديد من Play Store|فتح في Play Store|Zygisk غير موجود|البصمة لا تُطبَّق أبداً|أعد التشغيل ثم اضغط Action|ما زال لا يعمل؟|أرسل الملف مع سؤالك|ماذا تعني نتيجتك|أدلة|الكل أحمر|على الأرجح تم إلغاء keybox|افحصه بتطبيق Key Attestation|لا يوجد keybox جديد بعد؟ ليس أمامك إلا الانتظار|keybox جديد وما زال أحمر؟ أرسل السجلات|BASIC فقط|المشكلة على الأرجح في البصمة|افتح متقدم ثم البصمات التجريبية|جرّب bluejay أو cubs أو tangorpro|لم يتغير شيء؟ الروت غير مخفي جيداً|DEVICE فقط|لا توجد مشكلة في هاتفك|خرجت من حساب Play Store؟ سجّل الدخول مجدداً|BASIC و DEVICE بدون STRONG|على الأرجح تم حظر keybox|اختر keybox جديداً|تصحيح vendor أو boot أقدم من سنة يسبب ذلك أيضاً|الثلاثة خضراء|keybox والبصمة والإخفاء تعمل كلها|لا شيء لإصلاحه، اترك الإعدادات كما هي|إذا أعجبك، يمكنك منحنا نجمة على GitLab، وإن أحببت يمكنك دعم المشروع ليستمر|امنح نجمة|ادعم|فحص Integrity من Play Store|بدون تطبيق إضافي|افتح Play Store واضغط صورة ملفك|اضغط الإعدادات|افتح لمحة|اضغط إصدار Play Store ‏7 مرات|ارجع للأعلى وافتح عام|اضغط خيارات المطورين|اضغط Check integrity|ثبّت Zygisk Next أو أي نسخة مشتقة من Zygisk، واحداً فقط|إذا كنت تستخدم Magisk: افتح تطبيق Magisk، اضغط على رمز الترس في الأعلى، ثم أوقف Zygisk. في KernelSU وAPatch تخطَّ هذه الخطوة|محلي|ملف keybox من هاتفك|لا توجد بعد، اضغط Action|انتهت صلاحيتها على الأرجح، اختر غيرها|ابدأ من جديد|عندما لا ينفع أي شيء آخر|أزل كل الوحدات وأعد التشغيل|ثبّت Zygisk Next (أو أي نسخة مشتقة من Zygisk) و AlwaysStrong فقط ثم أعد التشغيل|اضغط Action وافحص مجدداً|نجح؟ أعد البقية واحدة تلو الأخرى",
    zh:"故障排除|常见问题与解决方法|快速检查|检查中|此版本不需要|未找到，点按查看解决方法|已就绪|还没有，点按 Action 获取|Integrity 检测应用|未安装|来自 Play 商店|不是来自 Play 商店，请重装|卸载 Play Integrity API Checker|从 Play 商店重新安装|在 Play 商店中打开|缺少 Zygisk|指纹不会生效|重启，然后点按 Action|还是不行？|提问时附上该文件|你的结果代表什么|指南|全部红色|keybox 很可能已被吊销|用 Key Attestation 应用查看|还没有新的 keybox？只能等待|换了 keybox 还是红色？请发送日志|只有 BASIC|很可能是指纹的问题|打开高级，再打开 Beta 指纹|试试 bluejay、cubs 或 tangorpro|还是一样？说明 root 隐藏得不够好|只有 DEVICE|你的手机没有问题|退出了 Play 商店？请重新登录|有 BASIC 和 DEVICE，没有 STRONG|keybox 很可能已被封禁|换一个新的 keybox|vendor 或 boot 补丁超过一年也会这样|三项全绿|keybox、指纹和隐藏都正常|无需修复，保持设置不变|如果喜欢，可以在 GitLab 上点个星；愿意的话，也可以支持一下，让项目继续下去|点星|支持|在 Play 商店中检查 Integrity|不需要其他应用|打开 Play 商店，点按头像|点按“设置”|打开“关于”|连续点按 Play 商店版本 7 次|回到上方，打开“常规”|点按“开发者选项”|点按 Check integrity|安装 Zygisk Next 或任意 Zygisk 分支，只装一个|使用 Magisk 时：打开 Magisk 应用，点右上角的齿轮，关闭 Zygisk。KernelSU 和 APatch 跳过此步|本地|手机上的 keybox 文件|还没有，点按 Action 获取|可能已过期，请换一个|从头开始|其他办法都不行时|移除所有模块并重启|只安装 Zygisk Next (或任意 Zygisk 分支) 和 AlwaysStrong，然后重启|点按 Action，再检查一次|好了吗？再逐个装回其他模块",
    ja:"問題解決|よくある問題と直し方|クイックチェック|確認中|このビルドでは不要|見つかりません。タップで直し方を表示|あります|まだありません。Action で取得|Integrity 確認アプリ|未インストール|Play ストアからインストール済み|Play ストア版ではありません。入れ直してください|Play Integrity API Checker をアンインストール|Play ストアから入れ直す|Play ストアで開く|Zygisk がない|フィンガープリントが適用されません|再起動して Action をタップ|まだ直りませんか？|質問と一緒にファイルを送ってください|結果の意味|ガイド|すべて赤|keybox が失効している可能性が高いです|Key Attestation アプリで確認する|新しい keybox がまだない場合は待つしかありません|新しい keybox でも赤ならログを送ってください|BASIC だけ|フィンガープリントが原因の可能性が高いです|「詳細」を開き、ベータ版フィンガープリントへ|bluejay、cubs、tangorpro を試す|変わらない場合は root の隠し方が不十分です|DEVICE だけ|端末に問題はありません|Play ストアからログアウトしていたら再ログイン|BASIC と DEVICE のみ、STRONG なし|keybox が BAN された可能性が高いです|新しい keybox を選ぶ|vendor や boot のパッチが 1 年以上前でも起こります|3 つとも緑|keybox、指紋、隠蔽すべて正常です|直すものはありません。設定はそのままで|気に入ったら GitLab でスターをお願いします。よければ、プロジェクト継続のための支援も歓迎です|スターを付ける|サポートする|Play ストアで Integrity を確認する|別のアプリは不要です|Play ストアを開き、プロフィールをタップ|「設定」をタップ|「概要」を開く|Play ストアのバージョンを 7 回タップ|上に戻って「全般」を開く|「デベロッパー オプション」をタップ|Check integrity をタップ|Zygisk Next または他の Zygisk フォーク を 1 つだけ入れる|Magisk の場合：Magisk アプリを開き、右上の歯車をタップして Zygisk をオフにする。KernelSU と APatch では不要です|ローカル|端末内の keybox ファイル|まだありません。Action をタップ|期限切れの可能性があります。別のものを選択|最初からやり直す|ほかの方法で直らないとき|すべてのモジュールを削除して再起動|Zygisk Next (または他の Zygisk フォーク) と AlwaysStrong だけを入れて再起動|Action をタップしてもう一度確認|直ったら、ほかを 1 つずつ戻す",
    ko:"문제 해결|자주 겪는 문제와 해결 방법|빠른 확인|확인 중|이 빌드에는 필요 없음|찾을 수 없음, 탭하여 해결 방법 보기|있음|아직 없음, Action으로 받기|Integrity 확인 앱|설치되지 않음|Play 스토어에서 설치됨|Play 스토어 버전이 아님, 다시 설치하세요|Play Integrity API Checker 삭제|Play 스토어에서 다시 설치|Play 스토어에서 열기|Zygisk가 없음|핑거프린트가 적용되지 않습니다|재부팅 후 Action 탭하기|아직도 안 되나요?|질문과 함께 파일을 보내세요|결과가 뜻하는 것|가이드|모두 빨간색|keybox가 폐기되었을 가능성이 큽니다|Key Attestation 앱으로 확인하기|새 keybox가 아직 없다면 기다리는 수밖에 없습니다|새 keybox인데도 빨간색이면 로그를 보내세요|BASIC만|핑거프린트 문제일 가능성이 큽니다|고급을 열고 베타 핑거프린트로 이동|bluejay, cubs, tangorpro 사용해 보기|그대로라면 루트가 충분히 숨겨지지 않은 것입니다|DEVICE만|휴대폰에는 문제가 없습니다|Play 스토어에서 로그아웃됐다면 다시 로그인|BASIC과 DEVICE만, STRONG 없음|keybox가 차단되었을 가능성이 큽니다|새 keybox 선택하기|vendor나 boot 패치가 1년 넘게 오래된 경우도 있습니다|세 개 모두 초록색|keybox, 핑거프린트, 숨김 모두 정상입니다|고칠 것이 없으니 설정을 그대로 두세요|마음에 드셨다면 GitLab에서 별을 눌러 주세요. 원하시면 프로젝트가 계속될 수 있도록 후원하실 수도 있습니다|별 주기|후원하기|Play 스토어에서 Integrity 확인|다른 앱이 필요 없습니다|Play 스토어를 열고 프로필 탭하기|설정 탭하기|정보 열기|Play 스토어 버전을 7번 탭하기|위로 돌아가 일반 열기|개발자 옵션 탭하기|Check integrity 탭하기|Zygisk Next 또는 다른 Zygisk 포크 중 하나만 설치하기|Magisk 사용 시: Magisk 앱을 열고 오른쪽 위 톱니바퀴를 눌러 Zygisk를 끄세요. KernelSU와 APatch는 이 단계를 건너뛰세요|로컬|휴대폰에 있는 keybox 파일|아직 없음, Action 탭하기|만료된 것 같습니다, 다른 것을 선택하세요|처음부터 다시 하기|다른 방법이 모두 안 될 때|모든 모듈을 제거하고 재부팅|Zygisk Next (또는 다른 Zygisk 포크)와 AlwaysStrong만 설치하고 재부팅|Action을 탭하고 다시 확인|해결됐나요? 나머지를 하나씩 다시 추가",
    hi:"समाधान|आम समस्याएँ और उनके हल|त्वरित जाँच|जाँच हो रही है|इस बिल्ड में ज़रूरी नहीं|नहीं मिला, हल के लिए टैप करें|मौजूद है|अभी नहीं है, लाने के लिए Action टैप करें|Integrity जाँच ऐप|इंस्टॉल नहीं है|Play Store से इंस्टॉल है|Play Store से नहीं है, फिर से इंस्टॉल करें|Play Integrity API Checker हटाएँ|Play Store से फिर इंस्टॉल करें|Play Store में खोलें|Zygisk नहीं है|फ़िंगरप्रिंट कभी लागू नहीं होता|रीबूट करें, फिर Action टैप करें|अब भी नहीं चल रहा?|अपने सवाल के साथ फ़ाइल भेजें|आपके नतीजे का मतलब|गाइड|सब लाल हैं|keybox शायद रद्द हो चुका है|Key Attestation ऐप से जाँचें|नया keybox अभी नहीं है? बस इंतज़ार करना होगा|नया keybox और फिर भी लाल? लॉग भेजें|सिर्फ़ BASIC|समस्या शायद फ़िंगरप्रिंट में है|उन्नत खोलें, फिर बीटा फ़िंगरप्रिंट|bluejay, cubs या tangorpro आज़माएँ|अब भी वही? root ठीक से छिपा नहीं है|सिर्फ़ DEVICE|आपके फ़ोन में कोई समस्या नहीं है|Play Store से साइन आउट हैं? फिर साइन इन करें|BASIC और DEVICE हैं, STRONG नहीं|keybox शायद बैन हो चुका है|नया keybox चुनें|एक साल से पुराना vendor या boot पैच भी इसकी वजह है|तीनों हरे हैं|keybox, फ़िंगरप्रिंट और छिपाना सब ठीक हैं|कुछ ठीक नहीं करना, सेटिंग्स ऐसे ही रहने दें|पसंद आया हो तो GitLab पर स्टार दें, और चाहें तो प्रोजेक्ट जारी रखने के लिए सपोर्ट भी कर सकते हैं|स्टार दें|सपोर्ट करें|Play Store में Integrity जाँचें|अलग ऐप की ज़रूरत नहीं|Play Store खोलें, प्रोफ़ाइल आइकन टैप करें|सेटिंग टैप करें|जानकारी खोलें|Play Store वर्शन पर 7 बार टैप करें|ऊपर लौटकर सामान्य खोलें|डेवलपर विकल्प टैप करें|Check integrity टैप करें|Zygisk Next या कोई भी Zygisk फ़ोर्क में से एक इंस्टॉल करें|Magisk पर: Magisk ऐप खोलें, ऊपर दाएँ गियर पर टैप करें और Zygisk बंद करें। KernelSU और APatch पर यह कदम छोड़ दें|लोकल|आपके फ़ोन की keybox फ़ाइल|अभी नहीं है, Action टैप करें|शायद समाप्त हो चुका है, दूसरा चुनें|नए सिरे से शुरू करें|जब कुछ भी काम न करे|सभी मॉड्यूल हटाएँ और रीबूट करें|सिर्फ़ Zygisk Next (या कोई भी Zygisk फ़ोर्क) और AlwaysStrong इंस्टॉल करें, रीबूट करें|Action टैप करें और फिर जाँचें|ठीक हो गया? बाकी एक-एक करके वापस जोड़ें"
  };
  for(var _k in T){ if(AS_I[_k]) T[_k].split("|").forEach(function(v,i){ AS_I[_k]["ts_"+K[i]]=v; }); } })();
  // evoker.qzz.io key picker, every language ("keybox" and the host name stay as they are)
  (function(){ var T={
    tr:{kb_exp:"% sonra bitiyor",ek_t:"Evoker anahtarları",ek_s:"evoker.qzz.io'dan bir anahtar seç",ek_title:"Evoker anahtarları",ek_body:"evoker.qzz.io'daki anahtarlar. Birini seçince indirilir, sağlaması doğrulanır ve kendi keybox'ın olarak kullanılır.",ek_all_t:"Tüm anahtarları göster",ek_all_s:"İptal edilmiş, süresi dolmuş ve yasaklı olanlar da",ek_web_s:"Tam liste tarayıcıda",ek_nomfr:"RKP markası yok",ek_exp:"bitiş",ek_s_revoked:"iptal edildi",ek_s_expired:"süresi doldu",ek_s_banned:"yasaklı",ek_fail:"evoker.qzz.io'ya ulaşılamadı",ek_load:"Yükleniyor…",ek_none:"Şu an kullanılabilir anahtar yok",ek_risk:"İptal edilmiş veya süresi dolmuş, yine de kullanmak için tekrar dokun",ek_bad:"Bu kayıt hatalı görünüyor, atlanıyor"},
    ru:{kb_exp:"Истекает через %",ek_t:"Ключи Evoker",ek_s:"Выберите ключ с evoker.qzz.io",ek_title:"Ключи Evoker",ek_body:"Ключи с evoker.qzz.io. Выбранный ключ будет скачан, проверен по контрольной сумме и применён как ваш keybox.",ek_all_t:"Показать все ключи",ek_all_s:"В том числе отозванные, просроченные и забаненные",ek_web_s:"Полный список в браузере",ek_nomfr:"без бренда RKP",ek_exp:"до",ek_s_revoked:"отозван",ek_s_expired:"просрочен",ek_s_banned:"забанен",ek_fail:"Не удалось связаться с evoker.qzz.io",ek_load:"Загрузка…",ek_none:"Сейчас нет подходящих ключей",ek_risk:"Отозван или просрочен, нажмите ещё раз, чтобы всё равно применить",ek_bad:"Запись выглядит неверной, пропускаем"},
    es:{kb_exp:"Caduca en %",ek_t:"Claves de Evoker",ek_s:"Elige una clave de evoker.qzz.io",ek_title:"Claves de Evoker",ek_body:"Claves de evoker.qzz.io. Al elegir una se descarga, se comprueba su suma y se usa como tu keybox personalizado.",ek_all_t:"Mostrar todas las claves",ek_all_s:"También las revocadas, caducadas y vetadas",ek_web_s:"La lista completa en tu navegador",ek_nomfr:"sin marca RKP",ek_exp:"caduca",ek_s_revoked:"revocada",ek_s_expired:"caducada",ek_s_banned:"vetada",ek_fail:"No se pudo acceder a evoker.qzz.io",ek_load:"Cargando…",ek_none:"Ahora mismo no hay claves utilizables",ek_risk:"Revocada o caducada, toca otra vez para usarla igualmente",ek_bad:"Esa entrada parece incorrecta, se omite"},
    pt:{kb_exp:"Expira em %",ek_t:"Chaves do Evoker",ek_s:"Escolha uma chave em evoker.qzz.io",ek_title:"Chaves do Evoker",ek_body:"Chaves de evoker.qzz.io. Ao escolher uma, ela é baixada, tem a soma verificada e passa a ser seu keybox personalizado.",ek_all_t:"Mostrar todas as chaves",ek_all_s:"Inclusive revogadas, vencidas e banidas",ek_web_s:"A lista completa no navegador",ek_nomfr:"sem marca RKP",ek_exp:"vence",ek_s_revoked:"revogada",ek_s_expired:"vencida",ek_s_banned:"banida",ek_fail:"Não foi possível acessar evoker.qzz.io",ek_load:"Carregando…",ek_none:"Nenhuma chave utilizável agora",ek_risk:"Revogada ou vencida, toque de novo para usar mesmo assim",ek_bad:"Esse item parece errado, ignorando"},
    de:{kb_exp:"Noch % gültig",ek_t:"Evoker-Schlüssel",ek_s:"Einen Schlüssel von evoker.qzz.io wählen",ek_title:"Evoker-Schlüssel",ek_body:"Schlüssel von evoker.qzz.io. Ein gewählter Schlüssel wird geladen, seine Prüfsumme kontrolliert und als dein eigener keybox verwendet.",ek_all_t:"Alle Schlüssel zeigen",ek_all_s:"Auch widerrufene, abgelaufene und gesperrte",ek_web_s:"Die vollständige Liste im Browser",ek_nomfr:"keine RKP-Marke",ek_exp:"gültig bis",ek_s_revoked:"widerrufen",ek_s_expired:"abgelaufen",ek_s_banned:"gesperrt",ek_fail:"evoker.qzz.io nicht erreichbar",ek_load:"Wird geladen…",ek_none:"Derzeit keine nutzbaren Schlüssel",ek_risk:"Widerrufen oder abgelaufen, zum Verwenden erneut tippen",ek_bad:"Dieser Eintrag sieht falsch aus, wird übersprungen"},
    fr:{kb_exp:"Expire dans %",ek_t:"Clés Evoker",ek_s:"Choisir une clé sur evoker.qzz.io",ek_title:"Clés Evoker",ek_body:"Clés de evoker.qzz.io. Celle que vous choisissez est téléchargée, sa somme de contrôle vérifiée, puis utilisée comme votre keybox.",ek_all_t:"Afficher toutes les clés",ek_all_s:"Y compris révoquées, expirées et bannies",ek_web_s:"La liste complète dans le navigateur",ek_nomfr:"pas de marque RKP",ek_exp:"expire le",ek_s_revoked:"révoquée",ek_s_expired:"expirée",ek_s_banned:"bannie",ek_fail:"Impossible de joindre evoker.qzz.io",ek_load:"Chargement…",ek_none:"Aucune clé utilisable pour l'instant",ek_risk:"Révoquée ou expirée, touchez à nouveau pour l'utiliser quand même",ek_bad:"Cette entrée semble incorrecte, ignorée"},
    it:{kb_exp:"Scade tra %",ek_t:"Chiavi Evoker",ek_s:"Scegli una chiave da evoker.qzz.io",ek_title:"Chiavi Evoker",ek_body:"Chiavi da evoker.qzz.io. Quella che scegli viene scaricata, ne viene verificata la somma e diventa il tuo keybox personalizzato.",ek_all_t:"Mostra tutte le chiavi",ek_all_s:"Anche revocate, scadute e bandite",ek_web_s:"L'elenco completo nel browser",ek_nomfr:"nessun marchio RKP",ek_exp:"scade",ek_s_revoked:"revocata",ek_s_expired:"scaduta",ek_s_banned:"bandita",ek_fail:"Impossibile raggiungere evoker.qzz.io",ek_load:"Caricamento…",ek_none:"Nessuna chiave utilizzabile al momento",ek_risk:"Revocata o scaduta, tocca di nuovo per usarla comunque",ek_bad:"Questa voce sembra errata, la salto"},
    id:{kb_exp:"Berakhir dalam %",ek_t:"Kunci Evoker",ek_s:"Pilih kunci dari evoker.qzz.io",ek_title:"Kunci Evoker",ek_body:"Kunci dari evoker.qzz.io. Kunci yang dipilih diunduh, dicek checksum-nya, lalu dipakai sebagai keybox kustom kamu.",ek_all_t:"Tampilkan semua kunci",ek_all_s:"Termasuk yang dicabut, kedaluwarsa, dan diblokir",ek_web_s:"Daftar lengkap di peramban",ek_nomfr:"tanpa merek RKP",ek_exp:"berlaku sampai",ek_s_revoked:"dicabut",ek_s_expired:"kedaluwarsa",ek_s_banned:"diblokir",ek_fail:"Tidak bisa menghubungi evoker.qzz.io",ek_load:"Memuat…",ek_none:"Belum ada kunci yang bisa dipakai",ek_risk:"Dicabut atau kedaluwarsa, ketuk lagi untuk tetap memakainya",ek_bad:"Entri ini tampak salah, dilewati"},
    vi:{kb_exp:"Hết hạn sau %",ek_t:"Khóa Evoker",ek_s:"Chọn một khóa từ evoker.qzz.io",ek_title:"Khóa Evoker",ek_body:"Khóa từ evoker.qzz.io. Khóa bạn chọn sẽ được tải về, kiểm tra checksum rồi dùng làm keybox riêng của bạn.",ek_all_t:"Hiện mọi khóa",ek_all_s:"Cả khóa bị thu hồi, hết hạn và bị cấm",ek_web_s:"Danh sách đầy đủ trong trình duyệt",ek_nomfr:"không có thương hiệu RKP",ek_exp:"hết hạn",ek_s_revoked:"đã thu hồi",ek_s_expired:"đã hết hạn",ek_s_banned:"bị cấm",ek_fail:"Không kết nối được evoker.qzz.io",ek_load:"Đang tải…",ek_none:"Hiện không có khóa dùng được",ek_risk:"Đã thu hồi hoặc hết hạn, chạm lần nữa để vẫn dùng",ek_bad:"Mục này có vẻ sai, bỏ qua"},
    ar:{kb_exp:"ينتهي خلال %",ek_t:"مفاتيح Evoker",ek_s:"اختر مفتاحاً من evoker.qzz.io",ek_title:"مفاتيح Evoker",ek_body:"مفاتيح من evoker.qzz.io. المفتاح الذي تختاره يُنزَّل ويُتحقَّق من بصمته ثم يُستخدم كـ keybox خاص بك.",ek_all_t:"عرض كل المفاتيح",ek_all_s:"بما فيها المسحوبة والمنتهية والمحظورة",ek_web_s:"القائمة الكاملة في المتصفح",ek_nomfr:"بدون علامة RKP",ek_exp:"ينتهي في",ek_s_revoked:"مسحوب",ek_s_expired:"منتهٍ",ek_s_banned:"محظور",ek_fail:"تعذّر الوصول إلى evoker.qzz.io",ek_load:"جارٍ التحميل…",ek_none:"لا توجد مفاتيح صالحة الآن",ek_risk:"مسحوب أو منتهٍ، المس مرة أخرى لاستخدامه رغم ذلك",ek_bad:"يبدو هذا السجل خاطئاً، سيتم تخطيه"},
    zh:{kb_exp:"% 后过期",ek_t:"Evoker 密钥",ek_s:"从 evoker.qzz.io 选择密钥",ek_title:"Evoker 密钥",ek_body:"来自 evoker.qzz.io 的密钥。选中后会下载、校验哈希，并作为你的自定义 keybox 使用。",ek_all_t:"显示全部密钥",ek_all_s:"包括已吊销、已过期和被封禁的",ek_web_s:"在浏览器中查看完整列表",ek_nomfr:"无 RKP 品牌",ek_exp:"有效期至",ek_s_revoked:"已吊销",ek_s_expired:"已过期",ek_s_banned:"已封禁",ek_fail:"无法连接 evoker.qzz.io",ek_load:"加载中…",ek_none:"暂时没有可用密钥",ek_risk:"已吊销或已过期，再点一次仍要使用",ek_bad:"该条目有误，已跳过"},
    ja:{kb_exp:"あと % で期限切れ",ek_t:"Evoker のキー",ek_s:"evoker.qzz.io からキーを選ぶ",ek_title:"Evoker のキー",ek_body:"evoker.qzz.io のキーです。選ぶとダウンロードし、チェックサムを確認してから、あなたのカスタム keybox として使います。",ek_all_t:"すべてのキーを表示",ek_all_s:"失効・期限切れ・禁止のものも",ek_web_s:"ブラウザで全リストを見る",ek_nomfr:"RKP ブランドなし",ek_exp:"期限",ek_s_revoked:"失効",ek_s_expired:"期限切れ",ek_s_banned:"禁止",ek_fail:"evoker.qzz.io に接続できません",ek_load:"読み込み中…",ek_none:"今は使えるキーがありません",ek_risk:"失効または期限切れです。それでも使うにはもう一度タップ",ek_bad:"この項目はおかしいので飛ばします"},
    ko:{kb_exp:"% 후 만료",ek_t:"Evoker 키",ek_s:"evoker.qzz.io에서 키 선택",ek_title:"Evoker 키",ek_body:"evoker.qzz.io의 키입니다. 고르면 내려받아 체크섬을 확인한 뒤 사용자 keybox로 사용합니다.",ek_all_t:"모든 키 보기",ek_all_s:"폐기·만료·차단된 것까지",ek_web_s:"브라우저에서 전체 목록 보기",ek_nomfr:"RKP 브랜드 없음",ek_exp:"만료",ek_s_revoked:"폐기됨",ek_s_expired:"만료됨",ek_s_banned:"차단됨",ek_fail:"evoker.qzz.io에 연결할 수 없습니다",ek_load:"불러오는 중…",ek_none:"지금 쓸 수 있는 키가 없습니다",ek_risk:"폐기 또는 만료된 키입니다. 그래도 쓰려면 다시 누르세요",ek_bad:"항목이 잘못된 것 같아 건너뜁니다"},
    hi:{kb_exp:"% में समाप्त",ek_t:"Evoker कुंजियाँ",ek_s:"evoker.qzz.io से कुंजी चुनें",ek_title:"Evoker कुंजियाँ",ek_body:"evoker.qzz.io की कुंजियाँ। चुनने पर वह डाउनलोड होती है, उसका चेकसम जाँचा जाता है और आपके कस्टम keybox के रूप में लगती है।",ek_all_t:"सभी कुंजियाँ दिखाएँ",ek_all_s:"रद्द, समाप्त और प्रतिबंधित भी",ek_web_s:"पूरी सूची ब्राउज़र में",ek_nomfr:"कोई RKP ब्रांड नहीं",ek_exp:"समाप्ति",ek_s_revoked:"रद्द",ek_s_expired:"समाप्त",ek_s_banned:"प्रतिबंधित",ek_fail:"evoker.qzz.io तक नहीं पहुँच सके",ek_load:"लोड हो रहा है…",ek_none:"अभी कोई उपयोगी कुंजी नहीं",ek_risk:"रद्द या समाप्त, फिर भी उपयोग के लिए दोबारा टैप करें",ek_bad:"यह प्रविष्टि गलत लगती है, छोड़ी जा रही है"}
  };
  for(var _k in T){ if(AS_I[_k]){ var _o=T[_k],_p; for(_p in _o) AS_I[_k][_p]=_o[_p]; } } })();
  // where a recovery folder went (Troubleshoot), every language
  (function(){ var K="rb_t rb_s rb_1 rb_in rb_no rb_3".split(" "), T={
    tr:"Recovery yedeğim nerede?|Recovery'nin oluşturduğu klasör|Uygulamalar bu klasörleri algılayabildiği için AlwaysStrong onları dahili depolamadan taşır. Hiçbir şey silinmez|Şu an burada:|Bu telefonda taşınan klasör yok|Root yetkili bir dosya yöneticisiyle aç. AlwaysStrong kaldırılınca yerine geri döner",
    ru:"Где моя резервная копия recovery?|Папка, которую создаёт recovery|Приложения могут обнаружить эти папки, поэтому AlwaysStrong убирает их из внутренней памяти. Ничего не удаляется|Сейчас здесь:|На этом телефоне папки не перемещались|Откройте её файловым менеджером с root. При удалении AlwaysStrong папка вернётся на место",
    es:"¿Dónde está mi copia de recovery?|La carpeta que crea tu recovery|Las apps pueden detectar estas carpetas, por eso AlwaysStrong las saca del almacenamiento interno. No se borra nada|Ahora está aquí:|No se ha movido ninguna carpeta en este teléfono|Ábrela con un gestor de archivos root. Al desinstalar AlwaysStrong vuelve a su sitio",
    pt:"Onde está meu backup do recovery?|A pasta que o seu recovery cria|Apps podem detectar essas pastas, por isso o AlwaysStrong as tira do armazenamento interno. Nada é apagado|Agora está aqui:|Nenhuma pasta foi movida neste telefone|Abra com um gerenciador de arquivos root. Ao remover o AlwaysStrong, ela volta ao lugar",
    de:"Wo ist mein Recovery-Backup?|Der Ordner, den dein Recovery anlegt|Apps können diese Ordner erkennen, daher verschiebt AlwaysStrong sie aus dem internen Speicher. Nichts wird gelöscht|Jetzt hier:|Auf diesem Gerät wurde kein Ordner verschoben|Mit einem Root-Dateimanager öffnen. Beim Entfernen von AlwaysStrong kommt er zurück",
    fr:"Où est ma sauvegarde recovery ?|Le dossier créé par votre recovery|Les applis peuvent détecter ces dossiers, AlwaysStrong les retire donc du stockage interne. Rien n'est supprimé|Il est maintenant ici :|Aucun dossier n'a été déplacé sur ce téléphone|Ouvrez-le avec un gestionnaire de fichiers root. Désinstaller AlwaysStrong le remet en place",
    it:"Dov'è il mio backup della recovery?|La cartella creata dalla tua recovery|Le app possono rilevare queste cartelle, quindi AlwaysStrong le toglie dalla memoria interna. Non viene cancellato nulla|Ora si trova qui:|Nessuna cartella è stata spostata su questo telefono|Aprila con un file manager root. Rimuovendo AlwaysStrong torna al suo posto",
    id:"Di mana cadangan recovery saya?|Folder yang dibuat recovery kamu|Aplikasi bisa mendeteksi folder ini, jadi AlwaysStrong memindahkannya dari penyimpanan internal. Tidak ada yang dihapus|Sekarang ada di sini:|Tidak ada folder yang dipindahkan di ponsel ini|Buka dengan pengelola file root. Saat AlwaysStrong dihapus, folder kembali ke tempatnya",
    vi:"Bản sao lưu recovery của tôi ở đâu?|Thư mục do recovery tạo ra|Ứng dụng có thể phát hiện các thư mục này nên AlwaysStrong chuyển chúng khỏi bộ nhớ trong. Không có gì bị xóa|Hiện ở đây:|Chưa có thư mục nào bị chuyển trên máy này|Mở bằng trình quản lý tệp có root. Gỡ AlwaysStrong thì thư mục trở về chỗ cũ",
    ar:"أين نسخة الـ recovery الاحتياطية؟|المجلد الذي ينشئه الـ recovery|يمكن للتطبيقات اكتشاف هذه المجلدات، لذلك ينقلها AlwaysStrong من التخزين الداخلي. لا يُحذف أي شيء|موجودة الآن هنا:|لم يُنقل أي مجلد على هذا الهاتف|افتحها بمدير ملفات بصلاحية root. عند إزالة AlwaysStrong تعود إلى مكانها",
    zh:"我的 recovery 备份在哪里？|recovery 创建的文件夹|应用可以检测到这些文件夹，因此 AlwaysStrong 会将其移出内部存储。不会删除任何内容|现在位于：|此手机上没有移动过文件夹|用 root 文件管理器打开。卸载 AlwaysStrong 后会放回原处",
    ja:"リカバリーのバックアップはどこ？|リカバリーが作るフォルダー|アプリに検出されるため、AlwaysStrong がこれらのフォルダーを内部ストレージから移動します。何も削除されません|現在の場所：|この端末で移動したフォルダーはありません|root 対応のファイルマネージャーで開けます。AlwaysStrong を削除すると元に戻ります",
    ko:"리커버리 백업은 어디에 있나요?|리커버리가 만드는 폴더|앱이 이 폴더를 감지할 수 있어 AlwaysStrong이 내부 저장소에서 옮깁니다. 삭제되는 것은 없습니다|현재 위치:|이 휴대전화에서 옮긴 폴더가 없습니다|루트 파일 관리자로 여세요. AlwaysStrong을 제거하면 원래 위치로 돌아갑니다",
    hi:"मेरा recovery बैकअप कहाँ है?|आपके recovery का बनाया फ़ोल्डर|ऐप इन फ़ोल्डरों को पहचान सकते हैं, इसलिए AlwaysStrong इन्हें इंटरनल स्टोरेज से हटाकर दूसरी जगह रखता है। कुछ भी डिलीट नहीं होता|अभी यहाँ है:|इस फ़ोन पर कोई फ़ोल्डर नहीं हटाया गया|इसे root फ़ाइल मैनेजर से खोलें। AlwaysStrong हटाने पर यह वापस आ जाता है"
  };
  for(var _k in T){ if(AS_I[_k]) T[_k].split("|").forEach(function(v,i){ AS_I[_k][K[i]]=v; }); } })();
  // picker order, Magisk's root message, status notification, every language
  (function(){ var K="ck_match ek_sort ek_exp1 mg_t mg_s notif_t notif_s notif_on notif_off".split(" "), T={
    tr:"% ile eşleşiyor|Sıralama|Süre|KsuWebUI root mesajını gizle|Bu sayfa her açıldığında Magisk'in gösterdiği mesaj. Root izni aynen kalır.|Durum bildirimi|Her kontrolde integrity seviyesini bildir|Durum bildirimi açık|Durum bildirimi kapalı",
    ru:"Совпадает с %|Сортировка|Срок|Скрыть сообщение о root для KsuWebUI|Сообщение Magisk при каждом открытии этой страницы. Права root не меняются.|Уведомление о статусе|Сообщать уровень integrity при каждой проверке|Уведомление о статусе включено|Уведомление о статусе выключено",
    es:"Coincide con %|Ordenar|Caducidad|Ocultar el aviso de root de KsuWebUI|El aviso que Magisk muestra cada vez que abres esta página. El permiso root no cambia.|Notificación de estado|Avisar del nivel de integrity en cada comprobación|Notificación de estado activada|Notificación de estado desactivada",
    pt:"Corresponde a %|Ordenar|Validade|Ocultar o aviso de root do KsuWebUI|O aviso que o Magisk mostra sempre que esta página abre. A permissão root não muda.|Notificação de estado|Avisar o nível de integrity a cada verificação|Notificação de estado ativada|Notificação de estado desativada",
    de:"Entspricht %|Sortierung|Ablauf|Root-Meldung für KsuWebUI ausblenden|Die Meldung, die Magisk bei jedem Öffnen dieser Seite zeigt. Die Root-Berechtigung bleibt.|Statusbenachrichtigung|Integrity-Stufe bei jeder Prüfung melden|Statusbenachrichtigung an|Statusbenachrichtigung aus",
    fr:"Correspond à %|Trier|Expiration|Masquer le message root de KsuWebUI|Le message affiché par Magisk à chaque ouverture de cette page. L'autorisation root ne change pas.|Notification d'état|Signaler le niveau d'integrity à chaque vérification|Notification d'état activée|Notification d'état désactivée",
    it:"Corrisponde a %|Ordina|Scadenza|Nascondi il messaggio root di KsuWebUI|Il messaggio che Magisk mostra ogni volta che apri questa pagina. Il permesso root resta.|Notifica di stato|Segnala il livello di integrity a ogni controllo|Notifica di stato attiva|Notifica di stato disattivata",
    id:"Cocok dengan %|Urutkan|Masa berlaku|Sembunyikan pesan root KsuWebUI|Pesan yang ditampilkan Magisk setiap kali halaman ini dibuka. Izin root tetap sama.|Notifikasi status|Beri tahu tingkat integrity setiap pemeriksaan|Notifikasi status aktif|Notifikasi status nonaktif",
    vi:"Trùng với %|Sắp xếp|Hạn dùng|Ẩn thông báo root của KsuWebUI|Thông báo Magisk hiện mỗi khi mở trang này. Quyền root vẫn giữ nguyên.|Thông báo trạng thái|Báo mức integrity sau mỗi lần kiểm tra|Đã bật thông báo trạng thái|Đã tắt thông báo trạng thái",
    ar:"مطابق لـ %|الترتيب|الانتهاء|إخفاء رسالة الروت لتطبيق KsuWebUI|الرسالة التي يعرضها Magisk عند كل فتح لهذه الصفحة. إذن الروت يبقى كما هو.|إشعار الحالة|الإبلاغ عن مستوى integrity عند كل فحص|إشعار الحالة مفعّل|إشعار الحالة متوقف",
    zh:"与 % 匹配|排序|有效期|隐藏 KsuWebUI 的 root 提示|每次打开此页面时 Magisk 显示的提示。root 权限不变。|状态通知|每次检查时通知 integrity 等级|状态通知已开启|状态通知已关闭",
    ja:"% と一致|並べ替え|期限|KsuWebUI の root メッセージを隠す|このページを開くたびに Magisk が出すメッセージです。root 権限はそのままです。|ステータス通知|確認のたびに integrity レベルを通知|ステータス通知をオンにしました|ステータス通知をオフにしました",
    ko:"%와(과) 일치|정렬|만료|KsuWebUI root 메시지 숨기기|이 페이지를 열 때마다 Magisk가 표시하는 메시지입니다. root 권한은 그대로입니다.|상태 알림|확인할 때마다 integrity 수준 알림|상태 알림 켜짐|상태 알림 꺼짐",
    hi:"% से मेल खाता है|क्रम|समाप्ति|KsuWebUI का root संदेश छिपाएँ|यह पेज खुलने पर हर बार Magisk जो संदेश दिखाता है। root अनुमति वैसी ही रहती है।|स्थिति सूचना|हर जाँच पर integrity स्तर बताएँ|स्थिति सूचना चालू|स्थिति सूचना बंद"
  };
  for(var _k in T){ if(AS_I[_k]) T[_k].split("|").forEach(function(v,i){ AS_I[_k][K[i]]=v; }); } })();
  // "valid": the grade of a key the site lists without dots ("strong" stays verbatim)
  (function(){ var V={tr:"geçerli",ru:"действителен",es:"válida",pt:"válida",de:"gültig",fr:"valide",it:"valida",id:"valid",vi:"hợp lệ",ar:"صالح",zh:"有效",ja:"有効",ko:"유효",hi:"मान्य"};
    for(var _k in V){ if(AS_I[_k]) AS_I[_k].ek_s_valid=V[_k]; } })();
  // Manufacturer Matcher companion settings sheet, every language
  (function(){ var T={
    tr:{mm_body:"Ayrı kurulan Manufacturer Matcher modülünün ayarları. Burada değiştirdiğin onun kendi sayfasında da değişir, orada değiştirdiğin burada da.",mm_en_t:"Eşleme",mm_en_s:"Kapalıyken gerçek üreticin geri gelir",mm_man_t:"Üretici",mm_man_s:"Boşsa keybox'ı izler",mm_man_ph:"keybox",mm_now_t:"Şu an bildirilen",mm_now_kb:"keybox'tan",mm_now_forced:"elle ayarlandı",mm_now_nokb:"RKP keybox yok, eşlenecek bir şey de yok",mm_now_off:"Eşleme kapalı, gerçek üreticin",mm_rec_t:"Dedektör uygulamalarını yeniden başlat",mm_rec_s:"Üretici değişince onları sıfırdan başlatır",mm_saved:"Kaydedildi, Manufacturer Matcher yeniden uygulandı",mm_man_bad:"Sadece harf, rakam, nokta, alt çizgi, boşluk ve tire"},
    ru:{mm_body:"Настройки отдельно установленного модуля Manufacturer Matcher. Изменения здесь видны на его странице, и наоборот.",mm_en_t:"Сопоставление",mm_en_s:"Выключение возвращает ваш настоящий производитель",mm_man_t:"Производитель",mm_man_s:"Пусто следует за keybox",mm_man_ph:"keybox",mm_now_t:"Сейчас сообщается",mm_now_kb:"из keybox",mm_now_forced:"задано вручную",mm_now_nokb:"Нет keybox RKP, сопоставлять нечего",mm_now_off:"Сопоставление выключено, ваш настоящий производитель",mm_rec_t:"Перезапускать детекторы",mm_rec_s:"Холодный старт при смене производителя",mm_saved:"Сохранено, Manufacturer Matcher применён заново",mm_man_bad:"Только буквы, цифры, точка, подчёркивание, пробел и дефис"},
    es:{mm_body:"Los ajustes del módulo Manufacturer Matcher, que se instala aparte. Lo que cambies aquí cambia también en su página, y al revés.",mm_en_t:"Coincidencia",mm_en_s:"Al desactivar vuelve tu fabricante real",mm_man_t:"Fabricante",mm_man_s:"Vacío sigue al keybox",mm_man_ph:"keybox",mm_now_t:"Reportando ahora",mm_now_kb:"del keybox",mm_now_forced:"forzado",mm_now_nokb:"Sin keybox RKP, no hay nada que igualar",mm_now_off:"Coincidencia desactivada, tu fabricante real",mm_rec_t:"Reiniciar apps detectoras",mm_rec_s:"Arranque en frío cuando cambia el fabricante",mm_saved:"Guardado, Manufacturer Matcher reaplicado",mm_man_bad:"Solo letras, dígitos, punto, guion bajo, espacio y guion"},
    pt:{mm_body:"As configurações do módulo Manufacturer Matcher, instalado à parte. O que você muda aqui muda também na página dele, e vice-versa.",mm_en_t:"Correspondência",mm_en_s:"Desligado devolve seu fabricante real",mm_man_t:"Fabricante",mm_man_s:"Vazio segue o keybox",mm_man_ph:"keybox",mm_now_t:"Reportando agora",mm_now_kb:"do keybox",mm_now_forced:"forçado",mm_now_nokb:"Sem keybox RKP, nada a corresponder",mm_now_off:"Correspondência desligada, seu fabricante real",mm_rec_t:"Reiniciar apps detectores",mm_rec_s:"Início a frio quando o fabricante muda",mm_saved:"Salvo, Manufacturer Matcher reaplicado",mm_man_bad:"Apenas letras, dígitos, ponto, sublinhado, espaço e hífen"},
    de:{mm_body:"Die Einstellungen des separat installierten Moduls Manufacturer Matcher. Änderungen hier gelten auch auf dessen Seite und umgekehrt.",mm_en_t:"Abgleich",mm_en_s:"Aus holt deinen echten Hersteller zurück",mm_man_t:"Hersteller",mm_man_s:"Leer folgt dem keybox",mm_man_ph:"keybox",mm_now_t:"Meldet gerade",mm_now_kb:"aus dem keybox",mm_now_forced:"erzwungen",mm_now_nokb:"Kein RKP-keybox, nichts abzugleichen",mm_now_off:"Abgleich aus, dein echter Hersteller",mm_rec_t:"Detektor-Apps neu starten",mm_rec_s:"Kaltstart, wenn sich der Hersteller ändert",mm_saved:"Gespeichert, Manufacturer Matcher neu angewendet",mm_man_bad:"Nur Buchstaben, Ziffern, Punkt, Unterstrich, Leerzeichen und Bindestrich"},
    fr:{mm_body:"Les réglages du module Manufacturer Matcher, installé à part. Un changement fait ici apparaît aussi sur sa page, et inversement.",mm_en_t:"Correspondance",mm_en_s:"Désactivé rétablit votre vrai fabricant",mm_man_t:"Fabricant",mm_man_s:"Vide suit le keybox",mm_man_ph:"keybox",mm_now_t:"Signale actuellement",mm_now_kb:"d'après le keybox",mm_now_forced:"imposé",mm_now_nokb:"Aucun keybox RKP, rien à faire correspondre",mm_now_off:"Correspondance désactivée, votre vrai fabricant",mm_rec_t:"Relancer les applis de détection",mm_rec_s:"Démarrage à froid quand le fabricant change",mm_saved:"Enregistré, Manufacturer Matcher réappliqué",mm_man_bad:"Lettres, chiffres, point, tiret bas, espace et trait d'union uniquement"},
    it:{mm_body:"Le impostazioni del modulo Manufacturer Matcher, installato a parte. Ciò che cambi qui cambia anche nella sua pagina, e viceversa.",mm_en_t:"Abbinamento",mm_en_s:"Spento riporta il tuo produttore reale",mm_man_t:"Produttore",mm_man_s:"Vuoto segue il keybox",mm_man_ph:"keybox",mm_now_t:"Ora dichiara",mm_now_kb:"dal keybox",mm_now_forced:"forzato",mm_now_nokb:"Nessun keybox RKP, niente da abbinare",mm_now_off:"Abbinamento spento, il tuo produttore reale",mm_rec_t:"Riavvia le app di rilevamento",mm_rec_s:"Avvio a freddo quando il produttore cambia",mm_saved:"Salvato, Manufacturer Matcher riapplicato",mm_man_bad:"Solo lettere, cifre, punto, trattino basso, spazio e trattino"},
    id:{mm_body:"Pengaturan modul Manufacturer Matcher yang dipasang terpisah. Perubahan di sini juga berlaku di halamannya, begitu pula sebaliknya.",mm_en_t:"Pencocokan",mm_en_s:"Mati mengembalikan produsen aslimu",mm_man_t:"Produsen",mm_man_s:"Kosong mengikuti keybox",mm_man_ph:"keybox",mm_now_t:"Kini melaporkan",mm_now_kb:"dari keybox",mm_now_forced:"dipaksa",mm_now_nokb:"Tidak ada keybox RKP, tidak ada yang dicocokkan",mm_now_off:"Pencocokan mati, produsen aslimu",mm_rec_t:"Mulai ulang aplikasi detektor",mm_rec_s:"Mulai dari awal saat produsen berubah",mm_saved:"Tersimpan, Manufacturer Matcher diterapkan lagi",mm_man_bad:"Hanya huruf, angka, titik, garis bawah, spasi, dan tanda hubung"},
    vi:{mm_body:"Cài đặt của mô-đun Manufacturer Matcher được cài riêng. Thay đổi ở đây cũng áp dụng trên trang của nó và ngược lại.",mm_en_t:"Khớp",mm_en_s:"Tắt sẽ trả lại nhà sản xuất thật",mm_man_t:"Nhà sản xuất",mm_man_s:"Để trống sẽ theo keybox",mm_man_ph:"keybox",mm_now_t:"Đang báo cáo",mm_now_kb:"từ keybox",mm_now_forced:"đặt thủ công",mm_now_nokb:"Không có keybox RKP, không có gì để khớp",mm_now_off:"Khớp đang tắt, nhà sản xuất thật của bạn",mm_rec_t:"Khởi động lại ứng dụng phát hiện",mm_rec_s:"Khởi động nguội khi nhà sản xuất đổi",mm_saved:"Đã lưu, Manufacturer Matcher đã áp dụng lại",mm_man_bad:"Chỉ chữ, số, dấu chấm, gạch dưới, khoảng trắng và gạch nối"},
    ar:{mm_body:"إعدادات وحدة Manufacturer Matcher المثبّتة بشكل منفصل. ما تغيّره هنا يتغيّر في صفحتها أيضاً، والعكس صحيح.",mm_en_t:"المطابقة",mm_en_s:"الإيقاف يعيد شركتك المصنّعة الحقيقية",mm_man_t:"الشركة المصنّعة",mm_man_s:"الفراغ يتبع keybox",mm_man_ph:"keybox",mm_now_t:"المُبلَّغ الآن",mm_now_kb:"من keybox",mm_now_forced:"مفروض يدويًا",mm_now_nokb:"لا يوجد keybox من نوع RKP، ولا شيء للمطابقة",mm_now_off:"المطابقة متوقفة، شركتك المصنّعة الحقيقية",mm_rec_t:"إعادة تشغيل تطبيقات الكشف",mm_rec_s:"بدء بارد عند تغيّر الشركة المصنّعة",mm_saved:"تم الحفظ، وأُعيد تطبيق Manufacturer Matcher",mm_man_bad:"حروف وأرقام ونقطة وشرطة سفلية ومسافة وشرطة فقط"},
    zh:{mm_body:"这是单独安装的 Manufacturer Matcher 模块的设置。在这里的更改会同步到它自己的页面，反之亦然。",mm_en_t:"匹配",mm_en_s:"关闭后恢复你真实的厂商",mm_man_t:"厂商",mm_man_s:"留空则跟随 keybox",mm_man_ph:"keybox",mm_now_t:"当前上报",mm_now_kb:"来自 keybox",mm_now_forced:"手动指定",mm_now_nokb:"没有 RKP keybox，无可匹配",mm_now_off:"匹配已关闭，你真实的厂商",mm_rec_t:"重启检测应用",mm_rec_s:"厂商变化时冷启动它们",mm_saved:"已保存，Manufacturer Matcher 已重新应用",mm_man_bad:"仅限字母、数字、点、下划线、空格和连字符"},
    ja:{mm_body:"別途インストールした Manufacturer Matcher モジュールの設定です。ここでの変更はモジュール側のページにも反映され、その逆も同じです。",mm_en_t:"一致",mm_en_s:"オフにすると本来のメーカーに戻ります",mm_man_t:"メーカー",mm_man_s:"空なら keybox に従います",mm_man_ph:"keybox",mm_now_t:"現在の申告",mm_now_kb:"keybox から",mm_now_forced:"手動指定",mm_now_nokb:"RKP keybox がなく、一致させる相手がありません",mm_now_off:"一致はオフ、本来のメーカー",mm_rec_t:"検出アプリを再起動",mm_rec_s:"メーカーが変わったら起動し直します",mm_saved:"保存しました。Manufacturer Matcher を再適用しました",mm_man_bad:"英数字、ピリオド、アンダースコア、空白、ハイフンのみ"},
    ko:{mm_body:"따로 설치한 Manufacturer Matcher 모듈의 설정입니다. 여기서 바꾸면 모듈 페이지에도 반영되고, 그 반대도 같습니다.",mm_en_t:"매칭",mm_en_s:"끄면 실제 제조사로 돌아갑니다",mm_man_t:"제조사",mm_man_s:"비우면 keybox를 따릅니다",mm_man_ph:"keybox",mm_now_t:"현재 보고 중",mm_now_kb:"keybox에서",mm_now_forced:"직접 지정",mm_now_nokb:"RKP keybox가 없어 맞출 대상이 없습니다",mm_now_off:"매칭 꺼짐, 실제 제조사",mm_rec_t:"감지 앱 다시 시작",mm_rec_s:"제조사가 바뀌면 콜드 스타트",mm_saved:"저장했습니다. Manufacturer Matcher를 다시 적용했습니다",mm_man_bad:"문자, 숫자, 점, 밑줄, 공백, 하이픈만 가능"},
    hi:{mm_body:"अलग से इंस्टॉल किए गए Manufacturer Matcher मॉड्यूल की सेटिंग्स। यहाँ किया बदलाव उसके अपने पेज पर भी दिखता है, और वहाँ का यहाँ।",mm_en_t:"मिलान",mm_en_s:"बंद करने पर असली निर्माता लौट आता है",mm_man_t:"निर्माता",mm_man_s:"खाली रखने पर keybox का पालन",mm_man_ph:"keybox",mm_now_t:"अभी बताया जा रहा",mm_now_kb:"keybox से",mm_now_forced:"खुद तय किया",mm_now_nokb:"कोई RKP keybox नहीं, मिलाने को कुछ नहीं",mm_now_off:"मिलान बंद, आपका असली निर्माता",mm_rec_t:"डिटेक्टर ऐप्स फिर से चालू करें",mm_rec_s:"निर्माता बदलने पर उन्हें नए सिरे से चालू करता है",mm_saved:"सहेजा गया, Manufacturer Matcher फिर से लागू",mm_man_bad:"केवल अक्षर, अंक, बिंदु, अंडरस्कोर, स्पेस और हाइफ़न"}
  };
  for(var _k in T){ if(AS_I[_k]){ var _o=T[_k],_p; for(_p in _o) AS_I[_k][_p]=_o[_p]; } } })();
  // targeting filter, security patch and apply messages (an empty field keeps what is there)
  (function(){ var K=["ex_t","ex_s","patch","psys_t","pven_t","pboot_t","patch_bad","getp_none","getp_ok","t_apply_fail","t_apply_slow"], T={
    tr:"|||||||||Uygulanamadı|Hâlâ uygulanıyor…",
    ru:"Только приложения с Play Integrity|Убрать приложения, не использующие Play Integrity (root-менеджеры, инструменты разработчика, некоторые приложения Google)|Патч безопасности|Система|Вендор|Загрузка|Формат ГГГГ-ММ-ДД или auto|В активном отпечатке нет патча|Патч безопасности установлен:|Не удалось применить|Всё ещё применяется…",
    es:"Solo apps con Play Integrity|Quitar las apps que no usan Play Integrity (gestores de root, herramientas de desarrollo, algunas apps de Google)|Parche de seguridad|Sistema|Vendor|Arranque|Usa AAAA-MM-DD o auto|La huella activa no tiene parche|Parche de seguridad establecido:|Error al aplicar|Aplicando todavía…",
    pt:"Só apps com Play Integrity|Remover apps que não usam Play Integrity (gerenciadores de root, ferramentas de desenvolvedor, alguns apps do Google)|Patch de segurança|Sistema|Vendor|Inicialização|Use AAAA-MM-DD ou auto|A impressão digital ativa não tem patch|Patch de segurança definido:|Falha ao aplicar|Ainda aplicando…",
    de:"Nur Play-Integrity-Apps|Apps entfernen, die Play Integrity nicht nutzen (Root-Manager, Entwicklertools, einige Google-Apps)|Sicherheitspatch|System|Vendor|Boot|JJJJ-MM-TT oder auto verwenden|Kein Patch im aktiven Fingerprint|Sicherheitspatch gesetzt:|Anwenden fehlgeschlagen|Wird noch angewendet…",
    fr:"Seulement les applis Play Integrity|Retirer les applis qui n'utilisent pas Play Integrity (gestionnaires root, outils de développement, certaines applis Google)|Correctif de sécurité|Système|Vendor|Démarrage|Utilisez AAAA-MM-JJ ou auto|Aucun correctif dans l'empreinte active|Correctif de sécurité défini :|Échec de l'application|Application toujours en cours…",
    it:"Solo app con Play Integrity|Rimuovi le app che non usano Play Integrity (gestori root, strumenti per sviluppatori, alcune app Google)|Patch di sicurezza|Sistema|Vendor|Avvio|Usa AAAA-MM-GG oppure auto|Nessuna patch nel fingerprint attivo|Patch di sicurezza impostata:|Applicazione non riuscita|Applicazione ancora in corso…",
    id:"Hanya aplikasi Play Integrity|Keluarkan aplikasi yang tidak memakai Play Integrity (pengelola root, alat pengembang, beberapa aplikasi Google)|Patch keamanan|Sistem|Vendor|Boot|Gunakan TTTT-BB-HH atau auto|Tidak ada patch di fingerprint aktif|Patch keamanan disetel:|Gagal menerapkan|Masih menerapkan…",
    vi:"Chỉ ứng dụng dùng Play Integrity|Loại các ứng dụng không dùng Play Integrity (trình quản lý root, công cụ nhà phát triển, một số ứng dụng Google)|Bản vá bảo mật|Hệ thống|Vendor|Khởi động|Dùng YYYY-MM-DD hoặc auto|Fingerprint đang dùng không có bản vá|Đã đặt bản vá bảo mật:|Áp dụng thất bại|Vẫn đang áp dụng…",
    ar:"تطبيقات Play Integrity فقط|استبعاد التطبيقات التي لا تستخدم Play Integrity (مديرو الروت وأدوات المطورين وبعض تطبيقات Google)|تصحيح الأمان|النظام|المورّد|الإقلاع|استخدم YYYY-MM-DD أو auto|لا يوجد تصحيح في البصمة النشطة|تم ضبط تصحيح الأمان:|فشل التطبيق|ما زال التطبيق جاريًا…",
    zh:"仅限使用 Play Integrity 的应用|移除不使用 Play Integrity 的应用（root 管理器、开发者工具、部分 Google 应用）|安全补丁|系统|供应商|启动|请使用 YYYY-MM-DD 或 auto|当前指纹中没有补丁日期|安全补丁已设为：|应用失败|仍在应用…",
    ja:"Play Integrity を使うアプリのみ|Play Integrity を使わないアプリを除外（root マネージャー、開発者ツール、一部の Google アプリ）|セキュリティパッチ|システム|ベンダー|ブート|YYYY-MM-DD または auto を入力|使用中のフィンガープリントにパッチ情報がありません|セキュリティパッチを設定:|適用に失敗しました|まだ適用中…",
    ko:"Play Integrity 사용 앱만|Play Integrity를 쓰지 않는 앱 제외 (루트 관리자, 개발자 도구, 일부 Google 앱)|보안 패치|시스템|벤더|부트|YYYY-MM-DD 또는 auto로 입력|현재 지문에 패치 정보가 없음|보안 패치 설정됨:|적용 실패|아직 적용 중…",
    hi:"केवल Play Integrity वाले ऐप|वे ऐप हटाएँ जो Play Integrity का उपयोग नहीं करते (रूट मैनेजर, डेवलपर टूल, कुछ Google ऐप)|सुरक्षा पैच|सिस्टम|वेंडर|बूट|YYYY-MM-DD या auto लिखें|सक्रिय फ़िंगरप्रिंट में पैच नहीं है|सुरक्षा पैच सेट:|लागू नहीं हो सका|अब भी लागू हो रहा है…"
  };
  for(var _k in T){ if(AS_I[_k]) T[_k].split("|").forEach(function(v,i){ if(v) AS_I[_k][K[i]]=v; }); } })();
  var AS_RTL={ar:1,he:1,fa:1,ur:1};
  var AS_NAMES={en:"English",tr:"Türkçe",ru:"Русский",es:"Español",pt:"Português",de:"Deutsch",fr:"Français",it:"Italiano",id:"Bahasa Indonesia",vi:"Tiếng Việt",ar:"العربية",zh:"中文",ja:"日本語",ko:"한국어",hi:"हिन्दी"};
  function i18nPick(){ try{ var s=localStorage.getItem("as_lang"); if(s&&AS_I[s]) return s; }catch(e){}
    var ls=[navigator.language].concat(navigator.languages||[]);
    for(var i=0;i<ls.length;i++){ var b=(ls[i]||"").toLowerCase().split("-")[0]; if(AS_I[b]) return b; }
    return "en"; }
  // the app's name inside a translated sentence, as a link to its download page
  function kaLink(){ var el=q('[data-i="ts_r0a"]'); if(!el) return;
    el.innerHTML=esc(el.textContent).replace("Key Attestation",'<a class="inl" href="https://github.com/VisionR1/KeyAttestation/releases" target="_blank" rel="noopener">$&</a>');
    var a=q("a",el); if(a) a.addEventListener("click",function(e){ if(openExternal(a.href)) e.preventDefault(); }); }
  function i18nApply(code){ var T=AS_I[code]||{}, r=document.documentElement; r.lang=code; r.dir=AS_RTL[code]?"rtl":"ltr";
    qa("[data-i]").forEach(function(el){ var k=el.getAttribute("data-i"), o=el.getAttribute("data-i0");
      if(o===null){ o=el.textContent; el.setAttribute("data-i0",o); }
      el.textContent=(code!=="en"&&T[k])?T[k]:o; });
    qa("[data-iph]").forEach(function(el){ var k=el.getAttribute("data-iph"), o=el.getAttribute("data-iph0"); if(o===null){ o=el.getAttribute("placeholder")||""; el.setAttribute("data-iph0",o); } el.setAttribute("placeholder",(code!=="en"&&T[k])?T[k]:o); }); kaLink(); }
  // auto-detect from the device locale (no saved preference = system default)
  function i18nAuto(){ var ls=[navigator.language].concat(navigator.languages||[]); for(var i=0;i<ls.length;i++){ var b=(ls[i]||"").toLowerCase().split("-")[0]; if(AS_I[b]) return b; } return "en"; }
  var SAVED_LANG=(function(){ try{ var s=localStorage.getItem("as_lang"); return (s&&AS_I[s])?s:""; }catch(e){ return ""; } })();
  var CUR_LANG=SAVED_LANG||i18nAuto();
  var __lastS=null; // last state object, so the language can switch live
  var CACHE_KEY="lastState";
  function loadCache(){ try{ var o=JSON.parse(localStorage.getItem(CACHE_KEY)||"null"); if(o&&typeof o==="object"){ delete o.pif_model; delete o.model; return o; } return null; }catch(e){ return null; } }
  function saveCache(S){ try{ localStorage.setItem(CACHE_KEY,JSON.stringify(S)); }catch(e){} }
  var SYS_LABEL={en:"System default",tr:"Sistem varsayılanı",ru:"Системный язык",es:"Predeterminado del sistema",pt:"Padrão do sistema",de:"Systemstandard",fr:"Langue du système",it:"Predefinito di sistema",id:"Default sistem",vi:"Mặc định hệ thống",ar:"لغة النظام",zh:"跟随系统",ja:"システムの既定",ko:"시스템 기본값",hi:"सिस्टम डिफ़ॉल्ट"};
  // translate a dynamic string built in JS (English stays the mock source)
  function tr(k,fb){ var t=AS_I[CUR_LANG]; return (CUR_LANG!=="en"&&t&&t[k])?t[k]:fb; }
  // the Advanced tab's hero subtitle is a data-sub attribute, not a [data-i] node
  var ADV_SUB={en:"Edge cases, defaults already pass",tr:"İstisnai durumlar, varsayılanlar zaten geçiyor",ru:"Особые случаи, значения по умолчанию уже проходят",es:"Casos límite, los valores por defecto ya pasan",pt:"Casos limite, os padrões já passam",de:"Sonderfälle, die Standardwerte bestehen bereits",fr:"Cas limites, les valeurs par défaut passent déjà",it:"Casi limite, i predefiniti passano già",id:"Kasus khusus, nilai bawaan sudah lolos",vi:"Trường hợp đặc biệt, mặc định đã đạt",ar:"حالات خاصة، الإعدادات الافتراضية تجتاز بالفعل",zh:"特殊情况，默认值已通过",ja:"特殊なケース、既定値で既に通過",ko:"예외 상황, 기본값으로 이미 통과",hi:"विशेष स्थितियाँ, डिफ़ॉल्ट पहले से पास हैं"};
  function tabSubs(){ var at=q('.tab[data-pg="pgAdv"]'); if(at&&ADV_SUB[CUR_LANG]) at.dataset.sub=ADV_SUB[CUR_LANG];
    var ft=q('.tab[data-pg="pgFix"]'); if(ft) ft.dataset.sub=tr("ts_sub","Common problems and how to fix them"); }
  tabSubs();
  i18nApply(CUR_LANG);
  var AUTO_STR=tr("v_auto","auto");
  function fmtMins(m){ return (m>=60&&m%60===0)?((m/60)+" "+tr("u_h","h")):(m+" "+tr("u_min","min")); }
  qa("#ivPresets .pill").forEach(function(b){ var mn=parseInt(b.dataset.min,10); if(isFinite(mn)) b.textContent=fmtMins(mn); });
  var langModal=document.getElementById("langModal"), langList=document.getElementById("langList");
  var FLAGS={en:"🇬🇧",tr:"🇹🇷",ru:"🇷🇺",es:"🇪🇸",pt:"🇵🇹",de:"🇩🇪",fr:"🇫🇷",it:"🇮🇹",id:"🇮🇩",vi:"🇻🇳",ar:"🇸🇦",zh:"🇨🇳",ja:"🇯🇵",ko:"🇰🇷",hi:"🇮🇳"};
  var GLOBE_SVG='<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.7 2.6 15.3 0 18M12 3c-2.6 2.7-2.6 15.3 0 18"/></svg>';
  function buildLangList(){ if(!langList) return; var h='<div class="card">';
    // system default: follow the device locale (ticked when nothing is saved)
    h+='<div class="appitem'+(SAVED_LANG?"":" on")+'" data-lang="__sys"><span class="appav">'+GLOBE_SVG+'</span><span class="an"><span class="n">'+esc(SYS_LABEL[CUR_LANG]||SYS_LABEL.en)+'</span><span class="p">'+esc(AS_NAMES[i18nAuto()]||"")+'</span></span><span class="cb">'+CHK2+'</span></div>';
    Object.keys(AS_NAMES).forEach(function(code){ if(!AS_I[code]) return; var on=SAVED_LANG===code;
      h+='<div class="appitem'+(on?" on":"")+'" data-lang="'+code+'"><span class="appav"'+(FLAGS[code]?' style="font-size:22px"':'')+'>'+(FLAGS[code]||esc(code.toUpperCase()))+'</span><span class="an"><span class="n">'+esc(AS_NAMES[code])+'</span><span class="p">'+esc(code)+'</span></span><span class="cb">'+CHK2+'</span></div>'; });
    h+='</div>'; langList.innerHTML=h; }
  // The Action screen and the module list speak the language picked here. "" = the
  // phone's own. Also called on open, for a language picked before they could.
  function langSync(S){ if(!S||(S.ui_lang||"")===SAVED_LANG) return; S.ui_lang=SAVED_LANG;
    ksuBg("sh "+shq(STORE)+" state-set ui_lang "+shq(SAVED_LANG)+"; MODPATH="+shq(MOD)+" sh "+shq(MOD+"/status_fetch.sh")+" lang refresh"); }
  // switch language live, without closing the dialog or reloading the page
  function applyLangLive(code){
    SAVED_LANG=code||""; CUR_LANG=SAVED_LANG||i18nAuto();
    AUTO_STR=tr("v_auto","auto");
    i18nApply(CUR_LANG);
    qa("#ivPresets .pill").forEach(function(b){ var mn=parseInt(b.dataset.min,10); if(isFinite(mn)) b.textContent=fmtMins(mn); });
    tabSubs(); tsPaint();
    if(__lastS){ try{ paint(__lastS); }catch(e){} }
    // the hero subtitle of the other two tabs is not model-driven
    var ot=q('.tab.on'); if(ot&&ot.dataset.pg!=="pgMain"&&hStateEl) hStateEl.textContent=ot.dataset.sub;
    buildLangList();
  }
  if(langList) langList.addEventListener("click",function(e){ var it=e.target&&e.target.closest?e.target.closest("[data-lang]"):null; if(!it) return;
    var code=it.getAttribute("data-lang"); var lv=(code==="__sys")?"":code;
    try{ if(code==="__sys") localStorage.removeItem("as_lang"); else localStorage.setItem("as_lang",code); }catch(err){}
    applyLangLive(lv); langSync(__lastS); });
  var langCloseBtn=document.getElementById("langClose"); if(langCloseBtn) langCloseBtn.addEventListener("click",function(){ closeM(langModal); });
  if(langModal) langModal.addEventListener("click",function(e){ if(e.target===langModal) closeM(langModal); });

  // ---- theme cycle ----
  // The WebView scales text by the system font size, which no media query reports:
  // measure it, so the lists can wrap where a large font no longer fits one line.
  (function(){ var d=document.createElement("div"); d.textContent="x";
    d.style.cssText="position:absolute;visibility:hidden;font-size:100px;line-height:1";
    document.body.appendChild(d); var h=d.offsetHeight; d.remove();
    document.documentElement.classList.toggle("bigfont",h>=115); })();
  var root=document.documentElement,order=["system","light","dark"],ti=0;
  try{ var sv=localStorage.getItem("theme"); if(sv==="light"||sv==="dark") ti=order.indexOf(sv); }catch(e){}
  var icon=document.getElementById("themeIcon");
  var SUN='<circle cx="12" cy="12" r="4.3"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>';
  var MOON='<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>';
  function applyTheme(){ var m=order[ti]; if(m==="system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme",m);
    var d=m==="dark"||(m==="system"&&matchMedia("(prefers-color-scheme:dark)").matches); if(icon) icon.innerHTML=d?SUN:MOON;
    try{ if(m==="system") localStorage.removeItem("theme"); else localStorage.setItem("theme",m); }catch(e){} }
  var themeBtn=document.getElementById("themeBtn"); if(themeBtn) themeBtn.addEventListener("click",function(){ ti=(ti+1)%order.length; applyTheme(); toast(tr("theme","Theme")+": "+tr("th_"+({system:"sys",light:"light",dark:"dark"}[order[ti]]),order[ti])); });
  var langBtn=document.getElementById("langBtn"); if(langBtn) langBtn.addEventListener("click",function(){ buildLangList(); openM(langModal); });
  applyTheme();

  // ---- status refresh helper ----
  function refreshStatus(){ if(kbBusy) return; ksuExec('S=$(sed -n \'s/^status_last=//p\' "'+AS+'/state" 2>/dev/null | head -1); grep -q "^status_last=" "'+AS+'/state" 2>/dev/null || S=$(grep -m1 \'^description=\' "'+MOD+'/module.prop" 2>/dev/null | sed -e \'s/^description=//\' | awk \'{print $1}\'); echo "$S"; sed -n \'s/^ek_name=//p\' "'+AS+'/state" 2>/dev/null | head -1').then(function(r){
    var l=(r.stdout||"").split("\n"), v=(l[0]||"").trim(); if(!r.stdout||kbBusy) return; heroChecks(v);
    if(__lastS){ __lastS.status_last=v; __lastS.ek_name=(l[1]||"").trim(); saveCache(__lastS); heroKey();
      var h=q('#ckPick .txt .h'), c=q('#ckPick .txt .s'); if(h&&c&&__lastS.keybox_name) ckSub(c,h.textContent); } }); }
  // Ask the server now, detached (a slow network must not hold the bridge), then
  // pick the answer up from the state file. Until this ran the card only ever
  // showed what the last hourly pass had written, up to a whole interval old.
  function liveStatus(first){ deferBg((typeof first==="string"?first:"")+'sh "'+MOD+'/status_fetch.sh" webui');
    [1000,2500,6000,15000,40000].forEach(function(ms){ setTimeout(refreshStatus,ms); }); }

  // ---- go: paint from cache instantly, then reconcile with fresh data ----
  var cached=loadCache();
  if(cached){ __lastS=cached;
    // The server's keybox name is a label and changes rarely, so the last one is
    // shown at once and refetched at most once per TTL: on every open it was a
    // network exec in front of everything the user could touch next.
    if(cached.meta_name){ metaKeyName=cached.meta_name; metaAt=parseInt(cached.meta_at,10)||0; }
    try{ paint(cached,false); }catch(e){} }
  readAll().then(function(S){ __lastS=S;
    // the name of the key in use, over a cached one that may be the previous key's
    if(S.kbservername){ metaKeyName=S.kbservername; metaAt=Date.now(); }
    if(metaKeyName){ S.meta_name=metaKeyName; S.meta_at=String(metaAt); } saveCache(S);
    // spoof dialect follows the engine; the Lite line resolves it from the PIF below
    SPOOF_DIALECT=(S.eng==="inject")?"inject":"fork";
    if(S.eng==="none"){ var g=document.getElementById("spoofGrp"); if(g) g.hidden=true; }
    else adaptSpoofFlags(SPOOF_DIALECT);
    try{ paint(S); }catch(e){}
    if(S.fm_path) fmSaved=S.fm_path;
    // the fresh state is on screen: everything the user did not ask for may run now
    openDone(); langSync(S);
    if(S.eng==="none"){
      // Lite: show the spoof flags of whichever PIF the user installed, synced live
      ksuExec("sh "+shq(MOD+"/lite_pif_sync.sh")+" --detect").then(function(r){
        var k=(r.stdout||"").trim(); SPOOF_DIALECT=(k==="inject"||k==="fork")?k:"";
        adaptSpoofFlags(SPOOF_DIALECT);
        if(SPOOF_DIALECT) fetchExtSpoof().then(function(lines){ __lastS.spoof=lines; paintSpoof(lines); });
      });
    }
  });
  // Off the open-critical path: this is a network exec (asfetch/wget/curl to the
  // mirror). On a slow or offline link it can hold the bridge for tens of seconds,
  // which made the WebUI feel stuck on open. It waits for the first paint and goes
  // LAST, behind the local reads, so a dead link cannot sit in front of them or of
  // the user's first tap; the keybox-name row fills in a moment later, which is
  // unnoticeable.
  afterOpen(function(){
    if(metaKeyName && (Date.now()-metaAt)<META_TTL) return;    // the cached name is still good
    // keybox_fetch.sh records the name the server gave the keybox it installed,
    // in the same pass that downloaded it, so on any device whose keybox has been
    // fetched once there is nothing left to ask the network for here.
    if(__lastS && __lastS.kbservername){ metaKeyName=__lastS.kbservername; metaAt=Date.now(); applyMetaName();
      __lastS.meta_name=metaKeyName; __lastS.meta_at=String(metaAt); saveCache(__lastS); return; }
    fetchMetaName();
  },600);
  // no keybox on the device although it is meant to get one by itself: fetch it now
  afterOpen(function(){
    if(kbNone(__lastS)&&conf(__lastS,"custom_keybox")!=="1"&&conf(__lastS,"auto_keybox")==="1"){ if(!kbBusy) kbFetch(); }
    else liveStatus(); },300);
})();
