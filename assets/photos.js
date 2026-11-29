// TAS3D 2026 — the photo feed, shared by the guests' page, the host panel and the screen.
// The store is a Google Apps Script web app in the organizer's account (tools/photos-apps-script/); its address is
// config.js → photos.url. Rules: anyone adds, nobody removes from a phone; the organizer tidies the Drive folder himself.
// window.TasPhotos = { on, list, add, hide, thumb, shrink, roleName }
(function () {
  'use strict';
  var C = window.TAS3D_CHECKIN || {}, URL_ = (C.photos && C.photos.url) || '';
  var ID = /^[A-Za-z0-9_-]{20,80}$/;
  function get(q) {
    return fetch(URL_ + '?' + q, { cache: 'no-store' }).then(function (r) { return r.json(); });
  }
  function post(o) {
    // text/plain: the browser sends it without a preflight, which the Apps Script web app does not answer
    return fetch(URL_, { method: 'POST', body: JSON.stringify(o), headers: { 'Content-Type': 'text/plain;charset=utf-8' } }).then(function (r) { return r.json(); });
  }
  // the picture itself comes from Drive, at the width asked for (200 … 1600); works for a file shared "anyone with the link"
  // (config.js → photos.thumb = 'http://…/{id}/{w}' swaps the source, for a test stand without Google)
  function thumb(id, w) { var t = C.photos && C.photos.thumb; return t ? t.replace('{id}', encodeURIComponent(id)).replace('{w}', w || 400) : 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w' + (w || 400); }
  // a photo from the phone → JPEG no larger than `max` px on the long side (the camera gives 12 MP; 1600 px is ~250 KB)
  function shrink(file, max, q) {
    max = max || 1600; q = q || 0.82;
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, max / Math.max(w, h));
        var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', q));
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('not a picture')); };
      img.src = url;
    });
  }
  function roleName(r) { var rs = C.roles || []; for (var i = 0; i < rs.length; i++) if (rs[i][0] === r) return rs[i][1]; return ''; }
  window.TasPhotos = {
    on: !!URL_,
    list: function () { return get('a=list').then(function (d) { return (d && d.ok && d.items || []).filter(function (p) { return ID.test(p.id); }); }); },
    add: function (dataUrl, role) { return post({ a: 'add', r: role || 'vis', d: dataUrl }); },
    // the file itself, as Drive gives it ("Save" in the viewer: the phone offers to keep it)
    download: function (id) { return 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(id); },
    thumb: thumb, shrink: shrink, roleName: roleName, idOk: function (s) { return ID.test(String(s || '')); }
  };
})();
