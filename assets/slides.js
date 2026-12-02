// TAS3D 2026 — presentations on the projector screen (screen/ only; needs config.js, mqtt.js, deck.js).
// The host chooses the folder "TAS3D 2026 Presentations" on this computer once (Connect folder): one subfolder per speaker.
// PDF pages, pictures and videos are shown full screen, in the order of the file names; PowerPoint / Keynote files are
// listed with a note to save them as PDF. Nothing is uploaded: the files stay here. The speakers' page and the host panel
// get small encrypted previews (current and next slide) and send encrypted commands (next, previous, show on the screen ...).
// Chrome and Edge remember the folder (the browser asks again once after a restart: Reconnect folder); other browsers choose it each time.
(function () {
  const C = window.TAS3D_CHECKIN, B = C.base;
  const PDFJS = new URL("../assets/pdfjs-6.2.108/", document.baseURI).href;
  const PDF = /\.pdf$/i, IMG = /\.(jpe?g|png|webp|gif|avif|bmp|svg)$/i, VID = /\.(mp4|m4v|webm|mov|ogv|mkv|3gp|3g2|avi|wmv|flv|mpe?g|ts|mts|m2ts)$/i;
  // a sound file in a speaker's folder: not a slide — the remote plays it with the slide on the screen or in the background
  const SND = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba|aiff?|wma)$/i;
  // not listed at all: hidden and system files, notes, unfinished downloads
  const SKIP = /^\.|^~\$|^(desktop\.ini|thumbs\.db|icon\r?)$|\.(txt|md|rtf|url|webloc|lnk|ini|db|tmp|part|crdownload|download)$/i;
  // a folder whose name starts with _ ("_SS", "_old", "_src"…) is left out with everything in it, at any depth and in any folder:
  // the organizer keeps there what the host must not see (sources, spare files). Files are not affected by this rule.
  const SKIPDIR = /^_/;
  // a video with the word "loop" in its name plays in a circle until the next slide — however it is written: "Loop", "loop",
  // "_loop", "loop_", "-loop-", "1. loop 1 min", "bg loop2" (not inside another word: "looping"). In every folder, "Screen" too.
  // Every other video plays once: over its last 2 seconds the picture and the sound fade away, and the screen stays black.
  const LOOP = /(^|[^a-z])loop(?![a-z])/i, FADE = 2;
  const loops = (f) => (f.k === 'vid' || f.k === 'aud') && LOOP.test(f.name.split('/').pop().replace(/\.[a-z0-9]+$/i, ''));
  const nat = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  function once(target, ok, ms) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => { clean(); rej(new Error('timeout')); }, ms || 8000);
      const y = () => { clean(); res(); }, n = () => { clean(); rej(new Error('error')); };
      function clean() { clearTimeout(t); target.removeEventListener(ok, y); target.removeEventListener('error', n); }
      target.addEventListener(ok, y); target.addEventListener('error', n);
    });
  }
  // the browser of this computer in a few words ("Chrome 142 · Mac")
  function browserName() {
    const u = navigator.userAgent || '';
    const os = /Mac OS X|Macintosh/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : /Android/.test(u) ? 'Android' : /iPhone|iPad/.test(u) ? 'iOS' : /Linux/.test(u) ? 'Linux' : '';
    let m, b = 'another browser';
    if ((m = /Edg\/(\d+)/.exec(u))) b = 'Edge ' + m[1];
    else if ((m = /OPR\/(\d+)/.exec(u))) b = 'Opera ' + m[1];
    else if ((m = /YaBrowser\/(\d+)/.exec(u))) b = 'Yandex ' + m[1];
    else if ((m = /Firefox\/(\d+)/.exec(u))) b = 'Firefox ' + m[1];
    else if ((m = /Chrome\/(\d+)/.exec(u))) b = 'Chrome ' + m[1];
    else if ((m = /Version\/(\d+).*Safari/.exec(u))) b = 'Safari ' + m[1];
    return b + (os ? ' · ' + os : '');
  }
  window.TasBrowser = browserName;
  function warnFor(n) {
    if (/\.(pptx?|ppsx?|pptm|potx?|odp)$/i.test(n)) return 'PowerPoint file: the browser cannot show it. Save it as PDF (File → Export → PDF) into this folder; put videos here as separate MP4 files.';
    if (/\.key$/i.test(n)) return 'Keynote file: export it as PDF (File → Export To → PDF) into this folder; put videos here as separate MP4 files.';
    if (/\.(heic|heif)$/i.test(n)) return 'HEIC photo: save it as JPG or PNG.';
    return 'This file type is not shown.';
  }
  async function shortId(name) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name.normalize('NFC'))));
    return Array.from(h.subarray(0, 6), (b) => ('0' + b.toString(16)).slice(-2)).join('');
  }

  window.TasSlidesScreen = function (opt) {
    const hub = opt.hub, view = opt.view, NOFS = new URLSearchParams(location.search).has('nofs');
    const box = TasBox(TasSlidesKey.get());
    const sn = rid();                       // this screen session: commands for an earlier one (or replayed) are ignored
    const UA = browserName();               // "Chrome 142 · Mac": the host panel shows where the screen runs
    const T0 = Date.now();                  // when this screen page was opened: of two open screens the remotes follow the later one
    let seq = 0;
    let root = null;                        // {kind: 'handle', h} | {kind: 'files', top}
    let saved = null, rootName = '', need = 'connect', scanning = false, err = '', scanN = [0, 0], scanMore = false;
    // reading: what the pages are told ("Reading the folder…"). Not every scan is that: the look for new files every 15 s
    // is quiet, unless it finds files to look into — otherwise every panel would flash "reading" four times a minute.
    let reading = false;
    let decks = [], byId = {}, sigAll = '';
    let cfg = { scene: '', deck: '', live: '' };
    let soundBlocked = false;
    const POSK = 'tas3d-slidepos-' + C.room, ack = {};
    let pos = {}; try { pos = JSON.parse(localStorage.getItem(POSK) || '{}') || {}; } catch (e) {}
    // ver[folder]: how many times the position of a folder was changed on purpose (a command, a key). Two screens open at
    // once (a second tab, a monitor backstage) follow the one with the higher number, so they always show the same slide.
    const VERK = 'tas3d-slidever-' + C.room;
    let ver = {}; try { ver = JSON.parse(localStorage.getItem(VERK) || '{}') || {}; } catch (e) {}
    // fpos[folder][file name]: the last slide shown inside each file of a folder (30.11, the organizer: "a speaker is on page
    // 21, shows a video, goes back into the presentation — and it starts again from page 1"). Going to a file from the list
    // of files continues there; the arrows, the clicker and "go to slide N" are as before. The remotes get these places
    // with the position (pv.fp) and send "go to slide N" themselves, so two screens always go to the same slide.
    // A new talk starts clean: when the host presses Start for a speaker, that speaker's places are forgotten (the slide
    // on the screen stays) — what was looked through at a rehearsal does not come back in the talk.
    const FPOSK = 'tas3d-filepos-' + C.room, LIVEK = 'tas3d-lastlive-' + C.room;
    let fpos = {}; try { fpos = JSON.parse(localStorage.getItem(FPOSK) || '{}') || {}; } catch (e) {}
    if (!fpos || typeof fpos !== 'object' || Array.isArray(fpos)) fpos = {};
    let lastLive = null; try { const v = localStorage.getItem(LIVEK); if (v !== null) lastLive = String(v); } catch (e) {}
    const savePos = () => { try { localStorage.setItem(POSK, JSON.stringify(pos)); localStorage.setItem(VERK, JSON.stringify(ver)); localStorage.setItem(FPOSK, JSON.stringify(fpos)); } catch (e) {} };
    function fileAt(d, i) {                            // the file of folder d that slide i is in
      for (let k = 0; k < d.files.length; k++) { const f = d.files[k]; if (f.c && i >= f.from && i < f.from + f.c) return f; }
      return null;
    }
    // the file each folder is in now, and the one it was in before (its page is kept ready: going back is instant)
    const curF = {}, prevF = {};
    function remember(d, i) {                          // slide i of folder d: which file, and where in it
      const f = fileAt(d, i); if (!f) return;
      const m = fpos[d.id] && typeof fpos[d.id] === 'object' ? fpos[d.id] : (fpos[d.id] = {});
      m[f.name] = i - f.from;
      if (curF[d.id] !== f.name) { if (curF[d.id]) prevF[d.id] = curF[d.id]; curF[d.id] = f.name; }
    }
    function placeIn(d, f) {                           // where file f of folder d was left: 0 = its first slide (or never shown)
      const o = fpos[d.id] && fpos[d.id][f.name];
      return f.c && Number.isInteger(o) ? Math.max(0, Math.min(f.c - 1, o)) : 0;
    }
    function resumeAt(d, k) { const f = d.files[k]; return f.from + placeIn(d, f); }
    // The end of a file (2.12, the organizer: "when the presentation or the video is over, it must not go on to the next
    // video or PDF by itself — a press after the last slide: just a black screen"). The files of a folder are "parts": a
    // PDF, a video, or pictures one after another (the slides of one talk). → on the last slide of a part makes the screen
    // black (blk) and goes no further; ← from black brings that last slide back; ← on the first slide of a part stays.
    // Another file is opened from the list of files (the speaker's page or the host panel).
    const blk = {};                                    // folder → 1: black after the end of its part
    function partOf(d, i) {                            // [first, last] slide of the part that slide i is in
      const f = fileAt(d, i); if (!f) return [0, d.total - 1];
      let a = f.from, b = f.from + f.c - 1;
      if (f.k === 'img') {
        const k0 = d.files.indexOf(f);
        for (let k = k0 - 1; k >= 0; k--) { const g = d.files[k]; if (!g.c) continue; if (g.k !== 'img') break; a = g.from; }
        for (let k = k0 + 1; k < d.files.length; k++) { const g = d.files[k]; if (!g.c) continue; if (g.k !== 'img') break; b = g.from + g.c - 1; }
      }
      return [a, b];
    }
    function stepIn(d, n) {                            // → (n > 0) or ← (n < 0) inside the part; false: nothing to do
      if (!d.total) return false;
      const i = Math.min(pos[d.id] || 0, d.total - 1), [a, b] = partOf(d, i);
      if (n > 0) { if (blk[d.id]) return false; setPos(d, i, i >= b ? 1 : 0, i >= b ? i : i + 1); return true; }
      if (blk[d.id]) { setPos(d, i, 0, i); return true; }
      if (i <= a) return false;
      setPos(d, i - 1); return true;
    }
    // the host's Reset (a new round on the servers, hub.state.db.at): every folder back to its first slide, no page
    // remembered, no speaker's sound. Kept on this computer which round it was, so a reload does not do it again, and a
    // screen that was closed during the Reset does it when it opens. The version goes up: the positions still kept on the
    // servers from before are older and lose.
    const ROUNDK = 'tas3d-slround-' + C.room;
    let roundAt = null; try { const v = localStorage.getItem(ROUNDK); if (v !== null && isFinite(+v)) roundAt = +v; } catch (e) {}
    function roundCheck() {
      const db = hub && hub.state && hub.state.db, rat = db ? +db.at || 0 : 0;
      if (roundAt !== null && !(rat > roundAt)) return;
      const first = roundAt === null;
      roundAt = rat; try { localStorage.setItem(ROUNDK, String(rat)); } catch (e) {}
      if (!first) resetAll();                          // the first time after this version: only noted
    }
    function resetAll() {
      if (spa) spaDrop(false);
      const ids = new Set(Object.keys(pos).concat(decks.map((d) => d.id)));
      ids.forEach((id) => { pos[id] = 0; ver[id] = (ver[id] || 0) + 1; delete blk[id]; });
      fpos = {}; Object.keys(curF).forEach((k) => delete curF[k]); Object.keys(prevF).forEach((k) => delete prevF[k]);
      lastLive = ''; try { localStorage.setItem(LIVEK, ''); } catch (e) {}
      decks.forEach((d) => { if (d.total) remember(d, 0); });
      savePos();
      decks.forEach((d) => pubPv(d));
      if (cfg.scene === 'slides') paint();
    }
    const changed = () => { try { opt.onChange && opt.onChange(); } catch (e) {} };

    // ---------- the brokers
    let was = 0;
    const links = TasLinks([B + '/sk', B + '/pv/+'], onMsg, () => {
      const u = links ? links.up() : 0;
      if (u > was) setTimeout(() => { pubSa(); if (decks.length) { pubDk(); decks.forEach(pubPv); } }, 400);   // a broker that restarted gets everything again
      if (u !== was) setTimeout(changed, 0);           // the host panel in this browser shows how many servers this screen has
      was = u;
    });
    const seal = (t, o) => box.seal(t, o);
    async function pub(t, o, retain) { try { await links.pub(t, await seal(t, o), { qos: 1, retain: !!retain }); } catch (e) {} }
    // the latest state of a topic (small): sent again until a broker has it, unless a newer one came meanwhile
    const keepN = {};
    function keep(t, o) {
      const n = keepN[t] = (keepN[t] || 0) + 1;
      (async function go(k) {
        if (keepN[t] !== n) return;
        try { await links.pub(t, await seal(t, o), { qos: 1, retain: true }); }
        catch (e) { if (k < 12) setTimeout(() => go(k + 1), 700 + k * 300); }
      })(0);
    }
    // "the screen is on", and everything the host panel shows under Screen settings (the screen itself shows none of it to
    // the hall): the folder and what is in it, the sound, the window (full screen, active), the servers, the version
    function saInfo() {
      let ins = null;
      try {
        const spN = (decks.find((d) => d.sp) || { files: [] }).files.filter((f) => f.c).length, hoD = decks.find((d) => d.ho), hoN = hoD ? hoD.files.filter((f) => f.c).length : -1;
        // inside the folder: speakers, files in "Host" (-1 = no folder), tracks, music, files in "Screen", quiz pictures
        ins = [decks.length - (spN ? 1 : 0) - (hoN >= 0 ? 1 : 0), hoN, slots.length, bgList.length, spN, quiz.filter((q) => q.a).length];
      } catch (e) {}                                  // called before the lists below exist
      return { sn, st: T0, seq: ++seq, t: Date.now(), ua: UA, v: window.TAS3D_BUILD || '', fl: window.TAS3D_FILE ? 1 : 0, fc: document.hasFocus() ? 1 : 0, f: !!root && !need && !reading ? 1 : 0, need: reading ? 'reading' : need, folder: rootName, n: decks.length, snd: soundBlocked ? 0 : 1, au: sroot ? 1 : 0, gp: window.TasGameGfx ? String(window.TasGameGfx() || '').slice(0, 60) : '',
        fs: document.fullscreenElement || document.webkitFullscreenElement ? 1 : 0, up: links ? links.up() : 0, kind: root ? root.kind : '', err: String(err || '').slice(0, 200),
        rd: reading && scanN[1] ? scanN : null,       // reading the folder: [files looked into, files to look into]
        in: ins };
    }
    function pubSa() { pub(B + '/sa', saInfo()); }
    setInterval(pubSa, 8000); setTimeout(pubSa, 1500);
    ['fullscreenchange', 'webkitfullscreenchange'].forEach((ev) => document.addEventListener(ev, () => setTimeout(pubSa, 300)));
    // the keys of a clicker go to the window that is active on this computer: the host panel is told when this one is not
    let fcT = 0;
    ['focus', 'blur'].forEach((ev) => window.addEventListener(ev, () => { clearTimeout(fcT); fcT = setTimeout(pubSa, 400); }));
    // closing or reloading this page: "bye" (sealed in advance, so it goes out at once) — the remotes forget this screen
    let byeText = '';
    box.seal(B + '/sa', { sn, bye: 1, t: Date.now() }).then((x) => { byeText = x; });
    window.addEventListener('pagehide', () => { if (byeText) try { links.pub(B + '/sa', byeText, {}).catch(() => {}); } catch (e) {} });
    let helloAt = 0;
    let dkAt = 0;
    function pubDk() {
      dkAt = Date.now();
      pub(B + '/dk', { sn, st: T0, seq: ++seq, t: Date.now(), folder: rootName, quiz: quiz.length ? quiz.map((q) => ({ n: q.n, a: q.a })) : undefined, decks: decks.map((d) => ({
        id: d.id, name: d.name, total: d.total, sp: d.sp ? 1 : undefined, ho: d.ho ? 1 : undefined,
        files: d.files.map((f) => ({ n: f.name, k: f.k, c: f.c, from: f.from, dur: f.dur ? Math.round(f.dur) : undefined, lp: loops(f) ? 1 : undefined, q: f.q ? 1 : undefined, w: f.w || undefined }))
      })) }, true);
    }
    setInterval(() => { if (decks.length) pubDk(); }, 60000);

    // ---------- commands from the remotes
    const seen = new Set(), seenQ = [], lastK = {};
    async function onMsg(t, x) {
      if (t.indexOf(B + '/pv/') === 0) return onPv(t.slice(B.length + 4), x);
      if (t !== B + '/sk' || !x) return;
      const d = await box.open(t, x);
      if (!d || typeof d.n !== 'string' || d.n.length > 40 || seen.has(d.n)) return;   // the same command comes through both brokers
      seen.add(d.n); seenQ.push(d.n); if (seenQ.length > 3000) seen.delete(seenQ.shift());
      // a remote that has just connected: who is here, and (2.12) the list of folders as it is now — the copy the server
      // kept may be from a screen that was closed, or from before files were added
      if (d.op === 'hello') { if (Date.now() - helloAt > 1000) { helloAt = Date.now(); pubSa(); pubAu(); if (decks.length && Date.now() - dkAt > 5000) pubDk(); } return; }
      if (d.op === 'reload') { if (d.from === 'host' && opt.reload) opt.reload(); return; }   // the host's "Update the screen"
      if (d.op === 'upd') { if (opt.check) opt.check(); return; }                             // "a newer version is out: look now" 
      if (d.op === 'scrvol') {                         // the volume of the videos from "Screen": the host only
        if (d.from === 'host' && (Array.isArray(d.sn) ? d.sn.indexOf(sn) >= 0 : d.sn === sn) && typeof d.x === 'number' && d.x >= 0 && d.x <= 1) setScrVol(d.x);
        return;
      }
      if (d.op === 'snd') {                            // sound: the host only
        if (d.from === 'host' && (Array.isArray(d.sn) ? d.sn.indexOf(sn) >= 0 : d.sn === sn)) sound(d);
        return;
      }
      if (!(Array.isArray(d.sn) ? d.sn.indexOf(sn) >= 0 : d.sn === sn)) return;   // for this screen (and this session) only
      const dk = byId[d.d]; if (!dk) return;
      if ((dk.sp || dk.ho) && d.from !== 'host') return;   // the pause pictures and the host's own folder: the host only
      if (d.op === 'pix') { picsAgain(dk); return; }       // a remote has no picture of this folder: send them again
      const i = pos[dk.id] || 0, on = isOn(dk);
      // the host controls everything; a speaker controls the screen only after the host's Start (cfg.live),
      // and before that may only look through their own slides while they are not on the screen
      const boss = d.from === 'host' || cfg.live === dk.id;
      if (!boss && (on || /^(show|hide|play|pause|restart|aud)$/.test(d.op))) return;
      if (d.from !== 'host' && /^(show|hide)$/.test(d.op) && opt.locked && opt.locked()) return;   // the opening game is on the screen
      // a tap that comes late, after a later tap of the same remote was already done (it took a slower way): not done
      if (typeof d.c === 'string' && d.c.length < 30 && Number.isInteger(d.k)) {
        if (d.k < (lastK[d.c] || 0) && /^(go|next|prev|file)$/.test(d.op)) return;
        lastK[d.c] = Math.max(lastK[d.c] || 0, d.k);
      }
      switch (d.op) {
        case 'next': stepIn(dk, 1); break;
        case 'prev': stepIn(dk, -1); break;
        case 'go': if (Number.isInteger(d.i)) setPos(dk, d.i, d.bk === 1); break;
        case 'file': if (Number.isInteger(d.f) && dk.files[d.f] && dk.files[d.f].c) setPos(dk, resumeAt(dk, d.f)); break;
        case 'show':
          if (Number.isInteger(d.f) && dk.files[d.f] && dk.files[d.f].c) setPos(dk, dk.files[d.f].from);
          else if (blk[dk.id]) setPos(dk, i);           // shown again: the slide, not the black after it
          if (!on) hub.setCfg({ scene: 'slides', deck: dk.id });
          break;
        case 'hide': if (on) hub.setCfg({ scene: 'blank' }); break;   // taken off the screen: black
        case 'play': case 'pause': case 'restart': if (on) video(d.op); break;
        // a sound file of this folder: plays only while the folder is on the screen; Stop works any time (in the background
        // it may go on under a poll)
        case 'aud':
          if (d.x) { if (spa && spa.d === dk.id) spaDrop(true); }
          else if (on && Number.isInteger(d.f) && dk.files[d.f] && dk.files[d.f].k === 'aud' && (d.m === 'slide' || d.m === 'bg')) spaPlay(dk, d.f, d.m);
          break;
        default: return;
      }
      ack[dk.id] = d.n; pubPv(dk);
    }
    function isOn(d) { return cfg.scene === 'slides' && cfg.deck === d.id; }
    function setPos(d, i, bk, i2) {                     // bk: black after slide i (the end of its part)
      if (!d.total) return;
      if (i2 !== undefined) i = i2;
      i = Math.max(0, Math.min(d.total - 1, i | 0)); bk = !!bk;
      if ((pos[d.id] || 0) === i && !!blk[d.id] === bk) return;
      pos[d.id] = i; if (bk) blk[d.id] = 1; else delete blk[d.id];
      ver[d.id] = (ver[d.id] || 0) + 1; remember(d, i); savePos();
      if (isOn(d)) paint();
      spaCheck();                                      // a sound "with this slide" stops at the next slide
    }
    // ---------- another screen open at the same time: the position that was set last wins on both
    const held = {};                                   // positions that came before this screen has read the folder
    async function onPv(id, x) {
      if (!x) return;
      const p = await box.open(B + '/pv/' + id, x);
      if (!p || p.sn === sn || !Number.isInteger(p.i) || !Number.isInteger(p.pn) || !Number.isInteger(p.total)) return;   // mine, or a screen of an older version
      const d = byId[id];
      if (d) follow(d, p); else held[id] = p;
    }
    function follow(d, p) {
      if (p.total !== d.total || !d.total) return;       // that screen has other files in this folder: nothing to compare
      const mine = ver[d.id] || 0, i = Math.min(pos[d.id] || 0, d.total - 1), to = Math.max(0, Math.min(d.total - 1, p.i));
      if (p.pn > mine || (p.pn === mine && (to !== i || (p.bk === 1) !== !!blk[d.id]) && String(p.sn) > sn)) {
        // that screen's places in the files too (its list is the same: the same number of slides and of files)
        if (Array.isArray(p.fp) && p.fp.length === d.files.length) {
          const m = fpos[d.id] && typeof fpos[d.id] === 'object' ? fpos[d.id] : (fpos[d.id] = {});
          d.files.forEach((f, k) => { const o = p.fp[k]; if (f.c && Number.isInteger(o) && o >= 0 && o < f.c) m[f.name] = o; });
        }
        const bk0 = !!blk[d.id];
        ver[d.id] = p.pn; pos[d.id] = to; if (p.bk === 1) blk[d.id] = 1; else delete blk[d.id]; remember(d, to); savePos();
        if (to !== i || bk0 !== !!blk[d.id]) { if (isOn(d)) paint(); pics(d, 300); spaCheck(); }
      } else if (p.pn < mine || (p.pn === mine && (to !== i || (p.bk === 1) !== !!blk[d.id]))) pubPv(d);   // mine is newer: it goes out again and that screen follows
    }

    // ---------- the folder
    function idb() {
      return new Promise((ok, no) => {
        const r = indexedDB.open('tas3d-slides', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
      });
    }
    async function kv(k, v) {
      const db = await idb();
      return new Promise((ok, no) => {
        const tx = db.transaction('kv', v === undefined ? 'readonly' : 'readwrite'), st = tx.objectStore('kv');
        const r = v === undefined ? st.get(k) : st.put(v, k);
        r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
      });
    }
    const input = document.createElement('input');
    input.type = 'file'; input.multiple = true; input.hidden = true;
    input.setAttribute('webkitdirectory', ''); input.setAttribute('directory', ''); input.id = 'slidesDir';
    document.body.appendChild(input);
    input.addEventListener('change', () => {
      if (!input.files || !input.files.length) return;
      const top = treeFromFiles(Array.from(input.files));
      root = { kind: 'files', top }; rootName = top.name; need = ''; err = '';
      scan();
    });
    async function useHandle(h, save) {
      root = { kind: 'handle', h }; saved = h; rootName = h.name; need = ''; err = '';
      if (save) { try { await kv('dir', h); } catch (e) {} }
      await scan();
    }
    // a click on this computer: choose the folder (or allow the one chosen before)
    async function connect(fresh) {
      if (!fresh && saved && need === 'reconnect') {
        try { if ((await saved.requestPermission({ mode: 'read' })) === 'granted') return useHandle(saved, false); } catch (e) {}
      }
      if (window.showDirectoryPicker && !NOFS) {
        try { await useHandle(await window.showDirectoryPicker({ id: 'tas3d-slides', mode: 'read' }), true); }
        catch (e) { if (e && e.name !== 'AbortError') { err = 'This folder cannot be opened: ' + (e.message || e.name); changed(); } }
      } else { input.value = ''; input.click(); }
    }
    (async () => {                                    // the folder chosen last time
      if (NOFS || !window.indexedDB) return;
      let h = null; try { h = await kv('dir'); } catch (e) {}
      if (!h || h.kind !== 'directory') return;
      saved = h; rootName = h.name;
      let q = 'prompt'; try { q = await h.queryPermission({ mode: 'read' }); } catch (e) {}
      if (q === 'granted') useHandle(h, false); else { need = 'reconnect'; changed(); pubSa(); }
    })();

    // The host panel open in this same browser (the same computer) chose the folder, or allowed it again, in its own
    // window: the browser's permission is for the site, not for one tab, and the folder is in the store both pages share.
    // Nothing is asked here (asking needs a click on this page): if the browser says "not allowed", it stays "reconnect".
    // quiet: the look this page takes by itself every 3 s while it has no folder — nothing is said unless something changes.
    let adopting = false;
    async function adopt(quiet) {
      if (NOFS || !window.indexedDB || adopting) return false;
      adopting = true;
      try {
        let h = null; try { h = await kv('dir'); } catch (e) {}
        if (!h || h.kind !== 'directory') return false;
        let q = 'prompt'; try { q = await h.queryPermission({ mode: 'read' }); } catch (e) {}
        if (q !== 'granted') {
          if (need !== 'reconnect' || rootName !== h.name) { saved = h; rootName = h.name; need = 'reconnect'; err = ''; changed(); pubSa(); }
          return false;
        }
        // allowed. Is the folder there (not moved, the disk not taken out)? A quiet look does not start a scan that would fail.
        if (quiet) { try { for await (const e of h.values()) break; } catch (e) { return false; } }
        if (!need && root && root.kind === 'handle' && saved && (await saved.isSameEntry(h).catch(() => false))) { if (!quiet) scan(); return true; }   // the same folder, connected already
        await useHandle(h, false); pubSa();
        return true;
      } finally { adopting = false; }
    }
    // No folder (never chosen here, or the browser wants to be asked, or the folder was away): look every 3 s whether it
    // has come — chosen or allowed in the host panel (its message may get lost), or the disk is back. No click needed.
    setInterval(() => { if (need && !scanning && (!root || root.kind === 'handle')) adopt(true).catch(() => {}); }, 3000);

    async function drop(items) {
      const its = Array.from(items || []).filter((x) => x.kind === 'file');
      if (!its.length) return false;
      const it = its[0];
      // both are asked for right away: the dropped item is readable only during the drop event
      const hp = it.getAsFileSystemHandle && !NOFS ? it.getAsFileSystemHandle().catch(() => null) : null;
      const en = it.webkitGetAsEntry && it.webkitGetAsEntry();
      if (hp) {                                       // Chrome, Edge: a real folder, remembered and watched for new files
        const h = await hp;
        if (h && h.kind === 'directory') { await useHandle(h, true); return true; }
      }
      if (en && en.isDirectory) {                     // Safari, Firefox: read the files now
        scanning = true; reading = true; changed();
        const list = [];
        await readEntries(en, en.name + '/', list, 0);
        scanning = false; reading = false;
        const top = treeFromFiles(list);
        root = { kind: 'files', top }; rootName = top.name || en.name; need = ''; err = '';
        await scan();
        return true;
      }
      err = 'Drop the folder itself (TAS3D 2026 Presentations), not files from it.'; changed();
      return false;
    }
    function readEntries(dir, prefix, out, depth) {
      return new Promise((ok) => {
        const r = dir.createReader(), all = [];
        const more = () => r.readEntries(async (batch) => {
          if (batch.length) { all.push(...batch); return more(); }
          for (const e of all) {
            if (SKIP.test(e.name)) continue;
            if (e.isDirectory) { if (depth < 4) await readEntries(e, prefix + e.name + '/', out, depth + 1); }
            else { try { const f = await new Promise((y, n) => e.file(y, n)); out.push({ rel: prefix + e.name, file: f }); } catch (x) {} }
          }
          ok(out);
        }, () => ok(out));
        more();
      });
    }
    function treeFromFiles(list) {                    // "Root/Speaker/file.pdf" (from <input webkitdirectory> or a dropped folder)
      const top = { name: '', dirs: [], files: [] }, dirs = new Map();
      for (const x of list) {
        const f = x.file || x;
        const parts = (x.rel || f.webkitRelativePath || f.name).split('/');
        if (!top.name) top.name = parts.length > 1 ? parts[0] : 'Files';
        const rest = parts.length > 1 ? parts.slice(1) : parts;
        if (rest.length > 1 && !SKIP.test(rest[0]) && !SKIPDIR.test(rest[0]) && !dirs.has(rest[0])) { const d = { name: rest[0], files: [] }; dirs.set(rest[0], d); top.dirs.push(d); }   // a speaker's folder with only a note in it is still listed
        if (rest.some((p) => SKIP.test(p)) || rest.slice(0, -1).some((p) => SKIPDIR.test(p)) || rest.length > 4) continue;
        const ent = { path: rest.slice(rest.length > 1 ? 1 : 0).join('/'), sig: rest.join('/') + '|' + f.size + '|' + f.lastModified, get: () => Promise.resolve(f) };
        if (rest.length === 1) top.files.push(ent);
        else { let d = dirs.get(rest[0]); if (!d) { d = { name: rest[0], files: [] }; dirs.set(rest[0], d); top.dirs.push(d); } d.files.push(ent); }
      }
      return top;
    }
    async function walk(dir, prefix, deckName, depth, out) {
      for await (const e of dir.values()) {
        if (SKIP.test(e.name)) continue;
        if (e.kind === 'directory') { if (depth < 3 && !SKIPDIR.test(e.name)) await walk(e, prefix + e.name + '/', deckName, depth + 1, out); continue; }
        let f; try { f = await e.getFile(); } catch (x) { continue; }
        out.push({ path: prefix + e.name, sig: deckName + '/' + prefix + e.name + '|' + f.size + '|' + f.lastModified, get: () => e.getFile() });
      }
      return out;
    }
    async function readTree() {
      if (root.kind === 'files') return root.top;
      const top = { name: root.h.name, dirs: [], files: [] };
      for await (const e of root.h.values()) {
        if (SKIP.test(e.name)) continue;
        if (e.kind === 'directory') { if (!SKIPDIR.test(e.name)) top.dirs.push({ name: e.name, files: await walk(e, '', e.name, 1, []) }); }
        else { let f; try { f = await e.getFile(); } catch (x) { continue; } top.files.push({ path: e.name, sig: '/' + e.name + '|' + f.size + '|' + f.lastModified, get: () => e.getFile() }); }
      }
      return top;
    }

    // what is in each file (kept by file signature, so a new scan does not open everything again) — also over a reload of
    // the page and a restart of the browser (localStorage): the folder is "connected" in a moment, not after every PDF and
    // video has been opened once more. A file that changed has another signature (size, date) and is looked into again.
    const meta = new Map(), METAK = 'tas3d-meta-' + C.room;
    try { const o = JSON.parse(localStorage.getItem(METAK) || '{}'); Object.keys(o).forEach((k) => { const m = o[k]; if (m && /^(pdf|img|vid|aud)$/.test(m.k)) meta.set(k, m); }); } catch (e) {}
    let metaT = 0, metaDirty = false;
    function metaFlush() {
      clearTimeout(metaT); metaT = 0;
      if (!metaDirty) return;
      metaDirty = false;
      const o = {}; let n = 0;
      [...meta.entries()].reverse().forEach(([k, m]) => { if (n < 600 && /^(pdf|img|vid|aud)$/.test(m.k)) { o[k] = m; n++; } });   // not the "does not open" ones: they get another try
      try { localStorage.setItem(METAK, JSON.stringify(o)); } catch (e) {}
    }
    function metaSave() { metaDirty = true; if (!metaT) metaT = setTimeout(metaFlush, 500); }
    window.addEventListener('pagehide', metaFlush);
    let lookedN = 0; const lookedLast = [];            // files this page has opened to see what is in them (tests)
    // A file that cannot be looked into right now is looked into again: one still being copied into the folder (its date is
    // a few seconds old: it is left alone until it has stayed the same for a moment — a PDF read half-way through a copy
    // was counted with the pages copied so far), one that did not open (it may be half there) or did not answer. Such a
    // result is kept only for a moment, the folder is looked at again a little later, and a file that still does not open
    // after a few minutes is left as it is (until it changes).
    const SETTLE = /[?&]settle=0\b/.test(location.search) ? 0 : 8000;
    const tries = new Map();                           // file signature → how many times it was given another try
    const COPYING = 'This file is still being copied into the folder: it appears here in a moment.';
    let againT = 0;
    function lookAgain(ms) { clearTimeout(againT); againT = setTimeout(() => { againT = 0; if (root && !need) scan(true); }, ms || 1500); }
    let retryT = 0;
    function retryLater(ms) {
      clearTimeout(retryT);
      retryT = setTimeout(() => {
        retryT = 0; let any = false;
        for (const [k, m] of meta) if (m.rt) { meta.delete(k); any = true; }
        if (any) { sigAll = ''; lookAgain(10); }
      }, ms);
    }
    async function inspect(f) {
      if (meta.has(f.sig)) return meta.get(f.sig);
      const n = f.path.split('/').pop();
      const t = +f.sig.split('|').pop(), age = Date.now() - t;
      if (SETTLE && age >= -60000 && age < SETTLE && (tries.get(f.sig) || 0) < 6) {   // being written right now
        tries.set(f.sig, (tries.get(f.sig) || 0) + 1);
        const m = { k: 'bad', c: 0, dur: 0, w: COPYING, rt: 1 };
        meta.set(f.sig, m); retryLater(Math.max(1500, SETTLE - Math.max(0, age) + 500));
        return m;
      }
      lookedN++; lookedLast.push(f.sig); if (lookedLast.length > 6) lookedLast.shift();
      let m = { k: 'bad', c: 0, dur: 0, w: '' }, again = 0;
      if (PDF.test(n)) {
        // the PDF reader itself (pdf.js) comes from the site: without it no PDF opens, and the file is not to blame
        let ok = true; try { await lib(); } catch (e) { ok = false; }
        if (!ok) return { k: 'bad', c: 0, dur: 0, w: 'The PDF reader did not load (no internet on the screen computer?). Check the connection and reload the screen page.' };
        try { m = { k: 'pdf', c: await countPdf(f), dur: 0, w: '' }; }
        catch (e) {
          if (e && e.io) { m.w = 'This PDF cannot be read right now (is it still being copied?). The screen tries again in a moment.'; again = 5000; }
          else { m.w = 'This PDF does not open. Export it again from PowerPoint or Keynote.'; again = 20000; }
        }
      }
      else if (IMG.test(n)) m = { k: 'img', c: 1, dur: 0, w: '' };
      else if (VID.test(n)) { try { const vl = await videoLength(f); m = { k: 'vid', c: 1, dur: vl.dur, q: vl.q, w: '' }; } catch (e) { m.w = 'This video does not play in this browser. Save it as MP4 (H.264 video, AAC sound).'; again = 20000; } }
      else if (SND.test(n)) { try { m = { k: 'aud', c: 0, dur: await soundLength(f), w: '' }; } catch (e) { m.w = 'This sound file does not play in this browser. Save it as MP3.'; again = 20000; } }
      else m.w = warnFor(n);
      if (again && (tries.get(f.sig) || 0) < 8) { tries.set(f.sig, (tries.get(f.sig) || 0) + 1); m.rt = 1; retryLater(again); }
      else tries.delete(f.sig);
      meta.set(f.sig, m); if (!m.rt) metaSave();
      if (m.k === 'pdf' && age < 600000) recount(f);   // a PDF that is new on the disk
      return m;
    }
    // a PDF that came onto the disk in the last minutes is counted once more half a minute and two minutes later
    // (a copy that keeps the size and the date of the file while it goes on cannot be seen in any other way)
    function recount(f) {
      [30000, 120000].forEach((ms) => setTimeout(async () => {
        const m = meta.get(f.sig); if (!m || m.k !== 'pdf') return;
        let n = 0; try { n = await countPdf(f); } catch (e) { return; }
        const m2 = meta.get(f.sig);
        if (m2 && m2.k === 'pdf' && n && n !== m2.c) { meta.set(f.sig, Object.assign({}, m2, { c: n })); metaSave(); const x = docs.get(f.sig); if (x) x.kill(new IOErr('counted again')); sigAll = ''; lookAgain(10); }
      }, ms));
    }
    // every file not looked into yet, four at a time (a folder of big PDFs and videos is read several times faster);
    // the host panel sees how far it is
    async function inspectAll(files) {
      const todo = files.filter((f) => !meta.has(f.sig) && !SKIP.test(f.path));
      scanN = [0, todo.length];
      if (!todo.length) return;
      // the quiet look found new files: now it is a reading (not for files only given another try: no "Reading the folder…" every few seconds)
      if (!reading && todo.some((f) => !tries.has(f.sig))) { reading = true; changed(); pubSa(); }
      let i = 0, saidAt = 0;
      await Promise.all([0, 1, 2, 3].map(async () => {
        while (i < todo.length) {
          const f = todo[i++];
          try { await inspect(f); } catch (e) {}
          scanN = [scanN[0] + 1, todo.length];
          if (Date.now() - saidAt > 700) { saidAt = Date.now(); changed(); pubSa(); }
        }
      }));
      metaFlush();                                     // kept at once: a reload a moment later finds it
    }
    async function videoLength(f) {
      const v = document.createElement('video'), url = URL.createObjectURL(await f.get());
      try {
        v.muted = true; v.preload = 'metadata'; v.src = url;
        await once(v, 'loadedmetadata', 30000);   // a big video on a slow disk: half a minute
        if (!v.videoWidth) throw new Error('no picture');
        // q: the file has no sound the browser can play (no sound track, or a kind it does not know: AC-3, DTS)
        let q = 0; try { if (v.captureStream) q = v.captureStream().getAudioTracks().length ? 0 : 1; } catch (e) {}
        return { dur: isFinite(v.duration) ? v.duration : 0, q };
      } finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
    }
    async function soundLength(f) {                    // a sound file: it opens here (or it is "does not play"), and how long it is
      const a = new Audio(), url = URL.createObjectURL(await f.get());
      try {
        a.preload = 'metadata'; a.src = url;
        await once(a, 'loadedmetadata', 30000);
        return isFinite(a.duration) ? a.duration : 0;
      } finally { a.removeAttribute('src'); a.load(); URL.revokeObjectURL(url); }
    }
    async function buildDeck(folder, files) {
      files.sort((a, b) => nat(a.path, b.path));
      const nm = (folder || '').normalize('NFC');      // one form of letters (Mac gives decomposed ones, e.g. й)
      const d = { id: await shortId(folder || rootName), name: nm ? (nm.replace(/^\d+[\s._\-–—]*/, '') || nm) : rootName.normalize('NFC'), files: [], items: [], total: 0 };
      // an HTML presentation (a folder with index.html, tas3d.json and its own files, html-deck.js) is one file: its
      // slides are the ones of tas3d.json, and the files inside it are not shown one by one
      for (const f of htmlVisible(files)) {
        let html = null, m;
        if (window.TasHTMLDeck && /(^|\/)index\.html$/i.test(f.path)) {
          try { html = await TasHTMLDeck.inspect(f, files); m = { k: 'html', c: html.manifest.slides.length }; }
          catch (error) { m = { k: 'bad', c: 0, w: error.message }; }
        } else m = await inspect(f);
        const e = { name: f.path.normalize('NFC'), k: m.k, c: m.c, dur: m.dur, q: m.q, w: m.w, sig: f.sig, get: f.get, html, from: d.items.length };
        if (html) e.sig = html.signature;                // any file of the presentation changed: a new signature
        for (let p = 0; p < e.c; p++) d.items.push([d.files.length, p]);
        d.files.push(e);
      }
      d.total = d.items.length;
      return d;
    }
    const htmlVisible = (files) => (window.TasHTMLDeck ? TasHTMLDeck.visible(files) : files);
    // the files to look into: not the files inside an HTML presentation, nor its index.html (html-deck.js reads that one)
    const toInspect = (files) => htmlVisible(files).filter((f) => !(window.TasHTMLDeck && /(^|\/)index\.html$/i.test(f.path)));
    // the inner folders by name (a number in front is fine: "00 Screen"); Cyrillic names too
    const bare = (n) => String(n || '').normalize('NFC').replace(/^\d+[\s._\-–—]*/, '');
    const SNDNAME = /^(sounds?|audio|звуки?)(?![a-zа-яё0-9])/i, MUSNAME = /^(music|музыка)(?![a-zа-яё0-9])/i, SCRNAME = /^(screens?|splash|заставк[аи]|скрин)(?![a-zа-яё0-9])/i, HOSTNAME = /^(host|хост|ведущий)(?![a-zа-яё0-9])/i, QUIZNAME = /^(quiz|квиз|викторина)(?![a-zа-яё0-9])/i;
    // the quiz "Render or photo?": the pictures of the folder "Quiz" in name order; the answer is in the file name
    let quiz = [], quizSig = '';
    // "Game": the picture of the opening game (and the prank's sounds), right on this computer — no download needed
    const GAMENAME = /^(game|игра)(?![a-zа-яё0-9])/i;
    let gamePic = null, gamePicSig = '', gameFx = {};
    const quizUrls = new Map();
    function quizAnswer(name) {
      const n = name.replace(/\.[a-z0-9]+$/i, '').toLowerCase(), r = /render|рендер|(^|[^a-z])cg/.test(n), p = /photo|foto|фото|real/.test(n);
      return r && !p ? 'r' : p && !r ? 'p' : '';
    }
    let scanAt = 0;
    async function scan(quiet) {
      if (!root) return;
      // asked for while reading: once more right after (another folder may have come). A look that has not ended in 5 minutes
      // (a disk that stopped answering) does not stop every look after it.
      if (scanning && Date.now() - scanAt < 300000) { if (!quiet) scanMore = true; return; }
      scanning = true; scanAt = Date.now(); scanN = [0, 0];
      const errWas = err, needWas = need; let chg = false;
      if (!quiet) { reading = true; changed(); pubSa(); }
      try {
        const top = await readTree();
        top.dirs.sort((a, b) => nat(a.name, b.name));
        // inside the one folder: "Sound" = the 6 tracks (speakers coming out, transitions), "Music" = background music,
        // "Screen" = the pictures / videos for a pause. None of them is a speaker.
        const sdir = top.dirs.find((x) => SNDNAME.test(bare(x.name))), mdir = top.dirs.find((x) => MUSNAME.test(bare(x.name)));
        let qchg = false;
        const qdir = top.dirs.find((x) => QUIZNAME.test(bare(x.name))), gdir = top.dirs.find((x) => GAMENAME.test(bare(x.name)));
        top.dirs = top.dirs.filter((x) => x !== sdir && x !== mdir && x !== qdir && x !== gdir);
        {                                               // "Game": its picture (a name with "final" first, else the first one) and sounds
          const gf = gdir ? gdir.files.filter((f) => f.path.indexOf('/') < 0 && !SKIP.test(f.path)).sort((a, b) => nat(a.path, b.path)) : [];
          const pics = gf.filter((f) => IMG.test(f.path) && !/\.svg$/i.test(f.path)), pic = pics.find((f) => /final|финал/i.test(f.path)) || pics[0] || null;
          const fx = {};
          gf.filter((f) => AUD.test(f.path)).forEach((f) => { for (const k in FXKIND) if (!fx[k] && FXKIND[k].test(f.path)) fx[k] = { name: f.path, sig: f.sig, get: f.get }; });
          gameFx = fx;
          const ps = pic ? pic.path + '|' + pic.sig : '';
          if (ps !== gamePicSig) {
            gamePicSig = ps;
            if (gamePic && gamePic.url) { try { URL.revokeObjectURL(gamePic.url); } catch (e) {} }
            gamePic = pic ? { name: pic.path, url: '' } : null;
            if (pic) { try { const blob = await pic.get(); if (gamePic && gamePic.name === pic.path) gamePic.url = URL.createObjectURL(blob); } catch (e) { gamePic = null; } }
            try { opt.onGamePic && opt.onGamePic(gamePic && gamePic.url ? gamePic.url : ''); } catch (e) {}
          }
        }
        {                                               // "Quiz": pictures for "Render or photo?" — not a speaker either
          const qf = qdir ? qdir.files.filter((f) => f.path.indexOf('/') < 0 && IMG.test(f.path) && !SKIP.test(f.path)).sort((a, b) => nat(a.path, b.path)) : [];
          const qs = JSON.stringify(qf.map((f) => f.sig));
          if (qs !== quizSig) {
            quizSig = qs;
            quizUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} }); quizUrls.clear();
            quiz = qf.map((f) => ({ n: f.path, a: quizAnswer(f.path), sig: f.sig, get: f.get }));
            qchg = true;                                 // the list for the host panel goes out again
          }
        }
        if (sdir || mdir) {
          const files = [];
          if (sdir) sdir.files.forEach((f) => files.push({ path: f.path, sig: f.sig, get: f.get }));
          if (mdir) mdir.files.forEach((f) => files.push({ path: 'Music/' + f.path, sig: f.sig, get: f.get }));
          const was = sroot ? sroot.sig : '', sig = JSON.stringify(files.map((f) => [f.path, f.sig]));
          sroot = { files, sig }; sname = [sdir && sdir.name, mdir && mdir.name].filter(Boolean).join(' + ');
          if (sig !== was) soundScan();
        } else if (sroot) { sroot = null; sname = ''; slots = []; bgList = []; fxFiles = {}; sSig = ''; stopSlot(0); pubAu(); }
        const sig = JSON.stringify([top.name, top.dirs.map((x) => [x.name, x.files.map((f) => f.sig)]), top.files.map((f) => f.sig)]);
        if (sig !== sigAll) {
          chg = true;
          await inspectAll(top.dirs.reduce((a, x) => a.concat(toInspect(x.files)), []).concat(toInspect(top.files)));
          const list = [];
          for (const x of top.dirs) {
            const d = await buildDeck(x.name, x.files);
            if (SCRNAME.test(bare(x.name))) d.sp = 1;             // pictures for a pause: the host's Screen tab
            else if (HOSTNAME.test(bare(x.name))) d.ho = 1;       // the host's own slides: only the host sees and shows them
            list.push(d);
          }
          if (top.files.some((f) => !SKIP.test(f.path))) list.push(await buildDeck('', top.files));   // files right in the chosen folder
          const old = byId;
          if (window.TasHTMLDeck) {                    // an HTML presentation that did not change keeps what was read of it
            const previous = new Map(decks.flatMap((d) => d.files.filter((f) => f.html).map((f) => [f.sig, f])));
            const retained = new Set();
            list.forEach((d) => d.files.forEach((f) => { if (f.html && previous.has(f.sig)) { f.html = previous.get(f.sig).html; retained.add(f.sig); } }));
            previous.forEach((f, sig) => {
              if (retained.has(sig)) return;
              [...layers.values()].forEach((L) => { if (L.k === 'html' && L.key.startsWith(sig + '|')) { if (shown === L) shown = null; dropL(L); } });
              TasHTMLDeck.release(f.html);
            });
          }
          decks = list; byId = {}; list.forEach((d) => { byId[d.id] = d; });
          sigAll = sig;
          pubDk();
          for (const d of list) {
            // files were added to the folder or taken out while it is open: the screen stays on the same page of the same
            // file (its number in the folder changes), not on the same number (which would now be another slide)
            const o0 = old[d.id];
            if (o0 && o0.total && d.total && Number.isInteger(pos[d.id])) {
              const i0 = Math.min(pos[d.id], o0.total - 1), f0 = fileAt(o0, i0), f1 = f0 ? d.files.find((f) => f.c && f.name === f0.name) : null;
              if (f1) pos[d.id] = f1.from + Math.min(f1.c - 1, i0 - f0.from);
            }
            if (pos[d.id] >= d.total) pos[d.id] = Math.max(0, d.total - 1);
            if (d.total) remember(d, Math.min(pos[d.id] || 0, d.total - 1));   // the file the folder is on: its place is that slide
            if (held[d.id]) { const h = held[d.id]; delete held[d.id]; follow(d, h); }
            const o = old[d.id];
            if (!o || JSON.stringify(o.files.map((f) => f.sig)) !== JSON.stringify(d.files.map((f) => f.sig))) pubPv(d);
          }
          savePos();
          if (cfg.scene === 'slides') paint();
          spaCheck();                                  // a speaker's sound whose file was taken out of the folder stops
        } else if (qchg) pubDk();
        // somebody chose one of the inner folders instead of the main one
        err = SNDNAME.test(bare(top.name)) || MUSNAME.test(bare(top.name)) || SCRNAME.test(bare(top.name))
          ? 'This is the folder “' + top.name + '” itself. Choose the main folder (TAS3D 2026 Presentations): Sound, Music and Screen go inside it.' : '';
      } catch (e) {
        // the folder was moved or renamed, or the browser took the permission back
        err = 'The folder cannot be read now: ' + (e.message || e.name);
        if (root.kind === 'handle' && e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) need = 'reconnect';
        if (e && e.name === 'NotFoundError') { need = 'connect'; root = null; }
      }
      const said = reading;
      scanning = false; reading = false;
      if (said || chg || err !== errWas || need !== needWas) { changed(); pubSa(); }
      if (scanMore) { scanMore = false; if (root) scan(); }
    }
    // new files appear by themselves (a folder chosen with Connect folder in Chrome or Edge)
    setInterval(() => { if (root && root.kind === 'handle' && !need) scan(true); }, 15000);   // new files: a quiet look

    // ---------- sound: the folders "Sound" and "Music" inside the one folder. The first 6 tracks of "Sound" (by name) are
    // the slots the host plays (fanfare for a speaker, transitions); "Music" is the music the host chooses (coffee break …):
    // the host picks a track, it plays and goes on to the next. Volumes from the panel; while a slot plays the music waits.
    const AUD = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i, BGNAME = /^(music|музыка|background|bg|фон)/i;
    // "Sound/Game": own sounds for the game's prank instead of the ones the page makes — a name with error / crash / start in it
    const FXNAME = /^(game|prank|игра|розыгрыш)/i, FXKIND = { error: /error|ошибк|critical|stop|exclam/i, crash: /crash|bsod|blue|синий|сбой/i, start: /start|boot|logon|запуск|включ/i };
    let fxFiles = {}, hushed = false, fxEl = null;
    let sroot = null, sname = '', sscan = false, serr = '', sSig = '';
    let slots = [], bgList = [], cur = null, bgEl = null, bgIdx = 0, bgOn = false;
    const VOLK = 'tas3d-vol-' + C.room;
    let vj = 1, vb = 0.5, vx = 1;                       // tracks, music, and the videos from "Screen" (the host's Screen tab)
    try { const v = JSON.parse(localStorage.getItem(VOLK) || 'null'); if (v) { vj = +v.j; vb = +v.b; vx = v.x === undefined ? 1 : +v.x; } } catch (e) {}
    if (!(vj >= 0 && vj <= 1)) vj = 1; if (!(vb >= 0 && vb <= 1)) vb = 0.5; if (!(vx >= 0 && vx <= 1)) vx = 1;
    const volSave = () => { try { localStorage.setItem(VOLK, JSON.stringify({ j: vj, b: vb, x: vx })); } catch (e) {} };
    // the videos from the folder "Screen" play at the volume of the Screen tab; a speaker's video always plays at its full volume
    function setScrVol(x) {
      vx = x;
      if (shown && shown.k === 'vid' && shown.sp && shown.el) fadeV(shown);
      volSave(); pubAu();
    }
    const gain = (v) => v * v;                          // a slider feels even this way (ears hear the low end better)
    function soundRead() {                            // → {slots: [...], bg: [...]}: Sound/…, Music/… (or Sound/Music/…)
      const top = [], bg = [], fx = {};
      for (const f of sroot.files) {
        const parts = f.path.split('/'), nm = parts[parts.length - 1];
        if (!AUD.test(nm) || parts.some((q) => SKIP.test(q))) continue;
        const it = { name: nm, sig: f.sig, get: f.get };
        if (parts.length === 1) top.push(it); else if (parts.length === 2 && BGNAME.test(parts[0])) bg.push(it);
        else if (parts.length === 2 && FXNAME.test(parts[0])) { for (const k in FXKIND) if (!fx[k] && FXKIND[k].test(nm)) fx[k] = it; }
      }
      top.sort((a, b) => nat(a.name, b.name)); bg.sort((a, b) => nat(a.name, b.name));
      return { slots: top.slice(0, 6), bg, fx };
    }
    function soundScan() {
      if (!sroot) return;
      try {
        const r = soundRead(), sig = JSON.stringify([r.slots.map((x) => x.sig), r.bg.map((x) => x.sig), Object.keys(r.fx).map((k) => k + r.fx[k].sig)]);
        fxFiles = r.fx;
        if (sig !== sSig) {
          sSig = sig;
          r.slots.forEach((x, i) => { const o = slots[i]; x.dur = o && o.sig === x.sig ? o.dur : 0; });
          slots = r.slots; bgList = r.bg;
          if (bgIdx >= bgList.length) bgIdx = 0;
          for (const x of slots) if (!x.dur) audioLength(x).then((d) => { x.dur = d; pubAu(); }, () => {});
        }
        serr = '';
      } catch (e) { serr = 'The sound cannot be read now: ' + (e.message || e.name); }
      changed(); pubSa(); pubAu();
    }
    async function audioLength(x) {
      const a = new Audio(), url = URL.createObjectURL(await x.get());
      try { a.preload = 'metadata'; a.src = url; await once(a, 'loadedmetadata', 8000); return isFinite(a.duration) ? Math.round(a.duration) : 0; }
      finally { a.removeAttribute('src'); URL.revokeObjectURL(url); }
    }
    // (2.12, the organizer: "the music must go on in the background until I stop it, and Pause / Stop must fade it out,
    // not cut it"; the music stopped when a coffee-break video from "Screen" came on.)
    //  - the music goes on until the host pauses it: a video from "Screen" (a coffee break, a pause) does not stop it —
    //    while the music is on, those videos play without their sound;
    //  - a short track ("Sound": a speaker coming out, a transition) plays over the music: the music gets quieter under it
    //    and comes back after it;
    //  - a speaker's video with sound, a speaker's sound file and the game's prank: the music fades out and waits, and fades
    //    in from the same place afterwards;
    //  - Pause fades the music out (1.5 s), Play fades it in (1.2 s); another piece fades the one before out while it starts;
    //    Stop of a track fades the track out (0.5 s).
    // Every fade goes by the clock (fadeTo): each step sets the volume for the time that has passed, and a timer at its end
    // puts the last value whatever happened meanwhile — so a fade always ends, also in a window behind another program
    // (there the browser runs timers about once a second: the fade ends in steps, never halfway; the old sound never stays
    // under the new one — what went wrong with the earlier fades, which waited for the window to draw).
    function fadeTo(a, to, ms, done) {
      if (!a) return;
      clearInterval(a._fi); clearTimeout(a._ft);
      const from = a.volume, t0 = Date.now();
      const fin = () => { clearInterval(a._fi); clearTimeout(a._ft); a._fi = a._ft = 0; try { a.volume = to; } catch (e) {} if (done) done(); };
      if (!(ms > 0) || Math.abs(from - to) < 0.002) return fin();
      a._fi = setInterval(() => { const k = (Date.now() - t0) / ms; if (k >= 1) return fin(); try { a.volume = Math.max(0, Math.min(1, from + (to - from) * k)); } catch (e) {} }, 40);
      a._ft = setTimeout(fin, ms + 60);
    }
    function playAudio(a, fail) {
      const p = a.play();
      if (p && p.catch) p.catch((e) => {
        if (e && e.name === 'NotAllowedError') { soundBlocked = true; changed(); pubSa(); pubAu(); }
        if (fail) fail(e);
      });
    }
    let slotN = 0, slotOpening = false, bgN = 0;
    const bgLevel = () => gain(vb);
    // a video that sounds right now: on the screen, playing, not muted, and with a sound track in the file
    const hasAudio = (v) => !!(v.mozHasAudio || v.webkitAudioDecodedByteCount > 0 || (v.audioTracks && v.audioTracks.length));
    function vidSound() {                              // (a video from "Screen" never: it is silent while the music is on)
      const L = shown;
      if (!L || L.k !== 'vid' || !L.el || cfg.scene !== 'slides' || L.sp) return false;
      const v = L.el;
      return !v.paused && !v.ended && !v.muted && v.volume > 0 && hasAudio(v);   // turned down to zero: the music may play
    }
    // the music plays when it is on and no speaker's sound, no speaker's video with sound and no prank is on; under a short
    // track it is quieter (BG_DUCK of its volume)
    const BG_IN = 1200, BG_OUT = 1500, BG_SWAP = 700, BG_DUCK = 0.3;
    const bgMay = () => bgOn && !vidSound() && !hushed && !(spa && !spa.wait);   // hushed: the game's prank "restarts the computer"
    const bgDuck = () => !!cur || slotOpening;
    let bgWait = false;
    function bgGo(a, to, ms, stop) {                   // the music to this volume; stop: paused once it is silent
      if (a._to === to && !!a._stop === !!stop) return;   // already on its way there
      a._to = to; a._stop = !!stop;
      fadeTo(a, to, ms, () => { if (a._stop && a._to === to) { try { a.pause(); } catch (e) {} } });
    }
    function bgApply() {
      const a = bgEl, may = bgMay(), w = bgOn && !may;
      if (w !== bgWait) { bgWait = w; pubAu(); }
      if (!a) return;
      if (may) {
        const lvl = bgLevel() * (bgDuck() ? BG_DUCK : 1);
        if (a.paused && !a.ended) {                    // starts (or goes on) from silence: fades in
          clearInterval(a._fi); clearTimeout(a._ft); a._to = -1; a._stop = false;
          try { a.volume = 0; } catch (e) {}
          playAudio(a); bgGo(a, lvl, BG_IN, false);
        } else bgGo(a, lvl, lvl < a.volume ? 300 : 800, false);   // quieter under a track at once, back up gently; the slider
      } else if (!a.paused) bgGo(a, 0, bgOn ? 400 : BG_OUT, true);   // Pause: a long fade; something else sounds: a short one
    }
    function dropSlot(fade) {                          // fade: Stop, or another track — the track fades out (0.5 s)
      const me = cur; cur = null; if (!me) return;
      const a = me.a, end = () => { try { if (a) a.pause(); } catch (e) {} URL.revokeObjectURL(me.url); };
      if (fade && a && !a.paused) fadeTo(a, 0, 500, end); else end();
    }
    function slotEl(me, from) {                        // the <audio> of a track (made again when the sound output is lost)
      const a = new Audio(me.url), x = slots[me.i];
      a.volume = gain(vj);
      a.addEventListener('ended', () => { if (cur === me && me.a === a) { dropSlot(); bgApply(); pubAu(); } });
      a.addEventListener('loadedmetadata', () => { if (x && isFinite(a.duration)) { x.dur = Math.round(a.duration); pubAu(); } if (from) { try { a.currentTime = from; } catch (e) {} } });
      me.a = a;
      playAudio(a, () => { if (cur === me && me.a === a && soundBlocked) { dropSlot(); bgApply(); pubAu(); } });   // no sound allowed yet: the music is not kept waiting
    }
    async function playSlot(i) {
      const x = slots[i]; if (!x) return;
      const n = ++slotN;
      dropSlot(true); slotOpening = true; bgApply(); pubAu();
      let f = null; try { f = await x.get(); } catch (e) {}
      if (n !== slotN) return;                         // another track, or Stop, was pressed meanwhile: that one counts
      slotOpening = false;
      if (!f) { bgApply(); pubAu(); return; }
      const me = { a: null, i, url: URL.createObjectURL(f), at: Date.now() };
      cur = me; slotEl(me, 0);
      bgApply(); pubAu();
    }
    function stopSlot() { slotN++; slotOpening = false; dropSlot(true); bgApply(); pubAu(); }
    // ---------- a speaker's sound file (mp3, wav… in the speaker's folder). The remote plays it one of two ways:
    // 'slide' — with the slide on the screen now: it stops when that slide changes or the slides leave the screen;
    // 'bg' — in the background: it goes on through the slides (and through a poll or the black screen) until it ends,
    // Stop, or the talk ends (the host's Stop, or Start of another speaker); while a video with sound plays, it waits.
    // One at a time; the host's music waits while it plays. "loop" in the name: round and round, as with videos.
    let spa = null, spaN = 0;
    function spaKey(dk) {                              // the slide on now (an HTML presentation is one layer: its slide is added)
      if (!dk || !dk.total) return '';
      const i = at(dk), f = dk.files[dk.items[i][0]];
      return keyOf(dk, i) + (f.k === 'html' ? '|' + dk.items[i][1] : '') + (blk[dk.id] ? '|black' : '');
    }
    function spaDrop(fade) {
      const me = spa; spa = null; spaN++;
      if (!me) return;
      const a = me.a, url = me.url, end = () => { try { a.pause(); } catch (e) {} a.removeAttribute('src'); try { a.load(); } catch (e) {} URL.revokeObjectURL(url); };
      if (a && fade && !a.paused && a.volume > 0) {     // a short fade, not a click
        const v0 = a.volume, t0 = Date.now(), iv = setInterval(() => { const k = (Date.now() - t0) / 350; if (k >= 1) { clearInterval(iv); end(); } else { try { a.volume = v0 * (1 - k); } catch (e) {} } }, 30);
      } else if (a) end(); else URL.revokeObjectURL(url);
      bgApply();
      if (byId[me.d]) pubPv(byId[me.d]);
    }
    function spaEl(me, from) {
      const a = new Audio(me.url);
      a.volume = 1; a.loop = LOOP.test(me.name.split('/').pop().replace(/\.[a-z0-9]+$/i, ''));
      a.addEventListener('ended', () => { if (spa === me && me.a === a) spaDrop(false); });
      a.addEventListener('loadedmetadata', () => { if (from) { try { a.currentTime = from; } catch (e) {} } });
      ['play', 'pause'].forEach((ev) => a.addEventListener(ev, () => { if (spa === me && me.a === a && byId[me.d]) pubPv(byId[me.d]); }));
      me.a = a;
      if (!me.wait) playAudio(a);                      // not allowed yet (nobody clicked on the screen): it plays after the click
    }
    async function spaPlay(dk, k, m) {
      const f = dk.files[k]; if (!f || f.k !== 'aud') return;
      spaDrop(false);
      const n = spaN;
      let file = null; try { file = await f.get(); } catch (e) {}
      if (n !== spaN || !file) return;                 // another sound or Stop meanwhile, or the file is gone
      const me = { d: dk.id, name: f.name, m, key: spaKey(dk), live: cfg.live, url: URL.createObjectURL(file), a: null, wait: false };
      spa = me; spaEl(me, 0);
      spaCheck(); bgApply(); pubPv(dk);
    }
    function spaFile(me) { const dk = byId[me.d]; if (!dk) return -1; for (let k = 0; k < dk.files.length; k++) if (dk.files[k].name === me.name && dk.files[k].k === 'aud') return k; return -1; }
    function spaCheck() {                              // after every change of the slide, the scene, the talk, the folder
      const me = spa; if (!me) return;
      const dk = byId[me.d];
      if (!dk || spaFile(me) < 0) return spaDrop(true);                     // the file is no longer in the folder
      if ((cfg.live || '') !== (me.live || '')) return spaDrop(true);        // the talk is over, or another one started
      if (me.m === 'slide' && (!isOn(dk) || spaKey(dk) !== me.key)) return spaDrop(true);
      const w = me.m === 'bg' && vidSound();
      if (w !== me.wait) {
        me.wait = w;
        if (me.a) { if (w) { if (!me.a.paused) me.a.pause(); } else if (me.a.paused && !me.a.ended && !soundBlocked) playAudio(me.a); }
        bgApply(); pubPv(dk);
      }
    }
    function spaState(id) {                            // for the remotes: which sound of this folder plays, and how
      const me = spa; if (!me || me.d !== id) return undefined;
      const k = spaFile(me); if (k < 0) return undefined;
      return { f: k, m: me.m, w: me.wait ? 1 : 0, pl: me.a && !me.a.paused ? 1 : 0, b: soundBlocked ? 1 : 0 };
    }
    function bgEl2(url, from) {                         // the <audio> of the music (starts silent: bgApply fades it in)
      const a = new Audio(url);
      a.volume = 0;
      a.addEventListener('ended', () => { if (bgEl === a) bgLoad(bgIdx + 1); });
      if (from) a.addEventListener('loadedmetadata', () => { try { a.currentTime = from; } catch (e) {} });
      bgEl = a; bgApply();
    }
    async function bgLoad(i) {
      if (!bgList.length) return;
      const n = ++bgN;
      if (bgEl) {                                      // the piece before fades out while the new one starts
        const old = bgEl; bgEl = null; old._to = -2; old._stop = true;
        fadeTo(old, 0, old.paused ? 0 : BG_SWAP, () => { try { old.pause(); } catch (e) {} URL.revokeObjectURL(old.src); });
      }
      bgIdx = ((i % bgList.length) + bgList.length) % bgList.length;
      pubAu();
      let f; try { f = await bgList[bgIdx].get(); } catch (e) { return; }
      if (n !== bgN) return;                           // another piece was chosen meanwhile
      bgEl2(URL.createObjectURL(f), 0);
      pubAu();
    }
    function bg(v, i) {
      if (v === 'play') { bgOn = true; if (!bgEl) bgLoad(bgIdx); else bgApply(); }
      else if (v === 'pause') { bgOn = false; bgApply(); }
      else if (v === 'next' || v === 'prev') bgLoad(bgIdx + (v === 'next' ? 1 : -1));
      else if (v === 'track' && Number.isInteger(i) && bgList[i]) { bgOn = true; bgLoad(i); }
      pubAu();
    }
    // A sound that should be playing but is not. Something outside the page can pause it (a play / pause key, headphones
    // taken off, the system), and when the sound output is switched (headphones ↔ speakers) the browser can lose the
    // sound altogether: the time of the track then stands still. Once a second: play again; if the time does not move,
    // open the sound again from the same place — that puts it on the output that is current now.
    function reopen(which) {
      if (which === 'bg' && bgEl) { const old = bgEl, at = old.currentTime || 0, url = old.src; bgEl = null; try { old.pause(); } catch (e) {} bgEl2(url, at); }
      if (which === 'slot' && cur) { const old = cur.a, at = old.currentTime || 0; try { old.pause(); } catch (e) {} slotEl(cur, at); }
      if (which === 'spa' && spa && spa.a) { const old = spa.a, at = old.currentTime || 0; try { old.pause(); } catch (e) {} spaEl(spa, at); }
    }
    function soundWatch() {
      spaCheck();                                      // its rules hold also while the sound is not allowed yet
      if (soundBlocked) return;
      bgApply();                                       // a video's sound track shows only once it plays
      const want = [['slot', cur && cur.a, !!cur], ['bg', bgEl, bgMay()], ['spa', spa && spa.a, !!spa && !spa.wait]];
      for (const [which, a, on] of want) {
        if (!a || !on || a.ended) continue;
        if (a.paused) { a.still = 0; playAudio(a); continue; }
        if (a.readyState < 2) continue;                // still opening
        a.still = a.lastT === a.currentTime ? (a.still || 0) + 1 : 0; a.lastT = a.currentTime;
        if (a.still >= 3) reopen(which);
      }
    }
    setInterval(soundWatch, 1000);
    try { navigator.mediaDevices.addEventListener('devicechange', () => { setTimeout(() => { if (cur) reopen('slot'); if (bgEl && bgMay()) reopen('bg'); if (spa && !spa.wait) reopen('spa'); }, 300); }); } catch (e) {}
    // the play / pause keys of the keyboard and of headphones do nothing to the screen: the host panel is in charge
    try { ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack'].forEach((k) => { try { navigator.mediaSession.setActionHandler(k, () => {}); } catch (e) {} }); } catch (e) {}
    function sound(d) {
      if (d.a === 'play' && Number.isInteger(d.i)) playSlot(d.i);
      else if (d.a === 'stop') stopSlot();
      else if (d.a === 'bg') bg(String(d.v || ''), d.i);
      else if (d.a === 'vol') {
        if (typeof d.j === 'number' && d.j >= 0 && d.j <= 1) { vj = d.j; if (cur) cur.a.volume = gain(vj); }
        if (typeof d.b === 'number' && d.b >= 0 && d.b <= 1) { vb = d.b; bgApply(); }
        volSave();
        pubAu();
      }
    }
    // what the panel shows: tracks, what plays, volumes
    let auT = null;
    function pubAu() {
      clearTimeout(auT);
      auT = setTimeout(() => pub(B + '/au', {
        sn, seq: ++seq, t: Date.now(), f: sroot ? 1 : 0, folder: sname,
        slots: slots.map((x) => ({ n: x.name, d: x.dur || 0 })),
        bg: { n: bgList.length, list: bgList.slice(0, 200).map((x) => x.name), i: bgIdx, cur: bgList[bgIdx] ? bgList[bgIdx].name : '', on: bgOn ? 1 : 0, w: bgOn && !bgMay() ? 1 : 0 },
        pl: cur ? cur.i : -1, pe: cur ? Date.now() - cur.at : 0, vj, vb, vx, blk: soundBlocked ? 1 : 0
      }, true), 80);
    }
    setInterval(() => { if (cur || bgOn) pubAu(); }, 5000);
    setInterval(pubAu, 15000); setTimeout(pubAu, 2000);

    // ---------- PDF (pdf.js, loaded only when there is a PDF)
    let libP = null;
    function lib() {
      if (!libP) libP = import(PDFJS + 'pdf.min.js').then((m) => { m.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; return m; });
      libP.catch(() => { libP = null; });
      return libP;
    }
    // A PDF that cannot be read any more ends every wait on it at once (2.12, the organizer: "Vlad's presentation: only 20
    // slides, then it hung; no previews, the arrows still worked"; earlier that day: "it does not see the new files").
    // Until then a piece of the file that failed to be read was simply dropped, and pdf.js waited for it for ever — and so
    // did the slide on the screen, every preview after it (they are made one at a time) and the look for new files. A
    // piece fails when the file changed on the disk while it was open (a new version copied over it, a copy still going on)
    // or when the disk or a cloud drive stops answering. Now: a failed piece is read once more from the file as it is now;
    // if the file is another one by then, or a piece does not come for 30 s, the document is given up (IOErr), closed, and
    // the folder is looked at again — the new file has another signature and is opened fresh.
    class IOErr extends Error { constructor(m) { super(m); this.io = true; } }
    function newDoc(f) {
      const x = { used: Date.now(), busy: 0, gone: null, watch: 0, task: null };
      x.dead = new Promise((ok, no) => { x.kill = (e) => { if (x.gone) return; x.gone = e || new IOErr('gone'); no(x.gone); closeX(x); if (x.onKill) x.onKill(); }; });
      x.dead.catch(() => {});
      x.p = openPdf(f, x);
      x.p.catch((e) => x.kill(e && e.io ? e : new Error(String((e && e.message) || e))));
      return x;
    }
    // close a PDF that is no longer needed (its memory and its worker's). pdf.js 6 has no document.destroy(): the loading
    // task closes it. (Until 27.11.2026 destroy() was called here — an error for every PDF past the eighth, and none closed.)
    function closeX(x) {
      clearInterval(x.watch); x.closed = true;
      try { if (x.task && x.task.destroy) Promise.resolve(x.task.destroy()).catch(() => {}); } catch (e) {}
    }
    const docs = new Map();                            // file signature → the PDF open for drawing its pages (newDoc)
    function pdfDoc(f) {
      let x = docs.get(f.sig);
      if (!x) {
        x = newDoc(f);
        docs.set(f.sig, x);
        x.onKill = () => { if (docs.get(f.sig) === x) docs.delete(f.sig); if (x.gone && x.gone.io) lookAgain(); };
        x.p.then((doc) => checkCount(f, doc), () => {});
        trimDocs();
      }
      x.used = Date.now();
      clearTimeout(trimT); trimT = setTimeout(trimDocs, 30000);
      return Promise.race([x.p, x.dead]);
    }
    async function openPdf(f, x) {
      const L = await lib();
      let file = await f.get();
      const size = file.size, mod = file.lastModified;
      // read the file in pieces when pdf.js asks for them: big PDFs are not loaded into memory whole (and a PDF of any size
      // opens: only the pieces of the pages being drawn are read)
      const tr = new L.PDFDataRangeTransport(size, null);
      let want = 0, gotAt = Date.now();
      const piece = async (b, e) => {
        let u;
        try { u = new Uint8Array(await file.slice(b, e).arrayBuffer()); } catch (err) {
          const now = await f.get();
          if (now.size !== size || now.lastModified !== mod) throw new IOErr('the file changed on the disk');
          file = now;                                   // the same file (a moment's error): read again
          u = new Uint8Array(await file.slice(b, e).arrayBuffer());
        }
        if (b < 1024) unlinear(u, b);
        return u;
      };
      tr.requestDataRange = (b, e) => {
        if (x.gone) return;
        if (!want) gotAt = Date.now();
        want++;
        piece(b, e).then((buf) => { want--; gotAt = Date.now(); if (!x.gone) tr.onDataRange(b, buf); },
          (err) => { want--; x.kill(err && err.io ? err : new IOErr('the file cannot be read: ' + ((err && err.name) || err))); });
      };
      x.watch = setInterval(() => { if (want > 0 && Date.now() - gotAt > 30000) x.kill(new IOErr('the file does not answer')); }, 5000);
      const task = x.task = L.getDocument({ range: tr, length: size, rangeChunkSize: 1 << 20, disableAutoFetch: true, disableStream: true,
        standardFontDataUrl: PDFJS + 'standard_fonts/', cMapUrl: PDFJS + 'cmaps/', cMapPacked: true, wasmUrl: PDFJS + 'wasm/', iccUrl: PDFJS + 'iccs/' });
      if (x.gone) closeX(x);
      return Promise.race([task.promise, x.dead]);
    }
    // A "linearized" PDF (saved for fast web view) says at its start how many pages it has, and pdf.js believes that number
    // over the list of pages itself. A file changed after it was saved that way (pages added by another program) can say
    // 20 and have 45: the last 25 would never be shown. The word is hidden from pdf.js here (the same length, one letter
    // changed), so it always counts the pages in the list. The start of a file is only a hint for reading it over a
    // network; nothing else changes.
    const LIN = [47, 76, 105, 110, 101, 97, 114, 105, 122, 101, 100];   // "/Linearized"
    function unlinear(u, b) {
      const n = Math.min(u.length, 1024 - b) - LIN.length;
      for (let k = 0; k <= n; k++) {
        let m = true; for (let j = 0; j < LIN.length; j++) if (u[k + j] !== LIN[j]) { m = false; break; }
        if (m) { u[k + LIN.length - 1] = 88; return; }   // "/LinearizeX"
      }
    }
    // the number of pages, read with a document of its own that is closed right after (a document kept from the count could
    // hold the pieces of a file read half-way through a copy)
    async function countPdf(f) {
      const x = newDoc(f);
      const t = setTimeout(() => x.kill(new IOErr('the file takes too long to open')), 90000);
      try { return (await x.p).numPages; } finally { clearTimeout(t); closeX(x); }
    }
    // A PDF opened for drawing has another number of pages than the one counted (it was counted while it was still being
    // copied — the copy kept its size and date): the count is put right and the folder list goes out again.
    function checkCount(f, doc) {
      const m = meta.get(f.sig);
      if (!m || m.k !== 'pdf' || !doc || doc.numPages === m.c) return;
      meta.set(f.sig, Object.assign({}, m, { c: doc.numPages })); metaSave();
      sigAll = ''; scan(true);
    }
    // At most 8 PDFs stay open. Never closed: the files of the folder that is on the screen, a PDF a page is being drawn
    // from right now, and one used in the last 20 s (the screen is drawing previews of it for the remotes).
    let trimT = 0;
    function trimDocs() {
      if (docs.size <= 8) return;
      const keep = new Set(), d = byId[cfg.deck], now = Date.now();
      if (d) d.files.forEach((f) => keep.add(f.sig));
      const old = [...docs.entries()].filter(([k, x]) => !keep.has(k) && !x.busy && now - x.used > 20000).sort((a, b) => a[1].used - b[1].used);
      while (docs.size > 8 && old.length) { const [k, x] = old.shift(); docs.delete(k); closeX(x); }
    }
    async function drawPdf(f, page, maxW, maxH, canvas) {
      const doc = await pdfDoc(f), x = docs.get(f.sig);
      if (!x) throw new IOErr('closed');
      x.busy++;                                        // not closed while a page of it is being drawn
      try { return await Promise.race([drawPage(doc, page, maxW, maxH, canvas), x.dead]); } finally { x.busy--; x.used = Date.now(); }
    }
    async function drawPage(doc, page, maxW, maxH, canvas) {
      const pg = await doc.getPage(page + 1);
      const v1 = pg.getViewport({ scale: 1 }), s = Math.min(maxW / v1.width, maxH / v1.height);
      const vp = pg.getViewport({ scale: s });
      canvas.width = Math.max(1, Math.round(vp.width)); canvas.height = Math.max(1, Math.round(vp.height));
      await pg.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      pg.cleanup();
    }

    // ---------- previews for the remotes (small JPEGs)
    const TW = 512, TH = 320, thumbs = new Map(), thumbP = new Map();   // the host panel shows the current one as the screen preview
    // a video on the screen: one still taken from the playing video itself, once, shortly after it starts
    // ("it started, this is what the hall sees"); the remotes get no more pictures while it plays
    const snaps = new Map();
    // The previews are made one at a time, the most wanted first: the slide on now, the next, the one before, the one after
    // the next (of the folder on the screen before the others). One that nobody needs any more — the speaker went on — is
    // not made at all: going quickly through a heavy PDF no longer leaves a long line of pages already passed in front of
    // the one on now (until 2.12 every preview asked for was made, in the order asked). A preview that fails or takes over
    // a minute is given up (null: not sent, so the remote asks for it again) instead of holding up all the others.
    const tjobs = [], RANK = [0, 1, -1, 2, 3, -2];
    let trun = false;
    const keyAt = (d, i) => { const [fi, p] = d.items[i]; return d.files[fi].sig + '|' + p; };
    function thumb(d, i) {
      if (!d || i < 0 || i >= d.total) return Promise.resolve('');
      const [fi, p] = d.items[i], f = d.files[fi], key = f.sig + '|' + p;
      if (snaps.has(key)) return Promise.resolve(snaps.get(key));   // a video caught on the screen as it started
      if (thumbs.has(key)) return Promise.resolve(thumbs.get(key));
      let j = thumbP.get(key);
      if (!j) {
        j = { key, f, pg: p, d: d.id, at: Date.now() };
        j.p = new Promise((ok) => { j.ok = ok; });
        thumbP.set(key, j); tjobs.push(j); setTimeout(thumbRun, 0);
      } else j.d = d.id;
      return j.p;
    }
    function rankOf(j) {                               // -1: not needed any more
      const d = byId[j.d]; if (!d || !d.total) return -1;
      const c = at(d);
      for (let r = 0; r < RANK.length; r++) { const k = c + RANK[r]; if (k >= 0 && k < d.total && keyAt(d, k) === j.key) return r + (isOn(d) ? 0 : 10); }
      return -1;
    }
    async function thumbRun() {
      if (trun) return;
      trun = true;
      try {
        for (;;) {
          let best = null, br = 1e9;
          for (let k = tjobs.length - 1; k >= 0; k--) {
            const j = tjobs[k], r = rankOf(j);
            if (r < 0) { tjobs.splice(k, 1); thumbP.delete(j.key); j.ok(null); continue; }
            if (r < br || (r === br && j.at < best.at)) { br = r; best = j; }
          }
          if (!best) break;
          tjobs.splice(tjobs.indexOf(best), 1);
          let u = null;
          try { u = await Promise.race([makeThumb(best.f, best.pg), wait(60000).then(() => null)]); } catch (e) { u = null; }
          thumbP.delete(best.key);
          if (u !== null) { thumbs.set(best.key, u); trim(thumbs, 400); }
          best.ok(u);
        }
      } finally { trun = false; }
    }
    function trim(m, n) { while (m.size > n) m.delete(m.keys().next().value); }
    function fit(w, h, W, H) { const s = Math.min(W / w, H / h, 1); return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]; }
    async function makeThumb(f, p) {
      if (f.k === 'html') return makeThumb({ k: 'img', get: f.html.find(f.html.manifest.slides[p].image).get }, 0);
      const c = document.createElement('canvas'), g = c.getContext('2d');
      if (f.k === 'pdf') {
        // the page is drawn for the screen already (or is being drawn): its preview is made from that picture — a heavy
        // page is not drawn a second time
        const pre = f.sig + '|' + p + '|';
        let L = null; for (const x of layers.values()) if (x.k === 'pdf' && !x.dead && x.key.indexOf(pre) === 0) { L = x; break; }
        if (L && !L.el) { try { await L.p; } catch (e) {} }
        if (L && L.el && !L.dead && L.el.width > 1) {
          [c.width, c.height] = fit(L.el.width, L.el.height, TW, TH);
          g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
          g.drawImage(L.el, 0, 0, c.width, c.height);
        } else await drawPdf(f, p, TW, TH, c);
      }
      else if (f.k === 'img') {
        const url = URL.createObjectURL(await f.get());
        try { const im = new Image(); im.src = url; await im.decode(); [c.width, c.height] = fit(im.naturalWidth || TW, im.naturalHeight || TH, TW, TH); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height); }
        finally { URL.revokeObjectURL(url); }
      } else if (f.k === 'vid') {
        const v = document.createElement('video'), url = URL.createObjectURL(await f.get());
        try {
          v.muted = true; v.preload = 'auto'; v.playsInline = true; v.src = url;
          await once(v, 'loadeddata', 10000);
          const t = Math.min(1, (v.duration || 2) / 10);
          if (t > 0.05) { v.currentTime = t; await once(v, 'seeked', 6000).catch(() => {}); }
          [c.width, c.height] = fit(v.videoWidth || TW, v.videoHeight || TH, TW, TH);
          g.drawImage(v, 0, 0, c.width, c.height);
        } finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
      } else return '';
      return c.toDataURL('image/jpeg', 0.62);
    }
    function info(d, i) {
      if (!d || i < 0 || i >= d.total) return null;
      const [fi, p] = d.items[i], f = d.files[fi];
      return { f: fi, n: f.name, k: f.k, p, c: f.c, dur: f.dur ? Math.round(f.dur) : undefined, lp: loops(f) ? 1 : undefined };
    }
    // ---------- what the remotes get
    // pv/<folder>: where the folder is (slide number, file, video state, the confirmation of the last command) — small, sent at once.
    // px/<folder>/c and /n: the pictures of the current and the next slide — big, so they go apart: over their own
    // connections, one at a time, and only when the position has stayed for a moment. A slow upload of a picture never
    // holds back a position, and a picture that failed is sent again.
    // px/<folder>/p and /a (1.12): the slide before and the one after the next — after c and n. The speaker's page has them
    // ready: after a step forward the new "next" is already there (it was /a), after a step back the new current (it was /p),
    // and the tablet shows the slide before. The host panel does not listen to these two.
    const pvT = {};
    const at = (d) => Math.min(pos[d.id] || 0, Math.max(0, d.total - 1));
    function pubPv(d0) {
      const id = d0.id;
      clearTimeout(pvT[id]);
      pvT[id] = setTimeout(() => {
        const d = byId[id]; if (!d) return;          // the folder list may have been read again meanwhile
        const i = at(d);
        keep(B + '/pv/' + id, { sn, st: T0, seq: ++seq, t: Date.now(), pn: ver[id] || 0, i, total: d.total, bk: blk[id] ? 1 : undefined, it: info(d, i), nx: info(d, i + 1), v: videoState(d, i), ack: ack[id] || '',
          fp: d.files.map((f) => placeIn(d, f)),        // where each file was left: a file from the list continues there
          au: spaState(id) });                          // a sound file of this folder that plays now
        pics(d, 300);
      }, 40);
    }
    let picWas = 0;
    const picLinks = TasLinks([], () => {}, () => {
      const u = picLinks ? picLinks.up() : 0;
      // a broker that restarted: the pictures of the folder on the screen go again (the others when a remote asks, see 'pix')
      if (u > picWas) setTimeout(() => { for (const k in picSent) delete picSent[k]; const d = byId[cfg.deck]; if (d && cfg.scene === 'slides') pics(d, 0); }, 600);
      picWas = u;
    });
    const picT = {}, picSent = {}, picWant = {}, picQ = [];
    let picBusy = false;
    function pics(d0, wait) {
      const id = d0.id;
      clearTimeout(picT[id]); dropSide(id);
      picT[id] = setTimeout(async () => {
        const d = byId[id]; if (!d || !d.total) return;
        const i = at(d);
        const pc = thumb(d, i), pn = thumb(d, i + 1);
        thumb(d, i + 2); if (i > 0) thumb(d, i - 1);     // made after these two, ready for the next steps
        const cur = await pc, nxt = await pn;
        if (byId[id] !== d || at(d) !== i) return;     // moved again meanwhile: that move asks for its own pictures
        // (null: that preview could not be made now — nothing is sent, and the remote asks again)
        if (nxt !== null) wantPic(id + '/n', { total: d.total, i: i + 1, img: i + 1 < d.total ? nxt : '' }, isOn(d));
        if (cur !== null) wantPic(id + '/c', { total: d.total, i, img: cur }, isOn(d));     // (the current one goes first)
        // the slide before and the one after the next: only once the speaker has stayed on this slide a moment, and after
        // c and n — on a slow connection they never hold back the two pictures that matter
        clearTimeout(sideT[id]);
        sideT[id] = setTimeout(async () => {
          if (byId[id] !== d || at(d) !== i || Date.now() < picSlowTill) return;   // a slow connection now: c and n only
          const pp = thumb(d, i - 1), pa = thumb(d, i + 2), prv = await pp, ahd = await pa;
          if (byId[id] !== d || at(d) !== i) return;
          if (i > 0 && prv !== null) wantPic(id + '/p', { total: d.total, i: i - 1, img: prv }, false);
          if (i + 2 < d.total && ahd !== null) wantPic(id + '/a', { total: d.total, i: i + 2, img: ahd }, false);
          thumb(d, i + 3); if (i > 1) thumb(d, i - 2);
        }, 1200);
      }, wait);
    }
    const sideT = {};
    let picSlowTill = 0;                               // a picture took long to go up: no side pictures for a while
    function dropSide(id) {                            // moved: the side pictures of the old place are not sent any more
      clearTimeout(sideT[id]);
      ['/p', '/a'].forEach((x) => { const k = id + x, q = picQ.indexOf(k); delete picWant[k]; if (q >= 0) picQ.splice(q, 1); });
    }
    const againAt = {};
    function picsAgain(d) {
      if (Date.now() - (againAt[d.id] || 0) < 2000) return;   // several remotes ask at once: one answer
      againAt[d.id] = Date.now();
      ['c', 'n', 'p', 'a'].forEach((x) => { delete picSent[d.id + '/' + x]; }); pics(d, 0);
    }
    function wantPic(k, o, first) {
      const s = picSent[k];
      if (s && s.total === o.total && s.i === o.i && s.img === o.img) { delete picWant[k]; return; }   // the brokers have exactly this
      picWant[k] = o;
      const q = picQ.indexOf(k); if (q >= 0) picQ.splice(q, 1);
      if (first) picQ.unshift(k); else picQ.push(k);   // the folder on the screen first
      picRun();
    }
    async function picRun() {
      if (picBusy) return;
      picBusy = true;
      while (picQ.length) {
        const k = picQ.shift(), o = picWant[k], t = B + '/px/' + k;
        if (!o) continue;
        try {
          const t0 = Date.now();
          await picLinks.pub(t, await seal(t, { sn, t: Date.now(), total: o.total, i: o.i, img: o.img }), { qos: 1, retain: true });
          if (o.img && Date.now() - t0 > 900) picSlowTill = Date.now() + 30000;
          picSent[k] = o; if (picWant[k] === o) delete picWant[k];
        } catch (e) {                                  // no connection, or too slow this time: again in a moment
          if (picWant[k] === o && picQ.indexOf(k) < 0) picQ.push(k);
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      picBusy = false;
    }

    // ---------- the slide on the screen
    let W = 0, H = 0;
    function measure() {
      const r = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.min(3840, Math.round(window.innerWidth * r)), h = Math.min(2160, Math.round(window.innerHeight * r));
      const ch = w !== W || h !== H; W = w; H = h; return ch;
    }
    measure();
    const layers = new Map();                          // ready slides: current, previous, next
    let shown = null, tok = 0;
    // ---- an HTML presentation (html-deck.js): one sandboxed frame for the whole presentation; the screen tells it which
    // slide to show and whether it is on (its videos play only then), and it tells the screen what its videos do
    function htmlActive(L, active) {
      if (!L || L.dead || L.k !== 'html' || !L.el || !L.el.isConnected) return;
      if (active) {
        const d = byId[cfg.deck];
        if (cfg.scene !== 'slides' || !d || !d.total || blk[d.id] || L.key !== keyOf(d, at(d)) || L.htmlPage !== d.items[at(d)][1]) return;
      }
      if (L.htmlActive === active && L.htmlMuted === soundBlocked) return;
      L.htmlActive = active; L.htmlMuted = soundBlocked;
      L.el.contentWindow.postMessage({ type: 'tas3d:active', active, muted: soundBlocked }, '*');
    }
    // a video of the HTML slide on now is playing (or still getting its first picture ready): the screen does not take a
    // new version of the site meanwhile (status().vid)
    function htmlBusy() {
      const d = byId[cfg.deck];
      if (cfg.scene !== 'slides' || !d || !d.total || blk[d.id]) return false;
      const i = at(d), [fi, page] = d.items[i], f = d.files[fi];
      if (f.k !== 'html' || !(f.html.manifest.slides[page].media || []).length) return false;
      if (!shown || shown.dead || shown.key !== keyOf(d, i) || shown.htmlPage !== page || !shown.htmlMedia) return true;
      return shown.htmlMedia.present && (shown.htmlMedia.playing || !shown.htmlMedia.ended);
    }
    let htmlKeyAt = 0;
    window.addEventListener('message', (e) => {
      if (!shown || shown.dead || shown.k !== 'html' || !shown.el || e.source !== shown.el.contentWindow || cfg.scene !== 'slides') return;
      const d = byId[cfg.deck], m = e.data; if (!d || !m) return;
      const i = at(d), f = fileAt(d, i);
      if (!f || f.k !== 'html' || shown.key !== keyOf(d, i) || shown.htmlPage !== d.items[i][1]) return;
      if (m.type === 'tas3d:state') {
        if (m.index !== shown.htmlPage || m.count !== f.c || !m.media || !['present', 'playing', 'ended', 'muted'].every((k) => typeof m.media[k] === 'boolean')) return;
        const next = { present: m.media.present, playing: m.media.playing, ended: m.media.ended, muted: m.media.muted }, prev = shown.htmlMedia;
        shown.htmlMedia = next;
        if (!prev || Object.keys(next).some((k) => next[k] !== prev[k])) { changed(); pubPv(d); }
      }
      else if (m.type === 'tas3d:soundblocked') { soundBlocked = true; changed(); pubSa(); }
      // a key (the clicker) pressed while the frame has the focus: the same as on the screen page — one step inside the
      // file, black after its last slide (2.12), a press sent twice at once is one
      else if (m.type === 'tas3d:key' && (m.delta === 1 || m.delta === -1)) { const now = Date.now(); if (now - htmlKeyAt < 120) return; htmlKeyAt = now; stepIn(d, m.delta); pubPv(d); }
      else if (m.type === 'tas3d:go' && Number.isInteger(m.index)) { if (m.index >= 0 && m.index < f.c) { setPos(d, f.from + m.index); pubPv(d); } }
      else if (m.type === 'tas3d:fullscreen') { const r = document.documentElement.requestFullscreen && document.documentElement.requestFullscreen(); if (r && r.catch) r.catch(() => {}); }
    });
    const errBox = document.createElement('div'); errBox.className = 'sl err'; view.appendChild(errBox);
    // only a PDF page is drawn for the window size; a picture or a video just stretches with the window, so full screen (F)
    // keeps the same video playing instead of loading it again from the start
    // (an HTML presentation is one layer for all its slides: the frame changes the slide itself, its videos are not made again)
    function keyOf(d, i) { const [fi, p] = d.items[i], f = d.files[fi]; return f.sig + '|' + (f.k === 'html' ? 'html' : p) + (f.k === 'pdf' ? '|' + W + 'x' + H : ''); }
    function prepare(d, i) {
      const key = keyOf(d, i);
      let L = layers.get(key); if (L) return L;
      const [fi, p] = d.items[i], f = d.files[fi];
      L = { key, k: f.k, el: null, url: '' };
      L.p = (async () => {
        if (f.k === 'html') { const frame = await TasHTMLDeck.frame(f, p); L.el = frame.iframe; L.ready = frame.ready; }
        else if (f.k === 'pdf') { const c = document.createElement('canvas'); await drawPdf(f, p, W, H, c); L.el = c; }
        else if (f.k === 'img') { L.url = URL.createObjectURL(await f.get()); const im = new Image(); im.src = L.url; await im.decode(); L.el = im; }
        else {
          L.url = URL.createObjectURL(await f.get());
          const v = document.createElement('video'); v.src = L.url; v.preload = 'auto'; v.playsInline = true;
          await once(v, 'loadeddata', 30000);
          ['play', 'pause', 'ended', 'volumechange'].forEach((ev) => v.addEventListener(ev, () => {
            if (ev === 'volumechange' && L.fading) return;      // the fade at the end changes the volume 25 times a second: nothing to tell
            const dd = byId[cfg.deck]; if (dd && shown === L) pubPv(dd); bgApply(); spaCheck();
          }));
          v.addEventListener('playing', () => { setTimeout(() => { bgApply(); spaCheck(); }, 250); setTimeout(() => { const dd = byId[cfg.deck]; if (dd && shown === L) pubPv(dd); }, 2200); });   // the music waits under a video with sound; "no sound track" is known after a moment
          // paused by something other than the host (the browser pauses a silent video when its window goes behind
          // another program; a play / pause key): it plays on
          v.addEventListener('pause', () => { if (L.want && shown === L && !v.ended) setTimeout(() => { if (L.want && shown === L && v.paused && !v.ended) playV(v, L.quiet); }, 120); });
          v.addEventListener('ended', () => { L.want = false; });
          L.lp = loops(f);
          v.addEventListener('playing', () => {
            if (shown !== L || L.snapped || L.snapT) return;
            L.snapT = setTimeout(() => { L.snapT = 0; snapV(L, f.sig + '|' + p); }, 400);
          });
          L.el = v;
        }
        L.el.className = 'sl';
        if (L.dead) { dropL(L); throw new Error('not needed any more'); }
        view.appendChild(L.el);
        if (L.ready) await L.ready;                      // an HTML presentation: its frame has its files and its player
        return L;
      })();
      L.p.catch(() => dropL(L));
      layers.set(key, L);
      return L;
    }
    function dropL(L) {
      L.dead = true;
      if (layers.get(L.key) === L) layers.delete(L.key);
      L.want = false;
      if (L.el) { if (L.k === 'vid') { L.el.pause(); L.el.removeAttribute('src'); L.el.load(); } L.el.remove(); if (L.k === 'pdf') { L.el.width = 0; L.el.height = 0; } }   // a big page's memory goes at once
      if (L.url) URL.revokeObjectURL(L.url);
    }
    const ioTry = {};
    async function paint() {
      const d = byId[cfg.deck];
      if (cfg.scene !== 'slides' || !d || !d.total) return;
      const i = Math.min(pos[d.id] || 0, d.total - 1), t = ++tok;
      if (blk[d.id]) {                                 // after the end of a part: black (the slides around stay ready)
        if (shown && shown.el) { shown.el.classList.remove('on'); htmlActive(shown, false); if (shown.k === 'vid') { shown.want = false; shown.el.pause(); } }
        shown = null; errBox.classList.remove('on'); errBox.textContent = '';
        prepare(d, i);                                 // ← brings it back at once
        return;
      }
      const L = prepare(d, i);
      let ok = true, io = false; try { await L.p; } catch (e) { ok = false; io = !!(e && e.io); }
      // (an HTML presentation takes a moment to get ready: by then the screen may show something else)
      if (t !== tok || cfg.scene !== 'slides' || cfg.deck !== d.id || byId[d.id] !== d || at(d) !== i) return;
      if (L.dead) ok = false;
      // the file could not be read just now (a new version is being copied over it): what is on stays, and the slide is
      // tried again in a moment — after the folder has been looked at (the new file is opened then)
      if (!ok && io && (ioTry[L.key] = (ioTry[L.key] || 0) + 1) <= 4) { lookAgain(300); setTimeout(() => { if (t === tok) paint(); }, 2500); return; }
      if (ok) delete ioTry[L.key];
      if (shown && shown !== L && shown.el) { shown.el.classList.remove('on'); htmlActive(shown, false); if (shown.k === 'vid') { shown.want = false; shown.el.pause(); } }
      errBox.classList.toggle('on', !ok);
      errBox.textContent = ok ? '' : 'This slide cannot be shown: ' + d.files[d.items[i][0]].name;
      const fresh = shown !== L || !!L.left;            // new on the screen, or back on it after something else was shown
      L.left = false;
      if (ok) {
        L.el.classList.add('on'); shown = L;
        if (L.k === 'html') {                          // its slide, on (its videos play), with or without sound
          const page = d.items[i][1], pageChanged = L.htmlPage !== page;
          if (pageChanged || fresh) L.htmlMedia = null;
          if (pageChanged || fresh || !L.htmlActive || L.htmlMuted !== soundBlocked) {
            L.htmlPage = page; L.htmlActive = true; L.htmlMuted = soundBlocked;
            L.el.contentWindow.postMessage({ type: 'tas3d:show', index: page, active: true, muted: soundBlocked }, '*');
          }
        }
        if (L.k === 'vid') { L.quiet = false; L.el.loop = !!L.lp; }   // "loop" in the name: in a loop; every other video once (with its sound)
        if (L.k === 'vid') L.sp = !!d.sp;                 // "Screen": the volume of the Screen tab
        if (fresh && L.k === 'vid') { L.want = true; L.el.currentTime = 0; playV(L.el, L.quiet); }
        if (L.k === 'vid') { L.fk = -1; fadeV(L); }
      }
      else shown = null;
      const keep = new Set([keyOf(d, i)]);
      for (const j of [i - 1, i + 1, i + 2]) if (j >= 0 && j < d.total) keep.add(keyOf(d, j));
      // the page of the file the speaker came from (a PDF left for a video): ready, so going back to it is instant
      const pf = prevF[d.id] ? d.files.find((f) => f.c && f.name === prevF[d.id]) : null;
      const pj = pf && d.items[i][0] !== d.files.indexOf(pf) ? pf.from + placeIn(d, pf) : -1;
      if (pj >= 0 && pj < d.total) keep.add(keyOf(d, pj));
      [...layers.values()].forEach((x) => { if (!keep.has(x.key) && x !== shown) dropL(x); });
      if (i + 1 < d.total) prepare(d, i + 1);         // the next slides are ready before they are asked for
      setTimeout(() => { if (t !== tok) return; if (i + 2 < d.total) prepare(d, i + 2); if (i > 0) prepare(d, i - 1); }, 250);
      if (pj >= 0 && pj < d.total) setTimeout(() => { if (t === tok) prepare(d, pj); }, 900);   // after the slide itself has settled
    }
    // the end of a video that is not a loop: over the last FADE seconds the picture goes to black and the sound to silence,
    // following the video's own time (a pause holds it, "From the start" brings it back). Ended: black.
    function fadeV(L) {
      const v = L.el; if (!v || L.k !== 'vid') return;
      let k = 1;
      if (!L.lp) {
        const dur = v.duration, okd = isFinite(dur) && dur > 0, w = okd ? Math.min(FADE, dur / 2) : FADE;
        k = v.ended ? 0 : okd ? Math.max(0, Math.min(1, (dur - v.currentTime) / w)) : 1;
      }
      // "Screen": the volume of the Screen tab, and silent while the music is on (it goes down / comes back in 0.8 s);
      // a speaker's video: full
      const mt = L.sp && bgOn ? 0 : 1, now = Date.now();
      if (L.mf === undefined) L.mf = mt;
      else if (L.mf !== mt) { const st = Math.max(0.01, (now - (L.mt || now)) / 800); L.mf = L.mf < mt ? Math.min(mt, L.mf + st) : Math.max(mt, L.mf - st); }
      L.mt = now;
      const base = L.sp ? gain(vx) * L.mf : 1;
      if (L.fk === k && L.fb === base) return;
      L.fk = k; L.fb = base;
      v.style.opacity = k === 1 ? '' : String(Math.round(k * 1000) / 1000);
      L.fading = k < 1;
      const vol = base * k; if (Math.abs(v.volume - vol) > 0.0005) v.volume = vol;
    }
    setInterval(() => { if (shown && shown.k === 'vid' && shown.el) fadeV(shown); }, 40);
    function playV(v, quiet) {
      v.muted = !!quiet || soundBlocked;               // sound is not allowed yet (see soundOn): silent at once
      const loud = !v.muted, p = v.play();
      if (p && p.catch) p.catch((e) => {
        if (e && e.name === 'NotAllowedError' && loud) { v.muted = true; soundBlocked = true; v.play().catch(() => {}); changed(); pubSa(); pubAu(); }
      });
    }
    // Sound needs one click or one key on this computer after the page is opened (a browser rule): until then a video
    // plays silent and the screen says so in big letters. The first click or key (F for full screen, the clicker) turns
    // the sound on, also for the video that is playing now. Chrome and Edge then keep the sound for every next video;
    // Safari asks for a click for each video, so there the same click is taken every time it comes.
    const CHROMIUM = /^(Chrome|Edge|Opera|Yandex) /.test(browserName());
    // May this page sound at all? Asked right when it opens, not when the first video or the game's first sound comes:
    // an AudioContext that the browser lets run means yes. So "Sound is off — click here once" is on the screen, and
    // "no sound" in the host panel, before the show and not in the middle of it. (A page opened by a click in the host
    // panel, or loaded again after a click, may sound although nobody has clicked on it: soundFree.)
    let soundFree = false;
    (function probe() {
      const A = window.AudioContext || window.webkitAudioContext;
      if (!A) return;
      let c = null; try { c = new A(); } catch (e) { return; }
      setTimeout(() => {
        const run = c.state === 'running', ua = navigator.userActivation;
        try { c.close(); } catch (e) {}
        if (run) { soundFree = true; return; }
        if (ua && ua.hasBeenActive) return;            // clicked meanwhile
        if (!soundBlocked) { soundBlocked = true; changed(); pubSa(); pubAu(); }
      }, 500);
    })();
    function soundOn() {
      const ua = navigator.userActivation;
      if (ua && !ua.hasBeenActive) return;             // a key that does not count for the browser (Esc, Shift …)
      const was = soundBlocked, L = shown;
      soundBlocked = false;
      if (cfg.scene === 'slides') htmlActive(L, true);
      if (L && L.k === 'vid' && !L.quiet && L.el && cfg.scene === 'slides') {
        if (L.el.muted) L.el.muted = false;
        if (L.want && L.el.paused && !L.el.ended) playV(L.el, false);
      }
      if (!was) return;
      bgApply();                                       // the background music that was asked for before the click
      if (spa && spa.a && !spa.wait && spa.a.paused && !spa.a.ended) playAudio(spa.a);   // and a speaker's sound
      changed(); pubSa(); pubAu(); const d = byId[cfg.deck]; if (d) pubPv(d); if (spa && byId[spa.d] && spa.d !== cfg.deck) pubPv(byId[spa.d]);
    }
    ['pointerdown', 'mousedown', 'touchend', 'click'].forEach((ev) => document.addEventListener(ev, soundOn, true));
    document.addEventListener('keydown', () => setTimeout(soundOn, 0), true);
    // a click the page did not see itself (the browser's own "allow the folder" window): Chrome and Edge only, where one click counts for the whole page
    setInterval(() => { try { if (CHROMIUM && soundBlocked && navigator.userActivation && navigator.userActivation.hasBeenActive) soundOn(); } catch (e) {} }, 1000);
    // the still of a video that has just started on the screen (see snaps)
    function snapV(L, tk) {
      const v = L.el;
      if (L.dead || shown !== L || !v || v.readyState < 2 || !v.videoWidth) return;
      try {
        const c = document.createElement('canvas');
        [c.width, c.height] = fit(v.videoWidth, v.videoHeight, TW, TH);
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        snaps.set(tk, c.toDataURL('image/jpeg', 0.62)); trim(snaps, 100);
        L.snapped = true;
        const d = byId[cfg.deck]; if (d) pics(d, 0);
      } catch (e) {}
    }
    function video(op) {
      if (!shown || shown.k !== 'vid') return;
      const v = shown.el;
      if (op === 'pause') { shown.want = false; v.pause(); }
      else { shown.want = true; if (op === 'restart' || v.ended) v.currentTime = 0; playV(v, shown.quiet); }
    }
    // The window of the screen behind another program: the browser pauses a video without sound there (a pause video, a
    // countdown) until the window is in front again. A video that is being read by the page is left playing, so one
    // dot of the playing video is read once a second; and a video that got paused anyway is started again.
    const kc = document.createElement('canvas'); kc.width = kc.height = 2;
    const kctx = kc.getContext('2d');
    setInterval(() => {
      const L = shown;
      if (!L || L.k !== 'vid' || !L.want || !L.el || cfg.scene !== 'slides') return;
      const v = L.el;
      if (v.ended) return;
      if (v.paused) playV(v, L.quiet);
      else if (v.readyState >= 2) { try { kctx.drawImage(v, 0, 0, 2, 2); } catch (e) {} }
    }, 1000);
    function videoState(d, i) {
      if (!isOn(d) || !shown || shown.k !== 'vid' || !d.total || shown.key !== keyOf(d, Math.min(i, d.total - 1))) return null;
      const v = shown.el;
      return { play: !v.paused && !v.ended ? 1 : 0, end: v.ended ? 1 : 0, mute: v.muted ? 1 : 0, na: !v.muted && v.currentTime > 1.5 && !hasAudio(v) ? 1 : 0 };
    }
    let rsT = null;
    window.addEventListener('resize', () => {
      clearTimeout(rsT);
      // a new window size (full screen on / off): only PDF pages are drawn again; the video on the screen goes on playing
      rsT = setTimeout(() => { if (measure()) { [...layers.values()].forEach((x) => { if (x !== shown && x.k === 'pdf') dropL(x); }); paint(); } }, 250);
    });

    return {
      connect: () => connect(false),
      choose: () => connect(true),
      drop,                                          // a folder dragged onto the screen
      adopt: () => adopt(false),                     // the folder chosen in the host panel of this same browser
      saInfo,                                        // the state for the host panel of this same browser (no server in between)
      unmute: () => soundOn(),
      // the game's prank: while the computer "restarts" and the blue screen is up, the music and the tracks wait
      hush(v) {
        v = !!v; if (v === hushed) return;
        hushed = v;
        if (v && (cur || slotOpening)) stopSlot();
        if (v && spa) spaDrop(false);
        bgApply();
      },
      // the prank's sound from the folder "Sound/Game", if there is one for it: true = it plays (the page makes none then)
      gameSound(kind) {
        const x = gameFx[kind] || fxFiles[kind]; if (!x || soundBlocked) return false;   // "Game" folder first, then "Sound/Game"
        if (fxEl) { try { fxEl.pause(); } catch (e) {} URL.revokeObjectURL(fxEl.src); fxEl = null; }
        x.get().then((f) => { const a = new Audio(URL.createObjectURL(f)); a.volume = gain(vj); fxEl = a; playAudio(a); }, () => {});
        return true;
      },
      // the prank wants sound and nobody has clicked on this page yet: say so here and in the host panel
      wantSound() {
        const ua = navigator.userActivation;
        if (soundBlocked || soundFree || !ua || ua.hasBeenActive) return;
        soundBlocked = true; changed(); pubSa(); pubAu();
      },
      useHandle: (h) => useHandle(h, false),         // tests (headless Chrome here cannot keep a folder in IndexedDB)
      // what the screen shows (from the host's settings); called on every change
      setCfg(c) {
        roundCheck();                                  // the host's Reset: every speaker from the first slide
        const before = cfg.scene === 'slides' ? cfg.deck : '';
        if (cfg.scene !== c.scene || cfg.deck !== (c.deck || '')) ++tok;   // a slide still getting ready is not put on the screen after it changed
        cfg = { scene: c.scene, deck: c.deck || '', live: c.live || '' };
        // the host pressed Start for a speaker (a change that came from the servers: at > 0, not the defaults this page
        // starts with): that speaker's places in the other files are forgotten; the slide the folder is on stays, and its
        // place with it. The last speaker started is kept on this computer, so a reload in the middle of a talk is not a Start.
        if (+c.at > 0 && cfg.live !== lastLive) {
          const nw = cfg.live, dn = nw ? byId[nw] : null;
          lastLive = nw; try { localStorage.setItem(LIVEK, nw); } catch (e) {}
          if (nw && fpos[nw]) {
            delete fpos[nw];
            if (dn && dn.total) remember(dn, Math.min(pos[nw] || 0, dn.total - 1));
            savePos(); if (dn) pubPv(dn);
          }
        }
        const now = cfg.scene === 'slides' ? cfg.deck : '';
        view.hidden = !now || !byId[now] || !byId[now].total;
        if (now !== before) {
          // the slides left the screen (or another folder came): a video stops, and starts from the beginning when it is shown again
          if (shown) { shown.left = true; htmlActive(shown, false); if (shown.k === 'vid') { shown.want = false; shown.el.pause(); } }
          if (now && blk[now]) { delete blk[now]; ver[now] = (ver[now] || 0) + 1; }   // put on the screen again: its slide, not the black
          if (now) { const d = byId[now]; if (d) { paint(); setTimeout(() => pubPv(d), 200); } }
          if (before && byId[before]) pubPv(byId[before]);
        }
        spaCheck();                                    // a speaker's sound: the slides left the screen, the talk ended
      },
      has: (id) => !!(byId[id] && byId[id].total),
      // keys and the clicker on this computer
      step(n) { const d = byId[cfg.deck]; if (cfg.scene !== 'slides' || !d) return false; stepIn(d, n); pubPv(d); return true; },
      showing: () => cfg.scene === 'slides' && !!byId[cfg.deck],   // slides are on this screen now: the keys change them
      status: () => ({ need, folder: rootName, n: decks.length, scanning: reading, looked: lookedN, lookedLast, pdfs: docs.size, err, sound: !soundBlocked, kind: root ? root.kind : '',
        vid: htmlBusy() || !!(shown && shown.k === 'vid' && cfg.scene === 'slides' && shown.el && !shown.el.paused && !shown.el.ended),   // a video is playing on this screen (an HTML slide's too, also while its first picture is getting ready)
        sp: (decks.find((d) => d.sp) || { files: [] }).files.filter((f) => f.c).length,   // files for a pause (folder "Screen")
        qz: quiz.filter((q) => q.a).length,          // pictures of the quiz (folder "Quiz") with an answer in the name
        ho: decks.some((d) => d.ho) ? (decks.find((d) => d.ho).files.filter((f) => f.c).length) : -1,   // the host's own folder "Host": files in it, -1 = no folder
        snd: { on: !!sroot, folder: sname, slots: slots.length, bg: bgList.length, err: serr,
          playing: cur ? cur.i : -1, bgOn, bgCur: bgList[bgIdx] ? bgList[bgIdx].name : '', vj, vb,
          bgPlay: !!(bgEl && !bgEl.paused), bgVol: bgEl ? +bgEl.volume.toFixed(3) : -1, bgLvl: +bgLevel().toFixed(3), trPlay: !!(cur && cur.a && !cur.a.paused), hushed, vx, vidVol: shown && shown.k === 'vid' && shown.el ? shown.el.volume : -1, vidOp: shown && shown.k === 'vid' && shown.el ? +(shown.el.style.opacity || 1) : -1, vidLoop: !!(shown && shown.k === 'vid' && shown.el && shown.el.loop), fx: Object.keys(Object.assign({}, fxFiles, gameFx)) },
        gamePic: gamePic ? gamePic.name : '' }),
      gamePicUrl: () => (gamePic && gamePic.url) || '',
      // the quiz picture i as a URL the page can show (made once per file); its answer: 'r' render, 'p' photo
      quizUrl: async (i) => {
        const q = quiz[i]; if (!q) return '';
        if (!quizUrls.has(q.sig)) quizUrls.set(q.sig, URL.createObjectURL(await q.get()));
        return quizUrls.get(q.sig);
      },
      quizAns: (i) => (quiz[i] ? quiz[i].a : ''),
      // the folders, for the list in this computer's Settings (showing one works without the internet)
      list: () => decks.map((d) => ({ id: d.id, name: d.name, total: d.total, sp: !!d.sp, ho: !!d.ho })),
      _decks: () => decks,
      _shown: () => (shown && cfg.scene === 'slides' ? (shown.k === 'html' ? shown.key.replace(/html$/, String(shown.htmlPage)) : shown.key) : ''),  // tests: the slide drawn on the screen now
      _blk: (id) => !!blk[id],                         // tests: black after the end of a file
      _q: () => ({ jobs: tjobs.length, run: trun, docs: docs.size })      // tests: the previews waiting to be made
    };
  };
})();
