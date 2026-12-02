// The same renderer is used by the screen and by standalone HTML packages.
(() => {
  'use strict';
  const slides = window.D5_SLIDES, stage = document.getElementById('stage');
  const embedded = !!window.D5_EMBEDDED, asset = p => (window.D5_ASSETS || {})[p] || p;
  const panes = new Map();
  let index = -1, active = !embedded, muted = true, controlsTimer, warmTimer;
  // Own these rules in the runtime too: a previously copied package may have old CSS.
  const style = document.createElement('style');
  style.textContent = '#stage .deck-slide{position:absolute;inset:0;visibility:hidden;pointer-events:none}' +
    '#stage .deck-slide.is-current{visibility:visible;pointer-events:auto}' +
    '#stage .deck-slide>img{position:absolute;inset:0;width:100%;height:100%}' +
    '#stage .media{position:absolute;overflow:hidden}' +
    '#stage .media video,#stage .media canvas{position:absolute;max-width:none;object-fit:fill}' +
    '#stage .media canvas{pointer-events:none}';
  document.head.append(style);

  function current() { return panes.get(index); }
  function state() {
    const records = current()?.records || [];
    return { type: 'tas3d:state', index, count: slides.length, media: {
      present: !!records.length,
      playing: active && records.some(r => !r.video.paused && !r.video.ended),
      ended: !!records.length && records.every(r => r.video.ended),
      muted: records.every(r => r.video.muted)
    } };
  }
  function report() { if (embedded) parent.postMessage(state(), '*'); }
  function belongs(r) { return active && r.slide === index && r.video.isConnected; }
  function wanted(r) { return belongs(r) && r.want && !r.video.ended; }

  // Keep a decoded frame in a canvas. Pausing, seeking or a browser compositor
  // losing its video surface must not erase the picture on the projector.
  function draw(r) {
    const v = r.video;
    if (v.readyState < 2 || !v.videoWidth || v.seeking) return;
    const w = v.videoWidth, h = v.videoHeight;
    if (r.canvas.width !== w || r.canvas.height !== h) { r.canvas.width = w; r.canvas.height = h; }
    try {
      r.context.drawImage(v, 0, 0, w, h);
      r.canvas.hidden = false;
      if (!r.firstFrame && v.currentTime < 0.25) {
        r.firstFrame = document.createElement('canvas');
        r.firstFrame.width = w; r.firstFrame.height = h;
        r.firstFrame.getContext('2d').drawImage(r.canvas, 0, 0);
      }
    } catch (_) { /* Preserve the previous frame while the decoder is seeking. */ }
  }
  function stopFrames(r) {
    if (!r.frame) return;
    if (r.video.cancelVideoFrameCallback) r.video.cancelVideoFrameCallback(r.frame);
    else cancelAnimationFrame(r.frame);
    r.frame = 0;
  }
  function frames(r) {
    if (r.frame || !wanted(r)) return;
    const next = () => {
      r.frame = 0;
      if (!wanted(r)) return;
      draw(r); frames(r);
    };
    r.frame = r.video.requestVideoFrameCallback ? r.video.requestVideoFrameCallback(next) : requestAnimationFrame(next);
  }
  function stop(r) {
    r.want = false; ++r.epoch; r.pending = null;
    clearTimeout(r.retryTimer); r.retryTimer = null;
    if (r.cancelRecovery) r.cancelRecovery();
    stopFrames(r); r.video.pause();
  }
  function start(r) {
    const v = r.video;
    if (!wanted(r) || r.pending) return;
    frames(r);
    if (!v.paused) return;
    const epoch = r.epoch;
    r.progressAt = performance.now();
    const pending = v.play(); r.pending = pending;
    pending.catch(error => {
      // pause()/navigation can reject an earlier play() much later. That old
      // promise must never start a hidden clip or change the new slide's sound.
      if (r.epoch !== epoch || !wanted(r)) return;
      if (error.name === 'NotAllowedError' && !v.muted) {
        muted = true; v.muted = true;
        if (embedded) parent.postMessage({ type: 'tas3d:soundblocked' }, '*');
        r.retryTimer = setTimeout(() => { if (r.epoch === epoch) start(r); }, 0);
      } else if (error.name === 'AbortError') {
        r.retryTimer = setTimeout(() => { if (r.epoch === epoch) start(r); }, 120);
      } else if (error.name !== 'NotAllowedError') {
        r.retryTimer = setTimeout(() => { if (r.epoch === epoch) recover(r); }, 200);
      }
      report();
    }).finally(() => { if (r.pending === pending) r.pending = null; });
  }
  function recover(r) {
    if (!wanted(r) || r.recoveries >= 2 || r.reloading) return;
    const v = r.video, time = v.currentTime, epoch = r.epoch;
    r.reloading = true; ++r.recoveries;
    r.progressAt = performance.now();
    let timeout;
    const cancel = () => {
      clearTimeout(timeout);
      v.removeEventListener('loadedmetadata', resume);
      v.removeEventListener('error', failed);
      if (r.cancelRecovery === cancel) { r.cancelRecovery = null; r.reloading = false; }
    };
    const resume = () => {
      if (r.epoch !== epoch || r.cancelRecovery !== cancel || !wanted(r)) { cancel(); return; }
      cancel();
      if (Number.isFinite(time) && time > 0 && time < v.duration) v.currentTime = time;
      start(r);
    };
    const failed = () => {
      if (r.epoch !== epoch || r.cancelRecovery !== cancel) { cancel(); return; }
      cancel();
      r.retryTimer = setTimeout(() => { if (r.epoch === epoch) recover(r); }, 1000);
    };
    r.cancelRecovery = cancel;
    v.addEventListener('loadedmetadata', resume, { once: true });
    v.addEventListener('error', failed, { once: true });
    timeout = setTimeout(failed, 6000);
    // The canvas stays visible through a decoder restart; no black flash.
    r.pending = null; v.load();
  }

  function makePane(n) {
    if (panes.has(n)) return panes.get(n);
    const s = slides[n], el = document.createElement('section');
    el.className = 'deck-slide'; el.dataset.index = n; el.setAttribute('aria-hidden', 'true');
    const im = new Image(); im.src = asset(s.image); im.alt = s.title || `Slide ${n + 1}`;
    im.decoding = 'async'; el.append(im);
    const pane = { el, records: [] }; panes.set(n, pane);
    for (const m of s.media || []) {
      const wrap = document.createElement('div'); wrap.className = 'media';
      const [x, y, w, h] = m.rect;
      Object.assign(wrap.style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' });
      const v = document.createElement('video');
      v.preload = 'auto'; v.playsInline = true; v.muted = true; v.loop = !!m.loop;
      const canvas = document.createElement('canvas'); canvas.hidden = true;
      const c = m.crop || {}, l = c.l || 0, r = c.r || 0, t = c.t || 0, b = c.b || 0;
      const geometry = { width: 100 / (1 - l - r) + '%', height: 100 / (1 - t - b) + '%',
        left: -100 * l / (1 - l - r) + '%', top: -100 * t / (1 - t - b) + '%' };
      Object.assign(v.style, geometry); Object.assign(canvas.style, geometry);
      const record = { slide: n, video: v, canvas, context: canvas.getContext('2d', { alpha: false }),
        want: false, epoch: 0, frame: 0, recoveries: 0, progressAt: performance.now(), lastTime: 0 };
      pane.records.push(record);
      v.addEventListener('loadeddata', () => { draw(record); if (wanted(record)) start(record); });
      v.addEventListener('seeked', () => { draw(record); if (wanted(record)) start(record); });
      v.addEventListener('playing', () => { record.progressAt = performance.now(); draw(record); frames(record); report(); });
      v.addEventListener('timeupdate', () => {
        if (v.currentTime !== record.lastTime) { record.lastTime = v.currentTime; record.progressAt = performance.now(); }
      });
      v.addEventListener('pause', () => {
        report();
        const epoch = record.epoch;
        if (wanted(record)) record.retryTimer = setTimeout(() => { if (record.epoch === epoch) start(record); }, 120);
      });
      v.addEventListener('ended', () => { draw(record); record.want = false; stopFrames(record); report(); });
      v.addEventListener('error', () => { report(); recover(record); });
      v.src = asset(m.src);
      wrap.append(v, canvas); el.append(wrap);
    }
    stage.append(el);
    return pane;
  }
  function warm() {
    // Start only nearby decoders. Loading every video at once competes with
    // the clip currently on the projector, especially on smaller computers.
    for (const n of [index + 1, index + 2, index - 1]) if (n >= 0 && n < slides.length) makePane(n);
    // Video panes stay attached for their entire lifetime. Keep only nearby
    // still images mounted, so a long deck does not retain hundreds of bitmaps.
    for (const [n, pane] of panes) if (!pane.records.length && Math.abs(n - index) > 2) { pane.el.remove(); panes.delete(n); }
  }
  function playback() {
    const pane = current();
    if (!pane) return;
    for (const r of pane.records) {
      r.video.muted = muted;
      if (active) { r.want = !r.video.ended; start(r); }
      else stop(r);
    }
    report();
  }
  function go(n) {
    if (!Number.isInteger(n)) return;
    n = Math.max(0, Math.min(slides.length - 1, n));
    if (n === index) return;
    const old = current();
    if (old) { old.records.forEach(stop); old.el.classList.remove('is-current'); old.el.setAttribute('aria-hidden', 'true'); }
    index = n;
    const pane = makePane(n);
    for (const r of pane.records) {
      ++r.epoch; r.recoveries = 0; r.reloading = false;
      r.video.muted = muted;
      if (r.firstFrame) { r.context.drawImage(r.firstFrame, 0, 0); r.canvas.hidden = false; }
      if (r.video.readyState >= 1 && r.video.currentTime !== 0) r.video.currentTime = 0;
    }
    pane.el.classList.add('is-current'); pane.el.setAttribute('aria-hidden', 'false');
    document.getElementById('count').textContent = `${n + 1} / ${slides.length}`;
    document.getElementById('prev').disabled = n === 0;
    document.getElementById('next').disabled = n === slides.length - 1;
    if (!embedded) { try { history.replaceState(null, '', '#' + (n + 1)); } catch (_) {} }
    playback(); clearTimeout(warmTimer); warmTimer = setTimeout(warm, 80);
  }
  function step(n) { if (embedded) parent.postMessage({ type: 'tas3d:key', delta: n }, '*'); else go(index + n); }
  function fullscreen() {
    if (embedded) { parent.postMessage({ type: 'tas3d:fullscreen' }, '*'); return; }
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }
  document.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.target.closest('input,textarea,select')) return;
    if (!['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'ArrowLeft', 'ArrowUp', 'PageUp', 'Home', 'End', 'f', 'F', 'F5'].includes(e.key)) return;
    e.preventDefault(); if (e.repeat) return;
    if (['f', 'F', 'F5'].includes(e.key)) fullscreen();
    else if (e.key === 'Home' || e.key === 'End') {
      const n = e.key === 'Home' ? 0 : slides.length - 1;
      if (embedded) parent.postMessage({ type: 'tas3d:go', index: n }, '*'); else go(n);
    } else step(['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key) ? -1 : 1);
  });
  document.getElementById('prev').onclick = () => step(-1);
  document.getElementById('next').onclick = () => step(1);
  document.getElementById('full').onclick = fullscreen;
  document.getElementById('sound').onclick = () => {
    muted = !muted; document.getElementById('sound').textContent = muted ? 'Sound off' : 'Sound on'; playback();
  };
  document.addEventListener('mousemove', () => {
    document.body.classList.add('controls'); clearTimeout(controlsTimer);
    controlsTimer = setTimeout(() => document.body.classList.remove('controls'), 1800);
  });
  // A foreground/interaction event is also a chance to resume a browser-paused clip.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) playback(); });
  document.addEventListener('pointerdown', () => { if (active) playback(); });
  window.addEventListener('message', e => {
    if (!embedded || e.source !== parent || !e.data) return;
    const d = e.data;
    if (d.type === 'tas3d:show') {
      active = !!d.active; muted = d.muted !== false;
      if (d.index !== index) go(d.index); else playback();
    } else if (d.type === 'tas3d:active') { active = !!d.active; muted = d.muted !== false; playback(); }
    else if (d.type === 'tas3d:go') go(d.index);
    else if (d.type === 'tas3d:next') go(index + 1);
    else if (d.type === 'tas3d:prev') go(index - 1);
  });
  const monitor = setInterval(() => {
    if (!active) return;
    for (const r of current()?.records || []) {
      if (!wanted(r)) continue;
      if (r.video.paused) start(r);
      else if (!document.hidden && performance.now() - r.progressAt > 6000) recover(r);
    }
    report();
  }, 1000);
  window.addEventListener('pagehide', () => { active = false; clearInterval(monitor); clearTimeout(warmTimer); panes.forEach(p => p.records.forEach(stop)); }, { once: true });
  window.TasPresentation = { next: () => step(1), prev: () => step(-1), go, state };
  if (embedded) document.body.classList.add('embedded');
  go(Number.isInteger(window.D5_START) ? window.D5_START : Math.max(0, (parseInt(location.hash.slice(1), 10) || 1) - 1));
})();
