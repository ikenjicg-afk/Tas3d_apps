// TAS3D 2026 — the host side, shared by host/ (the host panel) and screen/ (the projector).
// Keeps the live picture from the MQTT brokers: check-ins of the current round, questions, the poll and its votes,
// the question shown over the slides, reactions. The host panel also changes it (Reset, polls, questions).
// Needs config.js and mqtt.js. Usage: var hub = TasHub(onChange, {onReact}); hub.state ...; hub.reset() ...
(function () {
  var C = window.TAS3D_CHECKIN;

  // ---------- password (only its salted hash is in config.js) ----------
  var AUTH = 'tas3d-host-' + C.room;
  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function unhex(h) { var a = new Uint8Array(h.length / 2); for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
  function readAuth() { try { return JSON.parse(localStorage.getItem(AUTH) || 'null'); } catch (e) { return null; } }
  window.TasAuth = {
    // logged in: the right password was typed on this device, and (since the presentations) the slides key came with it
    ok: function () {
      var a = readAuth();
      return !!(a && a.h === C.host.hash && a.until > Date.now() && (!C.slides || /^[0-9a-f]{64}$/.test(a.k || '')));
    },
    check: function (pass) {
      if (!window.crypto || !crypto.subtle) return Promise.reject(new Error('This browser cannot check the password here.'));
      return crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']).then(function (key) {
        return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(C.host.salt), iterations: C.host.iterations }, key, 256);
      }).then(function (bits) {
        if (hex(bits) !== C.host.hash) return false;
        // the same password opens the slides key (deck.js)
        return (C.slides && window.TasSlidesKey ? TasSlidesKey.fromHost(pass) : Promise.resolve('')).then(function (k) { TasAuth.keep(k); return true; });
      });
    },
    // the login is kept on this device for 90 days (and renewed every time a host page opens), so closing a tab does not log out
    keep: function (k) {
      var a = readAuth(), keep = k || (a && a.h === C.host.hash ? a.k : '');
      try { localStorage.setItem(AUTH, JSON.stringify({ h: C.host.hash, until: Date.now() + 90 * 24 * 3600 * 1000, k: keep || undefined })); } catch (e) {}
    },
    logout: function () { try { localStorage.removeItem(AUTH); } catch (e) {} },
    // shows the password form (#login) until the right password is typed, then calls go()
    gate: function (go) {
      var form = document.getElementById('login');
      if (TasAuth.ok()) { TasAuth.keep(); form.hidden = true; return go(); }
      form.hidden = false;
      var input = form.querySelector('input'), err = form.querySelector('.err'), btn = form.querySelector('button');
      var was = readAuth();                            // logged in before the presentations were added: one more time
      if (was && was.h === C.host.hash && was.until > Date.now()) err.textContent = 'Please enter the password once more: it now opens the presentations too.';
      setTimeout(function () { try { input.focus(); } catch (e) {} }, 50);
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        if (!input.value) return;
        btn.disabled = true; err.textContent = '';
        TasAuth.check(input.value).then(function (good) {
          btn.disabled = false;
          if (good) { form.hidden = true; input.value = ''; go(); }
          else { err.textContent = 'Wrong password.'; input.select(); }
        }, function (x) { btn.disabled = false; err.textContent = x.message; });
      });
    }
  };

  // ---------- the hub ----------
  window.TasHub = function (onChange, opt) {
    opt = opt || {};
    var B = C.base, ROLE = {}, KEY = 'tas3d-live2-' + C.room;
    C.roles.forEach(function (r) { ROLE[r[0]] = 1; });
    var S = {
      db: { seen: {}, round: '0', at: 0 },   // check-ins of the current round: phone id -> {r, t}
      qs: {},                                // questions: id -> {q, t, g}
      done: {},                              // questions removed here
      show: '',                              // the question shown over the slides
      now: null,                             // the current poll {k, id, q, o, open, at, re, au…} (au: who votes, see pollVoters)
      votes: {},                             // phone id -> {o, t} for the current poll (= ph[current].votes)
      ph: {},                                // every poll of this round: id -> {id, q, o, votes, n, total, at}; kept until Reset
      rx: {},                                // reactions since this page was opened
      cfg: { scene: 'checkin', qr: true, rx: true, deck: '', live: '', cmp: '', pho: '', at: 0, w: '' },   // what the screen shows, set by the host
      total: 0, counts: {}, pollCounts: [], pollTotal: 0,
      pollTeam: null,                        // a team poll: {n: team names, v: each team's answer (-1: not yet)}
      game: { id: '', st: 'off', target: 0, per: 0, pk: 0, ph: 0, t1: 0, at: 0, w: '' },   // the opening game (host; the prank's steps also from the screen)
      gs: null,                              // its score: {id, total, target, roles, players, np, ms, top, pl} (from the screen)
      gpt: 0,                                // the screen: when this page saw the prank's current step begin (its own clock)
      screenSeen: 0,                         // when a screen page last said "I am on" (time of this device)
      screenBuild: ''                        // which version of the site that screen runs
    };
    C.reactions.forEach(function (r) { S.rx[r[0]] = 0; });
    try { var sv = JSON.parse(localStorage.getItem(KEY) || 'null'); if (sv && sv.seen && typeof sv.round === 'string') S.db = sv; } catch (e) {}
    try { var dn = JSON.parse(localStorage.getItem(KEY + '-done') || 'null'); if (dn) S.done = dn; } catch (e) {}
    // everything of this round is kept on this device too (until Reset): a server that loses something gets it back from here
    try { var kq = JSON.parse(localStorage.getItem(KEY + '-qs') || 'null'); if (kq && kq.g === S.db.round && kq.qs) S.qs = kq.qs; } catch (e) {}
    try { var kp = JSON.parse(localStorage.getItem(KEY + '-ph') || 'null'); if (kp && kp.g === S.db.round && kp.ph) S.ph = kp.ph; } catch (e) {}

    // the random choice (host: Random tab): {id, at, w: [phone ids], g: round}; pickSeen: whose phone has shown it;
    // picked: everybody chosen in this round so far, so nobody is chosen twice
    S.pick = { id: '', at: 0, w: [], g: '' }; S.pickSeen = {};
    var PKK = KEY + '-pick', picked = {};
    try { var kk = JSON.parse(localStorage.getItem(PKK) || 'null'); if (kk && kk.g === S.db.round) { picked = kk.ids || {}; if (kk.pick && kk.pick.at) S.pick = kk.pick; S.pickSeen = kk.seen || {}; } } catch (e) {}
    function savePick() { try { localStorage.setItem(PKK, JSON.stringify({ g: S.db.round, ids: picked, pick: S.pick, seen: S.pickSeen })); } catch (e) {} }

    // the teams (host: Random tab): the chosen guests split into 2–4 teams, each with one captain who votes for the team in a
    // team poll. {id, at, w, pick: the choice they come from, n: names, m: [[phone ids] per team], cap: [phone id per team]}
    S.team = { id: '', at: 0, w: '', pick: '', n: [], m: [], cap: [] };
    var TMK = KEY + '-team';
    try { var kt = JSON.parse(localStorage.getItem(TMK) || 'null'); if (kt && kt.g === S.db.round && kt.t && +kt.t.at > 0) S.team = teamIn(kt.t); } catch (e) {}
    function saveTeam() { try { localStorage.setItem(TMK, JSON.stringify({ g: S.db.round, t: S.team })); } catch (e) {} }
    // a place per team: the phone id, or '' (a team that has nobody at the moment)
    function devSlots(a, max) { return (Array.isArray(a) ? a : []).slice(0, max).map(function (v) { return typeof v === 'string' && /^[a-z0-9]{12,60}$/.test(v) ? v : ''; }); }
    function devList(a, max) { return (Array.isArray(a) ? a : []).filter(function (v) { return typeof v === 'string' && /^[a-z0-9]{12,60}$/.test(v); }).slice(0, max || 100); }
    function teamNames(a, k) {
      var out = [];
      for (var i = 0; i < k; i++) { var v = Array.isArray(a) && a[i] != null ? String(a[i]).replace(/\s+/g, ' ').trim().slice(0, 24) : ''; out.push(v || 'Team ' + (i + 1)); }
      return out;
    }
    // a team message (or the saved one) checked: 2–4 teams, a captain place for each, a phone in one team only
    function teamIn(d) {
      var seen = {}, m = (Array.isArray(d.m) ? d.m : []).slice(0, 4).map(function (a) { return devList(a).filter(function (v) { if (seen[v]) return false; seen[v] = 1; return true; }); });
      var cap = devSlots(d.cap, 4).map(function (c, i) { return m[i] && m[i].indexOf(c) >= 0 ? c : ''; });
      if (!d.id || m.length < 2 || cap.length !== m.length) { m = []; cap = []; }
      return { id: m.length ? String(d.id).slice(0, 30) : '', at: +d.at || 0, w: String(d.w || ''), pick: String(d.pick || '').slice(0, 30), n: teamNames(d.n, m.length), m: m, cap: cap };
    }

    // who a question can be addressed to (the host's list: speakers, the panel) — {at, n: [names]}
    S.who = { at: 0, n: [] };
    var WHK = KEY + '-who';
    try { var kw = JSON.parse(localStorage.getItem(WHK) || 'null'); if (kw && kw.at && Array.isArray(kw.n)) S.who = kw; } catch (e) {}
    function cleanWho(a) {
      var seen = {}, out = [];
      (Array.isArray(a) ? a : []).forEach(function (v) {
        v = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 40);
        if (v && !seen[v.toLowerCase()] && out.length < 24) { seen[v.toLowerCase()] = 1; out.push(v); }
      });
      return out;
    }
    function onWho(x) {
      var d = json(x);
      if (!d || !(+d.at > S.who.at)) return;
      S.who = { at: +d.at, n: cleanWho(d.n) };
      try { localStorage.setItem(WHK, JSON.stringify(S.who)); } catch (e) {}
      changed();
    }
    // the announcement to the guests' phones (host: Slides tab): {id, i: id of the programme item, at, w}; id '' = taken off.
    // The texts are in config.js (program): a phone shows its own copy, the message only says which item.
    S.an = { id: '', i: '', at: 0, w: '' };
    var ANK = KEY + '-an';
    try { var ka = JSON.parse(localStorage.getItem(ANK) || 'null'); if (ka && ka.at) S.an = { id: String(ka.id || ''), i: String(ka.i || ''), at: +ka.at, w: String(ka.w || '') }; } catch (e) {}
    function onAn(x) {
      var d = json(x); if (!d) return;
      var at = +d.at || 0, w = String(d.w || '');
      if (at < S.an.at || (at === S.an.at && w <= S.an.w)) return;      // the newest wins (two host devices)
      S.an = { id: String(d.id || '').slice(0, 40), i: String(d.i || '').slice(0, 40), at: at, w: w };
      try { localStorage.setItem(ANK, JSON.stringify(S.an)); } catch (e) {}
      changed();
    }
    function setAn(id, i) {
      S.an = { id: id, i: i, at: Math.max(Date.now(), S.an.at + 1), w: WID };
      try { localStorage.setItem(ANK, JSON.stringify(S.an)); } catch (e) {}
      pub(B + '/an', JSON.stringify(S.an), { qos: 1, retain: true }); changed();
    }
    // the question on the screen travels as text; one addressed to somebody as "@Name\nquestion"
    function shown(x) { var m = /^@([^\n]{1,40})\n([\s\S]+)$/.exec(x || ''); return m ? { to: m[1], q: m[2] } : { to: '', q: x || '' }; }

    var changeT = null;
    function changed() { if (!changeT) changeT = setTimeout(function () { changeT = null; onChange(S); }, 30); }
    var storeT = null;
    function store() { if (!storeT) storeT = setTimeout(storeNow, 400); }
    function storeNow() {
      storeT = null;
      try {
        localStorage.setItem(KEY, JSON.stringify(S.db)); localStorage.setItem(KEY + '-done', JSON.stringify(S.done));
        localStorage.setItem(KEY + '-qs', JSON.stringify({ g: S.db.round, qs: S.qs }));
        localStorage.setItem(KEY + '-ph', JSON.stringify({ g: S.db.round, ph: S.ph }));
      } catch (e) {}
    }
    window.addEventListener('pagehide', function () { if (storeT) { clearTimeout(storeT); storeNow(); } });

    // ---- connections to every broker, each reconnects by itself
    var links = [];
    function subsFor(c) {
      c.subscribe(B + '/r', 1); c.subscribe(B + '/c/+', 1); c.subscribe(B + '/q/+', 1);
      c.subscribe(B + '/show', 1); c.subscribe(B + '/now', 1); c.subscribe(B + '/cfg', 1); c.subscribe(B + '/x'); c.subscribe(B + '/scr'); c.subscribe(B + '/ph', 1);
      c.subscribe(B + '/game', 1); c.subscribe(B + '/gs', 1);
      c.subscribe(B + '/pick', 1); c.subscribe(B + '/team', 1); if (!opt.screen) c.subscribe(B + '/pk/+/+', 1);
      c.subscribe(B + '/who', 1); if (!opt.screen) c.subscribe(B + '/an', 1);
      c.subscribe(B + '/quiz', 1); c.subscribe(B + '/qw', 1); if (!opt.screen) c.subscribe(B + '/qs', 1);
      if (opt.screen && S.quiz.id && S.quiz.st !== 'off') c.subscribe(B + '/qa/' + S.quiz.id + '/+/+', 1);
      if (opt.screen && S.game.id && S.game.st !== 'off') c.subscribe(B + '/gt/' + S.game.id + '/+');
      if (S.now && S.now.k === 'poll') c.subscribe(B + '/v/' + S.now.id + '/+', 1);
    }
    C.brokers.forEach(function (url) {
      var L = { c: null, wait: 2000, r: -1, t: null };
      function open() {
        L.t = null;
        var c = new TasMQ(url, {
          onConnect: function () {
            L.wait = 2000; L.r = -1; L.got = {}; subsFor(c); changed(); pushStats(); pushPR();
            setTimeout(function () { heal(L); }, 9000);    // after the round check below
            // a broker that missed the last Reset learns about it now — only a round this page knows to be newer,
            // and only after waiting long enough for the broker's own (slow network: never overwrite a newer one)
            setTimeout(function () { if (c.ok && S.db.at > 0 && L.r !== -1 && L.r < S.db.at) pushRound(L); }, 3000);
            setTimeout(function () { if (c.ok && S.db.at > 0 && L.r === -1) pushRound(L); }, 8000);
          },
          onMessage: function (t, x) { onMsg(t, x, L); },
          onClose: function () { changed(); clearTimeout(L.t); L.t = setTimeout(open, L.wait); L.wait = Math.min(L.wait * 2, 30000); }
        });
        L.c = c; c.connect();
      }
      L.open = open; open(); links.push(L);
    });
    function up() { return links.filter(function (L) { return L.c && L.c.ok; }).length; }
    // ---- nothing gets lost until Reset: every 5 minutes (and after each connect) compare what a server keeps with what
    // this device knows, and put back what the server lost (check-ins, questions, votes of the current poll)
    function audit(L) {
      if (!L.c || !L.c.ok) return;
      L.got = {};
      L.c.subscribe(B + '/c/+', 1); L.c.subscribe(B + '/q/+', 1);       // subscribing again: the server sends everything it keeps
      ['/cfg', '/now', '/show', '/game', '/ph', '/pick', '/team', '/who', '/quiz'].concat(opt.screen ? [] : ['/an']).forEach(function (k) { L.c.subscribe(B + k, 1); });
      if (S.now && S.now.k === 'poll') L.c.subscribe(B + '/v/' + S.now.id + '/+', 1);
      setTimeout(function () { heal(L); }, 6000);
    }
    // the network is back, or the page is in front again (a phone unlocked): a broker that is waiting to reconnect (up to 30 s
    // after several failures) tries now
    function kick() { links.forEach(function (L) { if (L.t && (!L.c || L.c.dead)) { clearTimeout(L.t); L.wait = 2000; L.open(); } }); }
    window.addEventListener('online', kick);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) kick(); });
    function heal(L) {
      var got = L.got; L.got = null;
      if (!got || !L.c || !L.c.ok || !S.db.at || L.r !== S.db.at) return;   // only on a server that is in this round
      var g = S.db.round, n = 0;
      function put(t, o) { if (got[t]) return; n++; L.c.publish(t, JSON.stringify(o), { qos: 1, retain: true }).catch(function () {}); }
      for (var id in S.db.seen) put(B + '/c/' + id, { r: S.db.seen[id].r, t: S.db.seen[id].t, g: g });
      for (var q in S.qs) if (!S.done[q] && S.qs[q].g === g) put(B + '/q/' + q, { q: S.qs[q].q, t: S.qs[q].t, g: g, to: S.qs[q].to || undefined });
      if (S.now && S.now.k === 'poll') for (var dv in S.votes) put(B + '/v/' + S.now.id + '/' + dv, { o: S.votes[dv].o, t: S.votes[dv].t, g: g, tx: S.votes[dv].tx || undefined });
      // and what the screen shows, the poll, the game, the earlier polls
      if (S.cfg.at) put(B + '/cfg', cfgOut());
      if (S.now && S.now.at) put(B + '/now', S.now.k === 'poll' ? nowOut(S.now) : { k: 'none', at: S.now.at });
      if (S.game.at) put(B + '/game', S.game);
      if (S.quiz.at) put(B + '/quiz', S.quiz);
      if (Object.keys(S.ph).length && !got[B + '/ph']) { n++; L.c.publish(B + '/ph', phText(), { qos: 1, retain: true }).catch(function () {}); }
      if (S.show && !got[B + '/show']) { n++; L.c.publish(B + '/show', S.show, { qos: 1, retain: true }).catch(function () {}); }
      if (S.pick.at && !opt.screen) put(B + '/pick', S.pick);
      if (S.team.at && !opt.screen) put(B + '/team', S.team);
      if (S.who.at && !opt.screen) put(B + '/who', S.who);
      if (S.an.at && !opt.screen) put(B + '/an', S.an);
      S.healed = (S.healed || 0) + n;
    }
    setInterval(function () { links.forEach(function (L, i) { setTimeout(function () { audit(L); }, i * 20000); }); }, 300000 + Math.random() * 30000);
    function pub(topic, text, o) { links.forEach(function (L) { if (L.c && L.c.ok) L.c.publish(topic, text, o || {}).catch(function () {}); }); }
    function pushRound(L) { L.c.publish(B + '/r', JSON.stringify({ id: S.db.round, at: S.db.at }), { qos: 1, retain: true }).catch(function () {}); L.r = Math.max(L.r, S.db.at); }

    // ---- the random choice
    function onPick(x) {
      var d = json(x);
      if (!d || !(+d.at > S.pick.at)) return;           // the newest wins (two host devices)
      if (String(d.id || '') !== S.pick.id) S.pickSeen = {};
      S.pick = { id: String(d.id || ''), at: +d.at, g: String(d.g || ''),
        w: Array.isArray(d.w) ? d.w.filter(function (v) { return typeof v === 'string' && v.length < 61; }).slice(0, 100) : [] };
      S.pick.w.forEach(function (id) { picked[id] = 1; });
      savePick(); changed();
    }
    function onPickSeen(pid, dev) {
      if (!pid || pid !== S.pick.id || S.pick.w.indexOf(dev) < 0 || S.pickSeen[dev]) return;
      S.pickSeen[dev] = 1; savePick(); changed();
    }
    function setPick(id, w) {
      S.pick = { id: id, at: Math.max(Date.now(), S.pick.at + 1), w: w, g: S.db.round };
      pub(B + '/pick', JSON.stringify(S.pick), { qos: 1, retain: true });
      savePick(); changed();
    }
    function rnd(n) {                                   // 0 … n-1, every value equally likely
      var a = new Uint32Array(1), lim = Math.floor(4294967296 / n) * n;
      do { crypto.getRandomValues(a); } while (a[0] >= lim);
      return a[0] % n;
    }
    function draw(pool, n) {
      pool = pool.slice(); var out = [];
      n = Math.max(0, Math.min(n | 0, pool.length));
      for (var i = 0; i < n; i++) { var j = i + rnd(pool.length - i), t = pool[i]; pool[i] = pool[j]; pool[j] = t; out.push(pool[i]); }
      return out;
    }

    // ---- incoming
    function json(x) { try { return JSON.parse(x); } catch (e) { return null; } }
    function onMsg(t, x, L) {
      if (t === B + '/x') return onReact(x);
      if (L.got && x) L.got[t] = 1;                     // what this server keeps (see heal)
      if (t === B + '/ph') return onPH(x);
      if (t === B + '/pick') return onPick(x);
      if (t === B + '/team') return onTeam(x);
      if (t === B + '/who') return onWho(x);
      if (t === B + '/an') return onAn(x);
      if (t.indexOf(B + '/pk/') === 0) { var kq2 = t.slice(B.length + 4).split('/'); return onPickSeen(kq2[0], kq2[1]); }
      if (t === B + '/game') return onGame(x);
      if (t === B + '/gs') { if (!opt.screen) { var gd = json(x); if (gd && gd.id === S.game.id) { S.gs = gd; changed(); } } return; }
      if (t.indexOf(B + '/gt/') === 0) { var gp = t.slice(B.length + 4).split('/'); return onTap(gp[0], gp[1], x); }
      if (t === B + '/quiz') return onQuiz(x);
      if (t.indexOf(B + '/qa/') === 0) { var zp = t.slice(B.length + 4).split('/'); return onQuizAns(zp[0], zp[1], zp[2], x); }
      if (t === B + '/qs') { if (!opt.screen) { var zd = json(x); if (zd && zd.id === S.quiz.id) { S.qz = zd; changed(); } } return; }
      if (t === B + '/qw') { if (!opt.screen) { var zw = json(x); if (zw && zw.id === S.quiz.id) { S.qw = zw; changed(); } } return; }
      if (t.indexOf(B + '/c/') === 0) return onAnswer(t.slice(B.length + 3), x);
      if (t.indexOf(B + '/q/') === 0) return onQuestion(t.slice(B.length + 3), x);
      if (t.indexOf(B + '/v/') === 0) { var p = t.slice(B.length + 3).split('/'); return onVote(p[0], p[1], x); }
      if (t === B + '/show') { if (x !== S.show) { S.show = x; changed(); } return; }
      if (t === B + '/now') return onNow(x);
      if (t === B + '/cfg') return onCfg(x);
      if (t === B + '/scr') { S.screenSeen = Date.now(); S.screenBuild = String(x || ''); return changed(); }
      if (t === B + '/r') {
        var d = json(x); if (!d) return;
        var at = +d.at || 0, id = d.id != null ? String(d.id) : String(at);
        L.r = Math.max(L.r, at);
        if (at > S.db.at) {
          S.db = { seen: {}, round: id, at: at }; S.votes = {}; S.ph = {}; S.qs = {}; S.done = {}; recount(); recountPoll();
          links.forEach(function (x2) { if (x2.c && x2.c.ok) x2.c.subscribe(B + '/c/+', 1); });   // ask again for the kept answers
        }
      }
    }
    var SCENES = { blank: 1, logo: 1, qr: 1, checkin: 1, poll: 1, polls: 1, shift: 1, slides: 1, game: 1, quiz: 1, photos: 1 };   // photos: one guest's photo, chosen by the host (cfg.pho)   // polls: every poll of the day at once
    // the same reaction can come through both servers (they pass messages to each other): count it once
    var seenRx = {}, seenRxList = [];
    function firstTime(id) {
      if (!id) return true;
      if (seenRx[id]) return false;
      seenRx[id] = 1; seenRxList.push(id);
      if (seenRxList.length > 600) delete seenRx[seenRxList.shift()];
      return true;
    }
    function idOk(x) { return typeof x === 'string' && /^[a-z0-9]{1,40}$/.test(x); }
    // who wrote a setting: when two changes have the same time, the same one wins on every device
    var WID = Math.random().toString(36).slice(2, 10), fixT = 0;
    function cfgOut() { return { scene: S.cfg.scene, qr: S.cfg.qr, rx: S.cfg.rx, deck: S.cfg.deck, live: S.cfg.live, cmp: S.cfg.cmp, pho: S.cfg.pho, at: S.cfg.at, w: S.cfg.w }; }
    function phoOk(x) { return typeof x === 'string' && /^[A-Za-z0-9_-]{20,80}$/.test(x); }   // a Drive file id
    function onCfg(x) {
      var d = json(x); if (!d) return;
      var at = +d.at || 0, w = String(d.w || '');
      if (at < S.cfg.at || (at === S.cfg.at && w < S.cfg.w)) {
        // an older state: a server that missed a change, or two changes at the same moment (host and screen).
        // Put the newest back on the servers, so every device (and every one that opens later) shows the same.
        if (S.cfg.at > 0) { clearTimeout(fixT); fixT = setTimeout(function () { pub(B + '/cfg', JSON.stringify(cfgOut()), { qos: 1, retain: true }); }, 600 + Math.random() * 600); }
        return;
      }
      S.cfg = { scene: SCENES[d.scene] ? d.scene : 'checkin', qr: d.qr !== false, rx: d.rx !== false,
        deck: idOk(d.deck) ? d.deck : '', live: idOk(d.live) ? d.live : '', cmp: idOk(d.cmp) ? d.cmp : '', pho: phoOk(d.pho) ? d.pho : '', at: at, w: w };   // cmp: the poll whose "before and after" is shown (scene shift)
      changed();
    }
    // one guest: at most C.rx.max reactions in C.rx.per seconds. The phone stops there by itself;
    // this is for a page that does not (an old copy, somebody's script): the rest is not shown.
    var RXMAX = (C.rx && C.rx.max) || 3, RXWIN = ((C.rx && C.rx.per) || 10) * 1000, rxBy = {}, rxByN = 0;
    function rxAllow(dev, want) {
      var now = Date.now(), w = rxBy[dev];
      if (!w || now - w.t >= RXWIN - 1500) {            // a new window (1.5 s of slack: the phone's clock starts at the tap, ours when it arrives)
        if (!w && ++rxByN > 3000) { rxBy = {}; rxByN = 1; }
        w = rxBy[dev] = { t: now, n: 0 };
      }
      var ok = Math.max(0, Math.min(want, RXMAX - w.n));
      w.n += ok;
      return ok;
    }
    function onReact(x) {
      if (!S.cfg.rx) return;                           // reactions are switched off by the host
      var m0 = /^#([a-z0-9]{6,60})(,|$)/.exec(x);       // "#<id>r<n>,fire:2,clap:1"
      if (!m0 || !firstTime(m0[1])) return;
      var dev = m0[1].replace(/r\d+$/, ''), out = [];
      String(x).split(',').forEach(function (p) {
        var m = /^([a-z][a-z0-9]*):(\d+)$/.exec(p.trim());
        if (!m || !S.rx.hasOwnProperty(m[1])) return;
        var n = rxAllow(dev, Math.min(+m[2], RXMAX));
        if (n) { S.rx[m[1]] += n; out.push(m[1] + ':' + n); }
      });
      if (!out.length) return;
      if (opt.onReact) opt.onReact('#' + m0[1] + ',' + out.join(','));
      changed();
    }
    function onAnswer(id, x) {
      if (!/^[a-z0-9]{12,40}$/.test(id) || !x) return;
      var d = json(x);
      if (!d || !ROLE[d.r] || typeof d.t !== 'number') return;
      if ((d.g == null ? '0' : String(d.g)) !== S.db.round) return;
      var old = S.db.seen[id];
      if (old && (old.t > d.t || (old.r === d.r && old.t === d.t))) return;
      S.db.seen[id] = { r: d.r, t: d.t };
      recount();
    }
    function onQuestion(id, x) {
      if (!/^[a-z0-9]{12,60}$/.test(id)) return;
      if (!x) { delete S.qs[id]; store(); return changed(); }
      var d = json(x);
      if (!d || typeof d.q !== 'string' || !d.q.trim()) return;
      S.qs[id] = { q: d.q.slice(0, 280), t: +d.t || Date.now(), g: d.g == null ? '0' : String(d.g), to: typeof d.to === 'string' ? d.to.replace(/\s+/g, ' ').trim().slice(0, 40) : '' };
      store(); changed();
    }
    function onNow(x) {
      var d = json(x) || { k: 'none', at: 0 };
      var at = +d.at || 0;
      if (S.now && at < S.now.at) return;              // an older state from a broker that missed a change
      if (d.k === 'poll' && d.id && Array.isArray(d.o)) {
        var pid = String(d.id), q = String(d.q || ''), o = d.o.map(String).slice(0, OPT_MAX), way = wayIn(d, o.length), en = enIn(d, o.length);
        var re = idOk(d.re) && d.re !== pid ? d.re : '';   // asked again: the id of the first vote ("before and after")
        var aud = audIn(d);
        if (!S.ph[pid]) S.ph[pid] = { id: pid, q: q, o: o, votes: {}, n: o.map(function () { return 0; }), total: 0, at: at, re: re };
        for (var ak in aud) S.ph[pid][ak] = aud[ak];
        S.ph[pid].m = way.m; S.ph[pid].x = way.x; S.ph[pid].xp = way.xp; S.ph[pid].qe = en.qe; S.ph[pid].oe = en.oe;
        if (!S.ph[pid].votes) S.ph[pid].votes = {};
        if (!S.now || S.now.id !== pid) {
          links.forEach(function (L) { if (L.c && L.c.ok) L.c.subscribe(B + '/v/' + pid + '/+', 1); });
        }
        S.votes = S.ph[pid].votes;                     // the votes of earlier polls stay in S.ph
        S.now = { k: 'poll', id: pid, q: q, o: o, open: !!d.open, at: at, re: S.ph[pid].re || '', m: way.m, x: way.x, sx: way.sx, xp: way.xp, qe: en.qe, oe: en.oe };
        for (var ak2 in aud) S.now[ak2] = aud[ak2];
      } else { S.now = { k: 'none', at: at }; S.votes = {}; }
      recountPoll();
    }
    // ---- who votes in a poll: au 'all' (everybody, the default), 'pick' (the chosen guests: el, and the current choice if it is
    // still the same one, pk — so a guest put in by "Replace the silent" votes too) or 'team' (one vote per team: its captain;
    // the teams tm as they are now — a captain changes only when "Replace the silent" drops him; cp/tn: the captains and
    // names when the poll began, used once those teams are gone).
    // The rule is kept here, where the votes are counted: a vote from anybody else is not counted, whatever a phone sends.
    // a poll's own way of answering (30.11): m — how many answers one phone may choose (1, or 2–4: "Choose 2 answers");
    // x — the option that comes with a typed answer ("Other — type where you are from"), -1 none; sx — the host lets the
    // typed answers show on the screen (a projector in front of 400 people: only after the host has seen them)
    var OPT_MAX = 8;
    function wayIn(d, n) {
      var m = d.m | 0, x = d.x == null ? -1 : d.x | 0;
      var ok = x >= 0 && x < n;
      return { m: m >= 2 && m <= 4 && m < n ? m : 1, x: ok ? x : -1, sx: ok && !!d.sx, xp: ok ? String(d.xp || '').replace(/\s+/g, ' ').trim().slice(0, 40) : '' };
    }
    function wayOf(p) { var w = {}; if (p.m > 1) w.m = p.m; if (p.x >= 0) { w.x = p.x; if (p.xp) w.xp = p.xp; if (p.sx) w.sx = 1; } return w; }
    // the poll in a second language, shown small under the first (30.11: the polls in Russian, English under them):
    // qe — the question, oe — the answers in the same order (or nothing)
    function enIn(d, n) {
      var qe = typeof d.qe === 'string' ? d.qe.slice(0, 200) : '';
      var oe = Array.isArray(d.oe) && d.oe.length === n ? d.oe.map(function (v) { return String(v == null ? '' : v).slice(0, 120); }) : null;
      return { qe: qe, oe: oe };
    }
    function enOf(p) { var e = {}; if (p.qe) e.qe = p.qe; if (p.oe) e.oe = p.oe; return e; }
    // a typed answer: one line, at most 30 letters, letters / digits / spaces and . , ' - ( ) only (no links, no symbols)
    var TXBAD = null; try { TXBAD = new RegExp("[^\\p{L}\\p{N} .,'’()\\-]", 'gu'); } catch (e) { TXBAD = /[^A-Za-z0-9\u00C0-\u024F\u0400-\u04FF .,'’()\-]/g; }   // an older browser: Latin and Cyrillic
    function cleanTx(v) {
      if (typeof v !== 'string') return '';
      return (v.normalize ? v.normalize('NFC') : v).replace(TXBAD, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
    }
    // the answers of one vote as a list ([2] or [0, 3]); null: not a valid vote for this poll
    function picks(o, p) {
      var n = p.o.length, m = p.m > 1 ? p.m : 1, a = Array.isArray(o) ? o : [o], seen = {}, out = [];
      for (var i = 0; i < a.length; i++) {
        var v = a[i];
        if (typeof v !== 'number' || v % 1 !== 0 || v < 0 || v >= n || seen[v]) return null;
        seen[v] = 1; out.push(v);
      }
      return out.length >= 1 && out.length <= m ? out : null;
    }
    function audIn(d) {
      if (d.au === 'pick') return { au: 'pick', pk: String(d.pk || '').slice(0, 30), el: devList(d.el) };
      if (d.au === 'team') { var cp = devSlots(d.cp, 4); return { au: 'team', tm: String(d.tm || '').slice(0, 30), cp: cp, tn: teamNames(d.tn, cp.length) }; }
      return { au: 'all' };
    }
    function audOf(p) {
      if (p.au === 'pick') return { au: 'pick', pk: p.pk, el: p.el };
      if (p.au === 'team') return { au: 'team', tm: p.tm, cp: p.cp, tn: p.tn };
      return {};
    }
    function nowOut(p) {
      var n = { k: 'poll', id: p.id, q: p.q, o: p.o, open: !!p.open, at: p.at, re: p.re || undefined }, a = audOf(p), w = wayOf(p), e = enOf(p);
      for (var k in a) n[k] = a[k];
      for (var k2 in w) n[k2] = w[k2];
      for (var k3 in e) n[k3] = e[k3];
      return n;
    }
    function pollVoters(p) {                           // null: everybody; else {phone id: its team (0 for 'pick')}
      if (!p || (p.au !== 'pick' && p.au !== 'team')) return null;
      var m = {};
      if (p.au === 'pick') {
        (p.el || []).forEach(function (d) { m[d] = 0; });
        if (S.pick.id && S.pick.id === p.pk) S.pick.w.forEach(function (d) { m[d] = 0; });
      } else {
        var cp = S.team.id && S.team.id === p.tm ? S.team.cap : (p.cp || []);
        cp.forEach(function (d, i) { if (d) m[d] = i; });
      }
      return m;
    }
    function pollTeamNames(p) { return S.team.id && S.team.id === p.tm ? S.team.n : (p.tn || []); }

    // ---- the teams
    function onTeam(x) {
      var d = json(x);
      if (!d || !(+d.at > S.team.at)) return;           // the newest wins (two host devices)
      S.team = teamIn(d);
      saveTeam();
      if (S.now && S.now.k === 'poll' && S.now.au === 'team') recountPoll(); else changed();
    }
    function setTeam(t) {
      var n = { id: t.id, at: Math.max(Date.now(), S.team.at + 1), w: WID, pick: t.pick, n: t.n, m: t.m, cap: t.cap };
      pub(B + '/team', JSON.stringify(n), { qos: 1, retain: true });
      onTeam(JSON.stringify(n));
    }
    // "Replace the silent" changed some of the chosen: the newcomers take the places of those who left, in the same teams;
    // a team whose captain left gets a new one
    function teamsFollowPick() {
      var t = S.team; if (!t.id || t.pick !== S.pick.id) return;
      var inW = {}, placed = {}; S.pick.w.forEach(function (d) { inW[d] = 1; });
      var m = t.m.map(function (a) { return a.filter(function (d) { return inW[d]; }); });
      m.forEach(function (a) { a.forEach(function (d) { placed[d] = 1; }); });
      S.pick.w.forEach(function (d) {
        if (placed[d]) return;
        var s = 0; m.forEach(function (a, i) { if (a.length < m[s].length) s = i; }); m[s].push(d);
      });
      var cap = t.cap.map(function (c, i) { return m[i].indexOf(c) >= 0 ? c : m[i].length ? m[i][rnd(m[i].length)] : ''; });
      setTeam({ id: t.id, pick: t.pick, n: t.n, m: m, cap: cap });
    }

    // ---- the opening game
    var G = { id: '', ph: {}, t0: 0, ms: 0 }, GK = KEY + '-game', gsT = null, gsLast = '', gsAt = 0, gfixT = 0;
    if (opt.screen) { try { var kg = JSON.parse(localStorage.getItem(GK) || 'null'); if (kg && kg.id) G = kg; } catch (e) {} }
    function onGame(x) {
      var d = json(x); if (!d) return;
      var at = +d.at || 0, w = String(d.w || '');
      if (at < S.game.at || (at === S.game.at && w < S.game.w)) {
        if (S.game.at > 0) { clearTimeout(gfixT); gfixT = setTimeout(function () { pub(B + '/game', JSON.stringify(S.game), { qos: 1, retain: true }); }, 600 + Math.random() * 600); }
        return;
      }
      var was = S.game;
      S.game = { id: /^[a-z0-9]{1,30}$/.test(d.id || '') ? d.id : '', st: /^(off|ready|run|hang|boot|bsod|done)$/.test(d.st) ? d.st : 'off', target: Math.max(0, +d.target || 0), per: +d.per || 0,
        pk: d.pk === 0 ? 0 : 1, ph: +d.ph === 2 ? 2 : 1, t1: +d.t1 || 0, at: at, w: w };   // the prank is part of the game: off only when the host says so
      if (S.game.id !== was.id) S.gs = null;
      if (opt.screen) gameScreen(was);
      changed();
    }
    // the screen: listens to the taps of this game and keeps the score (also over a reload)
    var PRANK = /^(hang|boot|bsod)$/;
    function gameScreen(was) {
      var g = S.game;
      if (g.id !== G.id) { G = { id: g.id, ph: {}, t0: 0, ms: 0 }; }
      if (g.id && g.st !== 'off' && (g.id !== was.id || was.st === 'off')) links.forEach(function (L) { if (L.c && L.c.ok) L.c.subscribe(B + '/gt/' + g.id + '/+'); });
      if (g.st === 'run' && !G.t0) G.t0 = Date.now() + 3000;      // the phones count down 3, 2, 1 first
      if ((g.st === 'done' || g.st === 'bsod') && !G.ms && G.t0) G.ms = Math.max(0, Date.now() - G.t0);
      // a step of the prank: this page's own clock times it (the restart, the blue screen); kept over a reload of the page
      if (PRANK.test(g.st) && G.ps !== g.st) { G.ps = g.st; G.pt = Date.now(); try { localStorage.setItem(GK, JSON.stringify(G)); } catch (e) {} }
      else if (!PRANK.test(g.st)) G.ps = '';
      S.gpt = PRANK.test(g.st) ? G.pt || Date.now() : 0;
      gameScore();
      if (g.st !== (was.st || '') || g.id !== was.id) { gsLast = ''; pushGS(); }   // start / done: the phones hear it at once
    }
    function onTap(gid, dev, x) {
      if (!opt.screen || gid !== G.id || S.game.st === 'off' || !/^[a-z0-9]{12,40}$/.test(dev || '')) return;
      if (S.game.st === 'hang' || S.game.st === 'boot') return;   // the render "hangs": nothing counts (this render is thrown away anyway)
      var m = /^([a-z]+):(\d{1,7})$/.exec(String(x || '')); if (!m || !ROLE[m[1]]) return;
      var n = +m[2], old = G.ph[dev];
      if (S.game.st === 'done' && old) return;           // the picture is rendered: the score stays
      // the blue screen: the phones' last totals still come in (taps made before it), but nothing after it
      var upto = S.game.st === 'bsod' && G.pt ? G.pt : Date.now();
      if (G.t0) n = Math.min(n, Math.max(0, Math.round((upto - G.t0) / 1000 * C.game.cap)) + 30);   // no auto-clickers
      if (old && old.n >= n) return;
      G.ph[dev] = { r: m[1], n: n };
      gameScore();
    }
    function gameTop() {                               // the 3 phones that tapped most: [[role, taps], …]
      var a = [];
      for (var d in G.ph) a.push([G.ph[d].r, G.ph[d].n]);
      a.sort(function (x, y) { return y[1] - x[1]; });
      return a.slice(0, 3);
    }
    // ---- the clock: a render never gets ahead of its plan (C.game.time split between the renders), however many people
    // tap and however fast — so a hall that speeds up after a slow start does not finish in seconds. The taps still drive
    // it: rendered = the smaller of the taps' share (total / target) and the clock's; a hall that stops, stops the picture.
    // gameNext: how much of the target this render goes to (the error, the blue screen, or the whole); gamePlan: its seconds.
    var GAME_LEAD = 0.04;
    function gameNext() { var g = S.game; return !g.pk ? 1 : g.ph === 2 ? api.prankAt(2) : api.prankAt(1); }
    function gamePlan() { var g = S.game, T = +C.game.time || 0, F = g.pk ? api.prankAt(1) + api.prankAt(2) : 1; return T ? T * gameNext() / F : 0; }
    function gameClock() {
      var D = gamePlan(); if (!D) return 1;              // time: 0 — no plan, the taps alone
      if (!G.t0) return 0;
      return Math.max(0, Math.min(1, (Date.now() - G.t0) / 1000 / D)) * gameNext();
    }
    function gameScore() {
      var roles = {}, players = {}, total = 0, np = 0;
      for (var d in G.ph) { var p = G.ph[d]; roles[p.r] = (roles[p.r] || 0) + p.n; players[p.r] = (players[p.r] || 0) + 1; total += p.n; np++; }
      var g = S.game, tgt = g.target, done = 0;
      if (g.st === 'run' && g.target) {
        // G.tgt: this screen's own amount for this render (from the game's, then raised and lowered here; kept with G).
        // The taps may run ahead of the clock by at most GAME_LEAD of the picture: a hall that taps faster than needed
        // raises the amount instead of banking taps, so when it stops, the picture stops (a few seconds at most).
        var clock = gameClock(), raw = G.tgt || g.target;
        if (clock > 0 && total / raw > clock + GAME_LEAD) raw = Math.ceil(total / (clock + GAME_LEAD));
        G.tgt = raw;
        done = Math.min(total / raw, clock);
        // what the screen, the phones and the host show: total / tgt = done (tgt is at least the real amount)
        tgt = done > 0 ? Math.max(raw, Math.ceil(total / done)) : Math.max(raw, total * 1000);
      }
      S.gs = { id: G.id, total: total, target: tgt, roles: roles, players: players, np: np, ms: G.ms, st: S.game.st, top: gameTop(), t: Date.now() };
      if (g.st === 'run' && g.target) {
        var eps = 1e-9;
        if (g.pk && g.ph !== 2 && done >= api.prankAt(1) - eps) api.setGame({ st: 'hang', t1: Date.now() });        // prank 1: "Insufficient Memory" at NOISE 50%
        else if (g.pk && g.ph === 2 && done >= api.prankAt(2) - eps) api.setGame({ st: 'bsod', t1: Date.now() });  // prank 2: the blue screen at NOISE 1%
        else if (!g.pk && done >= 1 - eps) api.setGame({ st: 'done' });   // rendered!
      }
      schedGS();
      changed();
    }
    // the score goes out at most every 2 s: every phone in the hall receives it, so each extra send is N messages.
    // pushGS always takes the pending timer down with it, so direct calls cannot pile up extra timer chains.
    function schedGS() { if (!gsT) gsT = setTimeout(pushGS, Math.max(250, gsAt + 2000 - Date.now())); }
    function pushGS() {
      clearTimeout(gsT); gsT = null; gsAt = Date.now();
      if (!opt.screen || !G.id || !S.gs) return;
      try { localStorage.setItem(GK, JSON.stringify(G)); } catch (e) {}
      var o = { id: G.id, total: S.gs.total, target: S.gs.target, roles: S.gs.roles, players: S.gs.players, np: S.gs.np, ms: G.ms, st: S.game.st, top: S.gs.top };
      // the end: every phone's total, highest first — a phone finds its own place in the hall (≈ 3 KB for 600 phones, sent once)
      if (S.game.st === 'done') o.pl = Object.keys(G.ph).map(function (d) { return G.ph[d].n; }).sort(function (a, b) { return b - a; }).slice(0, 3000);
      var txt = JSON.stringify(o); if (txt === gsLast) return; gsLast = txt;
      pub(B + '/gs', txt, { retain: true });
    }
    if (opt.screen) setInterval(function () { if (G.id && S.game.st === 'run' && Date.now() - gsAt > 2500) { gsLast = ''; pushGS(); } }, 3000);
    // the prank's steps that end by themselves, timed by this screen: the restart → the render again; the blue screen → the results.
    // Two screens may both do it: the same step, so it does not matter.
    if (opt.screen) setInterval(function () {
      var g = S.game, P = C.game.prank || {};
      if (!G.id || g.id !== G.id || !G.pt || G.ps !== g.st) return;
      var el = Date.now() - G.pt;
      if (g.st === 'boot' && el >= (P.boot || 9) * 1000) api.setGame({ st: 'run' });
      else if (g.st === 'bsod' && el >= (P.results || 10) * 1000) api.setGame({ st: 'done' });
    }, 250);

    // ---- how long the game lasts: C.game.time seconds of tapping for the whole game (with the prank: both renders
    // together), whatever the number of guests and however fast they tap. The first guess of the target is guests × per
    // (startGame). After C.game.cal seconds of tapping this screen measures the hall's pace — samples a second over the last
    // seconds — and sets the target so that this render lasts its share of the time at that pace. Each render (each game
    // id) is measured once; G.cal says it is done (kept over a reload of the page). Two screens would both do it: about
    // the same number, the later one stays.
    var calLog = [], rescueAt = 0, CAL_EASE = 0.8;
    function gamePer() { var p = C.game.per; return typeof p === 'number' ? p : (p && p.normal) || 330; }
    function gameCal() {
      var g = S.game, T = +C.game.time || 0, now = Date.now();
      if (g.st !== 'run' || !G.id || g.id !== G.id || !G.t0 || G.cal || !T) { calLog = []; return; }
      if (now < G.t0) return;                           // 3, 2, 1
      var total = S.gs ? S.gs.total : 0;
      // The pace is the growth of the total between two moments, not the total itself: a phone tells its total every 2 s, so
      // what this screen knows is about a second behind — at both moments alike. The window starts 3 s into the tapping
      // (by then every phone has told its total once) and is at most 7 s long.
      calLog.push([now, total]); while (calLog.length > 1 && (calLog[0][0] < G.t0 + 3000 || now - calLog[0][0] > 7000)) calLog.shift();
      if (now - G.t0 < (+C.game.cal || 10) * 1000) return;
      var dt = (now - calLog[0][0]) / 1000, dn = total - calLog[0][1];
      if (calLog[0][0] < G.t0 + 3000 || dt < 2.5 || dn < 6) return;   // too early, or nobody is tapping yet: wait for the hall
      var rate = dn / dt, F = g.pk ? api.prankAt(1) + api.prankAt(2) : 1, next = gameNext();
      // CAL_EASE: the hall needs only 80% of its early pace to keep up with the clock (it speeds up anyway; the clock holds it)
      var target = Math.max(+C.game.min || 0, Math.round(rate * T / F * CAL_EASE));
      target = Math.max(target, Math.ceil((total + rate * 5) / next));   // what comes next (the error, the blue screen, the end) is never closer than 5 s
      G.cal = 1; G.rate = Math.round(rate * 10) / 10; G.tgt = target; try { localStorage.setItem(GK, JSON.stringify(G)); } catch (e) {}
      if (Math.abs(target - g.target) > g.target * 0.03) api.setGame({ target: target });
    }
    // a tired hall: when the taps fall behind the clock, the amount comes down so that, at the hall's pace now, this render
    // still ends about when it should (and never sooner than 8 s from now). Only while taps are coming in: a hall that has
    // stopped keeps the picture stopped. At most every 4 s.
    var paceLog = [], grewAt = 0, grewTotal = 0;
    function gameRescue() {
      var g = S.game, now = Date.now(), D = gamePlan(), raw = G.tgt || g.target;
      if (g.st !== 'run' || !G.id || g.id !== G.id || !G.t0 || !G.cal || !D || !raw) { paceLog = []; grewTotal = 0; return; }
      var total = S.gs ? S.gs.total : 0;
      if (total > grewTotal) { grewTotal = total; grewAt = now; }
      paceLog.push([now, total]); while (paceLog.length > 1 && now - paceLog[0][0] > 6000) paceLog.shift();
      if (now - rescueAt < 4000 || now - paceLog[0][0] < 4000 || now - grewAt > 2500) return;   // taps came in just now
      var rate = (total - paceLog[0][1]) / ((now - paceLog[0][0]) / 1000), next = gameNext();
      if (rate < 0.5 || total / raw >= gameClock() - 0.02) return;   // nobody taps, or not behind
      var el = (now - G.t0) / 1000, left = Math.max(8, D - el);
      var want = Math.ceil((total + rate * left) / next);
      if (want < raw * 0.95) { rescueAt = now; G.tgt = Math.max(+C.game.min || 0, want); }
    }
    // the clock moves on between taps too: the score is looked at again twice a second
    if (opt.screen) setInterval(function () { gameCal(); gameRescue(); if (S.game.st === 'run' && G.id && S.game.id === G.id) gameScore(); }, 500);

    // ---- the quiz "Render or photo?" (host: Game tab). The pictures are in the folder "Quiz" on the screen computer and are shown
    // only on the big screen; each phone sends one answer per picture; the screen counts the points (and the time of the right
    // answers, for ties) and at the end names the top three.
    //   /quiz  {id, st: off|ready|ask|show|end, r: round (0…), n: rounds, i: file, sec, ans: 'r'|'p' (only in show), at, w}
    //   /qa/<id>/<round>/<phone>  "<role>:<r|p>"   one answer, the first counts
    //   /qs    {id, r, n: answers, c: [render, photo]}            from the screen, for the host panel
    //   /qw    {id, top: [{d, p, ms, r}], n: players, of: rounds}  from the screen at the end → the winners' phones
    S.quiz = { id: '', st: 'off', r: 0, n: 0, i: 0, sec: 15, ans: '', at: 0, w: '' }; S.qz = null; S.qw = null;
    var QZ = { id: '', a: {}, key: {}, t0: {}, sh: 0 }, QZK = KEY + '-quiz', qzfixT = 0, qsT = null, qsAt = 0, qsLast = '';
    if (opt.screen) { try { var kz = JSON.parse(localStorage.getItem(QZK) || 'null'); if (kz && kz.id && kz.a) QZ = kz; } catch (e) {} }
    function onQuiz(x) {
      var d = json(x); if (!d) return;
      var at = +d.at || 0, w = String(d.w || '');
      if (at < S.quiz.at || (at === S.quiz.at && w < S.quiz.w)) {
        if (S.quiz.at > 0) { clearTimeout(qzfixT); qzfixT = setTimeout(function () { pub(B + '/quiz', JSON.stringify(S.quiz), { qos: 1, retain: true }); }, 600 + Math.random() * 600); }
        return;
      }
      var was = S.quiz;
      S.quiz = { id: idOk(d.id) ? d.id : '', st: /^(off|ready|ask|show|end)$/.test(d.st) ? d.st : 'off', r: Math.max(0, d.r | 0), n: Math.max(0, d.n | 0), i: Math.max(0, d.i | 0),
        sec: Math.max(5, Math.min(60, +d.sec || 15)), ans: d.ans === 'r' || d.ans === 'p' ? d.ans : '', at: at, w: w };
      if (S.quiz.id !== was.id) { S.qz = null; S.qw = null; }
      if (opt.screen) quizScreen(was);
      changed();
    }
    // the screen: listens to the answers of this quiz and keeps them (also over a reload)
    function quizScreen(was) {
      var q = S.quiz;
      if (q.id !== QZ.id) QZ = { id: q.id, a: {}, key: {}, t0: {}, sh: 0 };
      if (q.id && q.st !== 'off' && (q.id !== was.id || was.st === 'off')) links.forEach(function (L) { if (L.c && L.c.ok) L.c.subscribe(B + '/qa/' + q.id + '/+/+', 1); });
      if (q.st === 'ask' && !QZ.t0[q.r]) QZ.t0[q.r] = Date.now();
      if (q.st === 'show' && q.ans) { QZ.key[q.r] = q.ans; if (was.st !== 'show' || was.r !== q.r) QZ.sh = Date.now(); }
      quizScore();
      if (q.st !== was.st || q.r !== was.r || q.id !== was.id) { qsLast = ''; pushQS(); }
      if (q.st === 'end') pushQW();
      try { localStorage.setItem(QZK, JSON.stringify(QZ)); } catch (e) {}
    }
    function onQuizAns(qid, r, dev, x) {
      if (!opt.screen || !qid || qid !== QZ.id || !/^[a-z0-9]{12,40}$/.test(dev || '') || !/^\d{1,3}$/.test(r || '')) return;
      r = +r;
      var q = S.quiz, m = /^([a-z]+):([rp])$/.exec(String(x || '')); if (!m || !ROLE[m[1]] || r !== q.r) return;
      if (q.st !== 'ask' && !(q.st === 'show' && Date.now() - QZ.sh < 1500)) return;   // in time (or sent in the last moment and arrived just after)
      var A = QZ.a[r] || (QZ.a[r] = {});
      if (A[dev]) return;                               // the first answer counts
      A[dev] = { a: m[2], ms: Math.max(0, Date.now() - (QZ.t0[r] || Date.now())), r: m[1] };
      quizScore();
    }
    function quizRank() {                               // everybody who answered: more right answers first, then the faster
      var P = {};
      for (var r in QZ.a) {
        var key = QZ.key[r]; if (!key) continue;
        for (var d in QZ.a[r]) { var x = QZ.a[r][d], p = P[d] || (P[d] = { d: d, p: 0, ms: 0, r: x.r }); if (x.a === key) { p.p++; p.ms += x.ms; } }
      }
      return Object.keys(P).map(function (d) { return P[d]; }).sort(function (a, b) { return b.p - a.p || a.ms - b.ms || (a.d < b.d ? -1 : 1); });
    }
    function quizScore() {
      var q = S.quiz, A = QZ.a[q.r] || {}, c = [0, 0], n = 0;
      for (var d in A) { n++; c[A[d].a === 'r' ? 0 : 1]++; }
      S.qz = { id: QZ.id, r: q.r, n: n, c: c };
      schedQS(); changed();
    }
    function schedQS() { if (!qsT) qsT = setTimeout(pushQS, Math.max(250, qsAt + 2000 - Date.now())); }
    function pushQS() {
      clearTimeout(qsT); qsT = null; qsAt = Date.now();
      if (!opt.screen || !QZ.id || !S.qz) return;
      try { localStorage.setItem(QZK, JSON.stringify(QZ)); } catch (e) {}
      var txt = JSON.stringify(S.qz); if (txt === qsLast) return; qsLast = txt;
      pub(B + '/qs', txt, { retain: true });
    }
    function pushQW() {
      var rank = quizRank();
      S.qw = { id: QZ.id, top: rank.slice(0, 3).filter(function (p) { return p.p > 0; }), n: rank.length, of: Object.keys(QZ.key).length };
      pub(B + '/qw', JSON.stringify(S.qw), { qos: 1, retain: true });
    }

    // the polls of this round with their results (kept on the servers too, so a new device sees them)
    function onPH(x) {
      var d = json(x); if (!d || String(d.g) !== S.db.round || !Array.isArray(d.polls)) return;
      var ch = false;
      d.polls.forEach(function (p) {
        if (!p || typeof p.id !== 'string' || !Array.isArray(p.o) || !Array.isArray(p.n)) return;
        var mine = S.ph[p.id];
        if (!mine) {
          S.ph[p.id] = { id: p.id, q: String(p.q || ''), o: p.o.map(String).slice(0, OPT_MAX), votes: {}, n: p.n.map(Number), total: +p.total || 0, at: +p.at || 0, re: idOk(p.re) ? p.re : '' };
          var pw = wayIn(p, S.ph[p.id].o.length), pe = enIn(p, S.ph[p.id].o.length); S.ph[p.id].m = pw.m; S.ph[p.id].x = pw.x; S.ph[p.id].qe = pe.qe; S.ph[p.id].oe = pe.oe;
          if (Array.isArray(p.tx)) S.ph[p.id].tx = txIn(p.tx);
          if (p.au === 'pick' || p.au === 'team') S.ph[p.id].au = p.au;
          if (Array.isArray(p.tv) && Array.isArray(p.tn)) { S.ph[p.id].tv = p.tv.slice(0, 4).map(function (v) { return v | 0; }); S.ph[p.id].tn = teamNames(p.tn, S.ph[p.id].tv.length); }
          ch = true;
        }
        else if (!Object.keys(mine.votes || {}).length && (+p.total || 0) > mine.total) {
          mine.n = p.n.map(Number); mine.total = +p.total || 0; ch = true;
          if (Array.isArray(p.tx)) mine.tx = txIn(p.tx);
          if (Array.isArray(p.tv) && Array.isArray(p.tn)) { mine.tv = p.tv.slice(0, 4).map(function (v) { return v | 0; }); mine.tn = teamNames(p.tn, mine.tv.length); }
        }
      });
      if (ch) { store(); changed(); }
    }
    function onVote(pid, dev, x) {
      if (!S.now || S.now.k !== 'poll' || pid !== S.now.id || !/^[a-z0-9]{12,40}$/.test(dev || '')) return;
      if (!x) { delete S.votes[dev]; return recountPoll(); }
      var d = json(x), pk = d ? picks(d.o, S.now) : null;
      if (!pk) return;
      if ((d.g == null ? '0' : String(d.g)) !== S.db.round) return;
      var old = S.votes[dev];
      if (old && old.t >= d.t) return;
      var tx = S.now.x >= 0 && pk.indexOf(S.now.x) >= 0 ? cleanTx(d.tx) : '';
      S.votes[dev] = { o: S.now.m > 1 ? pk : pk[0], t: +d.t || 0 };
      if (tx) S.votes[dev].tx = tx;
      recountPoll();
    }

    // ---- counting
    var statT = null, prT = null, phT = null;
    function recount() {
      var c = {}, total = 0;
      for (var id in S.db.seen) { var r = S.db.seen[id].r; c[r] = (c[r] || 0) + 1; total++; }
      S.counts = c; S.total = total;
      store();
      if (!statT) statT = setTimeout(pushStats, 2000);
      changed();
    }
    function txIn(a) { return a.slice(0, 40).map(function (e) { return Array.isArray(e) ? [cleanTx(e[0]), Math.max(0, e[1] | 0)] : null; }).filter(function (e) { return e && e[0] && e[1] > 0; }); }
    function recountPoll() {
      var n = [], total = 0, tv = null, tn = null, txs = [];
      if (S.now && S.now.k === 'poll') {
        var V = pollVoters(S.now);
        n = S.now.o.map(function () { return 0; });
        if (S.now.au === 'team') { tn = pollTeamNames(S.now); tv = tn.map(function () { return -1; }); }
        var tw = {};                                   // typed answers: the same place written the same way counts once more
        for (var d in S.votes) {
          if (V && !V.hasOwnProperty(d)) continue;     // not one of those who vote in this poll
          var pk = picks(S.votes[d].o, S.now); if (!pk) continue;
          pk.forEach(function (j) { n[j]++; });          // "choose 2": each answer counts; total = the people who voted
          total++;
          if (tv && V[d] < tv.length) tv[V[d]] = pk[0];
          var t = S.votes[d].tx;
          if (t) {
            var key = t.toLowerCase(); if (!tw[key]) tw[key] = [t, 0]; tw[key][1]++;
            if (tw[key][0].charAt(0) !== tw[key][0].charAt(0).toUpperCase() && t.charAt(0) === t.charAt(0).toUpperCase()) tw[key][0] = t;   // "Türkiye" rather than "türkiye"
          }
        }
        txs = Object.keys(tw).map(function (k) { return tw[k]; }).sort(function (a, b) { return b[1] - a[1] || a[0].localeCompare(b[0]); }).slice(0, 40);
      }
      S.pollCounts = n; S.pollTotal = total; S.pollTeam = tv ? { n: tn, v: tv } : null; S.pollTexts = txs;
      if (S.now && S.now.k === 'poll' && S.ph[S.now.id] && (total || !S.ph[S.now.id].total)) {
        S.ph[S.now.id].n = n; S.ph[S.now.id].total = total;
        if (tv) { S.ph[S.now.id].tv = tv; S.ph[S.now.id].tn = tn; }
        if (S.now.x >= 0) S.ph[S.now.id].tx = txs;
      }
      if (!prT) prT = setTimeout(pushPR, 1500);
      if (!phT) phT = setTimeout(pushPH, 1500);
      store(); changed();
    }
    // the total and the poll results also go to every phone, so only one device sends them:
    // the screen while it is on (its heartbeat is fresh), otherwise the host panel.
    function otherSends() { return !opt.screen && S.screenSeen && Date.now() - S.screenSeen < 20000; }
    function pushStats() { statT = null; if (otherSends()) return; pub(B + '/s', JSON.stringify({ n: S.total, g: S.db.round, t: Date.now() }), { retain: true }); }
    function phText() { return JSON.stringify({ g: S.db.round, polls: Object.keys(S.ph).map(function (k) { var p = S.ph[k]; return { id: p.id, q: p.q, o: p.o, n: p.n, total: p.total, at: p.at, re: p.re || undefined, au: p.au && p.au !== 'all' ? p.au : undefined, tn: p.tv ? p.tn : undefined, tv: p.tv || undefined,
      m: p.m > 1 ? p.m : undefined, x: p.x >= 0 ? p.x : undefined, tx: p.tx && p.tx.length ? p.tx.slice(0, 20) : undefined, qe: p.qe || undefined, oe: p.oe || undefined }; }) }); }
    function pushPH() { phT = null; if (Object.keys(S.ph).length) pub(B + '/ph', phText(), { qos: 1, retain: true }); }
    function pushPR() {
      prT = null;
      if (otherSends()) return;
      if (!S.now || S.now.k !== 'poll') return;
      pub(B + '/pr', JSON.stringify({ id: S.now.id, n: S.pollCounts, total: S.pollTotal, tv: S.pollTeam ? S.pollTeam.v : undefined,
        tx: S.now.sx && S.pollTexts && S.pollTexts.length ? S.pollTexts.slice(0, 12) : undefined, t: Date.now() }), { retain: true });
    }
    recount();

    // ---- actions (host panel)
    function rid() { return Math.random().toString(36).slice(2, 10); }
    function shiftOf(root) {
      var a = S.ph[root], b = null;
      if (!a) return null;
      for (var k in S.ph) { var p = S.ph[k]; if (p.re === root && (!b || p.at > b.at)) b = p; }
      return { a: a, b: b };
    }
    function setNow(n) {
      n.at = Math.max(Date.now(), (S.now ? S.now.at : 0) + 1);
      pub(B + '/now', JSON.stringify(n), { qos: 1, retain: true });
      onNow(JSON.stringify(n));
    }
    function clearVotes() {                          // Reset only: the votes of every poll of the round leave the servers
      Object.keys(S.ph).forEach(function (pid) { Object.keys(S.ph[pid].votes || {}).forEach(function (dev) { pub(B + '/v/' + pid + '/' + dev, '', { retain: true }); }); });
    }
    var api = {
      state: S,
      up: up,
      links: links.length,
      // Reset: a new round — check-ins, questions, the poll and the question on the screen start from zero; phones go back to check-in.
      // Since 30.11 the whole event starts from zero (the organizer: "everything counted from zero when I begin"): also the
      // reactions counted here, the last scores of the game and the quiz, the speaker on the screen (Start → nobody). The
      // screen sees the new round and puts every speaker's slides back to the first one (slides.js); the host panel resets
      // the talk timer. Not touched: the photos (files in Drive), the folder on the screen, the settings, the speakers' links.
      reset: function () {
        var ids = Object.keys(S.db.seen);
        clearVotes();
        Object.keys(S.qs).forEach(function (id) { pub(B + '/q/' + id, '', { retain: true }); });
        ids.forEach(function (id) { pub(B + '/c/' + id, '', { retain: true }); });
        S.db = { seen: {}, round: rid(), at: Date.now() };
        S.qs = {}; S.done = {}; S.votes = {}; S.ph = {};
        pub(B + '/ph', JSON.stringify({ g: S.db.round, polls: [] }), { qos: 1, retain: true });
        links.forEach(function (L) { if (L.c && L.c.ok) pushRound(L); });
        pub(B + '/show', '', { qos: 1, retain: true }); S.show = '';
        setNow({ k: 'none' });
        var cf = {};
        if (S.cfg.scene === 'poll' || S.cfg.scene === 'game') cf.scene = 'checkin';
        if (S.cfg.live) cf.live = '';                  // nobody presents: the next speaker is started again
        if (cf.scene || cf.live === '') api.setCfg(cf);
        if (S.game.st !== 'off') api.setGame({ st: 'off' });
        if (S.quiz.st !== 'off') api.setQuiz({ st: 'off' });
        Object.keys(S.rx).forEach(function (k) { S.rx[k] = 0; });
        S.gs = null; S.qz = null; S.qw = null;          // the last scores of the game and the quiz leave the servers too
        pub(B + '/gs', '', { retain: true }); pub(B + '/qs', '', { retain: true }); pub(B + '/qw', '', { qos: 1, retain: true });
        picked = {}; S.pickSeen = {}; if (S.pick.id) setPick('', []); else savePick();
        api.clearTeams();
        if (S.an.id) setAn('', '');                    // an announcement left from a rehearsal does not stay on the phones
        clearTimeout(statT); statT = null;
        recount(); pushStats(); storeNow();
      },
      // au: 'all' (everybody), 'pick' (the chosen guests) or 'team' (the captains). Without a choice / teams: no poll (false).
      // way: {m: how many answers each may choose, x: the option with a typed answer, xp: its hint, qe / oe: the question and
      // the answers in English, shown small under them} (a ready-made poll of config.js)
      startPoll: function (q, o, au, way) {           // the earlier poll and its votes stay (Earlier polls in the panel)
        var a = api.audience(au); if (!a) return false;
        var n = { k: 'poll', id: 'p' + rid(), q: q, o: o, open: true }, w = wayOf(wayIn(way || {}, o.length)), e = enOf(enIn(way || {}, o.length));
        for (var k in a) n[k] = a[k];
        for (var k2 in w) n[k2] = w[k2];
        for (var k3 in e) n[k3] = e[k3];
        setNow(n);
        api.setCfg({ scene: 'poll' });                 // the screen shows the results right away
        return true;
      },
      // ---- the opening game (host): Show the game → Start rendering → (done by itself at 100%, or Finish now) → Close
      setGame: function (p) {
        var n = { id: S.game.id, st: S.game.st, target: S.game.target, per: S.game.per, pk: S.game.pk, ph: S.game.ph, t1: S.game.t1 };
        for (var k in p) n[k] = p[k];
        n.at = Math.max(Date.now(), S.game.at + 1); n.w = WID;
        pub(B + '/game', JSON.stringify(n), { qos: 1, retain: true });
        onGame(JSON.stringify(n));
      },
      // the prank is part of every game (config.js → game.prank; on: false there takes it out)
      prankOn: function () { var P = C.game.prank; return !!P && P.on !== false; },
      // how much of the target is rendered when the prank's step n comes (1: the error, 2: the blue screen). The config says
      // it as the noise left on the screen's meter, and the meter shows noise = (1 − rendered)^1.3 (screen/index.html, hi/index.html)
      prankAt: function (n) {
        var P = C.game.prank || {}, noise = n === 2 ? (P.bsod > 0 && P.bsod < 1 ? P.bsod : 0.01) : (P.hang > 0 && P.hang < 1 ? P.hang : 0.5);
        return 1 - Math.pow(noise, 1 / 1.3);
      },
      newGame: function (per) { api.setGame({ id: 'g' + rid(), st: 'ready', target: 0, per: per || gamePer(), pk: api.prankOn() ? 1 : 0, ph: 1, t1: 0 }); api.setCfg({ scene: 'game' }); },
      // the first guess of the samples needed: guests × per. The screen fits it to the hall's pace a few seconds later (gameCal)
      startGame: function () {
        var per = S.game.per || gamePer();
        api.setGame({ st: 'run', target: Math.max(C.game.min, Math.round(Math.max(1, S.total) * per)) });
        if (S.cfg.scene !== 'game') api.setCfg({ scene: 'game' });
      },
      finishGame: function () { api.setGame({ st: 'done' }); },
      // the prank: the host "restarts the computer". A new game id, so every count starts from zero on the screen and on
      // every phone; the screen plays the restart and then starts the render again by itself (the 2nd render: the blue screen)
      fakeReset: function () {
        api.setGame({ id: 'g' + rid(), st: 'boot', ph: 2, t1: Date.now(), target: Math.max(C.game.min, Math.round(Math.max(1, S.total) * (S.game.per || gamePer()))) });
        if (S.cfg.scene !== 'game') api.setCfg({ scene: 'game' });
      },
      // ---- the quiz (host): Show the quiz → Start (picture 1) → Reveal (or the screen does when the time is up) → Next … → Winners → Close
      setQuiz: function (p) {
        var n = { id: S.quiz.id, st: S.quiz.st, r: S.quiz.r, n: S.quiz.n, i: S.quiz.i, sec: S.quiz.sec, ans: '' };
        for (var k in p) n[k] = p[k];
        n.at = Math.max(Date.now(), S.quiz.at + 1); n.w = WID;
        pub(B + '/quiz', JSON.stringify(n), { qos: 1, retain: true });
        onQuiz(JSON.stringify(n));
      },
      newQuiz: function (rounds) { api.setQuiz({ id: 'z' + rid(), st: 'ready', r: 0, n: rounds, i: 0, sec: (C.quiz && C.quiz.sec) || 15 }); api.setCfg({ scene: 'quiz' }); },
      quizAsk: function (r, i) { api.setQuiz({ st: 'ask', r: r, i: i }); if (S.cfg.scene !== 'quiz') api.setCfg({ scene: 'quiz' }); },
      quizShow: function (ans) { if (S.quiz.st === 'ask' && (ans === 'r' || ans === 'p')) api.setQuiz({ st: 'show', ans: ans }); },
      quizEnd: function () { api.setQuiz({ st: 'end' }); },
      // closed: the screen goes black (the scene "blank"; the logo is not a place to go back to any more)
      closeQuiz: function () { api.setQuiz({ st: 'off' }); if (S.cfg.scene === 'quiz') api.setCfg({ scene: 'blank' }); },
      closeGame: function () { api.setGame({ st: 'off' }); api.setCfg({ scene: 'blank' }); },
      // an earlier poll of this round back on the screen, voting closed
      showPoll: function (pid) {
        var x = S.ph[pid]; if (!x) return;
        var n = { k: 'poll', id: x.id, q: x.q, o: x.o, open: false, re: x.re || undefined }, a = audOf(x);
        for (var k in a) n[k] = a[k];
        setNow(n);
        api.setCfg({ scene: 'poll' });
      },
      // "before and after": the same question once more (a new vote); the screen can then show how the hall moved
      // (a poll of the chosen / the teams: asked of those chosen / those teams now; none now → not asked, false)
      askAgain: function (pid) {
        var x = S.ph[pid]; if (!x) return false;
        var a = api.audience(x.au || 'all'); if (!a) return false;
        var n = { k: 'poll', id: 'p' + rid(), q: x.q, o: x.o, open: true, re: x.re || x.id }, w = wayOf({ m: x.m, x: x.x, xp: x.xp }), e = enOf(x);
        for (var k in a) n[k] = a[k];
        for (var k2 in w) n[k2] = w[k2];
        for (var k3 in e) n[k3] = e[k3];
        setNow(n);
        api.setCfg({ scene: 'poll' });
        return true;
      },
      // the first vote and the latest one after it, for the poll `root` → {a, b} (b: null while nobody has asked again)
      shift: function (root) { return shiftOf(root); },
      showShift: function (root) { api.setCfg({ scene: 'shift', cmp: root }); },
      closePoll: function () { if (S.now && S.now.k === 'poll') { var n = nowOut(S.now); n.open = false; setNow(n); } },
      reopenPoll: function () { if (S.now && S.now.k === 'poll') { var n = nowOut(S.now); n.open = true; setNow(n); } },
      // the typed answers of the open poll on the screen (and on the phones' results): only when the host has said so
      showTexts: function (on) { if (S.now && S.now.k === 'poll' && S.now.x >= 0) { var n = nowOut(S.now); if (on) n.sx = 1; else delete n.sx; setNow(n); } },
      // who can vote now: {…} to put into a poll, or null when that audience is not there (nobody chosen / no teams)
      audience: function (au) {
        if (au === 'pick') return S.pick.id && S.pick.w.length ? { au: 'pick', pk: S.pick.id, el: S.pick.w.slice() } : null;
        if (au === 'team') return S.team.id && S.pick.id && S.team.pick === S.pick.id && S.team.cap.length >= 2 ? { au: 'team', tm: S.team.id, cp: S.team.cap.slice(), tn: S.team.n.slice() } : null;
        return {};
      },
      voters: function () { return S.now && S.now.k === 'poll' ? pollVoters(S.now) : null; },
      // ---- the teams: the chosen split at random into k (2–4) teams as even as can be, each with a random captain
      makeTeams: function (k, names) {
        var w = S.pick.w.slice(); if (!S.pick.id || w.length < 2) return 0;
        k = Math.max(2, Math.min(4, k | 0, w.length));
        var order = draw(w, w.length), m = [];
        for (var i = 0; i < k; i++) m.push([]);
        order.forEach(function (d, i) { m[i % k].push(d); });
        setTeam({ id: 't' + rid(), pick: S.pick.id, n: teamNames(names, k), m: m, cap: m.map(function (a) { return a[rnd(a.length)]; }) });
        return k;
      },
      nameTeams: function (names) { var t = S.team; if (t.id) setTeam({ id: t.id, pick: t.pick, n: teamNames(names, t.m.length), m: t.m, cap: t.cap }); },
      clearTeams: function () { if (S.team.id) setTeam({ id: '', pick: '', n: [], m: [], cap: [] }); },
      endPoll: function () { setNow({ k: 'none' }); if (S.cfg.scene === 'poll') api.setCfg({ scene: 'checkin' }); },
      // what the screen shows: {scene}, {qr}, {rx}, {deck} (slides of which folder), {live} (the speaker who has the screen: Start / Stop)
      setCfg: function (p) {
        var n = { scene: S.cfg.scene, qr: S.cfg.qr, rx: S.cfg.rx, deck: S.cfg.deck, live: S.cfg.live, cmp: S.cfg.cmp, pho: S.cfg.pho };
        for (var k in p) n[k] = p[k];
        n.at = Math.max(Date.now(), S.cfg.at + 1); n.w = WID;
        pub(B + '/cfg', JSON.stringify(n), { qos: 1, retain: true });
        onCfg(JSON.stringify(n));
      },
      showQuestion: function (text, to) { S.show = text ? (to ? '@' + to + '\n' : '') + text : ''; pub(B + '/show', S.show, { qos: 1, retain: true }); changed(); },
      shown: function () { return shown(S.show); },
      setWho: function (names) {
        S.who = { at: Math.max(Date.now(), S.who.at + 1), n: cleanWho(names) };
        try { localStorage.setItem(WHK, JSON.stringify(S.who)); } catch (e) {}
        pub(B + '/who', JSON.stringify(S.who), { qos: 1, retain: true }); changed();
      },
      doneQuestion: function (id) {
        var q = S.qs[id];
        S.done[id] = 1; store();
        if (q && shown(S.show).q === q.q) api.showQuestion('');
        pub(B + '/q/' + id, '', { qos: 1, retain: true });
        changed();
      },
      // the polls of this round except the current one, newest first
      // Random: n of the checked-in guests who have not been chosen in this round yet
      pick: function (n) {
        var all = Object.keys(S.db.seen), w = draw(all.filter(function (id) { return !picked[id]; }), n);
        if (w.length < Math.min(n | 0, all.length)) {    // everybody has had a turn: the rest comes from all the others, and it starts over
          picked = {};
          w = w.concat(draw(all.filter(function (id) { return w.indexOf(id) < 0; }), n - w.length));
        }
        w.forEach(function (id) { picked[id] = 1; });
        S.pickSeen = {};
        setPick(w.length ? 'k' + rid() : '', w);
        api.clearTeams();                              // a new choice: the teams of the old one go
        return w.length;
      },
      // those whose phones have not shown it (left, phone asleep) are replaced by others; the rest stay chosen
      repick: function () {
        if (!S.pick.id) return 0;
        var keep = S.pick.w.filter(function (id) { return S.pickSeen[id]; });
        var need = S.pick.w.length - keep.length, all = Object.keys(S.db.seen), pool = all.filter(function (id) { return !picked[id]; });
        if (pool.length < need) pool = all.filter(function (id) { return S.pick.w.indexOf(id) < 0; });   // few are left: anybody but the current ones
        var add = draw(pool, need);
        add.forEach(function (id) { picked[id] = 1; });
        setPick(S.pick.id, keep.concat(add));
        teamsFollowPick();
        return add.length;
      },
      clearPick: function () { S.pickSeen = {}; if (S.pick.id) setPick('', []); api.clearTeams(); },
      // the announcement: item = id of a programme item (config.js); every guest's phone with the page open shows it
      announce: function (item) { item = String(item || ''); if (item) setAn('a' + rid(), item); },
      clearAnnounce: function () { if (S.an.id) setAn('', ''); },
      pickInfo: function () {
        var all = Object.keys(S.db.seen), seen = S.pick.w.filter(function (id) { return S.pickSeen[id]; }).length;
        return { on: !!S.pick.id, n: S.pick.w.length, seen: seen, all: all.length, left: all.filter(function (id) { return !picked[id]; }).length };
      },
      // the polls of this round, oldest first — those somebody voted in (the organizer: "a poll that was not done does not go
      // into the overall results"); withEmpty: all of them
      allPolls: function (withEmpty) {
        return Object.keys(S.ph).map(function (k) { return S.ph[k]; }).filter(function (p) { return withEmpty || p.total > 0; }).sort(function (a, b) { return a.at - b.at; });
      },
      pastPolls: function () {
        var cur = S.now && S.now.k === 'poll' ? S.now.id : '';
        return Object.keys(S.ph).filter(function (k) { return k !== cur; }).map(function (k) { return S.ph[k]; }).sort(function (a, b) { return b.at - a.at; });
      },
      questions: function () {                         // current round, newest first
        return Object.keys(S.qs).filter(function (id) { return !S.done[id] && S.qs[id].g === S.db.round; })
          .sort(function (a, b) { return S.qs[b].t - S.qs[a].t; }).map(function (id) { return { id: id, q: S.qs[id].q, t: S.qs[id].t, to: S.qs[id].to || '' }; });
      }
    };
    setInterval(changed, 2000);                         // status and "2 min ago" stay right
    // the screen page says "I am on" every 8 s, so the host panel can show whether the screen is running
    if (opt.screen) { var beat = function () { pub(B + '/scr', window.TAS3D_BUILD || '1', {}); }; setInterval(beat, 8000); setTimeout(beat, 1500); }
    return api;
  };

})();
