/*
 * Liquid glass surfaces.
 *
 * CSS backdrop-filter gives the frosted part. The "liquid" part is lensing: content
 * behind the glass bends near the rim while the centre stays undistorted. That is an
 * SVG feDisplacementMap applied as a backdrop filter (supported by Chromium, which is
 * what Edge WebView2 runs). Each surface gets its own displacement map, generated on a
 * canvas from the signed distance to its rounded-rect edge, so the bend follows the
 * real shape and size of the surface.
 *
 * Surfaces also get a pointer-following specular highlight, and "materialise" by
 * ramping their refraction strength in (how Apple's glass appears) instead of a plain fade.
 */
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const supportsLens = /Chrome\/|Edg\//.test(navigator.userAgent) && CSS.supports('backdrop-filter', 'blur(1px)');
  const defs = document.getElementById('glass-filters');
  const surfaces = new Map(); // element -> state
  let nextId = 0;
  let lensEnabled = supportsLens;

  /** Signed distance from point (x, y) to a rounded rectangle centred in w x h (negative inside). */
  function roundedRectSdf(x, y, w, h, r) {
    const qx = Math.abs(x - w / 2) - (w / 2 - r);
    const qy = Math.abs(y - h / 2) - (h / 2 - r);
    const ox = Math.max(qx, 0);
    const oy = Math.max(qy, 0);
    return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
  }

  /**
   * Displacement map: R and G encode the x/y sampling offset (128 = none).
   * Inside the rim band the offset points inward along the surface normal, strongest
   * at the very edge and easing to zero, which reads as a thick, curved glass edge.
   */
  function buildMap(w, h, radius) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(w, h);
    const data = img.data;
    const band = Math.max(8, Math.min(26, Math.min(w, h) / 2.4));
    const r = Math.min(radius, w / 2, h / 2);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const d = -roundedRectSdf(px, py, w, h, r); // depth inside the shape
        let dx = 0;
        let dy = 0;
        if (d > 0 && d < band) {
          // Outward normal from the SDF gradient.
          const gx = roundedRectSdf(px + 1, py, w, h, r) - roundedRectSdf(px - 1, py, w, h, r);
          const gy = roundedRectSdf(px, py + 1, w, h, r) - roundedRectSdf(px, py - 1, w, h, r);
          const len = Math.hypot(gx, gy) || 1;
          const t = 1 - d / band;
          const strength = t * t * (3 - 2 * t); // smoothstep: soft start, strong rim
          dx = (-gx / len) * strength;
          dy = (-gy / len) * strength;
        }
        const i = (y * w + x) * 4;
        data[i] = 128 + dx * 127;
        data[i + 1] = 128 + dy * 127;
        data[i + 2] = 128;
        data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL('image/png');
  }

  function el(name, attrs) {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  }

  function applyBackdrop(state) {
    const { element, filterId } = state;
    if (!lensEnabled || !state.ready) {
      element.style.removeProperty('backdrop-filter');
      return;
    }
    element.style.backdropFilter = `blur(var(--glass-blur)) saturate(var(--glass-sat)) url(#${filterId})`;
  }

  function rebuild(state) {
    // Layout size, not getBoundingClientRect: the latter includes running scale animations.
    const w = state.element.offsetWidth;
    const h = state.element.offsetHeight;
    if (w < 4 || h < 4 || (w === state.w && h === state.h)) return;
    state.w = w;
    state.h = h;
    const radius = parseFloat(getComputedStyle(state.element).borderTopLeftRadius) || 0;
    const href = buildMap(w, h, radius);

    state.filter.setAttribute('width', w);
    state.filter.setAttribute('height', h);
    state.image.setAttribute('width', w);
    state.image.setAttribute('height', h);
    state.image.setAttribute('href', href);
    state.ready = true;
    applyBackdrop(state);
  }

  function register(element, { strength = 46 } = {}) {
    if (surfaces.has(element)) return surfaces.get(element);
    const filterId = `lens-${nextId++}`;
    const filter = el('filter', {
      id: filterId, x: 0, y: 0, width: 1, height: 1,
      filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse',
      'color-interpolation-filters': 'sRGB',
    });
    const image = el('feImage', { x: 0, y: 0, width: 1, height: 1, preserveAspectRatio: 'none', result: 'map' });
    const displace = el('feDisplacementMap', {
      in: 'SourceGraphic', in2: 'map', scale: 0, xChannelSelector: 'R', yChannelSelector: 'G',
    });
    filter.append(image, displace);
    defs.append(filter);

    const state = {
      element, filterId, filter, image, displace, strength,
      w: 0, h: 0, ready: false,
      lens: new Spring(0, {
        stiffness: 120, damping: 14, precision: 0.05,
        onUpdate: (v) => displace.setAttribute('scale', v.toFixed(2)),
      }),
    };
    surfaces.set(element, state);

    let timer = 0;
    new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => rebuild(state), 90);
    }).observe(element);
    rebuild(state);
    return state;
  }

  /** Refraction ramps in from flat glass: the way Liquid Glass appears. */
  function materialize(element) {
    const state = surfaces.get(element);
    if (!state) return;
    state.lens.set(0);
    state.lens.to(state.strength);
  }

  /** A tap or drop "presses" the glass: refraction surges and springs back. */
  function pulse(element, amount = 1.6) {
    const state = surfaces.get(element);
    if (!state) return;
    state.lens.set(state.strength * amount);
    state.lens.to(state.strength);
  }

  function setLensEnabled(enabled) {
    lensEnabled = supportsLens && enabled;
    for (const state of surfaces.values()) applyBackdrop(state);
  }

  // Pointer-following specular highlight, batched into one write per frame.
  let pointer = null;
  let pointerQueued = false;
  function updateSpecular() {
    pointerQueued = false;
    if (!pointer) return;
    for (const { element } of surfaces.values()) {
      if (element.hidden) continue;
      const r = element.getBoundingClientRect();
      const x = pointer.x - r.left;
      const y = pointer.y - r.top;
      const reach = 140;
      const near = x > -reach && x < r.width + reach && y > -reach && y < r.height + reach;
      element.style.setProperty('--mx', `${x}px`);
      element.style.setProperty('--my', `${y}px`);
      element.style.setProperty('--hover', near ? '1' : '0');
    }
  }
  window.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (!pointerQueued) {
      pointerQueued = true;
      requestAnimationFrame(updateSpecular);
    }
  }, { passive: true });
  document.addEventListener('pointerleave', () => {
    for (const { element } of surfaces.values()) element.style.setProperty('--hover', '0');
  });

  window.Glass = { register, materialize, pulse, setLensEnabled, supportsLens };
})();
