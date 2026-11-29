// TAS3D 2026 — the photo feed, shared by the guests' page, the host panel and the screen.
// The store is a Google Apps Script web app in the organizer's account (tools/photos-apps-script/); its address is
// config.js → photos.url. Rules: anyone adds, nobody removes from a phone; the organizer tidies the Drive folder himself.
// window.TasPhotos = { on, list, add, show, blob, download, shrink, roleName, idOk }
(function () {
  'use strict';
  var C = window.TAS3D_CHECKIN || {}, P = C.photos || {}, URL_ = P.url || '';
  var ID = /^[A-Za-z0-9_-]{20,80}$/;
  function wait(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }
  // a request that gives up after `ms` (a phone on a weak network must not stay on "Sending…" for ever)
  function req(url, o, ms) {
    var ac = window.AbortController ? new AbortController() : null, t = null;
    if (ac) { o.signal = ac.signal; t = setTimeout(function () { ac.abort(); }, ms); }
    return fetch(url, o).then(function (r) { return r.json(); })
      .then(function (d) { clearTimeout(t); return d; }, function (e) { clearTimeout(t); throw new Error(e && e.name === 'AbortError' ? 'timeout' : 'network'); });
  }
  // the pictures: Google's image server first (faster, and it lets the page take the file for "Save"), Drive's own
  // thumbnail address if that fails. Both work for a file shared "anyone with the link".
  // (config.js → photos.thumb / photos.alt = 'http://…/{id}/{w}' swap the sources, for a test stand without Google)
  function fill(t, id, w) { return t.replace('{id}', encodeURIComponent(id)).replace('{w}', w); }
  function thumb(id, w) { return P.thumb ? fill(P.thumb, id, w) : 'https://lh3.googleusercontent.com/d/' + encodeURIComponent(id) + '=w' + w; }
  function alt(id, w) { return P.alt ? fill(P.alt, id, w) : 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w' + w; }
  // put photo `id` into <img>; `cors`: load it so the page may read it (the viewer's Save); onfail: neither address worked
  function show(img, id, w, cors, onfail) {
    var step = 0;
    img.onerror = function () {
      step++;
      if (step === 1) { img.removeAttribute('crossorigin'); img.src = alt(id, w); }   // Drive's thumbnails do not allow reading
      else { img.onerror = null; if (onfail) onfail(); }
    };
    if (cors) img.crossOrigin = 'anonymous'; else img.removeAttribute('crossorigin');
    img.src = thumb(id, w);
  }
  function blob(id) {
    return fetch(thumb(id, 1600), { mode: 'cors' }).then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.blob(); });
  }
  function nonce() {
    var a = new Uint8Array(10), s = '';
    (window.crypto || window.msCrypto).getRandomValues(a);
    for (var i = 0; i < a.length; i++) s += (a[i] % 36).toString(36);
    return s;
  }
  // one photo up; if the network or Google fails, the same photo once more after a few seconds. The nonce makes that
  // safe: if the first one did arrive, the script answers with the same id and keeps one file.
  function add(dataUrl, role) {
    var body = JSON.stringify({ a: 'add', r: role || 'vis', n: nonce(), d: dataUrl });
    function once() { return req(URL_, { method: 'POST', body: body, headers: { 'Content-Type': 'text/plain;charset=utf-8' } }, 90000); }
    function busy(r) { return !r || (!r.ok && (r.err === 'busy' || !r.err)); }
    return once().then(function (r) { return busy(r) ? Promise.reject(new Error('busy')) : r; })
      .catch(function (e) {
        if (!/^(busy|timeout|network)$/.test(e.message)) throw e;
        return wait(2500 + Math.random() * 2500).then(once);
      })
      .then(function (r) { if (!r || !r.ok) throw new Error((r && r.err) || 'busy'); return r; });
  }
  // a photo from the phone → JPEG no larger than `max` px on the long side (the camera gives 12 MP; 1600 px is ~250 KB)
  function shrink(file, max, q) {
    max = max || 1600; q = q || 0.82;
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        try {
          var w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, max / Math.max(w, h));
          if (!w || !h) throw new Error('empty');
          var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
          var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);   // a PNG with transparency: white, not black
          g.drawImage(img, 0, 0, c.width, c.height);
          var d = c.toDataURL('image/jpeg', q);
          if (d.indexOf('data:image/jpeg') !== 0) throw new Error('no jpeg');
          res(d);
        } catch (e) { rej(new Error('not a picture')); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('not a picture')); };
      img.src = url;
    });
  }
  function roleName(r) { var rs = C.roles || []; for (var i = 0; i < rs.length; i++) if (rs[i][0] === r) return rs[i][1]; return ''; }
  window.TasPhotos = {
    on: !!URL_,
    // the newest first; a refusal (rejects) leaves the caller's old list in place — an error must not empty the feed
    list: function () {
      return req(URL_ + '?a=list', { cache: 'no-store' }, 20000).then(function (d) {
        if (!d || !d.ok || !Array.isArray(d.items)) throw new Error('busy');
        return d.items.filter(function (p) { return p && ID.test(p.id); })
          .map(function (p) { return { id: p.id, t: +p.t || 0, r: String(p.r || '').slice(0, 8) }; });
      });
    },
    add: add, show: show, blob: blob, thumb: thumb, shrink: shrink, roleName: roleName,
    // the file itself, as Drive gives it (the viewer's Save where the phone cannot share a file)
    download: function (id) { return 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(id); },
    idOk: function (s) { return ID.test(String(s || '')); }
  };
})();
