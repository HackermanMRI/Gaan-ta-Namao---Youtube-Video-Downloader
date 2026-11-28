/*
 * Tiny spring-physics engine.
 *
 * Why springs instead of fixed-duration easing: a spring keeps its velocity when the
 * target changes mid-flight, so animations stay continuous when the user clicks fast
 * (interruptible), and the motion settles naturally instead of stopping on a curve.
 *
 * One shared requestAnimationFrame loop runs only while some spring is moving.
 * Integration is semi-implicit Euler with fixed 1/240 s sub-steps, which is stable
 * for the stiffness range used here regardless of the display refresh rate.
 */
(function () {
  'use strict';

  const STEP = 1 / 240;
  const active = new Set();
  let rafId = 0;
  let last = 0;
  let instant = false; // reduced motion: jump straight to the target

  function tick(now) {
    const dt = Math.min(0.064, (now - last) / 1000 || 0); // clamp after tab switches
    last = now;
    for (const spring of active) spring._advance(dt);
    rafId = active.size ? requestAnimationFrame(tick) : 0;
  }

  function wake(spring) {
    active.add(spring);
    if (!rafId) {
      last = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  class Spring {
    /**
     * @param {number} value  start value
     * @param {object} opts   stiffness, damping, mass, precision, onUpdate(value, velocity), onRest()
     */
    constructor(value, opts = {}) {
      this.value = value;
      this.target = value;
      this.velocity = 0;
      this.stiffness = opts.stiffness ?? 220;
      this.damping = opts.damping ?? 24;
      this.mass = opts.mass ?? 1;
      this.precision = opts.precision ?? 0.001;
      this.onUpdate = opts.onUpdate || null;
      this.onRest = opts.onRest || null;
      this._acc = 0;
    }

    /** Animate to a new target, keeping the current velocity. */
    to(target, impulse = 0) {
      this.target = target;
      this.velocity += impulse;
      if (instant) return this.set(target);
      wake(this);
      return this;
    }

    /** Jump without animating. */
    set(value) {
      this.value = this.target = value;
      this.velocity = 0;
      active.delete(this);
      if (this.onUpdate) this.onUpdate(this.value, 0);
      return this;
    }

    _advance(dt) {
      this._acc += dt;
      while (this._acc >= STEP) {
        const force = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
        this.velocity += (force / this.mass) * STEP;
        this.value += this.velocity * STEP;
        this._acc -= STEP;
      }
      const resting = Math.abs(this.velocity) < this.precision * 10 && Math.abs(this.value - this.target) < this.precision;
      if (resting) {
        this.value = this.target;
        this.velocity = 0;
        active.delete(this);
      }
      if (this.onUpdate) this.onUpdate(this.value, this.velocity);
      if (resting && this.onRest) this.onRest();
    }
  }

  window.Spring = Spring;
  window.Spring.setInstant = (value) => { instant = !!value; };
})();
