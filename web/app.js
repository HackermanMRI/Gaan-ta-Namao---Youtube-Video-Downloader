/*
 * Gaan ta Namao UI controller.
 *
 * Talks to Python through window.pywebview.api (see main.py: Api) and receives
 * progress/status events through window.gtn.emit(). All text that came from YouTube
 * or Python is written with textContent, never innerHTML.
 */
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const body = document.body;

  const ui = {
    search: $('#search'), url: $('#url'), check: $('#check-btn'),
    video: $('#video'), thumb: $('#thumb'), duration: $('#duration'),
    author: $('#author'), title: $('#title'), status: $('#status'),
    ambient: $('#ambient-img'), aurora: $('#aurora'), fx: $('#fx'),
    dock: $('#dock'), kind: $('#kind'), segThumb: $('#kind .seg-thumb'),
    formats: $('#formats'), formatHint: $('#format-hint'), qualities: $('#qualities'),
    folderBtn: $('#folder-btn'), folderName: $('#folder-name'),
    action: $('#action'), download: $('#download-btn'), cancel: $('#cancel-btn'),
    progress: $('#progress'), progressLabel: $('#progress-label'), progressValue: $('#progress-value'),
    liquid: $('#liquid'), doneFile: $('#done-file'), reveal: $('#reveal-btn'), again: $('#again-btn'),
    settingsBtn: $('#settings-btn'), settings: $('#settings'),
    prefMotion: $('#pref-motion'), prefTransparency: $('#pref-transparency'),
    version: $('#version'), toasts: $('#toasts'),
  };

  const FORMATS = {
    video: [
      { id: 'mp4', label: 'MP4', tag: 'Best', hint: 'Plays everywhere: phones, TVs, editors.' },
      { id: 'mkv', label: 'MKV', hint: 'Keeps the original streams untouched.' },
      { id: 'mov', label: 'MOV', hint: 'For Apple devices and Final Cut.' },
      { id: 'avi', label: 'AVI', hint: 'For older players. Larger files.' },
    ],
    audio: [
      { id: 'mp3', label: 'MP3', tag: 'Best', hint: 'Works in every music player.' },
      { id: 'm4a', label: 'M4A', hint: 'Original AAC audio, no quality loss.' },
      { id: 'wav', label: 'WAV', hint: 'Uncompressed, for editing. Very large.' },
      { id: 'aac', label: 'AAC', hint: 'Raw AAC stream, no quality loss.' },
    ],
  };
  const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

  const state = {
    api: null,
    phase: 'empty', // empty | loading | ready
    busy: false, // a download is running
    kind: 'video',
    format: { video: 'mp4', audio: 'mp3' },
    quality: { video: 'Default', audio: 'Default' },
    info: null,
    reduceMotion: false,
    reduceTransparency: false,
    prefs: { reduce_motion: false, reduce_transparency: false },
  };

  const osReducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const osReducedTransparency = matchMedia('(prefers-reduced-transparency: reduce)');

  // ---------------------------------------------------------------- helpers

  function isYouTubeUrl(text) {
    try {
      const u = new URL(text.trim());
      return (u.protocol === 'https:' || u.protocol === 'http:') && YT_HOSTS.has(u.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  function formatDuration(total) {
    if (!total) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  function folderLabel(path) {
    const parts = String(path).split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || path;
  }

  /** WAAPI wrapper that respects reduced motion (keeps only a short opacity change). */
  function animate(node, keyframes, options) {
    if (state.reduceMotion) {
      const opacityOnly = keyframes.map((k) => ('opacity' in k ? { opacity: k.opacity } : {}));
      const hasOpacity = keyframes.some((k) => 'opacity' in k);
      return node.animate(hasOpacity ? opacityOnly : [{}, {}], { ...options, duration: hasOpacity ? 120 : 0, delay: 0 });
    }
    return node.animate(keyframes, options);
  }

  async function call(method, ...args) {
    try {
      return await state.api[method](...args);
    } catch (err) {
      console.error(method, err);
      return { ok: false, error: 'Something went wrong. Please try again.' };
    }
  }

  // ---------------------------------------------------------------- motion prefs

  function applyPrefs() {
    state.reduceMotion = osReducedMotion.matches || state.prefs.reduce_motion;
    state.reduceTransparency = osReducedTransparency.matches || state.prefs.reduce_transparency;
    body.classList.toggle('reduce-motion', state.reduceMotion);
    body.classList.toggle('reduce-transparency', state.reduceTransparency);
    Spring.setInstant(state.reduceMotion);
    Glass.setLensEnabled(!state.reduceTransparency);
    fx.setEnabled(!state.reduceMotion);
    ui.prefMotion.checked = state.prefs.reduce_motion;
    ui.prefTransparency.checked = state.prefs.reduce_transparency;
  }
  osReducedMotion.addEventListener('change', applyPrefs);
  osReducedTransparency.addEventListener('change', applyPrefs);

  // ---------------------------------------------------------------- particles (content layer)

  const fx = (() => {
    const ctx = ui.fx.getContext('2d');
    let w = 0, h = 0, dpr = 1, raf = 0, enabled = true, last = 0;
    const motes = [];
    const sparks = [];
    const palette = ['#2ee6f5', '#6d8bff', '#a974ff', '#8cf08a', '#ffffff'];

    function resize() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = ui.fx.clientWidth; h = ui.fx.clientHeight;
      ui.fx.width = Math.round(w * dpr); ui.fx.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function seed() {
      motes.length = 0;
      for (let i = 0; i < 34; i++) {
        motes.push({
          x: Math.random() * w, y: Math.random() * h,
          r: 0.6 + Math.random() * 1.8,
          vy: -(4 + Math.random() * 10), vx: (Math.random() - 0.5) * 4,
          a: 0.15 + Math.random() * 0.45, phase: Math.random() * Math.PI * 2,
        });
      }
    }
    function frame(now) {
      const dt = Math.min(0.05, (now - last) / 1000 || 0);
      last = now;
      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';
      for (const m of motes) {
        m.phase += dt;
        m.x += (m.vx + Math.sin(m.phase * 0.7) * 3) * dt;
        m.y += m.vy * dt;
        if (m.y < -10) { m.y = h + 10; m.x = Math.random() * w; }
        ctx.globalAlpha = m.a * (0.6 + 0.4 * Math.sin(m.phase * 1.3));
        ctx.fillStyle = '#cfe6ff';
        ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2); ctx.fill();
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.life -= dt;
        if (s.life <= 0) { sparks.splice(i, 1); continue; }
        s.vx *= 0.985; s.vy = s.vy * 0.985 + 260 * dt;
        s.x += s.vx * dt; s.y += s.vy * dt;
        const k = s.life / s.max;
        ctx.globalAlpha = k;
        ctx.fillStyle = s.color;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r * (0.4 + k), 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      raf = enabled && !document.hidden ? requestAnimationFrame(frame) : 0;
    }
    function start() { if (!raf && enabled && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } }
    function stop() { cancelAnimationFrame(raf); raf = 0; ctx.clearRect(0, 0, w, h); }

    resize(); seed();
    window.addEventListener('resize', () => { resize(); seed(); });
    document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));

    return {
      setEnabled(on) { enabled = on; on ? start() : stop(); },
      burst(x, y) {
        if (!enabled) return;
        for (let i = 0; i < 70; i++) {
          const a = Math.random() * Math.PI * 2;
          const v = 160 + Math.random() * 420;
          const life = 0.7 + Math.random() * 0.8;
          sparks.push({
            x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 180,
            r: 1.5 + Math.random() * 2.8, life, max: life,
            color: palette[(Math.random() * palette.length) | 0],
          });
        }
        start();
      },
    };
  })();

  // ---------------------------------------------------------------- aurora parallax + ambient colour

  const parallax = {
    x: new Spring(0, { stiffness: 40, damping: 14, onUpdate: (v) => ui.aurora.style.setProperty('--px', `${v}px`) }),
    y: new Spring(0, { stiffness: 40, damping: 14, onUpdate: (v) => ui.aurora.style.setProperty('--py', `${v}px`) }),
  };
  window.addEventListener('pointermove', (e) => {
    if (state.reduceMotion) return;
    parallax.x.to((e.clientX / innerWidth - 0.5) * -40);
    parallax.y.to((e.clientY / innerHeight - 0.5) * -30);
  }, { passive: true });

  /** Pulls four vivid colours out of the thumbnail and feeds them to the aurora. */
  function tintFromImage(img) {
    try {
      const c = document.createElement('canvas');
      c.width = 32; c.height = 18;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, 32, 18);
      const { data } = ctx.getImageData(0, 0, 32, 18);
      const light = matchMedia('(prefers-color-scheme: light)').matches;
      const quads = [[0, 0], [16, 0], [0, 9], [16, 9]].map(([qx, qy]) => {
        let best = null;
        for (let y = qy; y < qy + 9; y++) {
          for (let x = qx; x < qx + 16; x++) {
            const i = (y * 32 + x) * 4;
            const [hh, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
            const score = s * (1 - Math.abs(l - 0.5) * 1.4);
            if (!best || score > best.score) best = { score, hh, s };
          }
        }
        const sat = Math.min(100, 55 + best.s * 50);
        return `hsl(${Math.round(best.hh)} ${Math.round(sat)}% ${light ? 72 : 52}%)`;
      });
      quads.forEach((col, i) => document.documentElement.style.setProperty(`--amb-${i + 1}`, col));
    } catch (err) {
      console.warn('Could not sample thumbnail colours', err);
    }
  }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h * 60, s, l];
  }

  // ---------------------------------------------------------------- FLIP layout transitions

  /** Records positions, runs mutate(), then springs every element from its old place to its new one. */
  function flip(elements, mutate) {
    const before = elements.map((n) => n.getBoundingClientRect());
    mutate();
    elements.forEach((node, i) => {
      const after = node.getBoundingClientRect();
      const dx = before[i].left - after.left;
      const dy = before[i].top - after.top;
      if (!dx && !dy) return;
      let x = dx, y = dy;
      const render = () => { node.style.transform = x || y ? `translate3d(${x}px, ${y}px, 0)` : ''; };
      const sx = new Spring(dx, { stiffness: 170, damping: 20, onUpdate: (v) => { x = v; render(); } });
      const sy = new Spring(dy, { stiffness: 170, damping: 20, onUpdate: (v) => { y = v; render(); } });
      render();
      sx.to(0); sy.to(0);
    });
  }

  function setPhase(phase) {
    if (state.phase === phase) return;
    const layoutChanges = (state.phase === 'empty') !== (phase === 'empty');
    state.phase = phase;
    if (layoutChanges) {
      flip([ui.search], () => { body.dataset.state = phase; });
    } else {
      body.dataset.state = phase;
    }
  }

  // ---------------------------------------------------------------- segmented control

  const segButtons = [...ui.kind.querySelectorAll('button')];
  const seg = { x: 0, w: 0 };
  const segX = new Spring(0, {
    stiffness: 300, damping: 26,
    onUpdate: (v, vel) => { seg.x = v; seg.vel = vel; renderSeg(); },
  });
  const segW = new Spring(0, { stiffness: 300, damping: 26, onUpdate: (v) => { seg.w = v; renderSeg(); } });
  function renderSeg() {
    // Liquid stretch: the thumb elongates with its speed, like a drop being dragged.
    const stretch = Math.min(40, Math.abs(seg.vel || 0) * 0.04);
    ui.segThumb.style.width = `${seg.w + stretch}px`;
    // Moving left, grow towards the left so the leading edge leads.
    ui.segThumb.style.transform = `translateX(${seg.x - ((seg.vel || 0) < 0 ? stretch : 0)}px)`;
  }
  function moveSegThumb(immediate) {
    const btn = segButtons.find((b) => b.dataset.value === state.kind);
    const x = btn.offsetLeft;
    const w = btn.offsetWidth;
    if (immediate) { segX.set(x); segW.set(w); } else { segX.to(x); segW.to(w); }
  }

  function selectKind(kind, focus) {
    if (state.busy || kind === state.kind) return;
    state.kind = kind;
    segButtons.forEach((b) => {
      const on = b.dataset.value === kind;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    moveSegThumb(false);
    renderOptions(true);
  }
  segButtons.forEach((b) => b.addEventListener('click', () => selectKind(b.dataset.value, false)));
  ui.kind.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    selectKind(state.kind === 'video' ? 'audio' : 'video', true);
  });

  // ---------------------------------------------------------------- chips

  function chipGroup(container, items, selected, onSelect, animateIn) {
    container.replaceChildren();
    const buttons = items.map((item, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.setAttribute('role', 'radio');
      b.dataset.value = item.value;
      b.append(document.createTextNode(item.label));
      if (item.tag) {
        const t = document.createElement('span');
        t.className = 'tag';
        t.textContent = item.tag;
        b.append(t);
      }
      const on = item.value === selected;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.disabled = state.busy;
      b.addEventListener('click', () => onSelect(item.value));
      container.append(b);
      if (animateIn) {
        animate(b, [
          { opacity: 0, transform: 'translateY(10px) scale(0.92)', filter: 'blur(4px)' },
          { opacity: 1, transform: 'none', filter: 'blur(0)' },
        ], { duration: 420, delay: i * 40, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
      }
      return b;
    });
    container.onkeydown = (e) => {
      const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      if (!(e.key in keys)) return;
      e.preventDefault();
      const idx = buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true');
      const next = buttons[(idx + keys[e.key] + buttons.length) % buttons.length];
      onSelect(next.dataset.value);
      container.querySelector(`[data-value="${CSS.escape(next.dataset.value)}"]`).focus();
    };
  }

  function markChecked(container, value) {
    for (const b of container.querySelectorAll('.chip')) {
      const on = b.dataset.value === value;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  }

  function renderOptions(animateIn) {
    const kind = state.kind;
    const formats = FORMATS[kind];
    chipGroup(ui.formats, formats.map((f) => ({ value: f.id, label: f.label, tag: f.tag })), state.format[kind], (v) => {
      state.format[kind] = v;
      markChecked(ui.formats, v);
      updateFormatHint();
    }, animateIn);
    updateFormatHint();

    const list = (kind === 'video' ? state.info?.resolutions : state.info?.bitrates) || [];
    if (state.quality[kind] !== 'Default' && !list.includes(state.quality[kind])) state.quality[kind] = 'Default';
    const items = [{ value: 'Default', label: 'Best available' }].concat(list.map((q) => ({
      value: q,
      label: q.replace('kbps', ' kbps'),
      tag: kind === 'video' ? resolutionTag(q) : '',
    })));
    chipGroup(ui.qualities, items, state.quality[kind], (v) => {
      state.quality[kind] = v;
      markChecked(ui.qualities, v);
    }, animateIn);
  }

  function resolutionTag(res) {
    const n = parseInt(res, 10);
    if (n >= 2160) return '4K';
    if (n >= 1440) return '2K';
    if (n >= 720) return 'HD';
    return '';
  }

  function updateFormatHint() {
    const f = FORMATS[state.kind].find((x) => x.id === state.format[state.kind]);
    ui.formatHint.textContent = f ? f.hint : '';
  }

  // ---------------------------------------------------------------- toasts

  const ICONS = {
    error: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 7.5v5.5M12 16.5v.01"/></svg>',
    ok: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="m8 12.5 2.8 2.8L16.5 9.5"/></svg>',
  };
  function toast(text, kind = 'ok', ms = 4200) {
    const node = document.createElement('div');
    node.className = `glass toast ${kind}`;
    node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    node.innerHTML = ICONS[kind]; // static markup only
    const span = document.createElement('span');
    span.textContent = text;
    node.append(span);
    ui.toasts.append(node);
    animate(node, [
      { opacity: 0, transform: 'translateY(-24px) scale(0.9)', filter: 'blur(6px)' },
      { opacity: 1, transform: 'translateY(3px) scale(1.01)', filter: 'blur(0)', offset: 0.7 },
      { opacity: 1, transform: 'none', filter: 'blur(0)' },
    ], { duration: 520, easing: 'cubic-bezier(.22,1,.36,1)' });
    setTimeout(() => {
      const out = animate(node, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-12px) scale(0.96)' }],
        { duration: 220, easing: 'cubic-bezier(.55,0,.75,.1)', fill: 'forwards' });
      out.onfinish = () => node.remove();
    }, ms);
  }

  function shake(node) {
    animate(node, [
      { transform: 'translateX(0)' }, { transform: 'translateX(-10px)' }, { transform: 'translateX(8px)' },
      { transform: 'translateX(-5px)' }, { transform: 'translateX(3px)' }, { transform: 'translateX(0)' },
    ], { duration: 420, easing: 'ease-out', composite: 'add' });
  }

  // ---------------------------------------------------------------- fetch

  async function checkLink() {
    const url = ui.url.value.trim();
    if (state.busy || state.phase === 'loading') return;
    if (!isYouTubeUrl(url)) {
      ui.search.classList.add('invalid');
      shake(ui.search);
      toast(url ? 'That does not look like a YouTube link.' : 'Paste a YouTube link first.', 'error');
      return;
    }
    ui.search.classList.remove('invalid');
    const firstTime = state.phase === 'empty';
    showSkeleton(firstTime);
    setPhase('loading');
    ui.check.disabled = true;

    const res = await call('fetch_info', url);
    ui.check.disabled = false;
    if (!res || !res.ok) {
      // Keep showing the previous video if there was one, otherwise go back to the start.
      if (state.info) {
        setPhase('ready');
        fillVideo(state.info, false);
      } else {
        hideVideo();
        setPhase('empty');
      }
      toast(res?.error || 'Could not read that video.', 'error', 6000);
      shake(ui.search);
      return;
    }
    state.info = res;
    setPhase('ready');
    fillVideo(res, true);
    // A new video starts with the Download button, not the previous file's "Saved" panel.
    setMode('idle');
    progressSpring.set(0);
    showDock();
  }

  function showSkeleton(firstTime) {
    ui.video.hidden = false;
    ui.video.classList.add('skeleton');
    ui.title.removeAttribute('aria-label'); // left over from revealWords
    ui.title.textContent = 'Loading video details';
    ui.author.textContent = 'Channel';
    ui.status.textContent = 'Reading the video…';
    ui.duration.textContent = '';
    if (firstTime) {
      ui.thumb.removeAttribute('src');
      animate(ui.video, [
        { opacity: 0, transform: 'translateY(24px) scale(0.97)', filter: 'blur(10px)' },
        { opacity: 1, transform: 'none', filter: 'blur(0)' },
      ], { duration: 560, delay: 120, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
    }
  }

  function hideVideo() {
    ui.video.hidden = true;
    ui.video.classList.remove('skeleton');
  }

  function fillVideo(info, animateIn) {
    ui.video.classList.remove('skeleton');
    // revealWords may add an aria-label below; a stale one would make screen readers
    // announce the previous title.
    ui.title.removeAttribute('aria-label');
    ui.title.textContent = info.title;
    ui.author.textContent = info.author || 'YouTube';
    ui.duration.textContent = formatDuration(info.length_seconds);
    ui.status.textContent = 'Choose how to save it below.';
    if (info.thumbnail) {
      ui.thumb.src = info.thumbnail;
      ui.ambient.src = info.thumbnail;
      ui.thumb.decode().then(() => tintFromImage(ui.thumb)).catch(() => {});
      body.classList.add('has-ambient');
    } else {
      ui.thumb.removeAttribute('src');
      body.classList.remove('has-ambient');
    }
    if (animateIn) {
      // Thumbnail develops like a print: unblurs and settles while the title rises word by word.
      animate(ui.thumb, [
        { opacity: 0, transform: 'scale(1.12)', filter: 'blur(14px) saturate(0.4)' },
        { opacity: 1, transform: 'none', filter: 'none' },
      ], { duration: 900, easing: 'cubic-bezier(.22,1,.36,1)' });
      revealWords(ui.title, info.title);
      animate(ui.author, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
        { duration: 420, delay: 80, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
    }
  }

  function revealWords(node, text) {
    if (state.reduceMotion) { node.textContent = text; return; }
    node.replaceChildren();
    node.setAttribute('aria-label', text);
    const words = text.split(/(\s+)/);
    let i = 0;
    for (const w of words) {
      if (/^\s+$/.test(w)) { node.append(document.createTextNode(w)); continue; }
      const span = document.createElement('span');
      span.textContent = w;
      span.style.display = 'inline-block';
      span.setAttribute('aria-hidden', 'true');
      node.append(span);
      span.animate([
        { opacity: 0, transform: 'translateY(0.6em) rotate(2deg)', filter: 'blur(6px)' },
        { opacity: 1, transform: 'none', filter: 'blur(0)' },
      ], { duration: 520, delay: 120 + Math.min(i++, 24) * 28, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
    }
  }

  function showDock() {
    const first = ui.dock.hidden;
    ui.dock.hidden = false;
    renderOptions(true);
    moveSegThumb(true);
    if (first) {
      Glass.materialize(ui.dock);
      const rise = new Spring(1, {
        stiffness: 160, damping: 18,
        onUpdate: (v) => {
          ui.dock.style.transform = `translate3d(0, ${v * 110}%, 0) scale(${1 - v * 0.08})`;
          ui.dock.style.opacity = String(Math.max(0, 1 - v * 1.2));
        },
        onRest: () => { ui.dock.style.transform = ''; ui.dock.style.opacity = ''; },
      });
      rise.set(1);
      rise.to(0);
    } else {
      Glass.pulse(ui.dock, 1.5);
    }
  }

  // ---------------------------------------------------------------- download

  const progressSpring = new Spring(0, {
    stiffness: 90, damping: 18, precision: 0.0005,
    onUpdate: (v) => {
      ui.liquid.style.setProperty('--p', Math.max(0, Math.min(1, v)).toFixed(4));
      ui.progressValue.textContent = `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`;
    },
  });

  function setMode(mode) {
    ui.action.dataset.mode = mode;
    state.busy = mode === 'progress';
    const lock = state.busy;
    ui.check.disabled = lock;
    ui.url.readOnly = lock;
    ui.folderBtn.disabled = lock;
    segButtons.forEach((b) => (b.disabled = lock));
    for (const b of ui.dock.querySelectorAll('.chip')) b.disabled = lock;
    ui.cancel.disabled = !lock;
  }

  async function startDownload() {
    if (state.busy || !state.info) return;
    const kind = state.kind;
    // Enter progress mode before asking Python: its worker starts at once and may send
    // 'error' or 'done' before this call resolves, and those events must win. Setting
    // busy first also stops a double click from starting a second request.
    ui.progress.classList.remove('indeterminate');
    progressSpring.set(0);
    ui.progressLabel.textContent = 'Starting…';
    ui.progress.setAttribute('aria-valuenow', '0');
    setMode('progress');
    // Cancel stays off until Python has the download; a cancel sent earlier would be
    // reset by start_download and lost.
    ui.cancel.disabled = true;
    const res = await call('start_download', kind, state.format[kind], state.quality[kind]);
    if (!res.ok) {
      if (ui.action.dataset.mode === 'progress') setMode('idle');
      toast(res.error || 'Could not start the download.', 'error');
      shake(ui.dock);
      return;
    }
    if (ui.action.dataset.mode === 'progress') ui.cancel.disabled = false;
    Glass.pulse(ui.dock, 1.8);
    animate(ui.progress, [
      { transform: 'scaleX(0.6)', opacity: 0 },
      { transform: 'scaleX(1.02)', opacity: 1, offset: 0.7 },
      { transform: 'none', opacity: 1 },
    ], { duration: 520, easing: 'cubic-bezier(.22,1,.36,1)' });
  }

  function onProgress(value) {
    if (value === null || value === undefined) {
      ui.progress.classList.add('indeterminate');
      ui.progress.removeAttribute('aria-valuenow');
      ui.progressValue.textContent = '';
      return;
    }
    ui.progress.classList.remove('indeterminate');
    progressSpring.to(value / 100);
    ui.progress.setAttribute('aria-valuenow', String(Math.round(value)));
  }

  function onStatus(text) {
    ui.progressLabel.textContent = text.replace(/\.\.\.$/, '…');
    ui.status.textContent = text;
  }

  function onDone(file, folder) {
    ui.progress.classList.remove('indeterminate');
    progressSpring.to(1);
    setTimeout(() => {
      setMode('done');
      ui.doneFile.textContent = file;
      ui.status.textContent = `Saved to ${folder}`;
      const r = ui.action.getBoundingClientRect();
      fx.burst(r.left + 28, r.top + r.height / 2);
      Glass.pulse(ui.dock, 2.2);
      animate(ui.action.querySelector('.done'), [
        { transform: 'scale(0.9)', opacity: 0 }, { transform: 'scale(1.03)', opacity: 1, offset: 0.6 }, { transform: 'none', opacity: 1 },
      ], { duration: 560, easing: 'cubic-bezier(.22,1,.36,1)' });
      toast(`Saved “${file}”`, 'ok');
    }, state.reduceMotion ? 0 : 380);
  }

  function onError(text) {
    setMode('idle');
    progressSpring.set(0);
    ui.status.textContent = 'Download failed.';
    shake(ui.dock);
    toast(text, 'error', 7000);
  }

  function onCancelled() {
    ui.progress.classList.remove('indeterminate');
    ui.progressLabel.textContent = 'Cancelled';
    progressSpring.to(0);
    ui.status.textContent = 'Download cancelled.';
    setTimeout(() => setMode('idle'), state.reduceMotion ? 0 : 520);
  }

  // Events pushed from Python (main.py: Api._emit).
  window.gtn = {
    emit(event) {
      if (!event || typeof event !== 'object') return;
      switch (event.type) {
        case 'progress': onProgress(event.value); break;
        case 'status': onStatus(String(event.text || '')); break;
        case 'done': onDone(String(event.file || ''), String(event.folder || '')); break;
        case 'error': onError(String(event.text || 'Download failed.')); break;
        case 'cancelled': onCancelled(); break;
      }
    },
  };

  // ---------------------------------------------------------------- settings panel

  function toggleSettings(open) {
    const isOpen = !ui.settings.hidden;
    if (open === isOpen) return;
    ui.settingsBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      ui.settings.hidden = false;
      Glass.materialize(ui.settings);
      animate(ui.settings, [
        { opacity: 0, transform: 'scale(0.6) translateY(-12px)', filter: 'blur(8px)' },
        { opacity: 1, transform: 'scale(1.015)', filter: 'blur(0)', offset: 0.65 },
        { opacity: 1, transform: 'none', filter: 'blur(0)' },
      ], { duration: 460, easing: 'cubic-bezier(.22,1,.36,1)' });
      ui.prefMotion.focus();
    } else {
      const a = animate(ui.settings, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.85) translateY(-8px)' }],
        { duration: 180, easing: 'cubic-bezier(.55,0,.75,.1)' });
      a.onfinish = () => { ui.settings.hidden = true; };
      ui.settingsBtn.focus();
    }
  }
  ui.settingsBtn.addEventListener('click', () => toggleSettings(ui.settings.hidden));
  document.addEventListener('pointerdown', (e) => {
    if (!ui.settings.hidden && !ui.settings.contains(e.target) && !ui.settingsBtn.contains(e.target)) toggleSettings(false);
  });
  function savePrefs() {
    state.prefs.reduce_motion = ui.prefMotion.checked;
    state.prefs.reduce_transparency = ui.prefTransparency.checked;
    applyPrefs();
    call('set_preferences', state.prefs.reduce_motion, state.prefs.reduce_transparency);
  }
  ui.prefMotion.addEventListener('change', savePrefs);
  ui.prefTransparency.addEventListener('change', savePrefs);

  // ---------------------------------------------------------------- wiring

  ui.search.addEventListener('submit', (e) => { e.preventDefault(); checkLink(); });
  ui.url.addEventListener('input', () => ui.search.classList.remove('invalid'));
  ui.url.addEventListener('paste', () => {
    // Let the paste land, then check automatically if it is a YouTube link.
    setTimeout(() => { if (isYouTubeUrl(ui.url.value)) checkLink(); }, 0);
  });
  ui.download.addEventListener('click', startDownload);
  ui.cancel.addEventListener('click', () => {
    ui.cancel.disabled = true;
    ui.progressLabel.textContent = 'Cancelling…';
    call('cancel');
  });
  ui.reveal.addEventListener('click', async () => {
    const res = await call('reveal_output');
    if (!res.ok) toast('That file is no longer there.', 'error');
  });
  ui.again.addEventListener('click', () => { setMode('idle'); progressSpring.set(0); ui.download.focus(); });
  ui.folderBtn.addEventListener('click', async () => {
    const res = await call('choose_folder');
    if (res.ok) {
      ui.folderName.textContent = folderLabel(res.folder);
      ui.folderBtn.title = res.folder;
      animate(ui.folderName, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
        { duration: 320, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') { e.preventDefault(); ui.url.focus(); ui.url.select(); }
    if (e.key === 'Escape' && !ui.settings.hidden) toggleSettings(false);
  });
  // Pressing glass "pushes" its lens.
  for (const node of [ui.search, ui.settingsBtn]) node.addEventListener('pointerdown', () => Glass.pulse(node, 1.5));
  window.addEventListener('resize', () => { if (!ui.dock.hidden) moveSegThumb(true); });

  // ---------------------------------------------------------------- boot

  function intro() {
    const nodes = [...document.querySelectorAll('[data-enter]')];
    nodes.forEach((node, i) => {
      animate(node, [
        { opacity: 0, transform: 'translateY(22px)', filter: 'blur(10px)' },
        { opacity: 1, transform: 'none', filter: 'blur(0)' },
      ], { duration: 800, delay: 80 + i * 70, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
    });
    Glass.materialize(ui.search);
    animate(ui.search, [
      { opacity: 0, transform: 'scale(0.9)' },
      { opacity: 1, transform: 'scale(1.01)', offset: 0.6 },
      { opacity: 1, transform: 'none' },
    ], { duration: 900, delay: 260, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
    Glass.materialize(ui.settingsBtn);
  }

  async function init(api) {
    if (state.api) return;
    state.api = api;
    for (const node of [ui.search, ui.dock, ui.settingsBtn, ui.settings]) {
      Glass.register(node, { strength: node === ui.settingsBtn ? 18 : node === ui.search ? 40 : 52 });
    }
    const s = await call('get_state');
    if (s && s.folder) {
      state.prefs.reduce_motion = !!s.reduce_motion;
      state.prefs.reduce_transparency = !!s.reduce_transparency;
      ui.folderName.textContent = folderLabel(s.folder);
      ui.folderBtn.title = s.folder;
      ui.version.textContent = s.version;
    }
    applyPrefs();
    intro();
    ui.url.focus();
  }

  if (window.pywebview && window.pywebview.api) init(window.pywebview.api);
  else window.addEventListener('pywebviewready', () => init(window.pywebview.api));
})();
