/* Haleakalā — Meditation Timer PWA
 * Unified Canvas scene (Summit → Maui → Low Earth Orbit), Web Audio API synthesis,
 * timestamp-accurate timer, Wake Lock handling, and backward-looking localStorage log.
 */
(() => {
  'use strict';

  const APP_ID = 'haleakala';
  const CACHE_PREFIX = `${APP_ID}-`;
  const STORAGE_PREFIX = `${APP_ID}_`;

  const STORAGE_KEYS = {
    history: `${STORAGE_PREFIX}history`,
    settings: `${STORAGE_PREFIX}settings`,
  };

  const DEFAULT_SETTINGS = {
    durationMin: 10,
    settleSec: 5,
    openEyes: false,
    openingChime: true,
    halfwayPing: false,
    closingChime: true,
    orbitalOutro: true,
    vibration: false,
    volume: 0.75,
  };

  const OUTRO_DURATION_MS = 15000;
  const SETTLE_TRANSITION_MS = 900;
  const RETURN_GLIDE_MS = 1000;
  const PEEK_DURATION_MS = 2500;
  const CONTROLS_AUTOHIDE_MS = 3200;
  const ARC_RADIUS = 102;
  const ARC_CIRCUMFERENCE = 2 * Math.PI * ARC_RADIUS;

  const prefersReducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = prefersReducedMotionQuery.matches;

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function smootherstep(t) {
    const c = clamp(t, 0, 1);
    return c * c * c * (c * (c * 6 - 15) + 10);
  }

  function easeOutroProgress(t) {
    const c = clamp(t, 0, 1);
    // Gentle takeoff (zero slope at 0), continuous pullback across Maui (3-7s)
    // and Earth limb (7-11s), and soft arrival into orbital rest (11-15s).
    return smootherstep(Math.pow(c, 0.78));
  }

  function lerpHex(hexA, hexB, t) {
    const c = clamp(t, 0, 1);
    const a = parseInt(hexA.slice(1), 16);
    const b = parseInt(hexB.slice(1), 16);
    const r = Math.round(lerp((a >> 16) & 255, (b >> 16) & 255, c));
    const g = Math.round(lerp((a >> 8) & 255, (b >> 8) & 255, c));
    const bl = Math.round(lerp(a & 255, b & 255, c));
    return `rgb(${r}, ${g}, ${bl})`;
  }

  function createRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function toLocalDateKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function safeReadJSON(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  function safeWriteJSON(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function loadSettings() {
    const saved = safeReadJSON(STORAGE_KEYS.settings, {});
    const merged = { ...DEFAULT_SETTINGS, ...saved };
    const settleSec = [0, 5, 10].includes(Number(merged.settleSec)) ? Number(merged.settleSec) : DEFAULT_SETTINGS.settleSec;
    const durationMin = clamp(Math.round(Number(merged.durationMin) || DEFAULT_SETTINGS.durationMin), 1, 90);
    const volume = clamp(
      typeof merged.volume === 'number' && Number.isFinite(merged.volume) ? merged.volume : DEFAULT_SETTINGS.volume,
      0,
      1
    );
    return {
      durationMin,
      settleSec,
      openEyes: typeof merged.openEyes === 'boolean' ? merged.openEyes : DEFAULT_SETTINGS.openEyes,
      openingChime: typeof merged.openingChime === 'boolean' ? merged.openingChime : DEFAULT_SETTINGS.openingChime,
      halfwayPing: typeof merged.halfwayPing === 'boolean' ? merged.halfwayPing : DEFAULT_SETTINGS.halfwayPing,
      closingChime: typeof merged.closingChime === 'boolean' ? merged.closingChime : DEFAULT_SETTINGS.closingChime,
      orbitalOutro: typeof merged.orbitalOutro === 'boolean' ? merged.orbitalOutro : DEFAULT_SETTINGS.orbitalOutro,
      vibration: typeof merged.vibration === 'boolean' ? merged.vibration : DEFAULT_SETTINGS.vibration,
      volume,
    };
  }

  function isValidDateKey(key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
    const [y, m, d] = key.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function sanitizeHistoryMap(raw) {
    const clean = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;
    for (const [k, v] of Object.entries(raw)) {
      if (!isValidDateKey(k)) continue;
      const mins = Number(v);
      if (Number.isFinite(mins) && mins > 0) {
        clean[k] = Math.round(mins);
      }
    }
    return clean;
  }

  function loadHistory() {
    return sanitizeHistoryMap(safeReadJSON(STORAGE_KEYS.history, {}));
  }

  function saveHistory(history) {
    safeWriteJSON(STORAGE_KEYS.history, history);
  }

  function stripReloadParam() {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('_r')) return;
      url.searchParams.delete('_r');
      const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state, '', cleanUrl);
    } catch {
      // Ignore History API errors in restricted contexts
    }
  }

  function reloadFresh() {
    const url = new URL(window.location.href);
    url.searchParams.set('_r', String(Date.now()));
    window.location.replace(url.toString());
  }

  async function checkConnectivity() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false;
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutId = controller ? window.setTimeout(() => controller.abort(), 6000) : null;
    try {
      const res = await fetch('./index.html', {
        cache: 'no-store',
        signal: controller ? controller.signal : undefined,
      });
      return Boolean(res && res.ok);
    } catch {
      return false;
    } finally {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    }
  }

  async function unregisterAppServiceWorkers() {
    if (!('serviceWorker' in navigator) || typeof navigator.serviceWorker.getRegistrations !== 'function') {
      return;
    }
    try {
      const appBaseUrl = new URL('./', window.location.href).href;
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        regs
          .filter((reg) => reg.scope === appBaseUrl)
          .map((reg) => reg.unregister())
      );
    } catch {
      // Ignore unregister errors in unsupported or restricted contexts
    }
  }

  async function deleteAppCaches() {
    if (typeof caches === 'undefined' || typeof caches.keys !== 'function') {
      return;
    }
    try {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX))
          .map((key) => caches.delete(key))
      );
    } catch {
      // Ignore cache API errors in unsupported or restricted contexts
    }
  }

  function clearAppStorage() {
    try {
      const keysToRemove = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith(STORAGE_PREFIX)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }

  function triggerVibration(pattern) {
    if (!settings.vibration) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch {
      // Silently ignore unsupported or blocked vibration calls
    }
  }

  /* -------------------------------------------------------------------------
   * Procedural Web Audio Synthesizer (Singing Bowls + Ambient Orbital Outro)
   * ---------------------------------------------------------------------- */
  class HaleakalaAudio {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.compressor = null;
      this.reverb = null;
      this.reverbSend = null;
      this.reverbReturn = null;
      this.outroBus = null;
      this.outroNodes = [];
      this.outroEndTimer = null;
      this.volume = DEFAULT_SETTINGS.volume;
      this.lastInfo = {
        unlocked: false,
        hasReverb: false,
        outroPlaying: false,
        lastChime: null,
        lastFadeSec: null,
      };
    }

    ensureContext() {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;

      if (!this.ctx) {
        const ctx = new AudioCtx();
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -16;
        compressor.knee.value = 18;
        compressor.ratio.value = 3;
        compressor.attack.value = 0.02;
        compressor.release.value = 0.25;

        const masterGain = ctx.createGain();
        masterGain.gain.value = clamp(this.volume, 0, 1);

        const reverb = ctx.createConvolver();
        reverb.buffer = this.createImpulseResponse(ctx, 3.6, 2.7);

        const reverbSend = ctx.createGain();
        reverbSend.gain.value = 0.42;

        const reverbReturn = ctx.createGain();
        reverbReturn.gain.value = 0.72;

        masterGain.connect(compressor);
        reverbSend.connect(reverb);
        reverb.connect(reverbReturn);
        reverbReturn.connect(masterGain);
        compressor.connect(ctx.destination);

        this.ctx = ctx;
        this.compressor = compressor;
        this.masterGain = masterGain;
        this.reverb = reverb;
        this.reverbSend = reverbSend;
        this.reverbReturn = reverbReturn;
        this.lastInfo.hasReverb = true;
      }

      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      this.lastInfo.unlocked = true;
      return this.ctx;
    }

    createImpulseResponse(ctx, durationSec, decayPow) {
      const sampleRate = ctx.sampleRate;
      const length = Math.max(1, Math.floor(sampleRate * durationSec));
      const buffer = ctx.createBuffer(2, length, sampleRate);
      const rng = createRng(4182026);

      for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        let lp = 0;
        for (let i = 0; i < length; i++) {
          const progress = i / length;
          const env = Math.pow(1 - progress, decayPow) * smoothstep(0, 0.018, progress);
          const white = rng() * 2 - 1;
          // Gentle smoothing low-pass filter so tail feels like distant stone hall / night sky
          lp += (white - lp) * 0.16;
          data[i] = lp * env * 0.85;
        }
      }
      return buffer;
    }

    setVolume(vol) {
      this.volume = clamp(vol, 0, 1);
      if (this.ctx && this.masterGain) {
        const now = this.ctx.currentTime;
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setTargetAtTime(this.volume, now, 0.04);
      }
    }

    connectOutput(node, dryLevel = 0.72, wetLevel = 0.55) {
      const dry = this.ctx.createGain();
      dry.gain.value = dryLevel;
      node.connect(dry);
      dry.connect(this.masterGain);

      const wet = this.ctx.createGain();
      wet.gain.value = wetLevel;
      node.connect(wet);
      wet.connect(this.reverbSend);
      return [dry, wet];
    }

    playChime(kind = 'opening') {
      const ctx = this.ensureContext();
      if (!ctx) return;

      const now = ctx.currentTime + 0.02;
      let baseFreq = 220;
      let duration = 6.2;
      let gainPeak = 0.24;
      let partials = [
        { ratio: 1.0, detune: -0.9, amp: 1.0, decay: 1.0 },
        { ratio: 1.0, detune: 1.1, amp: 0.48, decay: 0.94 },
        { ratio: 2.756, detune: 0.4, amp: 0.24, decay: 0.58 },
        { ratio: 5.404, detune: -0.6, amp: 0.08, decay: 0.34 },
      ];

      if (kind === 'halfway') {
        baseFreq = 392;
        duration = 4.0;
        gainPeak = 0.14;
        partials = [
          { ratio: 1.0, detune: -0.5, amp: 0.95, decay: 1.0 },
          { ratio: 2.002, detune: 0.6, amp: 0.22, decay: 0.56 },
          { ratio: 2.998, detune: 0.2, amp: 0.09, decay: 0.36 },
        ];
      } else if (kind === 'closing') {
        baseFreq = 174.61; // F3 warm bowl
        duration = 7.8;
        gainPeak = 0.28;
        partials = [
          { ratio: 1.0, detune: -0.7, amp: 1.0, decay: 1.0 },
          { ratio: 1.0, detune: 0.9, amp: 0.52, decay: 0.96 },
          { ratio: 2.003, detune: 0.2, amp: 0.26, decay: 0.68 },
          { ratio: 2.76, detune: 1.3, amp: 0.18, decay: 0.48 },
          { ratio: 4.08, detune: -0.5, amp: 0.06, decay: 0.28 },
        ];
      }

      const bus = ctx.createGain();
      bus.gain.setValueAtTime(gainPeak, now);
      this.connectOutput(bus, 0.68, 0.72);

      for (const p of partials) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseFreq * p.ratio + p.detune, now);

        const g = ctx.createGain();
        const peak = p.amp;
        const envDur = duration * p.decay;
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(peak, now + 0.032);
        g.gain.exponentialRampToValueAtTime(0.0001, now + envDur);
        g.gain.linearRampToValueAtTime(0, now + envDur + 0.05);

        osc.connect(g);
        g.connect(bus);
        osc.start(now);
        osc.stop(now + envDur + 0.08);
      }

      this.lastInfo.lastChime = kind;
    }

    playOrbitalOutro({ playClosingBell = true } = {}) {
      const ctx = this.ensureContext();
      if (!ctx) return;

      this.stopOutroImmediate();

      if (playClosingBell) {
        this.playChime('closing');
      }

      const now = ctx.currentTime + 0.05;
      const total = 15.6;

      const outroBus = ctx.createGain();
      outroBus.gain.setValueAtTime(0.0001, now);
      outroBus.gain.linearRampToValueAtTime(0.95, now + 2.2);
      outroBus.gain.setValueAtTime(0.95, now + 11.4);
      outroBus.gain.exponentialRampToValueAtTime(0.0001, now + total);
      outroBus.gain.linearRampToValueAtTime(0, now + total + 0.12);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.setValueAtTime(0.85, now);
      // Sweeps gently open as camera rises above clouds into orbit, then mellows at rest
      lp.frequency.setValueAtTime(280, now);
      lp.frequency.exponentialRampToValueAtTime(1750, now + 9.2);
      lp.frequency.exponentialRampToValueAtTime(520, now + total);

      lp.connect(outroBus);
      const busLinks = this.connectOutput(outroBus, 0.44, 0.88);
      this.outroBus = outroBus;
      this.outroNodes = [...busLinks, lp];
      this.lastInfo.outroPlaying = true;

      // Warm open-voiced pad progression: Fmaj9 -> Cadd9 -> Am9
      const chords = [
        { start: 0.4, end: 6.8, freqs: [87.31, 130.81, 164.81, 196.0, 220.0] },   // Fmaj9
        { start: 5.0, end: 11.4, freqs: [130.81, 164.81, 196.0, 293.66] },        // Cadd9
        { start: 9.6, end: 15.5, freqs: [110.0, 164.81, 196.0, 246.94, 329.63] }, // Am9
      ];

      for (const chord of chords) {
        const cStart = now + chord.start;
        const cEnd = now + chord.end;
        const cDur = cEnd - cStart;
        const perNoteGain = 0.085 / Math.sqrt(chord.freqs.length);

        for (const freq of chord.freqs) {
          // Detuned sine + soft filtered triangle pair
          const specs = [
            { type: 'sine', detune: -4.5, amp: perNoteGain * 1.15 },
            { type: 'triangle', detune: 5.2, amp: perNoteGain * 0.52 },
          ];
          for (const spec of specs) {
            const osc = ctx.createOscillator();
            osc.type = spec.type;
            osc.frequency.setValueAtTime(freq, cStart);
            osc.detune.setValueAtTime(spec.detune, cStart);

            const g = ctx.createGain();
            g.gain.setValueAtTime(0.0001, cStart);
            g.gain.linearRampToValueAtTime(spec.amp, cStart + Math.min(2.1, cDur * 0.36));
            g.gain.setValueAtTime(spec.amp, cEnd - Math.min(2.4, cDur * 0.38));
            g.gain.exponentialRampToValueAtTime(0.0001, cEnd);
            g.gain.linearRampToValueAtTime(0, cEnd + 0.06);

            osc.connect(g);
            g.connect(lp);
            osc.start(cStart);
            osc.stop(cEnd + 0.08);
            this.outroNodes.push(osc);
          }
        }
      }

      // Sparse high-register harmonic bell notes arriving once in orbit
      const orbitalNotes = [
        { time: 8.6, freq: 659.25, amp: 0.065, dur: 4.8 }, // E5
        { time: 10.6, freq: 783.99, amp: 0.055, dur: 4.4 }, // G5
        { time: 12.2, freq: 493.88, amp: 0.052, dur: 4.2 }, // B4
      ];

      for (const note of orbitalNotes) {
        const nStart = now + note.time;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, nStart);

        const over = ctx.createOscillator();
        over.type = 'sine';
        over.frequency.setValueAtTime(note.freq * 2.002, nStart);

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, nStart);
        g.gain.linearRampToValueAtTime(note.amp, nStart + 0.06);
        g.gain.exponentialRampToValueAtTime(0.0001, nStart + note.dur);
        g.gain.linearRampToValueAtTime(0, nStart + note.dur + 0.06);

        const gOver = ctx.createGain();
        gOver.gain.setValueAtTime(0.0001, nStart);
        gOver.gain.linearRampToValueAtTime(note.amp * 0.22, nStart + 0.04);
        gOver.gain.exponentialRampToValueAtTime(0.0001, nStart + note.dur * 0.52);
        gOver.gain.linearRampToValueAtTime(0, nStart + note.dur * 0.52 + 0.05);

        osc.connect(g);
        over.connect(gOver);
        g.connect(outroBus);
        gOver.connect(outroBus);

        osc.start(nStart);
        over.start(nStart);
        osc.stop(nStart + note.dur + 0.08);
        over.stop(nStart + note.dur * 0.58 + 0.08);
        this.outroNodes.push(osc, over);
      }

      this.outroEndTimer = window.setTimeout(() => {
        this.stopOutroImmediate();
      }, (total + 0.4) * 1000);
    }

    fadeOutOutro(fadeSec = 1.0) {
      if (!this.ctx || !this.outroBus) return;
      if (this.outroEndTimer) {
        clearTimeout(this.outroEndTimer);
        this.outroEndTimer = null;
      }
      const now = this.ctx.currentTime;
      const g = this.outroBus.gain;
      const current = Math.max(0.0001, g.value);
      g.cancelScheduledValues(now);
      g.setValueAtTime(current, now);
      g.exponentialRampToValueAtTime(0.0001, now + fadeSec);
      g.linearRampToValueAtTime(0, now + fadeSec + 0.05);

      this.lastInfo.lastFadeSec = fadeSec;
      const busRef = this.outroBus;
      const nodesRef = this.outroNodes;
      this.outroBus = null;
      this.outroNodes = [];
      this.lastInfo.outroPlaying = false;

      window.setTimeout(() => {
        for (const n of nodesRef) {
          try {
            if (typeof n.stop === 'function') n.stop();
          } catch {
            // Already stopped
          }
          try {
            n.disconnect();
          } catch {
            // Ignore
          }
        }
        try {
          busRef.disconnect();
        } catch {
          // Ignore
        }
      }, (fadeSec + 0.16) * 1000);
    }

    stopOutroImmediate() {
      if (this.outroEndTimer) {
        clearTimeout(this.outroEndTimer);
        this.outroEndTimer = null;
      }
      if (this.outroBus) {
        try {
          this.outroBus.disconnect();
        } catch {
          // Ignore
        }
        this.outroBus = null;
      }
      for (const n of this.outroNodes) {
        try {
          if (typeof n.stop === 'function') n.stop();
        } catch {
          // Ignore
        }
        try {
          n.disconnect();
        } catch {
          // Ignore
        }
      }
      this.outroNodes = [];
      this.lastInfo.outroPlaying = false;
    }
  }

  /* -------------------------------------------------------------------------
   * Unified Canvas Scene Renderer: Haleakalā Summit → Maui → Low Earth Orbit
   * ---------------------------------------------------------------------- */
  const HAWAII_GEOM = {
    // Stylized recognizable Maui: West Maui lobe + narrow central isthmus + Haleakalā East Maui dome
    maui: [
      [-0.50, -0.05], [-0.47, -0.17], [-0.36, -0.25], [-0.23, -0.24],
      [-0.14, -0.14], [-0.08, -0.08], [0.02, -0.11], [0.16, -0.13],
      [0.31, -0.08], [0.46, -0.01], [0.53, 0.07], [0.47, 0.14],
      [0.33, 0.21], [0.18, 0.27], [0.05, 0.23], [-0.03, 0.14],
      [-0.08, 0.07], [-0.14, 0.06], [-0.22, 0.11], [-0.34, 0.09],
      [-0.45, 0.04],
    ],
    // Haleakalā crater depression highlight
    crater: [
      [0.14, 0.04], [0.22, 0.02], [0.30, 0.05], [0.27, 0.11], [0.17, 0.10],
    ],
    // Coastal warm light clusters on Maui (Kahului, Kīhei, Lahaina, Upcountry, Wailuku)
    mauiLights: [
      // Kahului / Wailuku central valley
      { x: -0.08, y: -0.06, r: 1.6, a: 0.95 },
      { x: -0.12, y: -0.04, r: 1.2, a: 0.78 },
      { x: -0.05, y: -0.05, r: 1.1, a: 0.7 },
      { x: -0.10, y: -0.01, r: 1.0, a: 0.65 },
      { x: -0.07, y: 0.01, r: 0.9, a: 0.55 },
      // Kīhei / Wailea south coast
      { x: -0.02, y: 0.09, r: 1.2, a: 0.8 },
      { x: 0.01, y: 0.13, r: 1.15, a: 0.72 },
      { x: 0.03, y: 0.17, r: 0.9, a: 0.58 },
      // Lahaina / Kāʻanapali west coast
      { x: -0.42, y: -0.03, r: 1.2, a: 0.78 },
      { x: -0.45, y: -0.09, r: 1.0, a: 0.68 },
      { x: -0.40, y: 0.03, r: 0.85, a: 0.5 },
      // Upcountry / Makawao / Kula slopes
      { x: 0.04, y: -0.02, r: 0.85, a: 0.45 },
      { x: 0.07, y: 0.03, r: 0.75, a: 0.4 },
      { x: 0.25, y: -0.05, r: 0.65, a: 0.35 },
      { x: 0.44, y: 0.06, r: 0.6, a: 0.32 },
    ],
    neighbors: [
      // Kahoʻolawe
      {
        pts: [[-0.22, 0.39], [-0.08, 0.35], [0.02, 0.38], [-0.02, 0.45], [-0.15, 0.47], [-0.25, 0.44]],
        lights: [],
      },
      // Lānaʻi
      {
        pts: [[-0.86, 0.14], [-0.80, 0.03], [-0.67, 0.04], [-0.61, 0.14], [-0.67, 0.25], [-0.80, 0.24]],
        lights: [{ x: -0.73, y: 0.13, r: 0.75, a: 0.35 }],
      },
      // Molokaʻi
      {
        pts: [[-1.30, -0.32], [-1.06, -0.39], [-0.74, -0.37], [-0.64, -0.30], [-0.72, -0.23], [-1.04, -0.22], [-1.29, -0.25]],
        lights: [{ x: -0.96, y: -0.27, r: 0.75, a: 0.38 }],
      },
      // Hawaiʻi (Big Island)
      {
        pts: [[0.84, 0.56], [1.05, 0.66], [1.34, 0.84], [1.46, 1.08], [1.26, 1.32], [1.01, 1.48], [0.83, 1.24], [0.76, 0.92], [0.72, 0.72]],
        lights: [
          { x: 1.24, y: 0.88, r: 1.1, a: 0.58 },
          { x: 0.84, y: 0.94, r: 1.0, a: 0.5 },
          { x: 1.06, y: 0.76, r: 0.75, a: 0.36 },
        ],
      },
      // Oʻahu
      {
        pts: [[-2.08, -0.68], [-1.90, -0.77], [-1.72, -0.72], [-1.62, -0.58], [-1.70, -0.49], [-1.94, -0.52], [-2.10, -0.59]],
        lights: [
          { x: -1.80, y: -0.56, r: 1.45, a: 0.76 },
          { x: -1.88, y: -0.58, r: 1.1, a: 0.58 },
          { x: -1.96, y: -0.62, r: 0.8, a: 0.42 },
        ],
      },
    ],
  };

  class HaleakalaScene {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.width = 0;
      this.height = 0;
      this.dpr = 1;

      this.altitude = 0; // 0 = summit, 1 = low Earth orbit
      this.mode = 'ambient'; // 'ambient' | 'outro' | 'settle' | 'return' | 'rest'
      this.animStart = 0;
      this.animFromZ = 0;
      this.animToZ = 0;
      this.animDuration = 0;
      this.outroProgress = 0; // 0..1 linear time across 15 s outro
      this.onSettled = null;
      this.onReturnDone = null;
      this.onOutroTick = null;

      this.rafId = null;
      this.lastFrameTs = 0;
      this.simTime = 0;
      this.pausedByVisibility = false;

      // Offscreen buffers for Milky Way wash & reduced-motion cross-fade
      this.milkyWayCanvas = document.createElement('canvas');
      this.fadeBufA = document.createElement('canvas');
      this.fadeBufB = document.createElement('canvas');

      this.starsSummit = [];
      this.starsOrbit = [];
      this.cloudPuffs = [];
      this.orbitClouds = [];

      this.initProceduralData();
      this.resize();
      this.renderFrame(0);
      this.startLoop();
    }

    initProceduralData() {
      const rng = createRng(10023);

      // Summit sky stars
      for (let i = 0; i < 190; i++) {
        const y = Math.pow(rng(), 1.35) * 0.72;
        const mag = rng();
        const isWarm = rng() < 0.22;
        this.starsSummit.push({
          x: rng(),
          y,
          r: mag > 0.94 ? 1.55 + rng() * 0.5 : 0.45 + mag * 0.95,
          a: 0.24 + mag * 0.68,
          phase: rng() * Math.PI * 2,
          speed: 0.55 + rng() * 1.15,
          tint: isWarm ? '245, 224, 202' : '226, 236, 250',
        });
      }

      // Deeper, crisper stars revealed once above atmospheric haze
      for (let i = 0; i < 240; i++) {
        const mag = rng();
        const isCool = rng() < 0.35;
        this.starsOrbit.push({
          x: rng(),
          y: rng() * 0.86,
          r: mag > 0.96 ? 1.4 + rng() * 0.4 : 0.35 + mag * 0.72,
          a: 0.18 + mag * 0.72,
          phase: rng() * Math.PI * 2,
          speed: 0.35 + rng() * 0.75,
          tint: isCool ? '206, 224, 252' : '238, 240, 248',
        });
      }

      // Layered soft cloud puffs for summit sea of clouds
      for (let layer = 0; layer < 3; layer++) {
        const count = 14 + layer * 4;
        for (let i = 0; i < count; i++) {
          this.cloudPuffs.push({
            layer,
            x: (i / count) * 1.4 - 0.2 + (rng() - 0.5) * 0.08,
            yOff: (rng() - 0.5) * 0.045,
            w: 0.16 + rng() * 0.18,
            h: 0.045 + rng() * 0.048,
            a: (layer === 0 ? 0.26 : layer === 1 ? 0.34 : 0.42) * (0.7 + rng() * 0.45),
            speed: (0.0022 + layer * 0.0011) * (0.85 + rng() * 0.3),
          });
        }
      }

      // Curved high-altitude cloud arcs over Earth's orbital horizon
      for (let i = 0; i < 16; i++) {
        this.orbitClouds.push({
          angle: -0.95 + rng() * 1.9,
          radiusFrac: 0.84 + rng() * 0.15,
          arcLen: 0.12 + rng() * 0.28,
          thick: 1.6 + rng() * 4.5,
          alpha: 0.05 + rng() * 0.11,
        });
      }
    }

    buildMilkyWayBuffer() {
      const w = Math.max(256, Math.round(this.width));
      const h = Math.max(256, Math.round(this.height));
      this.milkyWayCanvas.width = w;
      this.milkyWayCanvas.height = h;
      const mctx = this.milkyWayCanvas.getContext('2d');
      mctx.clearRect(0, 0, w, h);

      mctx.save();
      mctx.translate(w * 0.48, h * 0.28);
      mctx.rotate(-0.46);

      const bandLen = Math.hypot(w, h) * 0.72;
      const bandWidth = Math.max(96, Math.min(w, h) * 0.27);

      // Scale coordinate space so a single circular radial gradient feathers smoothly to alpha=0 in EVERY direction
      mctx.save();
      mctx.scale(1, bandWidth / bandLen);
      const grad = mctx.createRadialGradient(0, 0, 0, 0, 0, bandLen);
      grad.addColorStop(0, 'rgba(155, 182, 226, 0.14)');
      grad.addColorStop(0.32, 'rgba(136, 166, 214, 0.085)');
      grad.addColorStop(0.68, 'rgba(118, 148, 198, 0.03)');
      grad.addColorStop(1, 'rgba(118, 148, 198, 0)');
      mctx.fillStyle = grad;
      mctx.beginPath();
      mctx.arc(0, 0, bandLen, 0, Math.PI * 2);
      mctx.fill();
      mctx.restore();

      // Secondary offset luminous core for natural diagonal galactic drift
      mctx.save();
      mctx.translate(-bandLen * 0.12, -bandWidth * 0.08);
      mctx.scale(1, 0.34);
      const coreGrad = mctx.createRadialGradient(0, 0, 0, 0, 0, bandLen * 0.62);
      coreGrad.addColorStop(0, 'rgba(196, 208, 232, 0.09)');
      coreGrad.addColorStop(0.45, 'rgba(164, 184, 218, 0.04)');
      coreGrad.addColorStop(1, 'rgba(164, 184, 218, 0)');
      mctx.fillStyle = coreGrad;
      mctx.beginPath();
      mctx.arc(0, 0, bandLen * 0.62, 0, Math.PI * 2);
      mctx.fill();
      mctx.restore();

      // Subtle mottled interstellar dust clouds
      const rng = createRng(9931);
      for (let i = 0; i < 36; i++) {
        const px = (rng() - 0.5) * bandLen * 1.35;
        const py = (rng() - 0.5) * bandWidth * 0.85;
        const pr = 22 + rng() * 52;
        const dust = mctx.createRadialGradient(px, py, 0, px, py, pr);
        const warm = rng() < 0.28;
        dust.addColorStop(0, warm ? 'rgba(208, 174, 152, 0.048)' : 'rgba(176, 198, 234, 0.055)');
        dust.addColorStop(1, 'rgba(176, 198, 234, 0)');
        mctx.fillStyle = dust;
        mctx.beginPath();
        mctx.arc(px, py, pr, 0, Math.PI * 2);
        mctx.fill();
      }
      mctx.restore();
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      this.width = Math.max(1, Math.round(rect.width || window.innerWidth));
      this.height = Math.max(1, Math.round(rect.height || window.innerHeight));
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);

      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);

      this.fadeBufA.width = this.canvas.width;
      this.fadeBufA.height = this.canvas.height;
      this.fadeBufB.width = this.canvas.width;
      this.fadeBufB.height = this.canvas.height;

      this.buildMilkyWayBuffer();
      this.renderFrame(this.simTime);
    }

    setPausedByVisibility(hidden) {
      this.pausedByVisibility = hidden;
      if (hidden) {
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      } else {
        this.lastFrameTs = performance.now();
        this.startLoop();
        this.renderFrame(this.simTime);
      }
    }

    startOutro(onSettled, onOutroTick) {
      this.mode = 'outro';
      this.animStart = performance.now();
      this.animDuration = OUTRO_DURATION_MS;
      this.animFromZ = 0;
      this.animToZ = 1;
      this.outroProgress = 0;
      this.onSettled = onSettled || null;
      this.onOutroTick = onOutroTick || null;
      this.startLoop();
    }

    settleOutroNow() {
      if (this.mode !== 'outro') return;
      this.mode = 'settle';
      this.animStart = performance.now();
      this.animFromZ = this.altitude;
      this.animToZ = 1;
      this.animDuration = reducedMotion ? 320 : SETTLE_TRANSITION_MS;
      this.startLoop();
    }

    snapToRest() {
      this.altitude = 1;
      this.outroProgress = 1;
      this.mode = 'rest';
      this.renderFrame(this.simTime);
    }

    returnToSummit(onDone) {
      this.onReturnDone = onDone || null;
      if (this.altitude < 0.002) {
        this.altitude = 0;
        this.outroProgress = 0;
        this.mode = 'ambient';
        if (this.onReturnDone) {
          const cb = this.onReturnDone;
          this.onReturnDone = null;
          cb();
        }
        this.renderFrame(this.simTime);
        return;
      }
      this.mode = 'return';
      this.animStart = performance.now();
      this.animFromZ = this.altitude;
      this.animToZ = 0;
      this.animDuration = reducedMotion ? 320 : RETURN_GLIDE_MS;
      this.startLoop();
    }

    // Allows deterministic inspection of any altitude frame (e.g., visual verification)
    setPreviewAltitude(z) {
      this.mode = 'preview';
      this.altitude = clamp(z, 0, 1);
      this.outroProgress = this.altitude;
      this.renderFrame(this.simTime);
    }

    startLoop() {
      if (this.pausedByVisibility || this.rafId !== null) return;
      this.lastFrameTs = performance.now();
      const tick = (now) => {
        this.rafId = null;
        if (this.pausedByVisibility) return;

        const dt = Math.min(0.1, Math.max(0, (now - this.lastFrameTs) / 1000));
        let minIntervalMs = 46; // ~21 fps gentle battery-saving pace on Summit home/active

        if (this.mode === 'outro' || this.mode === 'settle' || this.mode === 'return') {
          minIntervalMs = 0; // smooth full frame rate during transitions
        } else if (this.mode === 'rest') {
          minIntervalMs = reducedMotion ? 1000 : 100; // ~10 fps minimal shimmer once settled
        } else if (reducedMotion) {
          minIntervalMs = 1000;
        }

        if (now - this.lastFrameTs >= minIntervalMs || this.mode === 'outro' || this.mode === 'settle' || this.mode === 'return') {
          this.lastFrameTs = now;
          if (!reducedMotion) {
            this.simTime += dt;
          }

          if (this.mode === 'outro') {
            const elapsed = now - this.animStart;
            const t = clamp(elapsed / this.animDuration, 0, 1);
            this.outroProgress = t;
            this.altitude = easeOutroProgress(t);
            if (this.onOutroTick) this.onOutroTick(t, elapsed);

            if (t >= 1) {
              this.altitude = 1;
              this.mode = 'rest';
              const cb = this.onSettled;
              this.onSettled = null;
              if (cb) cb();
            }
          } else if (this.mode === 'settle') {
            const t = clamp((now - this.animStart) / this.animDuration, 0, 1);
            this.altitude = lerp(this.animFromZ, 1, smootherstep(t));
            this.outroProgress = lerp(this.outroProgress, 1, smootherstep(t));
            if (t >= 1) {
              this.altitude = 1;
              this.outroProgress = 1;
              this.mode = 'rest';
              const cb = this.onSettled;
              this.onSettled = null;
              if (cb) cb();
            }
          } else if (this.mode === 'return') {
            const t = clamp((now - this.animStart) / this.animDuration, 0, 1);
            this.altitude = lerp(this.animFromZ, 0, smootherstep(t));
            this.outroProgress = this.altitude;
            if (t >= 1) {
              this.altitude = 0;
              this.outroProgress = 0;
              this.mode = 'ambient';
              const cb = this.onReturnDone;
              this.onReturnDone = null;
              if (cb) cb();
            }
          }

          this.renderFrame(this.simTime);
        }

        // Stop active rAF scheduling only when truly static (reduced-motion idle)
        const shouldContinue =
          this.mode === 'outro' ||
          this.mode === 'settle' ||
          this.mode === 'return' ||
          (!reducedMotion && this.mode !== 'preview');

        if (shouldContinue && !this.pausedByVisibility) {
          this.rafId = requestAnimationFrame(tick);
        }
      };

      this.rafId = requestAnimationFrame(tick);
    }

    renderFrame(timeSec) {
      const ctx = this.ctx;
      if (!ctx) return;

      if (reducedMotion && this.mode === 'outro') {
        this.renderReducedMotionCrossfade(timeSec);
        return;
      }

      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.drawUnifiedScene(ctx, this.altitude, timeSec);
    }

    renderReducedMotionCrossfade(timeSec) {
      // 3 serene opacity cross-fades: Summit (z=0) -> Maui from above (z=0.45) -> Earth limb (z=1.0)
      const t = this.outroProgress;
      let zA = 0;
      let zB = 0.45;
      let mix = 0;

      if (t < 0.30) {
        zA = 0;
        zB = 0;
        mix = 0;
      } else if (t < 0.48) {
        zA = 0;
        zB = 0.45;
        mix = smootherstep((t - 0.30) / 0.18);
      } else if (t < 0.68) {
        zA = 0.45;
        zB = 0.45;
        mix = 0;
      } else if (t < 0.86) {
        zA = 0.45;
        zB = 1.0;
        mix = smootherstep((t - 0.68) / 0.18);
      } else {
        zA = 1.0;
        zB = 1.0;
        mix = 0;
      }

      const ctxA = this.fadeBufA.getContext('2d');
      ctxA.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.drawUnifiedScene(ctxA, zA, timeSec);

      const out = this.ctx;
      out.setTransform(1, 0, 0, 1, 0, 0);
      out.globalAlpha = 1;
      out.drawImage(this.fadeBufA, 0, 0);

      if (mix > 0.001) {
        const ctxB = this.fadeBufB.getContext('2d');
        ctxB.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.drawUnifiedScene(ctxB, zB, timeSec);
        out.globalAlpha = mix;
        out.drawImage(this.fadeBufB, 0, 0);
        out.globalAlpha = 1;
      }
      out.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }

    drawUnifiedScene(ctx, z, timeSec) {
      const w = this.width;
      const h = this.height;

      // 1. Sky-to-space continuous layered gradient (just-after-sunset civil twilight -> space)
      const spaceMix = smoothstep(0.18, 0.88, z);
      const topCol = lerpHex('#244584', '#03060f', spaceMix);
      const upperCol = lerpHex('#43629e', '#050a18', spaceMix);
      const midCol = lerpHex('#8d6b8e', '#060c1b', spaceMix);
      const glowCol = lerpHex('#dc8874', '#091124', spaceMix);
      const botCol = lerpHex('#f5b878', '#0a1428', spaceMix);
      const baseCol = lerpHex('#4e374d', '#050914', spaceMix);

      const skyGrad = ctx.createLinearGradient(0, 0, 0, h);
      skyGrad.addColorStop(0, topCol);
      skyGrad.addColorStop(0.25, upperCol);
      skyGrad.addColorStop(0.46, midCol);
      skyGrad.addColorStop(0.61, glowCol);
      skyGrad.addColorStop(0.74, botCol);
      skyGrad.addColorStop(1, baseCol);
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, w, h);

      // 2. Subtle diagonal Milky Way dust wash (whisper-faint at twilight, blooming into orbit)
      const mwAlpha = lerp(0.14, 1.0, smoothstep(0.28, 0.85, z));
      ctx.save();
      ctx.globalAlpha = mwAlpha;
      const mwShiftY = -h * 0.05 * z;
      ctx.drawImage(this.milkyWayCanvas, 0, mwShiftY, w, h);
      ctx.restore();

      // 3. Stars: earliest bright stars near cobalt zenith at twilight -> full orbital field
      const starCrisp = smoothstep(0.45, 0.92, z);
      for (const s of this.starsSummit) {
        const twinkle = reducedMotion ? 1 : 0.78 + 0.22 * Math.sin(timeSec * s.speed + s.phase);
        const sy = (s.y - z * 0.065) * h;
        if (sy < -4 || sy > h * 0.64) continue;
        // Fade gently near lower twilight glow band when near summit
        const horizonFade = lerp(1 - smoothstep(0.18, 0.44, s.y), 1, starCrisp);
        const brightBoost = s.r > 1.3 ? lerp(1.55, 1.0, starCrisp) : 1;
        const radius = s.r * lerp(1.0, 0.92, starCrisp);
        const alpha = clamp(s.a * twinkle * horizonFade * lerp(0.38, 1.15, starCrisp) * brightBoost, 0, 1);
        if (alpha < 0.01) continue;
        ctx.fillStyle = `rgba(${s.tint}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x * w, sy, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      if (starCrisp > 0.01) {
        for (const s of this.starsOrbit) {
          const twinkle = reducedMotion ? 1 : 0.85 + 0.15 * Math.sin(timeSec * s.speed + s.phase);
          const alpha = clamp(s.a * twinkle * starCrisp * 0.95, 0, 1);
          ctx.fillStyle = `rgba(${s.tint}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 4. Luminous post-sunset horizon afterglow (summit -> fading above cloud deck)
      const duskAlpha = 1 - smoothstep(0.05, 0.44, z);
      if (duskAlpha > 0.005) {
        const horizonY = h * (0.66 + z * 0.45);
        const bandTop = horizonY - h * 0.22;
        const bandBot = horizonY + h * 0.14;
        const bandGrad = ctx.createLinearGradient(0, bandTop, 0, bandBot);
        bandGrad.addColorStop(0, 'rgba(252, 174, 118, 0)');
        bandGrad.addColorStop(0.58, `rgba(252, 174, 118, ${(0.26 * duskAlpha).toFixed(3)})`);
        bandGrad.addColorStop(1, 'rgba(252, 174, 118, 0)');
        ctx.fillStyle = bandGrad;
        ctx.fillRect(0, bandTop, w, bandBot - bandTop);

        const duskGrad = ctx.createRadialGradient(w * 0.50, horizonY, w * 0.04, w * 0.50, horizonY, Math.max(w * 0.9, h * 0.46));
        duskGrad.addColorStop(0, `rgba(255, 232, 182, ${(0.66 * duskAlpha).toFixed(3)})`);
        duskGrad.addColorStop(0.26, `rgba(252, 182, 122, ${(0.44 * duskAlpha).toFixed(3)})`);
        duskGrad.addColorStop(0.56, `rgba(226, 126, 114, ${(0.20 * duskAlpha).toFixed(3)})`);
        duskGrad.addColorStop(1, 'rgba(180, 102, 122, 0)');
        ctx.fillStyle = duskGrad;
        ctx.fillRect(0, 0, w, h);
      }

      // 5. Twilight Pacific Ocean & stylized Maui + Hawaiian chain reveal (3-11 s)
      const oceanAlpha = smoothstep(0.10, 0.34, z) * (1 - smoothstep(0.72, 0.92, z));
      if (oceanAlpha > 0.005) {
        const oceanGrad = ctx.createRadialGradient(w * 0.48, h * 0.56, w * 0.04, w * 0.5, h * 0.56, Math.max(w, h) * 0.85);
        oceanGrad.addColorStop(0, `rgba(52, 86, 136, ${(oceanAlpha * 0.96).toFixed(3)})`);
        oceanGrad.addColorStop(0.62, `rgba(24, 44, 82, ${(oceanAlpha * 0.98).toFixed(3)})`);
        oceanGrad.addColorStop(1, `rgba(10, 18, 38, ${(oceanAlpha * 0.94).toFixed(3)})`);
        ctx.fillStyle = oceanGrad;
        ctx.fillRect(0, 0, w, h);

        const oceanSunset = oceanAlpha * (1 - smoothstep(0.32, 0.72, z));
        if (oceanSunset > 0.005) {
          const sheenGrad = ctx.createRadialGradient(w * 0.22, h * 0.62, w * 0.02, w * 0.22, h * 0.62, Math.max(w, h) * 0.68);
          sheenGrad.addColorStop(0, `rgba(238, 146, 108, ${(0.24 * oceanSunset).toFixed(3)})`);
          sheenGrad.addColorStop(0.5, `rgba(176, 108, 134, ${(0.10 * oceanSunset).toFixed(3)})`);
          sheenGrad.addColorStop(1, 'rgba(176, 108, 134, 0)');
          ctx.fillStyle = sheenGrad;
          ctx.fillRect(0, 0, w, h);
        }

        this.drawHawaiiChain(ctx, z, oceanAlpha);
      }

      // 6. Layered cloud sea drifting softly beneath summit -> peeling into wispy clouds
      const cloudSeaAlpha = 1 - smoothstep(0.18, 0.58, z);
      if (cloudSeaAlpha > 0.005) {
        this.drawCloudSeaFar(ctx, z, timeSec, cloudSeaAlpha);
      }

      // 7. Distant coastline silhouette & faint coastal light specks peeking through cloud gap
      const gapAlpha = 1 - smoothstep(0.06, 0.28, z);
      if (gapAlpha > 0.005) {
        const coastBaseY = h * (0.715 + z * 0.55);
        ctx.fillStyle = `rgba(68, 56, 84, ${(0.76 * gapAlpha).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(0, h);
        ctx.lineTo(0, coastBaseY + 26);
        ctx.quadraticCurveTo(w * 0.28, coastBaseY + 6, w * 0.5, coastBaseY + 10);
        ctx.quadraticCurveTo(w * 0.78, coastBaseY + 18, w, coastBaseY + 34);
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fill();

        const specks = [
          { x: 0.448, y: 0.706, r: 5.5, a: 0.62 },
          { x: 0.484, y: 0.714, r: 8.0, a: 0.85 },
          { x: 0.518, y: 0.710, r: 6.2, a: 0.66 },
          { x: 0.552, y: 0.717, r: 4.8, a: 0.48 },
        ];
        for (const sp of specks) {
          const pulse = reducedMotion ? 1 : 0.88 + 0.12 * Math.sin(timeSec * 0.9 + sp.x * 20);
          const sx = w * sp.x;
          const sy = h * (sp.y + z * 0.58);
          const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, sp.r);
          g.addColorStop(0, `rgba(248, 210, 170, ${(sp.a * gapAlpha * pulse).toFixed(3)})`);
          g.addColorStop(0.45, `rgba(212, 155, 117, ${(sp.a * 0.42 * gapAlpha * pulse).toFixed(3)})`);
          g.addColorStop(1, 'rgba(212, 155, 117, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(sx, sy, sp.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Near wispy cloud bank flanking the gap so the coastal specks peek naturally between clouds
      if (cloudSeaAlpha > 0.005) {
        this.drawCloudSeaNear(ctx, z, timeSec, cloudSeaAlpha);
      }

      // 8. Curved Earth limb entering lower frame (7-15 s)
      const earthAlpha = smoothstep(0.56, 0.84, z);
      if (earthAlpha > 0.005) {
        this.drawEarthLimb(ctx, z, timeSec, earthAlpha);
      }

      // 9. Minimalist volcanic basalt Haleakalā summit foreground (0-3 s parallax drop)
      const ridgeDrop = smoothstep(0, 0.28, z);
      if (ridgeDrop < 0.999) {
        this.drawSummitRidge(ctx, z, ridgeDrop);
      }
    }

    drawCloudLayer(ctx, layerIdx, z, timeSec, alpha) {
      const w = this.width;
      const h = this.height;
      const peel = smoothstep(0.08, 0.56, z);
      const baseShift = Math.pow(z, 1.1) * h * 0.62;

      for (const puff of this.cloudPuffs) {
        if (puff.layer !== layerIdx) continue;
        const drift = reducedMotion ? 0 : timeSec * puff.speed;
        const wrapX = ((puff.x + drift) % 1.45 + 1.45) % 1.45 - 0.22;
        const distFromCenter = Math.abs(wrapX - 0.5);

        // Gently part the nearest cloud bank around the center gap so coastal specks peek softly through
        const gapDim = layerIdx === 2 ? smoothstep(0.04, 0.22, distFromCenter) * 0.82 + 0.18 : 1;
        const layerBaseY = h * (0.628 + layerIdx * 0.046) + baseShift * (0.88 + layerIdx * 0.22);

        const px = wrapX * w;
        const py = layerBaseY + puff.yOff * h;
        const rx = puff.w * w * lerp(1.18, 1.48, peel);
        const ry = puff.h * h * lerp(1.08, 0.62, peel);

        const cTop = layerIdx === 0 ? '255, 208, 162' : layerIdx === 1 ? '238, 168, 148' : '184, 132, 146';
        const cBot = layerIdx === 0 ? '208, 136, 130' : layerIdx === 1 ? '144, 104, 140' : '92, 78, 114';
        const cEdge = layerIdx === 0 ? '178, 112, 124' : layerIdx === 1 ? '116, 88, 128' : '72, 64, 98';
        const effAlpha = clamp(puff.a * alpha * gapDim * 1.25, 0, 1);

        ctx.save();
        ctx.translate(px, py);
        ctx.scale(1, ry / rx);
        // Gradient defined in LOCAL translated coordinates (0, 0) so every puff renders richly
        const grad = ctx.createRadialGradient(0, -rx * 0.18, rx * 0.04, 0, 0, rx);
        grad.addColorStop(0, `rgba(${cTop}, ${effAlpha.toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(${cBot}, ${(effAlpha * 0.58).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${cEdge}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    drawCloudSeaFar(ctx, z, timeSec, alpha) {
      this.drawCloudLayer(ctx, 0, z, timeSec, alpha);
      this.drawCloudLayer(ctx, 1, z, timeSec, alpha);
    }

    drawCloudSeaNear(ctx, z, timeSec, alpha) {
      this.drawCloudLayer(ctx, 2, z, timeSec, alpha);
    }

    drawHawaiiChain(ctx, z, oceanAlpha) {
      const w = this.width;
      const h = this.height;
      const minDim = Math.min(w, h);

      // Exponential scale pullback so Maui feels huge at lift-off, crisp at z=0.45, tiny speck at z=0.80
      const u = clamp((z - 0.14) / 0.72, 0, 1);
      const scale = minDim * 1.18 * Math.pow(0.068, Math.pow(u, 0.92));
      const cx = w * 0.5;
      const cy = h * lerp(0.56, 0.53, u);

      const islandVisibility = smoothstep(0.14, 0.30, z) * (1 - smoothstep(0.75, 0.90, z));
      if (islandVisibility < 0.005) return;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(lerp(-0.04, -0.14, u));
      ctx.globalAlpha = islandVisibility;

      const drawPoly = (pts) => {
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const x = pts[i][0] * scale;
          const y = pts[i][1] * scale;
          if (i === 0) ctx.moveTo(x, y);
          else {
            const prev = pts[i - 1];
            const mx = ((prev[0] + pts[i][0]) * 0.5) * scale;
            const my = ((prev[1] + pts[i][1]) * 0.5) * scale;
            ctx.quadraticCurveTo(prev[0] * scale, prev[1] * scale, mx, my);
          }
        }
        const last = pts[pts.length - 1];
        const first = pts[0];
        ctx.quadraticCurveTo(last[0] * scale, last[1] * scale, first[0] * scale, first[1] * scale);
        ctx.closePath();
      };

      const drawLights = (lights) => {
        for (const l of lights) {
          const lx = l.x * scale;
          const ly = l.y * scale;
          const lr = Math.max(1.8, l.r * clamp(scale * 0.022, 1.4, 5.2));
          const g = ctx.createRadialGradient(lx, ly, 0, lx, ly, lr);
          g.addColorStop(0, `rgba(248, 206, 162, ${(l.a * 0.92).toFixed(3)})`);
          g.addColorStop(0.45, `rgba(212, 155, 117, ${(l.a * 0.4).toFixed(3)})`);
          g.addColorStop(1, 'rgba(212, 155, 117, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(lx, ly, lr, 0, Math.PI * 2);
          ctx.fill();
        }
      };

      // Subtle twilight shallow-shelf ocean rim around Maui
      drawPoly(HAWAII_GEOM.maui);
      ctx.save();
      ctx.strokeStyle = `rgba(146, 182, 226, ${(0.34 * oceanAlpha).toFixed(3)})`;
      ctx.lineWidth = Math.max(2, scale * 0.032);
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();

      // Neighboring Hawaiian islands
      const neighborAlpha = smoothstep(0.28, 0.50, z);
      if (neighborAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = islandVisibility * neighborAlpha * 0.88;
        for (const nb of HAWAII_GEOM.neighbors) {
          drawPoly(nb.pts);
          ctx.fillStyle = '#282c42';
          ctx.fill();
          ctx.strokeStyle = 'rgba(146, 174, 214, 0.2)';
          ctx.lineWidth = Math.max(0.8, scale * 0.008);
          ctx.stroke();
          drawLights(nb.lights);
        }
        ctx.restore();
      }

      // Main Maui silhouette with soft volcanic relief gradient
      drawPoly(HAWAII_GEOM.maui);
      const mauiGrad = ctx.createLinearGradient(-0.45 * scale, -0.25 * scale, 0.45 * scale, 0.25 * scale);
      mauiGrad.addColorStop(0, '#38364e');
      mauiGrad.addColorStop(0.5, '#2c2d42');
      mauiGrad.addColorStop(1, '#483a50');
      ctx.fillStyle = mauiGrad;
      ctx.fill();

      ctx.strokeStyle = 'rgba(166, 190, 224, 0.34)';
      ctx.lineWidth = Math.max(0.8, scale * 0.007);
      ctx.stroke();

      // Subtle Haleakalā summit volcanic caldera shadow
      drawPoly(HAWAII_GEOM.crater);
      ctx.fillStyle = 'rgba(18, 16, 30, 0.42)';
      ctx.fill();

      // Warm amber coastal lights across valley & shores
      drawLights(HAWAII_GEOM.mauiLights);

      // Soft feathered high-altitude cloud wisps drifting above & around Maui (no hard line edges)
      const wispAlpha = smoothstep(0.18, 0.34, z) * (1 - smoothstep(0.62, 0.82, z));
      if (wispAlpha > 0.01) {
        const wispSpecs = [
          { x: -0.58, y: -0.34, rx: 0.56, ry: 0.09, rot: -0.06, a: 0.16 },
          { x: 0.08, y: -0.38, rx: 0.62, ry: 0.08, rot: 0.04, a: 0.13 },
          { x: 0.46, y: -0.26, rx: 0.44, ry: 0.07, rot: -0.05, a: 0.11 },
          { x: -0.34, y: 0.30, rx: 0.52, ry: 0.08, rot: 0.05, a: 0.12 },
          { x: 0.38, y: 0.34, rx: 0.58, ry: 0.09, rot: -0.04, a: 0.14 },
          { x: 0.72, y: 0.18, rx: 0.38, ry: 0.07, rot: 0.08, a: 0.09 },
        ];
        for (const ws of wispSpecs) {
          const rx = ws.rx * scale;
          const ry = ws.ry * scale;
          ctx.save();
          ctx.translate(ws.x * scale, ws.y * scale);
          ctx.rotate(ws.rot);
          ctx.scale(1, ry / rx);
          const wg = ctx.createRadialGradient(0, 0, rx * 0.05, 0, 0, rx);
          wg.addColorStop(0, `rgba(232, 206, 214, ${(ws.a * wispAlpha).toFixed(3)})`);
          wg.addColorStop(0.55, `rgba(164, 168, 204, ${(ws.a * 0.42 * wispAlpha).toFixed(3)})`);
          wg.addColorStop(1, 'rgba(164, 168, 204, 0)');
          ctx.fillStyle = wg;
          ctx.beginPath();
          ctx.arc(0, 0, rx, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      ctx.restore();
    }

    drawEarthLimb(ctx, z, timeSec, alpha) {
      const w = this.width;
      const h = this.height;
      const settle = smoothstep(0.56, 1.0, z);

      // Planet geometry: massive flat arc entering gracefully, settling with limb occupying bottom ~38-42%
      const radius = lerp(Math.max(w, h) * 3.1, Math.max(w * 1.56, h * 0.96), settle);
      const apexY = lerp(h * 1.08, h * 0.60, settle);
      const cx = w * 0.5;
      const cy = apexY + radius;

      ctx.save();
      ctx.globalAlpha = alpha;

      // 1. Soft atmospheric limb scattering glow (#5da4ff -> #8bc4ff low opacity)
      const haloThickness = Math.max(26, h * 0.085);
      const haloGrad = ctx.createRadialGradient(cx, cy, radius - 4, cx, cy, radius + haloThickness);
      haloGrad.addColorStop(0, 'rgba(139, 196, 255, 0.36)');
      haloGrad.addColorStop(0.22, 'rgba(93, 164, 255, 0.22)');
      haloGrad.addColorStop(0.58, 'rgba(62, 122, 214, 0.07)');
      haloGrad.addColorStop(1, 'rgba(30, 68, 136, 0)');
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, radius + haloThickness, 0, Math.PI * 2);
      ctx.fill();

      // 2. Clipped Earth disc surface
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.clip();

      const surfaceGrad = ctx.createRadialGradient(cx - w * 0.06, apexY - h * 0.08, h * 0.04, cx, apexY + h * 0.36, Math.max(w, h) * 0.85);
      surfaceGrad.addColorStop(0, '#1d3866');
      surfaceGrad.addColorStop(0.32, '#102242');
      surfaceGrad.addColorStop(0.75, '#081228');
      surfaceGrad.addColorStop(1, '#050914');
      ctx.fillStyle = surfaceGrad;
      ctx.fillRect(0, Math.max(0, apexY - 2), w, h - Math.max(0, apexY - 2) + 4);

      // Soft twilight terminator glow off the lower-right horizon edge
      const termX = cx + w * 0.42;
      const termY = apexY + h * 0.09;
      const termGrad = ctx.createRadialGradient(termX, termY, w * 0.02, termX, termY, Math.max(w * 0.65, h * 0.38));
      termGrad.addColorStop(0, 'rgba(242, 158, 106, 0.38)');
      termGrad.addColorStop(0.38, 'rgba(124, 178, 242, 0.22)');
      termGrad.addColorStop(1, 'rgba(12, 24, 48, 0)');
      ctx.fillStyle = termGrad;
      ctx.fillRect(0, Math.max(0, apexY - 2), w, h - Math.max(0, apexY - 2) + 4);

      // Faint curved cloud wisps on the planet surface
      ctx.strokeStyle = 'rgba(182, 206, 236, 0.12)';
      ctx.lineCap = 'round';
      for (const band of this.orbitClouds) {
        const drift = reducedMotion ? 0 : Math.sin(timeSec * 0.035 + band.angle * 3) * 0.015;
        const r = radius * band.radiusFrac;
        const aMid = -Math.PI / 2 + (band.angle + drift) * (w / radius) * 0.55;
        const span = band.arcLen * (w / radius) * 0.48;
        ctx.lineWidth = band.thick;
        ctx.globalAlpha = alpha * band.alpha;
        ctx.beginPath();
        ctx.arc(cx, cy, r, aMid - span, aMid + span);
        ctx.stroke();
      }
      ctx.globalAlpha = alpha;

      // Delicate distant island/coastal amber light specks in the dark Pacific
      const farLights = [
        { dx: -0.06, dy: 0.12, r: 2.8, a: 0.55 },
        { dx: -0.045, dy: 0.128, r: 3.4, a: 0.72 },
        { dx: -0.018, dy: 0.145, r: 2.5, a: 0.48 },
        { dx: 0.015, dy: 0.168, r: 3.0, a: 0.54 },
        { dx: -0.09, dy: 0.105, r: 2.2, a: 0.42 },
      ];
      for (const fl of farLights) {
        const fx = cx + w * fl.dx;
        const fy = apexY + h * fl.dy;
        const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, fl.r);
        g.addColorStop(0, `rgba(248, 208, 168, ${(fl.a * alpha).toFixed(3)})`);
        g.addColorStop(0.5, `rgba(212, 155, 117, ${(fl.a * 0.35 * alpha).toFixed(3)})`);
        g.addColorStop(1, 'rgba(212, 155, 117, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(fx, fy, fl.r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();

      // 3. Delicate upper atmospheric rim line
      ctx.strokeStyle = 'rgba(139, 196, 255, 0.34)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, -Math.PI * 0.72, -Math.PI * 0.28);
      ctx.stroke();

      ctx.restore();
    }

    drawSummitRidge(ctx, z, drop) {
      const w = this.width;
      const h = this.height;
      const farDropY = drop * h * 0.42;
      const nearDropY = drop * h * 0.54;
      const ridgeAlpha = 1 - smoothstep(0.18, 0.28, z);

      ctx.save();
      ctx.globalAlpha = ridgeAlpha;

      // Far basalt ridge lifted into warm post-sunset volcanic rock
      const farGrad = ctx.createLinearGradient(0, h * 0.73 + farDropY, 0, h + farDropY);
      farGrad.addColorStop(0, '#5c495e');
      farGrad.addColorStop(1, '#3a2f44');
      ctx.fillStyle = farGrad;
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(0, h * 0.805 + farDropY);
      ctx.quadraticCurveTo(w * 0.19, h * 0.742 + farDropY, w * 0.38, h * 0.778 + farDropY);
      ctx.quadraticCurveTo(w * 0.56, h * 0.812 + farDropY, w * 0.74, h * 0.754 + farDropY);
      ctx.quadraticCurveTo(w * 0.88, h * 0.712 + farDropY, w, h * 0.768 + farDropY);
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();

      // Two-pass warm alpenglow rim highlight along far crest
      ctx.beginPath();
      ctx.moveTo(0, h * 0.805 + farDropY);
      ctx.quadraticCurveTo(w * 0.19, h * 0.742 + farDropY, w * 0.38, h * 0.778 + farDropY);
      ctx.quadraticCurveTo(w * 0.56, h * 0.812 + farDropY, w * 0.74, h * 0.754 + farDropY);
      ctx.quadraticCurveTo(w * 0.88, h * 0.712 + farDropY, w, h * 0.768 + farDropY);
      ctx.strokeStyle = 'rgba(255, 192, 138, 0.26)';
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 218, 172, 0.58)';
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // Near volcanic Haleakalā summit slope underfoot
      const nearGrad = ctx.createLinearGradient(0, h * 0.79 + nearDropY, 0, h + nearDropY);
      nearGrad.addColorStop(0, '#3f3246');
      nearGrad.addColorStop(1, '#251e30');
      ctx.fillStyle = nearGrad;
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(0, h * 0.86 + nearDropY);
      ctx.quadraticCurveTo(w * 0.24, h * 0.78 + nearDropY, w * 0.48, h * 0.848 + nearDropY);
      ctx.quadraticCurveTo(w * 0.68, h * 0.892 + nearDropY, w * 0.86, h * 0.822 + nearDropY);
      ctx.quadraticCurveTo(w * 0.94, h * 0.796 + nearDropY, w, h * 0.828 + nearDropY);
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();

      // Subtle warm dusk rim highlight along near ridge crest
      ctx.beginPath();
      ctx.moveTo(0, h * 0.86 + nearDropY);
      ctx.quadraticCurveTo(w * 0.24, h * 0.78 + nearDropY, w * 0.48, h * 0.848 + nearDropY);
      ctx.quadraticCurveTo(w * 0.68, h * 0.892 + nearDropY, w * 0.86, h * 0.822 + nearDropY);
      ctx.quadraticCurveTo(w * 0.94, h * 0.796 + nearDropY, w, h * 0.828 + nearDropY);
      ctx.strokeStyle = 'rgba(238, 172, 136, 0.30)';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      ctx.restore();
    }
  }

  /* -------------------------------------------------------------------------
   * Screen Wake Lock Controller
   * ---------------------------------------------------------------------- */
  const wakeLock = {
    sentinel: null,
    desired: false,
    events: [],
    async request() {
      this.desired = true;
      if (this.sentinel && !this.sentinel.released) return;
      try {
        if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
          this.sentinel = await navigator.wakeLock.request('screen');
          this.events.push('requested');
          this.sentinel.addEventListener('release', () => {
            this.events.push('released');
          });
        }
      } catch {
        // Unsupported or blocked (e.g. low power mode) — degrade gracefully
      }
    },
    async release() {
      this.desired = false;
      const current = this.sentinel;
      this.sentinel = null;
      if (current) {
        try {
          await current.release();
        } catch {
          // Ignore already-released locks
        }
      }
    },
  };

  /* -------------------------------------------------------------------------
   * DOM References & App State
   * ---------------------------------------------------------------------- */
  const el = {
    body: document.body,
    canvas: document.getElementById('scene-canvas'),
    btnHistory: document.getElementById('btn-history'),
    btnSettings: document.getElementById('btn-settings'),
    viewHome: document.getElementById('view-home'),
    viewSession: document.getElementById('view-session'),
    viewComplete: document.getElementById('view-complete'),
    setupDisplay: document.getElementById('setup-display'),
    presetPills: Array.from(document.querySelectorAll('.preset-pill')),
    btnDec: document.getElementById('btn-dec'),
    btnInc: document.getElementById('btn-inc'),
    customMinutes: document.getElementById('custom-minutes'),
    btnBegin: document.getElementById('btn-begin'),
    sessionStage: document.getElementById('session-stage'),
    settleIndicator: document.getElementById('settle-indicator'),
    settleCount: document.getElementById('settle-count'),
    sessionDisplay: document.getElementById('session-display'),
    pausedLabel: document.getElementById('paused-label'),
    arcProgress: document.getElementById('arc-progress'),
    arcDot: document.getElementById('arc-dot'),
    arcDotGlow: document.getElementById('arc-dot-glow'),
    sessionControls: document.getElementById('session-controls'),
    btnToggleOpenEyes: document.getElementById('btn-toggle-open-eyes'),
    openEyesLabel: document.getElementById('open-eyes-label'),
    btnPause: document.getElementById('btn-pause'),
    btnEnd: document.getElementById('btn-end'),
    earlyEndPrompt: document.getElementById('early-end-prompt'),
    earlyEndTitle: document.getElementById('early-end-title'),
    btnSaveEarly: document.getElementById('btn-save-early'),
    btnDiscardEarly: document.getElementById('btn-discard-early'),
    completeSummary: document.getElementById('complete-summary'),
    btnDone: document.getElementById('btn-done'),
    btnReplay: document.getElementById('btn-replay'),
    skipHint: document.getElementById('skip-hint'),
    sheetBackdrop: document.getElementById('sheet-backdrop'),
    sheetHistory: document.getElementById('sheet-history'),
    btnCloseHistory: document.getElementById('btn-close-history'),
    historyWeekdays: document.getElementById('history-weekdays'),
    historyGrid: document.getElementById('history-grid'),
    historySummary: document.getElementById('history-summary'),
    historyNotice: document.getElementById('history-notice'),
    btnExportJson: document.getElementById('btn-export-json'),
    btnImportJson: document.getElementById('btn-import-json'),
    inputImportFile: document.getElementById('input-import-file'),
    btnClearData: document.getElementById('btn-clear-data'),
    clearConfirmRow: document.getElementById('clear-confirm-row'),
    btnClearConfirm: document.getElementById('btn-clear-confirm'),
    btnClearCancel: document.getElementById('btn-clear-cancel'),
    sheetSettings: document.getElementById('sheet-settings'),
    btnCloseSettings: document.getElementById('btn-close-settings'),
    segBtns: Array.from(document.querySelectorAll('.seg-btn')),
    optOpenEyes: document.getElementById('opt-open-eyes'),
    optOpenChime: document.getElementById('opt-open-chime'),
    optHalfwayPing: document.getElementById('opt-halfway-ping'),
    optCloseChime: document.getElementById('opt-close-chime'),
    optOrbitalOutro: document.getElementById('opt-orbital-outro'),
    optVibration: document.getElementById('opt-vibration'),
    optVolume: document.getElementById('opt-volume'),
    volumeReadout: document.getElementById('volume-readout'),
    btnTestChime: document.getElementById('btn-test-chime'),
    btnPreviewOutro: document.getElementById('btn-preview-outro'),
    btnUpdateApp: document.getElementById('btn-update-app'),
    updateAppStatus: document.getElementById('update-app-status'),
    btnFullReset: document.getElementById('btn-full-reset'),
    fullResetConfirm: document.getElementById('full-reset-confirm'),
    btnResetExportBackup: document.getElementById('btn-reset-export-backup'),
    btnFullResetConfirm: document.getElementById('btn-full-reset-confirm'),
    btnFullResetCancel: document.getElementById('btn-full-reset-cancel'),
    fullResetStatus: document.getElementById('full-reset-status'),
    srStatus: document.getElementById('sr-status'),
  };

  let settings = loadSettings();
  let history = loadHistory();

  const audio = new HaleakalaAudio();
  audio.setVolume(settings.volume);
  const scene = new HaleakalaScene(el.canvas);

  // Timer & session state
  let appState = 'home'; // 'home' | 'settle' | 'running' | 'paused' | 'outro' | 'complete'
  let sessionDurationMs = settings.durationMin * 60000;
  let endTimestamp = 0;
  let settleEndTimestamp = 0;
  let remainingMs = sessionDurationMs;
  let halfwayTimestamp = 0;
  let halfwayFired = false;
  let sessionLogged = false;
  let isPreviewOutro = false;
  let activeCompletedMin = settings.durationMin;
  let pendingEarlyMinutes = 0;
  let timerInterval = null;
  let controlsHideTimer = null;
  let peekTimer = null;
  let openSheet = null;
  let activeNoticeTimer = null;
  let isAppActionRunning = false;

  // Initialize SVG progress arc
  el.arcProgress.style.strokeDasharray = `${ARC_CIRCUMFERENCE}`;
  el.arcProgress.style.strokeDashoffset = `${ARC_CIRCUMFERENCE}`;

  function announce(text) {
    el.srStatus.textContent = '';
    window.setTimeout(() => {
      el.srStatus.textContent = text;
    }, 20);
  }

  function setAppState(nextState) {
    appState = nextState;
    el.body.dataset.state = nextState;
  }

  function showView(viewEl) {
    for (const v of [el.viewHome, el.viewSession, el.viewComplete]) {
      if (v === viewEl) {
        v.hidden = false;
        requestAnimationFrame(() => v.classList.add('is-active'));
      } else {
        v.classList.remove('is-active');
        v.hidden = true;
      }
    }
  }

  function updateSetupDisplay() {
    const mins = clamp(Math.round(settings.durationMin), 1, 90);
    settings.durationMin = mins;
    el.setupDisplay.textContent = `${mins}:00`;
    el.customMinutes.value = String(mins);

    for (const pill of el.presetPills) {
      const pMin = Number(pill.dataset.minutes);
      const selected = pMin === mins;
      pill.classList.toggle('is-selected', selected);
      pill.setAttribute('aria-pressed', String(selected));
    }
  }

  function syncSettingsUI() {
    updateSetupDisplay();

    for (const btn of el.segBtns) {
      const selected = Number(btn.dataset.settle) === settings.settleSec;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    }

    el.optOpenEyes.checked = settings.openEyes;
    el.optOpenChime.checked = settings.openingChime;
    el.optHalfwayPing.checked = settings.halfwayPing;
    el.optCloseChime.checked = settings.closingChime;
    el.optOrbitalOutro.checked = settings.orbitalOutro;
    el.optVibration.checked = settings.vibration;

    const pct = Math.round(settings.volume * 100);
    el.optVolume.value = String(pct);
    el.volumeReadout.textContent = `${pct}%`;
    audio.setVolume(settings.volume);

    applyOpenEyesVisual();
  }

  function saveSettings() {
    safeWriteJSON(STORAGE_KEYS.settings, settings);
  }

  function setDurationMinutes(mins) {
    const clamped = clamp(Math.round(mins) || 1, 1, 90);
    settings.durationMin = clamped;
    saveSettings();
    updateSetupDisplay();
  }

  function applyOpenEyesVisual() {
    const isHiddenDigits = Boolean(settings.openEyes);
    el.viewSession.classList.toggle('is-open-eyes', isHiddenDigits);
    el.btnToggleOpenEyes.setAttribute('aria-pressed', String(isHiddenDigits));
    el.openEyesLabel.textContent = isHiddenDigits ? 'Hidden' : 'Digits';
  }

  function updateProgressArc(progress) {
    const p = clamp(progress, 0, 1);
    el.arcProgress.style.strokeDashoffset = `${ARC_CIRCUMFERENCE * (1 - p)}`;

    const angle = -Math.PI / 2 + p * Math.PI * 2;
    const cx = 120 + Math.cos(angle) * ARC_RADIUS;
    const cy = 120 + Math.sin(angle) * ARC_RADIUS;
    el.arcDot.setAttribute('cx', cx.toFixed(2));
    el.arcDot.setAttribute('cy', cy.toFixed(2));
    el.arcDotGlow.setAttribute('cx', cx.toFixed(2));
    el.arcDotGlow.setAttribute('cy', cy.toFixed(2));
    const showDot = p > 0.002 && p < 1 ? '1' : '0';
    el.arcDot.setAttribute('opacity', showDot);
    el.arcDotGlow.setAttribute('opacity', p > 0.002 && p < 1 ? '0.85' : '0');
  }

  function revealSessionControls(autoHide = true) {
    if (controlsHideTimer) {
      clearTimeout(controlsHideTimer);
      controlsHideTimer = null;
    }
    el.sessionControls.classList.add('is-visible');
    if (autoHide && (appState === 'running' || appState === 'settle')) {
      controlsHideTimer = window.setTimeout(() => {
        if ((appState === 'running' || appState === 'settle') && el.earlyEndPrompt.hidden) {
          el.sessionControls.classList.remove('is-visible');
        }
      }, CONTROLS_AUTOHIDE_MS);
    }
  }

  function triggerPeekDigits() {
    if (!settings.openEyes || (appState !== 'running' && appState !== 'paused')) return;
    if (peekTimer) clearTimeout(peekTimer);
    el.viewSession.classList.add('is-peeking');
    peekTimer = window.setTimeout(() => {
      el.viewSession.classList.remove('is-peeking');
      peekTimer = null;
    }, PEEK_DURATION_MS);
  }

  function clearTimerInterval() {
    if (timerInterval !== null) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function startTimerInterval() {
    clearTimerInterval();
    timerInterval = window.setInterval(reconcileTimer, 200);
  }

  /* -------------------------------------------------------------------------
   * Session Lifecycle
   * ---------------------------------------------------------------------- */
  function beginSession() {
    closeSheet();
    audio.ensureContext();
    audio.stopOutroImmediate();

    sessionDurationMs = settings.durationMin * 60000;
    remainingMs = sessionDurationMs;
    activeCompletedMin = settings.durationMin;
    halfwayFired = false;
    sessionLogged = false;
    isPreviewOutro = false;
    pendingEarlyMinutes = 0;

    el.earlyEndPrompt.hidden = true;
    el.pausedLabel.hidden = true;
    el.btnPause.textContent = 'Pause';
    el.viewSession.classList.remove('is-peeking');
    el.sessionDisplay.textContent = formatDuration(remainingMs);
    updateProgressArc(0);
    applyOpenEyesVisual();
    showView(el.viewSession);
    wakeLock.request();

    if (settings.settleSec > 0) {
      setAppState('settle');
      el.viewSession.classList.add('is-settling');
      el.settleIndicator.hidden = false;
      el.settleCount.textContent = String(settings.settleSec);
      settleEndTimestamp = Date.now() + settings.settleSec * 1000;
      announce(`Settle in for ${settings.settleSec} seconds`);
      revealSessionControls(true);
      startTimerInterval();
    } else {
      startActiveMeditation();
    }
  }

  function startActiveMeditation() {
    const now = Date.now();
    setAppState('running');
    el.viewSession.classList.remove('is-settling');
    el.settleIndicator.hidden = true;
    remainingMs = sessionDurationMs;
    endTimestamp = now + remainingMs;
    halfwayTimestamp = now + sessionDurationMs / 2;
    halfwayFired = false;

    el.sessionDisplay.textContent = formatDuration(remainingMs);
    updateProgressArc(0);
    if (settings.openingChime) audio.playChime('opening');
    triggerVibration([30, 80, 30]);
    announce('Session started');
    revealSessionControls(true);
    startTimerInterval();
  }

  function reconcileTimer() {
    const now = Date.now();

    if (appState === 'settle') {
      const left = settleEndTimestamp - now;
      if (left <= 0) {
        startActiveMeditation();
        return;
      }
      el.settleCount.textContent = String(Math.ceil(left / 1000));
      return;
    }

    if (appState !== 'running') return;

    const left = endTimestamp - now;
    remainingMs = Math.max(0, left);

    if (left <= 0) {
      completeSession();
      return;
    }

    // Fire optional halfway ping at most once
    if (settings.halfwayPing && !halfwayFired && now >= halfwayTimestamp) {
      halfwayFired = true;
      audio.playChime('halfway');
      triggerVibration(40);
    }

    el.sessionDisplay.textContent = formatDuration(remainingMs);
    const elapsed = sessionDurationMs - remainingMs;
    updateProgressArc(sessionDurationMs > 0 ? elapsed / sessionDurationMs : 0);
  }

  function togglePause() {
    if (appState === 'running') {
      reconcileTimer();
      if (appState !== 'running') return;
      setAppState('paused');
      clearTimerInterval();
      el.pausedLabel.hidden = false;
      el.btnPause.textContent = 'Resume';
      revealSessionControls(false);
      wakeLock.release();
      announce('Paused');
    } else if (appState === 'paused') {
      const now = Date.now();
      const elapsed = sessionDurationMs - remainingMs;
      endTimestamp = now + remainingMs;
      halfwayTimestamp = now + (sessionDurationMs / 2 - elapsed);
      setAppState('running');
      el.pausedLabel.hidden = true;
      el.btnPause.textContent = 'Pause';
      revealSessionControls(true);
      wakeLock.request();
      startTimerInterval();
      announce('Resumed');
    } else if (appState === 'settle') {
      // Ending settle-in pauses cleanly straight into ready-to-start active time
      setAppState('paused');
      clearTimerInterval();
      el.viewSession.classList.remove('is-settling');
      el.settleIndicator.hidden = true;
      el.pausedLabel.hidden = false;
      el.btnPause.textContent = 'Resume';
      revealSessionControls(false);
      wakeLock.release();
    }
  }

  function logSessionMinutes(minutes) {
    const mins = Math.max(1, Math.round(minutes));
    const key = toLocalDateKey(new Date());
    history[key] = (history[key] || 0) + mins;
    saveHistory(history);
    renderHistory();
  }

  function completeSession() {
    clearTimerInterval();
    if (peekTimer) {
      clearTimeout(peekTimer);
      peekTimer = null;
    }
    el.viewSession.classList.remove('is-peeking');
    updateProgressArc(1);
    el.sessionDisplay.textContent = '0:00';

    if (!sessionLogged) {
      logSessionMinutes(activeCompletedMin);
      sessionLogged = true;
    }

    triggerVibration([45, 110, 45, 110, 65]);
    announce(`Complete. ${activeCompletedMin} minutes logged.`);

    if (settings.orbitalOutro) {
      startOrbitalSequence({ isPreview: false, summaryText: `Complete · ${activeCompletedMin} min`, playClosingBell: settings.closingChime });
    } else {
      if (settings.closingChime) audio.playChime('closing');
      wakeLock.release();
      setAppState('complete');
      el.completeSummary.textContent = `Complete · ${activeCompletedMin} min`;
      el.btnReplay.hidden = true;
      el.skipHint.classList.remove('is-visible');
      showView(el.viewComplete);
    }
  }

  function startOrbitalSequence({ isPreview, summaryText, playClosingBell }) {
    isPreviewOutro = isPreview;
    setAppState('outro');
    el.completeSummary.textContent = summaryText;
    el.btnReplay.hidden = false;
    el.skipHint.classList.add('is-visible');

    // Keep completion view hidden until ~12 s into the outro
    el.viewHome.classList.remove('is-active');
    el.viewHome.hidden = true;
    el.viewSession.classList.remove('is-active');
    el.viewSession.hidden = true;
    el.viewComplete.classList.remove('is-active');
    el.viewComplete.hidden = true;

    wakeLock.request();
    audio.ensureContext();
    audio.playOrbitalOutro({ playClosingBell });

    let overlayShown = false;
    scene.startOutro(
      () => {
        el.skipHint.classList.remove('is-visible');
        setAppState('complete');
        if (!overlayShown) {
          overlayShown = true;
          showView(el.viewComplete);
        }
        // Release Wake Lock once orbital rest settles
        wakeLock.release();
      },
      (t) => {
        if (t > 0.25) {
          el.skipHint.classList.add('is-visible');
        }
        if (t >= 0.8 && !overlayShown) {
          overlayShown = true;
          el.skipHint.classList.remove('is-visible');
          showView(el.viewComplete);
        }
      }
    );
  }

  function skipOutroToRest() {
    if (appState !== 'outro') return;
    el.skipHint.classList.remove('is-visible');
    audio.fadeOutOutro(1.0);
    scene.settleOutroNow();
  }

  function requestEndSession() {
    if (appState !== 'settle' && appState !== 'running' && appState !== 'paused') return;
    if (appState === 'running') {
      reconcileTimer();
      if (appState !== 'running') return;
    }

    const elapsedMs = appState === 'settle' ? 0 : Math.max(0, sessionDurationMs - remainingMs);
    const fullMinutes = Math.floor(elapsedMs / 60000);

    clearTimerInterval();
    if (controlsHideTimer) {
      clearTimeout(controlsHideTimer);
      controlsHideTimer = null;
    }
    el.sessionControls.classList.remove('is-visible');

    if (fullMinutes >= 1) {
      // Offer quiet save option without playing orbital outro
      setAppState('paused');
      pendingEarlyMinutes = fullMinutes;
      el.pausedLabel.hidden = true;
      el.earlyEndTitle.textContent = `Sat for ${fullMinutes} min`;
      el.btnSaveEarly.textContent = `Save ${fullMinutes} min`;
      el.earlyEndPrompt.hidden = false;
      wakeLock.release();
    } else {
      returnHomeFromSession();
    }
  }

  function saveEarlySession() {
    if (!sessionLogged && pendingEarlyMinutes >= 1) {
      logSessionMinutes(pendingEarlyMinutes);
      sessionLogged = true;
      announce(`Saved ${pendingEarlyMinutes} minutes`);
    }
    pendingEarlyMinutes = 0;
    returnHomeFromSession();
  }

  function returnHomeFromSession() {
    clearTimerInterval();
    audio.fadeOutOutro(0.6);
    wakeLock.release();
    pendingEarlyMinutes = 0;
    isPreviewOutro = false;
    el.earlyEndPrompt.hidden = true;
    el.pausedLabel.hidden = true;
    el.settleIndicator.hidden = true;
    el.viewSession.classList.remove('is-settling', 'is-peeking');
    el.skipHint.classList.remove('is-visible');
    if (peekTimer) {
      clearTimeout(peekTimer);
      peekTimer = null;
    }
    setAppState('home');
    showView(el.viewHome);
    scene.returnToSummit();
  }

  function previewOrbitalOutro() {
    closeSheet();
    audio.ensureContext();
    sessionLogged = false;
    startOrbitalSequence({ isPreview: true, summaryText: 'Orbital preview', playClosingBell: true });
  }

  function replayOutro() {
    audio.ensureContext();
    const summaryText = isPreviewOutro ? 'Orbital preview' : `Complete · ${activeCompletedMin} min`;
    // Replay NEVER logs a session
    startOrbitalSequence({ isPreview: isPreviewOutro, summaryText, playClosingBell: settings.closingChime });
  }

  /* -------------------------------------------------------------------------
   * History Tracker (Strictly Backward-Looking 28-Day Dot Grid)
   * ---------------------------------------------------------------------- */
  function showHistoryNotice(msg) {
    if (activeNoticeTimer) clearTimeout(activeNoticeTimer);
    el.historyNotice.textContent = msg;
    el.historyNotice.hidden = false;
    activeNoticeTimer = window.setTimeout(() => {
      el.historyNotice.hidden = true;
    }, 3600);
  }

  function renderHistory() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Build 28 local calendar days ending on today (oldest first)
    const days = [];
    for (let i = 27; i >= 0; i--) {
      const dt = new Date(today);
      dt.setDate(today.getDate() - i);
      const key = toLocalDateKey(dt);
      days.push({ date: dt, key, mins: history[key] || 0, isToday: i === 0 });
    }

    // Fixed Monday-first weekday initials so every row starts on Monday
    el.historyWeekdays.innerHTML = '';
    const letters = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    for (const letter of letters) {
      const span = document.createElement('span');
      span.className = 'weekday-label';
      span.textContent = letter;
      el.historyWeekdays.appendChild(span);
    }

    el.historyGrid.innerHTML = '';
    const firstDayColumn = ((days[0].date.getDay() + 6) % 7) + 1;
    days.forEach((day, index) => {
      const cell = document.createElement('div');
      cell.className = day.isToday ? 'history-cell is-today' : 'history-cell';
      if (index === 0 && firstDayColumn > 1) {
        cell.style.gridColumnStart = String(firstDayColumn);
      }
      cell.setAttribute('role', 'listitem');
      const label = day.mins > 0 ? `${day.key}: ${day.mins} min` : `${day.key}: quiet`;
      cell.setAttribute('aria-label', label);
      cell.title = label;

      const dot = document.createElement('span');
      dot.className = 'history-dot';
      if (day.mins >= 10) {
        dot.classList.add('is-deep');
      } else if (day.mins > 0) {
        dot.classList.add('is-light');
      }
      cell.appendChild(dot);
      el.historyGrid.appendChild(cell);
    });

    const keys = Object.keys(history);
    const totalDays = keys.length;
    const totalMins = keys.reduce((sum, k) => sum + (history[k] || 0), 0);
    el.historySummary.textContent = `${totalDays} ${totalDays === 1 ? 'day' : 'days'} · ${totalMins} min`;
  }

  function exportHistoryJson({ onExported = () => showHistoryNotice('Backup exported.') } = {}) {
    const payload = JSON.stringify(history, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${APP_ID}-history.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (typeof onExported === 'function') onExported();
  }

  function importHistoryJsonFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        const imported = sanitizeHistoryMap(parsed);
        const importedKeys = Object.keys(imported);
        if (importedKeys.length === 0 && Object.keys(parsed || {}).length > 0) {
          showHistoryNotice('No valid entries found.');
          return;
        }
        // Safe merge: keep the larger total per local date so re-importing never doubles minutes
        let mergedCount = 0;
        for (const [k, v] of Object.entries(imported)) {
          if (!history[k] || v > history[k]) {
            history[k] = v;
            mergedCount++;
          }
        }
        saveHistory(history);
        renderHistory();
        showHistoryNotice(mergedCount > 0 ? `Merged ${mergedCount} ${mergedCount === 1 ? 'day' : 'days'}.` : 'Already up to date.');
      } catch {
        showHistoryNotice('Could not read JSON file.');
      }
    };
    reader.readAsText(file);
  }

  /* -------------------------------------------------------------------------
   * App Data & Updates (Scoped strictly to APP_ID)
   * ---------------------------------------------------------------------- */
  function setAppActionBusy(busy) {
    el.btnUpdateApp.disabled = busy;
    el.btnFullReset.disabled = busy;
    el.btnFullResetConfirm.disabled = busy;
    el.btnFullResetCancel.disabled = busy;
  }

  function setInlineStatus(targetEl, msg) {
    targetEl.textContent = msg;
    targetEl.hidden = !msg;
    if (msg) announce(msg);
  }

  function resetFullResetConfirmUI() {
    el.fullResetConfirm.hidden = true;
    el.btnFullReset.setAttribute('aria-expanded', 'false');
  }

  async function handleUpdateApp() {
    if (isAppActionRunning) return;
    isAppActionRunning = true;
    setAppActionBusy(true);
    resetFullResetConfirmUI();
    setInlineStatus(el.fullResetStatus, '');
    setInlineStatus(el.updateAppStatus, 'Checking connection…');

    try {
      const online = await checkConnectivity();
      if (!online) {
        setInlineStatus(el.updateAppStatus, "Offline — couldn't update right now");
        return;
      }

      setInlineStatus(el.updateAppStatus, 'Updating…');
      await unregisterAppServiceWorkers();
      await deleteAppCaches();
      reloadFresh();
    } finally {
      isAppActionRunning = false;
      setAppActionBusy(false);
    }
  }

  async function handleFullResetConfirm() {
    if (isAppActionRunning) return;
    isAppActionRunning = true;
    setAppActionBusy(true);
    setInlineStatus(el.updateAppStatus, '');
    setInlineStatus(el.fullResetStatus, 'Resetting…');

    try {
      clearAppStorage();
      const online = await checkConnectivity();
      if (online) {
        await unregisterAppServiceWorkers();
        await deleteAppCaches();
        reloadFresh();
        return;
      }

      // Offline: keep cached app files intact so the app continues to open offline
      settings = { ...DEFAULT_SETTINGS };
      history = {};
      sessionDurationMs = settings.durationMin * 60000;
      remainingMs = sessionDurationMs;
      activeCompletedMin = settings.durationMin;
      halfwayFired = false;
      sessionLogged = false;
      isPreviewOutro = false;
      pendingEarlyMinutes = 0;

      if (appState !== 'home') {
        returnHomeFromSession();
      }
      syncSettingsUI();
      renderHistory();
      resetFullResetConfirmUI();
      setInlineStatus(el.fullResetStatus, 'Local data cleared. Connect to the internet to refresh cached files.');
    } finally {
      isAppActionRunning = false;
      setAppActionBusy(false);
    }
  }

  /* -------------------------------------------------------------------------
   * Bottom Sheets
   * ---------------------------------------------------------------------- */
  function openBottomSheet(sheetEl) {
    if (openSheet === sheetEl) return;
    closeSheet();
    openSheet = sheetEl;
    if (sheetEl === el.sheetHistory) {
      renderHistory();
      el.clearConfirmRow.hidden = true;
      el.btnHistory.setAttribute('aria-expanded', 'true');
    } else if (sheetEl === el.sheetSettings) {
      syncSettingsUI();
      resetFullResetConfirmUI();
      if (!isAppActionRunning) {
        setInlineStatus(el.updateAppStatus, '');
        setInlineStatus(el.fullResetStatus, '');
      }
      el.btnSettings.setAttribute('aria-expanded', 'true');
    }

    el.sheetBackdrop.hidden = false;
    sheetEl.hidden = false;
    requestAnimationFrame(() => {
      el.sheetBackdrop.classList.add('is-open');
      sheetEl.classList.add('is-open');
    });
  }

  function closeSheet() {
    if (!openSheet) return;
    const closing = openSheet;
    openSheet = null;
    el.sheetBackdrop.classList.remove('is-open');
    closing.classList.remove('is-open');
    el.btnHistory.setAttribute('aria-expanded', 'false');
    el.btnSettings.setAttribute('aria-expanded', 'false');
    el.clearConfirmRow.hidden = true;
    resetFullResetConfirmUI();
    if (!isAppActionRunning) {
      setInlineStatus(el.updateAppStatus, '');
      setInlineStatus(el.fullResetStatus, '');
    }

    window.setTimeout(() => {
      if (!openSheet) {
        el.sheetBackdrop.hidden = true;
      }
      if (closing !== openSheet) {
        closing.hidden = true;
      }
    }, 320);
  }

  /* -------------------------------------------------------------------------
   * Event Wiring
   * ---------------------------------------------------------------------- */
  el.presetPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      setDurationMinutes(Number(pill.dataset.minutes));
    });
  });

  el.btnDec.addEventListener('click', () => setDurationMinutes(settings.durationMin - 1));
  el.btnInc.addEventListener('click', () => setDurationMinutes(settings.durationMin + 1));

  el.customMinutes.addEventListener('input', () => {
    const val = parseInt(el.customMinutes.value, 10);
    if (Number.isFinite(val) && val >= 1 && val <= 90) {
      settings.durationMin = val;
      saveSettings();
      el.setupDisplay.textContent = `${val}:00`;
      for (const pill of el.presetPills) {
        const selected = Number(pill.dataset.minutes) === val;
        pill.classList.toggle('is-selected', selected);
        pill.setAttribute('aria-pressed', String(selected));
      }
    }
  });

  el.customMinutes.addEventListener('blur', () => {
    setDurationMinutes(parseInt(el.customMinutes.value, 10) || settings.durationMin);
  });

  el.btnBegin.addEventListener('click', beginSession);

  // Active session interactions: tap reveals controls & peeks digits in Open-Eyes mode
  el.viewSession.addEventListener('click', (e) => {
    if (e.target.closest('button, .early-end-card')) return;
    if (appState === 'running' || appState === 'settle' || appState === 'paused') {
      revealSessionControls(true);
      triggerPeekDigits();
    }
  });

  el.btnToggleOpenEyes.addEventListener('click', () => {
    settings.openEyes = !settings.openEyes;
    saveSettings();
    el.optOpenEyes.checked = settings.openEyes;
    el.viewSession.classList.remove('is-peeking');
    applyOpenEyesVisual();
    revealSessionControls(true);
  });

  el.btnPause.addEventListener('click', togglePause);
  el.btnEnd.addEventListener('click', requestEndSession);
  el.btnSaveEarly.addEventListener('click', saveEarlySession);
  el.btnDiscardEarly.addEventListener('click', returnHomeFromSession);

  // Tap-to-skip during orbital outro (ignore clicks on overlay buttons)
  document.addEventListener('click', (e) => {
    if (appState !== 'outro') return;
    if (e.target.closest('button, .sheet, .sheet-backdrop')) return;
    skipOutroToRest();
  });

  el.btnDone.addEventListener('click', returnHomeFromSession);
  el.btnReplay.addEventListener('click', replayOutro);

  // Sheets
  el.btnHistory.addEventListener('click', () => openBottomSheet(el.sheetHistory));
  el.btnCloseHistory.addEventListener('click', closeSheet);
  el.btnSettings.addEventListener('click', () => openBottomSheet(el.sheetSettings));
  el.btnCloseSettings.addEventListener('click', closeSheet);
  el.sheetBackdrop.addEventListener('click', closeSheet);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openSheet) closeSheet();
  });

  // History actions
  el.btnExportJson.addEventListener('click', exportHistoryJson);
  el.btnImportJson.addEventListener('click', () => el.inputImportFile.click());
  el.inputImportFile.addEventListener('change', () => {
    const file = el.inputImportFile.files && el.inputImportFile.files[0];
    importHistoryJsonFile(file);
    el.inputImportFile.value = '';
  });

  el.btnClearData.addEventListener('click', () => {
    el.clearConfirmRow.hidden = false;
  });
  el.btnClearCancel.addEventListener('click', () => {
    el.clearConfirmRow.hidden = true;
  });
  el.btnClearConfirm.addEventListener('click', () => {
    history = {};
    saveHistory(history);
    renderHistory();
    el.clearConfirmRow.hidden = true;
    showHistoryNotice('Saved history cleared.');
  });

  // Settings controls
  el.segBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      settings.settleSec = Number(btn.dataset.settle);
      saveSettings();
      syncSettingsUI();
    });
  });

  const bindToggle = (input, key) => {
    input.addEventListener('change', () => {
      settings[key] = input.checked;
      saveSettings();
      if (key === 'openEyes') applyOpenEyesVisual();
    });
  };
  bindToggle(el.optOpenEyes, 'openEyes');
  bindToggle(el.optOpenChime, 'openingChime');
  bindToggle(el.optHalfwayPing, 'halfwayPing');
  bindToggle(el.optCloseChime, 'closingChime');
  bindToggle(el.optOrbitalOutro, 'orbitalOutro');
  bindToggle(el.optVibration, 'vibration');

  el.optVolume.addEventListener('input', () => {
    const pct = clamp(parseInt(el.optVolume.value, 10) || 0, 0, 100);
    settings.volume = pct / 100;
    el.volumeReadout.textContent = `${pct}%`;
    audio.setVolume(settings.volume);
    saveSettings();
  });

  el.btnTestChime.addEventListener('click', () => {
    audio.ensureContext();
    audio.playChime('opening');
    triggerVibration(30);
  });

  el.btnPreviewOutro.addEventListener('click', previewOrbitalOutro);

  // App Data & Updates controls
  el.btnUpdateApp.addEventListener('click', handleUpdateApp);
  el.btnFullReset.addEventListener('click', () => {
    const opening = el.fullResetConfirm.hidden;
    el.fullResetConfirm.hidden = !opening;
    el.btnFullReset.setAttribute('aria-expanded', String(opening));
    if (opening) {
      setInlineStatus(el.updateAppStatus, '');
      setInlineStatus(el.fullResetStatus, '');
      el.fullResetConfirm.scrollIntoView({ block: 'nearest' });
    }
  });
  el.btnResetExportBackup.addEventListener('click', () => {
    exportHistoryJson({
      onExported: () => setInlineStatus(el.fullResetStatus, 'Backup exported.'),
    });
  });
  el.btnFullResetCancel.addEventListener('click', resetFullResetConfirmUI);
  el.btnFullResetConfirm.addEventListener('click', handleFullResetConfirm);

  // Visibility & resize handling
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      scene.setPausedByVisibility(true);
    } else {
      scene.setPausedByVisibility(false);
      reconcileTimer();
      if (appState === 'settle' || appState === 'running' || appState === 'outro') {
        wakeLock.request();
      }
    }
  });

  window.addEventListener('resize', () => scene.resize(), { passive: true });
  prefersReducedMotionQuery.addEventListener('change', (e) => {
    reducedMotion = e.matches;
    scene.startLoop();
  });

  // Register offline Service Worker with strictly relative path
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
        // Ignore registration errors in unsupported contexts
      });
    });
  }

  // Expose minimal read-only inspection & preview helpers for testing
  window.__haleakala = {
    getState: () => ({
      appState,
      altitude: scene.altitude,
      outroProgress: scene.outroProgress,
      reducedMotion,
      settings: { ...settings },
      remainingMs,
      endTimestamp,
      sessionLogged,
      isPreviewOutro,
      wakeLockDesired: wakeLock.desired,
      wakeLockEvents: [...wakeLock.events],
      audioInfo: { ...audio.lastInfo },
    }),
    setPreviewAltitude: (z) => scene.setPreviewAltitude(z),
    setOutroProgressForPreview: (t) => {
      scene.mode = 'outro';
      scene.outroProgress = clamp(t, 0, 1);
      scene.altitude = easeOutroProgress(t);
      scene.renderFrame(scene.simTime);
    },
    forceCompleteCheck: () => reconcileTimer(),
  };

  // Boot
  stripReloadParam();
  syncSettingsUI();
  renderHistory();
})();
