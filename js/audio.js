/* ============================================================================
 * band hero — audio.js
 * Multi-bus Web Audio engine and procedural rock band.
 *
 * All musical events are scheduled against AudioContext.currentTime. setTimeout
 * is used only as a look-ahead wake-up for the scheduler, never as a clock for
 * gameplay. The upload analyzer works entirely on the user's own local file.
 * ==========================================================================*/

(function (global) {
  'use strict';

  function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  const EASY_LANE_MOTIFS = [
    [0, 1, 2, 1], [0, 2, 1, 0], [2, 1, 0, 1], [1, 0, 2, 0]
  ];

  function makeDistortionCurve(amount) {
    const k = amount;
    const n = 8192;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((3 + k) * x * 20 * Math.PI / 180) / (Math.PI + k * Math.abs(x));
    }
    return curve;
  }

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.ready = false;
      this.master = null;
      this.buses = {};
      this.guitarGroup = null;
      this.userBus = null;
      this.userBuffer = null;
      this.userSource = null;
      this.isUserTrack = false;
      this.active = false;
      this.playing = false;
      this.songStartTime = 0;
      this.musicStartTime = 0;
      this.countInStartTime = 0;
      this.countInDuration = 0;
      this.schedulerTimer = null;
      this.nextStep = 0;
      this.totalSteps = 0;
      this.song = null;
      this.chart = null;
      this.currentRoot = 45;
      this.volume = 0.82;
      this.muted = false;
      this.starPower = false;
      this._sources = new Set();
      this._noiseBuffer = null;
      this.metronome = null;
    }

    init() {
      if (this.ctx) return;
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) throw new Error('Web Audio API is not supported by this browser.');
      const ctx = this.ctx = new AC();

      this.master = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : this.volume;
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -8;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;
      this.master.connect(limiter);
      limiter.connect(ctx.destination);
      this.limiter = limiter;

      this.guitarGroup = ctx.createGain();
      this.guitarGroup.gain.value = 1;
      this.guitarGroup.connect(this.master);
      this.userBus = ctx.createGain();
      this.userBus.gain.value = 0.9;
      this.userBus.connect(this.master);

      const mk = (name, destination) => {
        const g = ctx.createGain();
        g.connect(destination || this.master);
        this.buses[name] = g;
        return g;
      };
      mk('rhythm', this.guitarGroup);
      mk('lead', this.guitarGroup);
      mk('bass');
      mk('drums');
      mk('sfx');
      mk('crowd');
      this.buses.rhythm.gain.value = 0.48;
      this.buses.lead.gain.value = 0.85;
      this.buses.bass.gain.value = 0.72;
      this.buses.drums.gain.value = 0.82;
      this.buses.sfx.gain.value = 0.9;
      this.buses.crowd.gain.value = 0.55;

      this.distCurve = makeDistortionCurve(28);
      this.reverb = ctx.createConvolver();
      this.reverb.buffer = this._makeImpulse(1.6, 2.2);
      this.reverbGain = ctx.createGain();
      this.reverbGain.gain.value = 0.28;
      this.reverb.connect(this.reverbGain);
      this.reverbGain.connect(this.master);

      // One reusable noise buffer keeps the drum scheduler lightweight.
      const noiseLength = Math.floor(ctx.sampleRate * 2);
      this._noiseBuffer = ctx.createBuffer(1, noiseLength, ctx.sampleRate);
      const noise = this._noiseBuffer.getChannelData(0);
      for (let i = 0; i < noise.length; i++) noise[i] = Math.random() * 2 - 1;
      this.ready = true;
    }

    resume() {
      if (!this.ctx) this.init();
      if (this.ctx.state === 'suspended') return this.ctx.resume();
      return Promise.resolve();
    }

    pause() {
      if (this.ctx && this.ctx.state === 'running') return this.ctx.suspend();
      return Promise.resolve();
    }

    setVolume(v) {
      this.volume = clamp(Number(v) || 0, 0, 1);
      if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
    }

    setMuted(m) {
      this.muted = !!m;
      if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
    }

    setStarPower(on) { this.starPower = !!on; }

    _track(source) {
      this._sources.add(source);
      source.addEventListener('ended', () => this._sources.delete(source), { once: true });
      return source;
    }

    _makeImpulse(duration, decay) {
      const ctx = this.ctx;
      const len = Math.floor(ctx.sampleRate * duration);
      const buf = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
      return buf;
    }

    /* input -> speaker low-pass -> mid presence -> cabinet output */
    _makeCabinet() {
      const ctx = this.ctx;
      const input = ctx.createGain();
      const low = ctx.createBiquadFilter();
      low.type = 'highpass'; low.frequency.value = 70; low.Q.value = 0.5;
      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking'; mid.frequency.value = 900; mid.Q.value = 0.8; mid.gain.value = 4;
      const eq = ctx.createBiquadFilter();
      eq.type = 'lowpass'; eq.frequency.value = 3200; eq.Q.value = 0.4;
      input.connect(low); low.connect(mid); mid.connect(eq);
      return { input, output: eq };
    }

    _distSource() {
      const ws = this.ctx.createWaveShaper();
      ws.curve = this.distCurve;
      ws.oversample = '4x';
      return ws;
    }

    _noise(time, duration, destination, gain, filterType, frequency, q) {
      const ctx = this.ctx;
      const start = Math.max(time, ctx.currentTime);
      const dur = Math.max(0.015, duration);
      const src = this._track(ctx.createBufferSource());
      src.buffer = this._noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = filterType || 'highpass';
      filter.frequency.value = frequency || 1200;
      filter.Q.value = q || 0.7;
      const g = ctx.createGain();
      g.gain.setValueAtTime(Math.max(0.0001, gain), start);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      src.connect(filter); filter.connect(g); g.connect(destination);
      src.start(start, Math.random() * 0.5, dur + 0.02);
      src.stop(start + dur + 0.03);
      return src;
    }

    _strumNoise(time, dur, dest, gain) {
      return this._noise(time, dur, dest, gain, 'highpass', 1500, 0.6);
    }

    /* ---- synthesizer voices ------------------------------------------------ */
    playPowerChord(time, midi, dur, busGain, opts) {
      if (!this.ready) return;
      const ctx = this.ctx;
      opts = opts || {};
      const start = Math.max(time, ctx.currentTime);
      const length = Math.max(0.04, dur);
      const end = start + length;
      const dist = this._distSource();
      const cab = this._makeCabinet();
      const out = ctx.createGain();
      const peak = opts.gain != null ? opts.gain : 0.42;
      out.gain.setValueAtTime(0.0001, start);
      out.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + 0.008);
      out.gain.exponentialRampToValueAtTime(0.0001, end);
      dist.connect(cab.input);
      cab.output.connect(out);
      out.connect(busGain || this.buses.rhythm || this.master);

      const freqs = [midi, midi + 7, midi + 12];
      freqs.forEach((m, i) => {
        const o = this._track(ctx.createOscillator());
        o.type = i === 2 ? 'triangle' : 'sawtooth';
        o.frequency.value = midiToFreq(m);
        o.detune.value = (i - 1) * 6 + (opts.detune || 0);
        const g = ctx.createGain();
        g.gain.value = i === 2 ? 0.22 : 0.42 / (i + 1);
        o.connect(g); g.connect(dist);
        o.start(start); o.stop(end + 0.04);
      });
      if (opts.strum !== false) this._strumNoise(start, Math.min(0.14, length * 0.4), out, 0.16);
    }

    playBass(time, midi, dur) {
      if (!this.ready) return;
      const ctx = this.ctx;
      const start = Math.max(time, ctx.currentTime);
      const end = start + Math.max(0.05, dur);
      const o = this._track(ctx.createOscillator());
      o.type = 'sawtooth'; o.frequency.value = midiToFreq(midi - 12);
      const sub = this._track(ctx.createOscillator());
      sub.type = 'square'; sub.frequency.value = midiToFreq(midi - 24);
      const dist = this._distSource();
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 700; lp.Q.value = 0.7;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.65, start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, end);
      o.connect(dist); sub.connect(dist); dist.connect(lp); lp.connect(g); g.connect(this.buses.bass);
      o.start(start); sub.start(start); o.stop(end + 0.04); sub.stop(end + 0.04);
    }

    playKick(time) {
      if (!this.ready) return;
      const ctx = this.ctx;
      const start = Math.max(time, ctx.currentTime);
      const o = this._track(ctx.createOscillator());
      o.type = 'sine';
      o.frequency.setValueAtTime(145, start);
      o.frequency.exponentialRampToValueAtTime(44, start + 0.12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.85, start);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
      o.connect(g); g.connect(this.buses.drums);
      o.start(start); o.stop(start + 0.2);
    }

    playSnare(time) {
      if (!this.ready) return;
      const ctx = this.ctx;
      const start = Math.max(time, ctx.currentTime);
      this._noise(start, 0.19, this.buses.drums, 0.62, 'bandpass', 1800, 0.8);
      const o = this._track(ctx.createOscillator());
      o.type = 'triangle'; o.frequency.value = 190;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.32, start);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.12);
      o.connect(g); g.connect(this.buses.drums);
      o.start(start); o.stop(start + 0.14);
    }

    playHat(time, open) {
      if (!this.ready) return;
      const start = Math.max(time, this.ctx.currentTime);
      this._noise(start, open ? 0.18 : 0.045, this.buses.drums, open ? 0.24 : 0.18, 'highpass', 7600, 0.5);
    }

    playTom(time, freq) {
      if (!this.ready) return;
      const ctx = this.ctx;
      const start = Math.max(time, ctx.currentTime);
      const o = this._track(ctx.createOscillator());
      o.type = 'sine'; o.frequency.setValueAtTime(freq || 160, start);
      o.frequency.exponentialRampToValueAtTime((freq || 160) * 0.5, start + 0.2);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.5, start);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);
      o.connect(g); g.connect(this.buses.drums);
      o.start(start); o.stop(start + 0.28);
    }

    playStick(time) {
      if (!this.ready) return;
      const start = Math.max(time, this.ctx.currentTime);
      this.playTom(start, 1750);
      this._noise(start, 0.035, this.buses.sfx, 0.24, 'highpass', 3500, 0.5);
    }

    playDissonance(time) {
      if (!this.ready) return;
      const ctx = this.ctx;
      const start = Math.max(time, ctx.currentTime);
      const dur = 0.34;
      const out = ctx.createGain();
      out.gain.setValueAtTime(0.0001, start);
      out.gain.exponentialRampToValueAtTime(0.38, start + 0.01);
      out.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 1200; bp.Q.value = 3;
      out.connect(bp); bp.connect(this.buses.sfx);
      [57, 58.4, 60.9].forEach((m, i) => {
        const o = this._track(ctx.createOscillator());
        o.type = 'sawtooth'; o.frequency.value = midiToFreq(m);
        o.detune.value = (i - 1) * 18 + (Math.random() * 30 - 15);
        const g = ctx.createGain(); g.gain.value = 0.32;
        o.connect(g); g.connect(out);
        o.start(start); o.stop(start + dur + 0.04);
      });
    }

    crowdSound(time, dur, kind) {
      if (!this.ready) return;
      const ctx = this.ctx;
      const start = Math.max(time, ctx.currentTime);
      const length = Math.max(0.1, dur || 2);
      const len = Math.floor(ctx.sampleRate * length);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      const boo = kind === 'boo';
      const swell = kind === 'swell';
      for (let i = 0; i < len; i++) {
        const env = swell
          ? Math.pow(i / len, 0.65) * Math.pow(1 - i / len, 0.25)
          : Math.pow(1 - i / len, boo ? 0.45 : 0.35);
        const noise = Math.random() * 2 - 1;
        d[i] = boo
          ? (noise * 0.55 + Math.sin(i * 0.045) * 0.25) * env
          : (noise * 0.72 + Math.sin(i * 0.5) * 0.08) * env;
      }
      const src = this._track(ctx.createBufferSource());
      src.buffer = buf;
      const f = ctx.createBiquadFilter();
      f.type = boo ? 'lowpass' : 'bandpass';
      f.frequency.value = boo ? 400 : 1400; f.Q.value = 0.6;
      const g = ctx.createGain(); g.gain.value = boo ? 0.55 : 0.52;
      src.connect(f); f.connect(g); g.connect(this.buses.crowd); g.connect(this.reverb);
      src.start(start);
    }

    uiClick() {
      if (!this.ready) return;
      const ctx = this.ctx;
      const t = ctx.currentTime;
      const o = this._track(ctx.createOscillator());
      o.type = 'square'; o.frequency.value = 660;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      o.connect(g); g.connect(this.buses.sfx);
      o.start(t); o.stop(t + 0.1);
    }

    /* ---- procedural backing track ----------------------------------------- */
    startSong(song, chart, opts) {
      this.stop();
      this.init();
      this.resume();
      this.song = song;
      this.chart = chart;
      const audioBuffer = song.audioBuffer || null;
      this.isUserTrack = !!audioBuffer;
      this.active = true;
      this.playing = true;
      this.starPower = false;
      const ctx = this.ctx;
      const beatDur = chart.beatDur || 0.5;
      const requestedDelay = opts && opts.delay ? opts.delay : 0;
      const delay = Math.max(beatDur * 4 + 0.3, requestedDelay);
      this.songStartTime = ctx.currentTime + delay;
      this.musicStartTime = this.songStartTime + (chart.startOffset || 0);
      this.countInDuration = beatDur * 4;
      this.countInStartTime = this.songStartTime - this.countInDuration;
      this.stepDur = chart.stepDur || beatDur / 4;
      this.barDur = chart.barDur || beatDur * 4;
      this.roots = chart.rootTimeline && chart.rootTimeline.length
        ? chart.rootTimeline.map(r => r.root)
        : (song.roots || [45]);
      this.drumStyle = song.drumStyle || 'rock';
      this.totalSteps = Math.max(1, Math.ceil((chart.durationSec - (chart.startOffset || 0)) / this.stepDur));
      this.nextStep = 0;
      this._scheduleCountIn(beatDur);
      this._scheduleIntro();
      this.crowdSound(ctx.currentTime, Math.min(4, delay), 'swell');
      if (audioBuffer) {
        // Built-in CC0 tracks use the same clock and count-in as procedural
        // songs. The source starts at chart time zero plus startOffset, so
        // onset-based note times and the recording stay aligned.
        const src = this._track(ctx.createBufferSource());
        src.buffer = audioBuffer;
        src.connect(this.userBus);
        src.start(this.musicStartTime);
        this.userSource = src;
        return this.songStartTime;
      }
      this._scheduleLoop();
      return this.songStartTime;
    }

    _scheduleCountIn(beatDur) {
      for (let i = 0; i < 4; i++) this.playStick(this.countInStartTime + i * beatDur);
    }

    _scheduleIntro() {
      const intro = this.chart.startOffset || 0;
      const beats = Math.max(0, Math.round(intro / (this.chart.beatDur || 0.5)));
      for (let i = 0; i < beats; i++) {
        const t = this.songStartTime + i * (this.chart.beatDur || 0.5);
        if (i === 0) this.playKick(t);
        this.playHat(t, false);
        if (i === beats - 1) this.playSnare(t);
      }
    }

    _scheduleLoop() {
      if (!this.active || !this.playing || this.isUserTrack) return;
      const tick = () => {
        if (!this.active || !this.playing || this.isUserTrack) return;
        const ctx = this.ctx;
        const now = ctx.currentTime;
        const ahead = 0.2;
        while (this.nextStep < this.totalSteps) {
          const stepTime = this.musicStartTime + this.nextStep * this.stepDur;
          if (stepTime > now + ahead) break;
          if (stepTime >= now - 0.03) this._scheduleStep(this.nextStep, stepTime);
          this.nextStep++;
        }
        if (this.nextStep >= this.totalSteps) { this.playing = false; return; }
        this.schedulerTimer = setTimeout(tick, 25);
      };
      tick();
    }

    _scheduleStep(step, time) {
      const sib = step % 16;
      const bar = Math.floor(step / 16);
      const root = this.roots.length ? this.roots[bar % this.roots.length] : 45;
      this.currentRoot = root;
      this._drums(time, sib);
      this._bassline(time, sib, root);
      this._rhythmGuitar(time, sib, root);
    }

    _drums(time, s) {
      const style = this.drumStyle;
      if (style === 'rock') {
        if (s === 0 || s === 8 || s === 6) this.playKick(time);
        if (s === 4 || s === 12) this.playSnare(time);
        if (s % 2 === 0) this.playHat(time, false);
        if (s === 14) this.playHat(time, true);
      } else if (style === 'half') {
        if (s === 0 || s === 8) this.playKick(time);
        if (s === 4 || s === 12) this.playSnare(time);
        if (s % 4 === 0) this.playHat(time, false);
      } else if (style === 'busy') {
        if ([0, 3, 6, 8, 11, 14].indexOf(s) !== -1) this.playKick(time);
        if (s === 4 || s === 12) this.playSnare(time);
        this.playHat(time, s % 4 === 2);
      } else if (style === 'funk') {
        if ([0, 3, 6, 8, 10, 13].indexOf(s) !== -1) this.playKick(time);
        if (s === 4 || s === 12) this.playSnare(time);
        if (s % 2 === 0) this.playHat(time, s % 8 === 6);
      } else if (style === 'thrash') {
        if (s % 2 === 0) this.playKick(time);
        if (s === 4 || s === 12) this.playSnare(time);
        this.playHat(time, false);
      }
    }

    _bassline(time, s, root) {
      const style = this.drumStyle;
      if (style === 'funk') {
        if ([0, 3, 6, 8, 10, 13].indexOf(s) !== -1) this.playBass(time, root, this.stepDur * 1.5);
      } else if (style === 'thrash') {
        if (s % 4 === 0) this.playBass(time, root, this.stepDur * 3);
      } else if (s === 0 || s === 8) {
        this.playBass(time, root, this.stepDur * 6);
      } else if (s === 4 || s === 12) {
        this.playBass(time, root, this.stepDur * 3);
      }
    }

    _rhythmGuitar(time, s, root) {
      const style = this.drumStyle;
      let play = false;
      if (style === 'thrash' || style === 'busy') play = s % 2 === 0;
      else play = s === 0 || s === 4 || s === 8 || s === 12 || (s === 6 && style !== 'half');
      if (play) this.playPowerChord(time, root, this.stepDur * 1.6, this.buses.rhythm, {
        gain: 0.34, strum: s % 4 === 0
      });
    }

    playGuitarNote(lane, rootMidi, star, sustainSec) {
      if (!this.ready) return;
      const t = this.ctx.currentTime;
      const intervals = [0, 3, 5, 7, 10];
      const root = (rootMidi != null ? rootMidi : this.currentRoot) + 12;
      const midi = root + intervals[clamp(lane, 0, 4)];
      const dur = Math.max(0.16, sustainSec > 0 ? sustainSec + 0.05 : 0.22);
      this.playPowerChord(t, midi, dur, this.buses.lead, {
        gain: star || this.starPower ? 0.52 : 0.42,
        detune: star || this.starPower ? 4 : 0,
        strum: !(sustainSec > 0)
      });
    }

    duckGuitar() {
      if (!this.ready) return;
      const t = this.ctx.currentTime;
      const g = this.guitarGroup.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(Math.max(0.0001, g.value), t);
      g.linearRampToValueAtTime(0.0001, t + 0.025);
      g.setValueAtTime(0.0001, t + 0.38);
      g.linearRampToValueAtTime(1, t + 0.42);
      this.playDissonance(t);
    }

    /* ---- local audio loading and analysis --------------------------------- */
    async loadAudioFile(urls) {
      this.init();
      if (!global.fetch) throw new Error('Audio loading is not supported by this browser.');
      // Accept one URL or a list of formats. The first file that decodes and
      // yields samples wins, so an Ogg Vorbis track can fall back to MP3 on
      // browsers without Vorbis support.
      const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean);
      let lastError = null;
      for (let i = 0; i < list.length; i++) {
        try {
          const response = await global.fetch(list[i]);
          if (!response.ok) throw new Error('Could not load audio file (' + response.status + ').');
          const data = await response.arrayBuffer();
          const buffer = await this.ctx.decodeAudioData(data);
          if (!buffer || !buffer.length) throw new Error('The decoded audio buffer is empty.');
          return buffer;
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError || new Error('Could not load audio file.');
    }

    async decodeUserTrack(arrayBuffer) {
      this.init();
      await this.resume();
      const buf = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
      this.userBuffer = buf;
      return buf;
    }

    _estimatePitch(samples, start, frame, sampleRate) {
      // Normalized autocorrelation is enough for a playable lane assignment;
      // it is deliberately computed only for onset candidates, not every frame.
      const minLag = Math.max(2, Math.floor(sampleRate / 1000));
      const maxLag = Math.min(Math.floor(frame / 3), Math.floor(sampleRate / 70));
      const step = 2;
      let bestLag = 0, best = -1;
      const stride = 2;
      for (let lag = minLag; lag <= maxLag; lag += step) {
        let sum = 0, energyA = 0, energyB = 0;
        const count = Math.floor((frame - lag) / stride);
        for (let i = 0; i < count; i++) {
          const a = samples[start + i * stride];
          const b = samples[start + i * stride + lag];
          sum += a * b; energyA += a * a; energyB += b * b;
        }
        const corr = sum / (Math.sqrt(energyA * energyB) + 1e-8);
        if (corr > best) { best = corr; bestLag = lag; }
      }
      if (!bestLag || best < 0.18) return 0;
      return sampleRate / bestLag;
    }

    buildChartFromBuffer(buffer, difficulty) {
      if (!buffer || !buffer.length) throw new Error('The decoded audio buffer is empty.');
      const analysis = this._analyzeBuffer(buffer);
      const rate = analysis.rate;
      const N = analysis.N;
      const mono = analysis.mono;
      const frame = analysis.frame;
      const hop = analysis.hop;
      const totalFrames = analysis.totalFrames;
      const env = analysis.env;
      const hf = analysis.hf;
      const zcr = analysis.zcr;
      const beatEnv = analysis.beatEnv;
      const onset = analysis.onset;
      const beat = analysis.beat;
      const hopDur = analysis.hopDur;

      // ---- beat grid -------------------------------------------------------
      // Notes are placed on a tempo grid instead of on every energy spike.
      // Detected attacks only decide which grid slots get a note, so the chart
      // stays in time with the song even when the recording is dense.
      const beatDur = clamp(beat.beatDur, 0.26, 1.15);
      const stepBeats = difficulty === 'easy' ? 2 : difficulty === 'medium' ? 1 : difficulty === 'hard' ? 0.5 : 0.25;
      const slotDur = beatDur * stepBeats;
      const tolFrames = Math.max(1, Math.round(Math.min(0.05, slotDur * 0.35) / hopDur));
      const frameTol = Math.min(totalFrames - 2, totalFrames - 1);

      const buildSlots = gridOrigin => {
        const list = [];
        const count = Math.max(0, Math.ceil((buffer.duration - gridOrigin) / slotDur));
        for (let k = 0; k <= count; k++) {
          const time = gridOrigin + k * slotDur;
          if (time < 0.05 || time > buffer.duration - 0.05) continue;
          const frame = clamp(Math.round(time / hopDur), 1, frameTol);
          let peak = 0;
          let peakFrame = frame;
          const from = Math.max(1, frame - tolFrames);
          const to = Math.min(totalFrames - 2, frame + tolFrames);
          for (let f = from; f <= to; f++) {
            if (onset[f] > peak) { peak = onset[f]; peakFrame = f; }
          }
          if (beatEnv[frame] < 0.002 && beatEnv[peakFrame] < 0.002) peak = 0;
          list.push({ time, frame, peak, peakFrame, attack: peakFrame * hopDur });
        }
        return list;
      };

      // Phase lock: the autocorrelation nails the period but only lands the
      // phase within a few dozen milliseconds. Measure how far the strong
      // attacks sit from their slots and shift the whole grid by that median.
      let origin = beat.origin;
      let slots = buildSlots(origin);
      const shifts = slots.filter(slot => slot.peak > 0.004).map(slot => slot.attack - slot.time).sort((a, b) => a - b);
      if (shifts.length >= 8) {
        const medianShift = shifts[Math.floor(shifts.length / 2)];
        if (Math.abs(medianShift) > 0.005) {
          origin += medianShift;
          slots = buildSlots(origin);
        }
      }

      // Salience compares every slot with its own neighbourhood, so a quiet
      // intro still gets notes and a loud chorus does not bury everything else.
      const localWindow = 6;
      const scored = slots.map((slot, index) => {
        let sum = 0, count = 0;
        for (let j = Math.max(0, index - localWindow); j <= Math.min(slots.length - 1, index + localWindow); j++) {
          sum += slots[j].peak;
          count++;
        }
        const localMean = sum / count;
        return Object.assign({}, slot, { salience: slot.peak / (localMean + 0.0004) });
      }).filter(slot => slot.peak > 0.0006 && slot.salience > 0.7);

      // Difficulty also caps note density: the grid usually offers far more
      // slots than a chart should use, so keep the most salient ones.
      const densityTarget = { easy: 0.6, medium: 1.3, hard: 2.2, expert: 3.0 }[difficulty] || 1.5;
      const maxNotes = Math.max(6, Math.floor(buffer.duration * densityTarget));
      let picked = scored;
      if (picked.length > maxNotes) {
        picked = picked.slice()
          .sort((a, b) => b.salience - a.salience || b.peak - a.peak)
          .slice(0, maxNotes);
      }
      picked.sort((a, b) => a.time - b.time);

      // The grid decides rhythm, the recording decides the exact moment: each
      // kept slot moves onto the attack it was scored from. That absorbs a
      // phase error of a few dozen milliseconds, which is the difference
      // between "on the beat" and "somewhere near it".
      const minGap = Math.max(0.06, slotDur * 0.45);
      const placed = [];
      picked.forEach(slot => {
        const time = slot.attack;
        if (time < 0.05 || time > buffer.duration - 0.05) return;
        const previous = placed[placed.length - 1];
        if (previous && time - previous.time < minGap) {
          if (slot.salience > previous.salience) placed[placed.length - 1] = Object.assign({}, slot, { time });
          return;
        }
        placed.push(Object.assign({}, slot, { time }));
      });
      picked = placed;

      const cfg = global.DIFFICULTY ? global.DIFFICULTY[difficulty] : null;
      const maxLane = cfg ? cfg.maxLane : 4;
      const laneCount = maxLane + 1;
      const notes = [];
      let lastLane = -1;
      let laneRun = 0;
      let starCount = 0;

      picked.forEach((slot, index) => {
        let lane;
        const pitch = this._estimatePitch(mono, Math.min(N - frame, slot.peakFrame * hop), frame, rate);
        if (pitch > 0) {
          const midi = Math.round(69 + 12 * Math.log2(pitch / 440));
          lane = ((midi % 5) + 5) % 5;
        } else {
          lane = hf[slot.peakFrame] > zcr[slot.peakFrame] * 0.08 ? 3 : zcr[slot.peakFrame] > 0.12 ? 1 : 0;
        }
        if (difficulty === 'easy') {
          // Spread the three Easy lanes with a repeating motif instead of
          // clamping every high pitch onto the same lane.
          lane = lane % laneCount;
          const motif = EASY_LANE_MOTIFS[Math.floor(index / 4) % EASY_LANE_MOTIFS.length];
          lane = (lane + motif[index % motif.length] + (Math.floor(index / 4) * 2) % laneCount) % laneCount;
        } else {
          lane = lane % laneCount;
          // Nudge repetitions so a long chord section does not become the same
          // lane over and over.
          laneRun = lane === lastLane ? laneRun + 1 : 0;
          if (laneRun >= 2) { lane = (lane + 1 + (index % 2)) % laneCount; laneRun = 0; }
        }
        lastLane = lane;

        const lanes = [lane];
        if ((difficulty === 'hard' || difficulty === 'expert') && index % 9 === 4) {
          const other = (lane + 2) % laneCount;
          if (other !== lane) lanes.push(other);
        }

        let sustain = 0;
        if (difficulty === 'hard' || difficulty === 'expert') {
          const ahead = Math.min(totalFrames - 2, slot.peakFrame + Math.max(1, Math.round(slotDur * 0.5 / hopDur)));
          if (beatEnv[ahead] > beatEnv[slot.peakFrame] * 0.8) sustain = Math.min(0.35, slotDur * 0.45);
        }

        starCount++;
        notes.push({
          id: notes.length,
          time: slot.time,
          lanes,
          sustain,
          star: starCount % 16 === 0,
          rootMidi: 45,
          hit: false, missed: false, judged: false,
          sustainActive: false, sustainEnd: slot.time + sustain,
          group: notes.length
        });
      });

      if (!notes.length) {
        // A metronomic fallback still gives the user a playable chart for
        // ambient, very short, or heavily compressed files.
        const fallbackStep = buffer.duration < 4 ? Math.max(0.12, buffer.duration / 8) : Math.min(0.6, beatDur);
        const first = Math.min(0.5, buffer.duration * 0.1);
        for (let t = first, i = 0; t < buffer.duration && i < 512; t += fallbackStep, i++) {
          notes.push({
            id: notes.length, time: t, lanes: [i % (maxLane + 1)], sustain: 0,
            star: i % 16 === 15, rootMidi: 45, hit: false, missed: false,
            judged: false, sustainActive: false, sustainEnd: t, group: notes.length
          });
        }
        if (!notes.length && buffer.duration > 0) {
          const t = buffer.duration * 0.5;
          notes.push({ id: 0, time: t, lanes: [0], sustain: 0, star: false, rootMidi: 45,
            hit: false, missed: false, judged: false, sustainActive: false, sustainEnd: t, group: 0 });
        }
      }

      const startOffset = 0.75;
      notes.forEach(n => { n.time += startOffset; n.sustainEnd = n.time + n.sustain; });
      const chart = {
        notes,
        beatDur,
        stepDur: beatDur / 4,
        barDur: beatDur * 4,
        startOffset,
        durationSec: buffer.duration + startOffset + 0.5,
        isUser: true,
        difficulty,
        grid: { origin, slotDur, stepBeats },
        rootTimeline: [{ time: startOffset, root: 45 }]
      };
      return chart;
    }

    // Envelope, onset and tempo analysis. It only depends on the recording, so
    // it is cached per decoded buffer: the game builds four difficulty charts
    // from the same audio and would otherwise repeat the whole analysis.
    _analyzeBuffer(buffer) {
      const cache = this._analysisCache || (this._analysisCache = new WeakMap());
      const cached = cache.get(buffer);
      if (cached) return cached;

      if (!buffer || !buffer.length) throw new Error('The decoded audio buffer is empty.');
      const rate = buffer.sampleRate;
      const ch0 = buffer.getChannelData(0);
      const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
      const N = ch0.length;
      const mono = new Float32Array(N);
      for (let i = 0; i < N; i++) mono[i] = (ch0[i] + ch1[i]) * 0.5;

      const frame = 2048;
      const hop = Math.max(512, Math.floor(N / 12000));
      const totalFrames = Math.max(0, Math.floor((N - frame) / hop) + 1);
      const env = new Float32Array(totalFrames);
      const hf = new Float32Array(totalFrames);
      const zcr = new Float32Array(totalFrames);
      for (let f = 0; f < totalFrames; f++) {
        const start = f * hop;
        let energy = 0, difference = 0, crossings = 0, previous = 0;
        for (let i = 0; i < frame; i++) {
          const s = mono[start + i];
          energy += s * s;
          const ds = s - previous;
          difference += ds * ds;
          if (i > 0 && ((s >= 0) !== (previous >= 0))) crossings++;
          previous = s;
        }
        env[f] = Math.sqrt(energy / frame);
        hf[f] = Math.sqrt(difference / frame);
        zcr[f] = crossings / frame;
      }

      // Onsets come from short, non-overlapping blocks. The 2048-sample windows
      // above are good for timbre but "hear" a hit up to their own length early,
      // which would place every note ahead of the beat.
      const beatEnv = new Float32Array(totalFrames);
      for (let f = 0; f < totalFrames; f++) {
        const start = f * hop;
        let energy = 0;
        for (let i = 0; i < hop; i++) {
          const s = mono[start + i];
          energy += s * s;
        }
        beatEnv[f] = Math.sqrt(energy / hop);
      }
      const onset = new Float32Array(totalFrames);
      for (let f = 1; f < totalFrames; f++) {
        const d = beatEnv[f] - beatEnv[f - 1];
        onset[f] = d > 0 ? d : 0;
      }

      const hopDur = hop / rate;
      const beat = this._estimateBeat(onset, hopDur);
      const analysis = { rate, N, mono, frame, hop, totalFrames, env, hf, zcr, beatEnv, onset, hopDur, beat };
      cache.set(buffer, analysis);
      return analysis;
    }

    // Tempo and beat phase from the onset envelope. The autocorrelation finds
    // a candidate beat period, the comb search then refines period and phase
    // against the whole track, so long songs do not drift off the grid.
    _estimateBeat(onset, hopDur) {
      const n = onset.length;
      const minLag = Math.max(2, Math.round(60 / 200 / hopDur));
      const maxLag = Math.min(n - 3, Math.round(60 / 58 / hopDur));
      if (!n || maxLag <= minLag) return { beatDur: 0.5, origin: 0 };

      let mean = 0;
      for (let i = 1; i < n; i++) mean += onset[i];
      mean /= Math.max(1, n - 1);
      const centered = new Float32Array(n);
      for (let i = 1; i < n; i++) centered[i] = onset[i] - mean;

      let bestLag = minLag;
      let bestScore = -Infinity;
      for (let lag = minLag; lag <= maxLag; lag++) {
        let sum = 0;
        for (let i = 1; i + lag < n; i++) sum += centered[i] * centered[i + lag];
        const score = sum / Math.max(1, n - lag);
        if (score > bestScore) { bestScore = score; bestLag = lag; }
      }

      // Phase-coherent refinement: try slightly different periods and phases
      // and keep the one whose pulses carry the most onset energy.
      const tol = Math.max(1, Math.round(0.04 / hopDur));
      const combScore = (period, phase) => {
        let sum = 0, count = 0;
        for (let t = phase; t < n - 1; t += period) {
          const center = Math.round(t);
          let peak = 0;
          const from = Math.max(1, center - tol);
          const to = Math.min(n - 2, center + tol);
          for (let f = from; f <= to; f++) if (onset[f] > peak) peak = onset[f];
          sum += peak;
          count++;
        }
        return count > 0 ? sum / count : 0;
      };

      let period = bestLag;
      let phase = 0;
      let bestComb = -1;
      for (let p = bestLag * 0.98; p <= bestLag * 1.02; p += Math.max(0.01, bestLag * 0.002)) {
        for (let o = 0; o < p; o += p / 16) {
          const score = combScore(p, o);
          if (score > bestComb) { bestComb = score; period = p; phase = o; }
        }
      }

      // Second pass around the winner with a finer phase grid and a tighter
      // tolerance, so the grid sits within a frame of the real attacks.
      const tightTol = Math.max(0, Math.round(0.012 / hopDur));
      const tightScore = (p, o) => {
        let sum = 0, count = 0;
        for (let t = o; t < n - 1; t += p) {
          const center = Math.round(t);
          let peak = 0;
          for (let f = Math.max(1, center - tightTol); f <= Math.min(n - 2, center + tightTol); f++) {
            if (onset[f] > peak) peak = onset[f];
          }
          sum += peak;
          count++;
        }
        return count > 0 ? sum / count : 0;
      };
      const coarsePeriod = period;
      const coarsePhase = phase;
      bestComb = -1;
      for (let p = coarsePeriod * 0.997; p <= coarsePeriod * 1.003; p += 0.02) {
        for (let o = coarsePhase - coarsePeriod / 8; o <= coarsePhase + coarsePeriod / 8; o += 0.5) {
          const score = tightScore(p, o);
          if (score > bestComb) { bestComb = score; period = p; phase = ((o % p) + p) % p; }
        }
      }

      let beatDur = period * hopDur;
      let origin = phase * hopDur;
      // Autocorrelation is happy with both a click and its half, so keep the
      // pulse inside the range where a count-in and the HUD tempo read right.
      while (beatDur > 0 && 60 / beatDur > 150) { beatDur *= 2; }
      while (beatDur > 0 && 60 / beatDur < 60) { beatDur /= 2; }
      origin = origin % Math.max(0.001, beatDur);
      return { beatDur, origin };
    }

    startUserSong(chart) {
      this.stop();
      this.init();
      this.resume();
      if (!this.userBuffer) throw new Error('Load an audio file before starting a custom track.');
      this.song = chart.song || { title: 'My Track', artist: 'Custom', bpm: 120, accent: '#39ff14', drumStyle: 'rock', roots: [45] };
      this.chart = chart;
      this.isUserTrack = true;
      this.active = true;
      this.playing = false;
      this.starPower = false;
      const ctx = this.ctx;
      const beatDur = chart.beatDur || 0.5;
      const delay = beatDur * 4 + 0.3;
      this.songStartTime = ctx.currentTime + delay;
      this.musicStartTime = this.songStartTime + (chart.startOffset || 0);
      this.countInDuration = beatDur * 4;
      this.countInStartTime = this.songStartTime - this.countInDuration;
      this._scheduleCountIn(beatDur);
      this.crowdSound(ctx.currentTime, Math.min(4, delay), 'swell');
      const src = this._track(ctx.createBufferSource());
      src.buffer = this.userBuffer;
      src.connect(this.userBus);
      // The chart analyzer shifts detected events by startOffset. Starting the
      // source at the same offset keeps every detected onset aligned.
      src.start(this.songStartTime + (chart.startOffset || 0));
      this.userSource = src;
      return this.songStartTime;
    }

    getSongTime() {
      if (!this.ctx) return 0;
      return this.ctx.currentTime - this.songStartTime;
    }

    isFinished() {
      return !!(this.active && this.ctx && this.chart && this.getSongTime() >= this.chart.durationSec);
    }

    stop() {
      this.active = false;
      this.playing = false;
      if (this.schedulerTimer) { clearTimeout(this.schedulerTimer); this.schedulerTimer = null; }
      if (this.userSource) {
        try { this.userSource.stop(); } catch (e) { /* already stopped */ }
        this.userSource = null;
      }
      Array.from(this._sources).forEach(src => {
        try { src.stop(); } catch (e) { /* already stopped */ }
      });
      this._sources.clear();
      if (this.guitarGroup && this.ctx) {
        this.guitarGroup.gain.cancelScheduledValues(this.ctx.currentTime);
        this.guitarGroup.gain.value = 1;
      }
    }

    /* ---- calibration metronome -------------------------------------------- */
    startMetronome(bpm, offsetMs) {
      this.stopMetronome();
      this.init();
      let ctx = this.ctx;
      let output = this.buses.sfx;
      let ownsContext = false;
      // A paused game must stay suspended. A separate context lets the
      // calibration click play without advancing the song's audio clock.
      if (ctx.state === 'suspended') {
        const AC = global.AudioContext || global.webkitAudioContext;
        ctx = new AC();
        output = ctx.createGain();
        output.gain.value = 0.65;
        output.connect(ctx.destination);
        ownsContext = true;
        ctx.resume();
      } else {
        this.resume();
      }
      const metro = {
        on: true, bpm: bpm || 120, offset: (offsetMs || 0) / 1000,
        next: ctx.currentTime + 0.3, timer: null, ctx, output, ownsContext
      };
      this.metronome = metro;
      const loop = () => {
        if (!this.metronome || this.metronome !== metro || !metro.on) return;
        const now = ctx.currentTime;
        const beat = 60 / metro.bpm;
        while (metro.next < now + 0.2) {
          const tick = metro.next + metro.offset;
          if (tick >= now) this._metroTick(tick, metro);
          metro.next += beat;
        }
        metro.timer = setTimeout(loop, 25);
      };
      loop();
    }

    _metroTick(time, metro) {
      if (!metro || !metro.ctx) return;
      const ctx = metro.ctx;
      const start = Math.max(time, ctx.currentTime);
      if (ctx === this.ctx) this.playStick(start);
      const o = ctx.createOscillator();
      o.type = 'square'; o.frequency.value = ctx === this.ctx ? 1000 : 1750;
      const g = ctx.createGain();
      g.gain.setValueAtTime(ctx === this.ctx ? 0.16 : 0.22, start);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.05);
      o.connect(g); g.connect(metro.output);
      o.start(start); o.stop(start + 0.06);
      if (ctx !== this.ctx) o.addEventListener('ended', () => { try { o.disconnect(); g.disconnect(); } catch (e) {} }, { once: true });
    }

    stopMetronome() {
      if (this.metronome) {
        const metro = this.metronome;
        metro.on = false;
        clearTimeout(metro.timer);
        this.metronome = null;
        if (metro.ownsContext && metro.ctx) {
          try { metro.ctx.close(); } catch (e) { /* already closed */ }
        }
      }
    }
  }

  global.BandHero = global.BandHero || {};
  global.BandHero.AudioEngine = AudioEngine;
  global.AudioEngine = AudioEngine;

})(typeof window !== 'undefined' ? window : this);
