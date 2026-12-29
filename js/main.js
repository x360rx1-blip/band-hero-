/* ============================================================================
 * band hero — main.js
 * Game state machine, input/judgment, HUD, records, settings and local uploads.
 * Musical time always comes from AudioEngine.getSongTime(), which is based on
 * AudioContext.currentTime. requestAnimationFrame is only the render loop.
 * ==========================================================================*/

(function (global) {
  'use strict';

  const $ = id => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const PERFECT_WINDOW = 0.055;
  const GREAT_WINDOW = 0.11;
  const OK_WINDOW = 0.18;
  const STAR_DURATION = 8;
  const SETTINGS_KEY = 'bandHero.settings.v1';
  const RECORDS_KEY = 'bandHero.records.v1';
  const DEFAULT_SETTINGS = { offset: 0, hyperspeed: 1, volume: 0.82, muted: false };
  // Browsers block fetch() for file:// pages, so the built-in recordings in
  // assets/music/ only load when the folder is served over http.
  const IS_FILE_PROTOCOL = typeof global.location !== 'undefined' && global.location.protocol === 'file:';

  function escapeHtml(value) {
    return String(value).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
  }

  function cloneChart(chart) {
    return Object.assign({}, chart, {
      notes: chart.notes.map(note => Object.assign({}, note, {
        lanes: note.lanes.slice(),
        hit: false, missed: false, judged: false,
        sustainActive: false, sustainBroken: false,
        sustainEnd: note.time + (note.sustain || 0)
      }))
    });
  }

  class BandHeroGame {
    constructor() {
      this.audio = new BandHero.AudioEngine();
      this.engine = null;
      this.state = 'menu';
      this.settings = this.loadSettings();
      this.records = this.loadRecords();
      this.selectedSongId = SONGS[0].id;
      this.selectedDifficulty = 'medium';
      this.customSong = null;
      this.customChart = null;
      this.customCharts = {};
      this.run = null;
      this.starting = false;
      this.held = [false, false, false, false, false];
      this.lastFrame = 0;
      this.popupTimer = null;
      this.toastTimer = null;
      this.metronomeOn = false;
      this.settingsReturnState = 'menu';
      this.cacheDom();
      this.bindUI();
      this.applySettings();
      this.renderSetlist();
      this.initEngine();
      this.setState('menu');
      this.bootHint();
      this.loop = this.loop.bind(this);
      global.requestAnimationFrame(this.loop);
    }

    cacheDom() {
      this.el = {
        canvas: $('scene-canvas'),
        screens: {
          menu: $('screen-menu'), setlist: $('screen-setlist'), countdown: $('screen-countdown'),
          game: $('screen-game'), results: $('screen-results')
        },
        pause: $('pause-overlay'), settings: $('settings-overlay'), howto: $('howto-overlay'), fail: $('fail-overlay'),
        songList: $('song-list'), difficultyList: $('difficulty-list'), selectedInfo: $('selected-song-info'),
        customFile: $('custom-file'), customStatus: $('custom-status'), customStart: $('custom-start'),
        countdownSong: $('countdown-song'), countdownNumber: $('countdown-number'), countdownSubtitle: $('countdown-subtitle'),
        hudSongTitle: $('hud-song-title'), hudSongArtist: $('hud-song-artist'), hudDifficulty: $('hud-difficulty'),
        songProgress: $('song-progress'), score: $('score-value'), streak: $('streak-value'), multiplier: $('multiplier-value'),
        starFill: $('star-fill'), starValue: $('star-value'), starStatus: $('star-status'),
        rockNeedle: $('rock-needle'), rockZone: $('rock-zone-label'), rockValue: $('rock-value'),
        popup: $('judgment-popup'), combo: $('combo-pop'),
        pauseSong: $('pause-song'), pauseSpeed: $('btn-pause-hyperspeed'),
        offset: $('offset-range'), offsetValue: $('offset-value'), metronome: $('btn-metronome'),
        volume: $('volume-range'), volumeValue: $('volume-value'), mute: $('btn-mute'), settingsStatus: $('settings-status'),
        resultTitle: $('results-title'), resultSubtitle: $('results-subtitle'), resultScore: $('result-score'),
        resultAccuracy: $('result-accuracy'), resultMaxStreak: $('result-max-streak'), resultPerfect: $('result-perfect'),
        resultGreat: $('result-great'), resultOkay: $('result-okay'), resultMiss: $('result-miss'), resultStars: $('result-stars'),
        failScore: $('fail-score'), failMessage: $('fail-message'), toast: $('toast'), vignette: $('vignette')
      };
    }

    /* ---- persistence ------------------------------------------------------ */
    loadSettings() {
      try {
        const saved = JSON.parse(global.localStorage.getItem(SETTINGS_KEY) || '{}');
        return {
          offset: clamp(Number(saved.offset) || 0, -200, 200),
          hyperspeed: [1, 1.25, 1.5].indexOf(Number(saved.hyperspeed)) !== -1 ? Number(saved.hyperspeed) : 1,
          volume: clamp(saved.volume == null ? DEFAULT_SETTINGS.volume : Number(saved.volume), 0, 1),
          muted: !!saved.muted
        };
      } catch (e) { return Object.assign({}, DEFAULT_SETTINGS); }
    }

    saveSettings() {
      try { global.localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)); } catch (e) { /* private mode */ }
    }

    loadRecords() {
      try { return JSON.parse(global.localStorage.getItem(RECORDS_KEY) || '{}') || {}; }
      catch (e) { return {}; }
    }

    saveRecords() {
      try { global.localStorage.setItem(RECORDS_KEY, JSON.stringify(this.records)); } catch (e) { /* private mode */ }
    }

    recordKey(songId, difficulty) { return songId + ':' + difficulty; }

    /* ---- screens and engine ---------------------------------------------- */
    initEngine() {
      try {
        this.engine = new BandHero.Engine3D();
        this.engine.init(this.el.canvas);
        this.engine.setSong(SONGS[0]);
      } catch (e) {
        this.engine = null;
        const fallback = $('webgl-fallback');
        if (fallback) fallback.hidden = false;
      }
    }

    setState(state) {
      this.state = state;
      document.body.dataset.state = state;
      Object.keys(this.el.screens).forEach(key => {
        const screen = this.el.screens[key];
        if (!screen) return;
        const visible = key === state || ((state === 'pause' || state === 'failed') && key === 'game');
        screen.hidden = !visible;
      });
      this.el.pause.hidden = state !== 'pause';
      this.el.fail.hidden = state !== 'failed';
      if (state !== 'pause') this.el.settings.hidden = true;
      if (state !== 'menu' && state !== 'setlist') this.el.howto.hidden = true;
      document.body.classList.toggle('in-game', state === 'game' || state === 'pause' || state === 'failed' || state === 'countdown');
      if (state === 'menu' || state === 'setlist' || state === 'results') {
        document.body.classList.remove('danger', 'star-power');
        if (this.engine) this.engine.setRockZone(1);
      }
      if (state === 'menu' || state === 'setlist') {
        this.releaseAll();
        if (this.engine) this.engine.setNotes([]);
      }
    }

    showToast(message, duration) {
      if (!this.el.toast) return;
      this.el.toast.textContent = message;
      this.el.toast.hidden = false;
      this.el.toast.classList.add('show');
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        this.el.toast.classList.remove('show');
        this.el.toast.hidden = true;
      }, duration || 2400);
    }

    bootHint() {
      if (!IS_FILE_PROTOCOL) return;
      // file:// pages cannot fetch the built-in recordings, so say it once on
      // the menu instead of failing later with a generic loading error.
      setTimeout(() => this.showToast(
        'file:// MODE — IF THE BUILT-IN RECORDINGS DO NOT START, RUN start-windows.bat (OR start.sh) AND OPEN http://localhost:8080/', 11000), 700);
    }

    /* ---- setlist ---------------------------------------------------------- */
    getSelectedSong() {
      if (this.selectedSongId === 'custom') return this.customSong;
      return getSong(this.selectedSongId);
    }

    skullString(count) {
      const skull = '<svg class="skull-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C7.6 2 4 5.4 4 9.8c0 2.8 1.4 4.4 3 5.5V20h3v-3h2v3h2v-3h2v3h3v-4.7c1.6-1.1 3-2.7 3-5.5C20 5.4 16.4 2 12 2z"/><circle cx="8.5" cy="10" r="1.6" fill="#111"/><circle cx="15.5" cy="10" r="1.6" fill="#111"/></svg>';
      return skull.repeat(clamp(count, 1, 5));
    }

    starIcons(count) {
      return Array.from({ length: 5 }, (_, i) => '<i class="mini-star' + (i < count ? ' earned' : '') + '"></i>').join('');
    }

    renderSetlist() {
      if (!this.el.songList) return;
      const cards = SONGS.map(song => this.songCard(song)).join('');
      const custom = this.customSong ? this.songCard(this.customSong) : '';
      this.el.songList.innerHTML = cards + custom;
      this.el.difficultyList.innerHTML = DIFFICULTY_ORDER.map(diff => {
        const cfg = DIFFICULTY[diff];
        const song = this.getSelectedSong();
        const customChart = song && song.custom ? this.customCharts[diff] : null;
        const count = song && song.noteCounts ? song.noteCounts[diff] : (customChart ? customChart.notes.reduce((sum, n) => sum + n.lanes.length, 0) : 0);
        return '<button type="button" class="difficulty-button' + (diff === this.selectedDifficulty ? ' selected' : '') + '" data-difficulty="' + diff + '">' +
          '<span>' + cfg.label + '</span><small>' + (count ? count.toLocaleString('en-US') + ' NOTES' : '—') + '</small></button>';
      }).join('');
      this.updateSetlistSelection();
    }

    songCard(song) {
      const selected = song.id === this.selectedSongId;
      const record = this.records[this.recordKey(song.id, this.selectedDifficulty)];
      const best = record ? 'BEST ' + Number(record.score || 0).toLocaleString('en-US') : 'NO RECORD YET';
      const stars = this.starIcons(record ? clamp(record.stars || 1, 0, 5) : 0);
      const customBadge = song.custom ? '<span class="custom-badge">LOCAL FILE</span>' : '';
      return '<button type="button" class="song-card' + (selected ? ' selected' : '') + (song.custom ? ' custom-card' : '') + '" data-song="' + escapeHtml(song.id) + '" style="--song-accent:' + escapeHtml(song.accent || '#ff8a00') + '">' +
        '<div class="poster"><div class="poster-grid"></div><span class="poster-number">' + (song.custom ? 'USB' : String(SONGS.indexOf(song) + 1).padStart(2, '0')) + '</span>' + customBadge +
        '<div class="poster-art"></div><div class="poster-copy"><span>' + escapeHtml(song.artist) + '</span><strong>' + escapeHtml(song.title) + '</strong></div></div>' +
        '<div class="song-card-body"><div class="song-card-title"><h3>' + escapeHtml(song.title) + '</h3><span class="bpm">' + song.bpm + ' BPM</span></div>' +
        '<p>' + escapeHtml(song.artist) + '</p><div class="song-meta"><span class="skulls">' + this.skullString(song.skulls || 3) + '</span><span class="best-score">' + best + '</span></div>' +
        '<div class="record-stars">' + stars + '</div></div></button>';
    }

    updateSetlistSelection() {
      if (!this.el.songList) return;
      Array.from(this.el.songList.querySelectorAll('.song-card')).forEach(card => card.classList.toggle('selected', card.dataset.song === this.selectedSongId));
      Array.from(this.el.difficultyList.querySelectorAll('.difficulty-button')).forEach(button => button.classList.toggle('selected', button.dataset.difficulty === this.selectedDifficulty));
      const song = this.getSelectedSong();
      const credit = song && song.sourceUrl
        ? ' · <a href="' + escapeHtml(song.sourceUrl) + '" target="_blank" rel="noopener noreferrer">SOURCE · ' + escapeHtml(song.license || 'LICENSE') + '</a>'
        : song && song.credit ? ' · <span>' + escapeHtml(song.credit) + '</span>' : '';
      if (this.el.selectedInfo) {
        this.el.selectedInfo.innerHTML = song
          ? '<span class="eyebrow">NOW LOADED</span><strong>' + escapeHtml(song.artist) + ' — ' + escapeHtml(song.title) + '</strong><span>' + DIFFICULTY[this.selectedDifficulty].label + ' · ' + song.bpm + ' BPM · ' + this.skullString(song.skulls || 3) + credit + '</span>'
          : '<span class="eyebrow">CUSTOM TRACK</span><strong>Load your own MP3, OGG or WAV</strong><span>Analysis happens locally in your browser.</span>';
      }
      if (this.el.customStart) {
        this.el.customStart.disabled = this.starting || !song || (song.custom && !this.customChart);
      }
    }

    ensureCustomChart(diff) {
      if (!this.customSong) return null;
      if (!this.audio.userBuffer) {
        return this.customChart && this.customChart.difficulty === diff ? this.customChart : null;
      }
      let chart = this.customCharts[diff];
      if (!chart) {
        chart = this.audio.buildChartFromBuffer(this.audio.userBuffer, diff);
        chart.song = this.customSong;
        this.customCharts[diff] = chart;
      }
      this.customChart = chart;
      this.customSong.bpm = Math.round(60 / chart.beatDur);
      this.customSong.durationSec = chart.durationSec;
      return chart;
    }

    selectSong(id) {
      if (id !== 'custom' && !getSong(id)) return;
      if (id === 'custom' && !this.customSong) return;
      this.selectedSongId = id;
      if (id === 'custom') {
        try { this.ensureCustomChart(this.selectedDifficulty); }
        catch (e) {
          this.customChart = null;
          this.showToast('Could not rebuild the custom chart for this difficulty.');
        }
      }
      this.audio.uiClick();
      this.renderSetlist();
    }

    selectDifficulty(diff) {
      if (!DIFFICULTY[diff]) return;
      this.selectedDifficulty = diff;
      this.audio.uiClick();
      if (this.selectedSongId === 'custom' && this.customSong && this.audio.userBuffer) {
        try { this.ensureCustomChart(diff); }
        catch (e) {
          this.customChart = null;
          this.showToast('Could not rebuild the custom chart for this difficulty.');
        }
      }
      this.renderSetlist();
    }

    applyRealCharts(song) {
      // Use one tempo estimate for every difficulty so count-in, metronome and
      // note timing do not change when the player switches difficulty.
      const medium = this.audio.buildChartFromBuffer(song.audioBuffer, 'medium');
      const beatDur = medium.beatDur || 60 / (song.bpm || 120);
      song.audioCharts = {};
      DIFFICULTY_ORDER.forEach(diff => {
        const chart = diff === 'medium'
          ? medium
          : this.audio.buildChartFromBuffer(song.audioBuffer, diff);
        chart.beatDur = beatDur;
        chart.stepDur = beatDur / 4;
        chart.barDur = beatDur * 4;
        chart.song = song;
        chart.isUser = false;
        chart.isBuiltIn = true;
        song.audioCharts[diff] = chart;
        song.charts[diff] = chart;
        song.eventCounts[diff] = chart.notes.length;
        song.noteCounts[diff] = chart.notes.reduce((sum, note) => sum + note.lanes.length, 0);
      });
      song.bpm = Math.round(60 / beatDur);
      song.audioReady = true;
    }

    async prepareSong(song) {
      const files = song.audioFiles && song.audioFiles.length
        ? song.audioFiles
        : (song.audioFile ? [song.audioFile] : []);
      if (!files.length) return;
      this.audio.init();
      await this.audio.resume();
      if (!song.audioBuffer) {
        if (!song.audioPromise) {
          song.audioPromise = this.audio.loadAudioFile(files)
            .then(buffer => {
              song.audioBuffer = buffer;
              song.durationSec = buffer.duration;
              this.applyRealCharts(song);
              return buffer;
            })
            .catch(error => { song.audioPromise = null; throw error; });
        }
        await song.audioPromise;
      } else if (!song.audioReady) {
        this.applyRealCharts(song);
      }
      this.renderSetlist();
    }

    async startSelected() {
      if (this.starting) return;
      const song = this.getSelectedSong();
      if (!song) { this.showToast('Choose a song first.'); return; }
      this.starting = true;
      if (this.el.customStart) this.el.customStart.disabled = true;
      try {
        this.audio.init();
        const resume = this.audio.resume();
        let chart;
        if (song.audioFile) {
          this.showToast('LOADING REAL TRACK AND BUILDING CHARTS…');
          await this.prepareSong(song);
          chart = getChart(song, this.selectedDifficulty);
        } else {
          chart = song.custom ? this.customChart : getChart(song, this.selectedDifficulty);
          if (song.custom && (!chart || chart.difficulty !== this.selectedDifficulty) && this.audio.userBuffer) {
            try { chart = this.ensureCustomChart(this.selectedDifficulty); }
            catch (e) { chart = null; }
          }
        }
        if (!chart || (song.custom && chart.difficulty !== this.selectedDifficulty)) {
          this.showToast('This track is not analyzed yet for the selected difficulty.');
          return;
        }
        await resume;
        this.startRun(song, chart);
      } catch (e) {
        if (IS_FILE_PROTOCOL && (song.audioFiles || song.audioFile)) {
          this.showToast('THIS RECORDING NEEDS A LOCAL SERVER: RUN start-windows.bat OR start.sh, THEN OPEN http://localhost:8080/ — file:// BLOCKS AUDIO LOADING.', 9000);
        } else {
          this.showToast(e.message || 'Could not load this track. Try again.');
        }
      } finally {
        this.starting = false;
        this.updateSetlistSelection();
      }
    }

    /* ---- run setup and chart grouping ------------------------------------ */
    flattenChart(chart) {
      const groups = [];
      const groupMap = new Map();
      let nextNoteId = 0;
      chart.notes.forEach(source => {
        const key = source.group != null ? String(source.group) : String(source.time.toFixed(4));
        let group = groupMap.get(key);
        if (!group) {
          group = { id: groups.length, time: source.time, members: [], lanes: [], pressed: new Set(), judged: false, missed: false, star: false };
          groupMap.set(key, group); groups.push(group);
        }
        const lanes = source.lanes && source.lanes.length ? source.lanes : [0];
        lanes.forEach(lane => {
          if (group.lanes.indexOf(lane) !== -1) return;
          const note = Object.assign({}, source, {
            id: nextNoteId++, lanes: [lane], group: group.id,
            hit: false, missed: false, judged: false,
            sustainActive: false, sustainBroken: false,
            sustainEnd: source.time + (source.sustain || 0)
          });
          group.members.push(note); group.lanes.push(lane);
          if (source.star) group.star = true;
        });
      });
      groups.sort((a, b) => a.time - b.time);
      groups.forEach((group, index) => {
        group.id = index;
        group.members.sort((a, b) => a.lanes[0] - b.lanes[0]);
        group.members.forEach(note => { note.group = index; });
      });
      const notes = [];
      groups.forEach(group => group.members.forEach(note => notes.push(note)));
      notes.sort((a, b) => a.time - b.time || a.lanes[0] - b.lanes[0]);
      return { notes, groups };
    }

    startRun(song, sourceChart) {
      try {
        this.audio.stop();
        this.audio.stopMetronome();
        this.metronomeOn = false;
        const chart = cloneChart(sourceChart);
        const flattened = this.flattenChart(chart);
        this.run = {
          song, chart, notes: flattened.notes, groups: flattened.groups,
          score: 0, streak: 0, maxStreak: 0, rock: 50, starPower: 0,
          starActive: false, starEnd: 0, counts: { perfect: 0, great: 0, okay: 0, miss: 0 },
          judgedNotes: 0, totalNotes: flattened.notes.length, activeSustains: new Map(),
          sustainBreaks: 0, offset: this.settings.offset / 1000, currentTime: 0,
          freezeTime: null, finished: false, failed: false, lastCount: 0, lastRockZone: 1
        };
        this.held.fill(false);
        if (this.engine) {
          this.engine.reset();
          this.engine.setSong(song);
          this.engine.setNotes(this.run.notes);
          this.engine.setRockZone(1);
        }
        document.body.classList.remove('danger', 'star-power');
        this.el.hudSongTitle.textContent = song.title;
        this.el.hudSongArtist.textContent = song.artist;
        this.el.hudDifficulty.textContent = DIFFICULTY[this.selectedDifficulty].label;
        this.el.pauseSong.textContent = song.artist + ' — ' + song.title;
        this.el.countdownSong.textContent = song.artist + ' — ' + song.title;
        this.el.countdownSubtitle.textContent = DIFFICULTY[this.selectedDifficulty].label + ' · ALL-TAPS';
        this.el.countdownNumber.textContent = '4';
        this.updateHUD();
        if (chart.isUser || song.custom) this.audio.startUserSong(Object.assign({}, chart, { song }));
        else this.audio.startSong(song, chart);
        this.setState('countdown');
      } catch (e) {
        this.run = null;
        this.setState('setlist');
        this.showToast(e.message || 'Could not start audio. Click again and try once more.');
      }
    }

    /* ---- main loop -------------------------------------------------------- */
    loop(timestamp) {
      const dt = this.lastFrame ? Math.min(0.05, (timestamp - this.lastFrame) / 1000) : 0.016;
      this.lastFrame = timestamp;
      if (this.state === 'countdown') this.updateCountdown();
      else if (this.state === 'game') this.updateGame(dt);
      const visualTime = this.visualTime();
      if (this.engine) this.engine.update(visualTime, this.approachTime(), dt, this.state === 'menu' || this.state === 'setlist');
      global.requestAnimationFrame(this.loop);
    }

    approachTime() { return 2.4 / this.settings.hyperspeed; }

    visualTime() {
      if (!this.run) return 0;
      if (this.run.freezeTime != null) return this.run.freezeTime;
      if (this.state === 'results') return this.run.currentTime || 0;
      return this.audio.getSongTime() + this.run.offset;
    }

    updateCountdown() {
      if (!this.run) { this.setState('setlist'); return; }
      const t = this.audio.getSongTime() + this.run.offset;
      this.run.currentTime = t;
      if (t >= 0) {
        this.setState('game');
        this.showPopup('GO!', 'perfect');
        return;
      }
      const beat = this.run.chart.beatDur || 0.5;
      const count = clamp(Math.ceil((-t) / beat), 1, 4);
      if (count !== this.run.lastCount) {
        this.run.lastCount = count;
        this.el.countdownNumber.textContent = String(count);
        this.el.countdownNumber.classList.remove('pulse');
        // Restart the CSS animation without using a gameplay timer.
        void this.el.countdownNumber.offsetWidth;
        this.el.countdownNumber.classList.add('pulse');
      }
    }

    updateGame(dt) {
      if (!this.run || this.run.finished) return;
      const t = this.audio.getSongTime() + this.run.offset;
      this.run.currentTime = t;
      if (this.run.starActive && t >= this.run.starEnd) this.deactivateStarPower();
      this.checkAutomaticMisses(t);
      if (this.state !== 'game' || this.run.failed) return;
      this.updateSustains(t);
      if (this.state !== 'game' || this.run.failed) return;
      if (this.run.rock <= 0 && !this.run.failed) { this.showFailure(); return; }
      if (t >= this.run.chart.durationSec) { this.finishRun(false); return; }
      this.updateHUD();
    }

    /* ---- judgment --------------------------------------------------------- */
    currentMultiplier() {
      if (!this.run) return 1;
      const base = this.run.streak >= 30 ? 4 : this.run.streak >= 20 ? 3 : this.run.streak >= 10 ? 2 : 1;
      return base * (this.run.starActive ? 2 : 1);
    }

    baseMultiplier() {
      if (!this.run) return 1;
      return this.run.streak >= 30 ? 4 : this.run.streak >= 20 ? 3 : this.run.streak >= 10 ? 2 : 1;
    }

    pressLane(lane) {
      if (this.state !== 'game' || !this.run || lane < 0 || lane > 4) return;
      if (this.held[lane]) return;
      this.held[lane] = true;
      if (this.engine) this.engine.setButtonPressed(lane, true);
      const t = this.audio.getSongTime() + this.run.offset;
      const candidates = this.run.groups.filter(group =>
        !group.judged && !group.missed && group.lanes.indexOf(lane) !== -1 && Math.abs(group.time - t) <= OK_WINDOW
      ).sort((a, b) => Math.abs(a.time - t) - Math.abs(b.time - t));
      if (!candidates.length) {
        this.registerOverstrum(lane);
        return;
      }
      const group = candidates[0];
      group.pressed.add(lane);
      if (group.members.length > 1) {
        const complete = group.members.every(note => group.pressed.has(note.lanes[0]) || this.held[note.lanes[0]]);
        if (!complete) {
          // A chord is armed by the first finger; the remaining fingers must
          // arrive inside the same OK window.
          this.audio.playGuitarNote(lane, group.members[0].rootMidi, group.star, 0);
          return;
        }
      }
      this.judgeGroup(group, t);
    }

    releaseLane(lane) {
      if (lane < 0 || lane > 4) return;
      this.held[lane] = false;
      if (this.engine) this.engine.setButtonPressed(lane, false);
      if (this.state !== 'game' || !this.run) return;
      const t = this.audio.getSongTime() + this.run.offset;
      const entry = Array.from(this.run.activeSustains.values()).find(item => item.lane === lane);
      if (entry && t < entry.note.sustainEnd - OK_WINDOW) this.breakSustain(entry);
      else if (entry && t >= entry.note.sustainEnd - OK_WINDOW) this.completeSustain(entry);
    }

    judgeGroup(group, t) {
      if (group.judged || group.missed) return;
      const delta = Math.abs(t - group.time);
      const grade = delta <= PERFECT_WINDOW ? 'perfect' : delta <= GREAT_WINDOW ? 'great' : delta <= OK_WINDOW ? 'okay' : 'miss';
      if (grade === 'miss') { this.missGroup(group); return; }
      group.judged = true;
      this.run.streak++;
      this.run.maxStreak = Math.max(this.run.maxStreak, this.run.streak);
      const multiplier = this.currentMultiplier();
      const base = grade === 'perfect' ? 100 : grade === 'great' ? 60 : 30;
      const gained = base * multiplier * group.members.length;
      this.run.score += gained;
      group.members.forEach(note => {
        note.hit = true; note.judged = true; note.missed = false;
        this.run.counts[grade]++;
        this.run.judgedNotes++;
        if (note.sustain > 0) this.activateSustain(note, group, t);
      });
      this.run.rock = clamp(this.run.rock + (grade === 'perfect' ? 5 : grade === 'great' ? 3.5 : 1.5), 0, 100);
      if (group.star) {
        this.run.starPower = clamp(this.run.starPower + 14, 0, 100);
        if (this.run.starPower >= 100) this.showToast('STAR POWER FULL — PRESS SPACE');
      }
      group.members.forEach(note => {
        this.audio.playGuitarNote(note.lanes[0], note.rootMidi, group.star, 0);
        if (this.engine) this.engine.hitEffect(note.lanes[0], group.star);
      });
      this.showPopup(grade === 'perfect' ? 'PERFECT!' : grade === 'great' ? 'GREAT!' : 'OKAY', grade, '+' + gained.toLocaleString('en-US'));
      this.checkCrowdStreak();
      this.updateHUD();
    }

    checkAutomaticMisses(t) {
      if (!this.run) return;
      this.run.groups.forEach(group => {
        if (!group.judged && !group.missed && t > group.time + OK_WINDOW) this.missGroup(group);
      });
    }

    missGroup(group) {
      if (!group || group.judged || group.missed || !this.run || this.run.failed) return;
      group.missed = true; group.judged = true;
      group.members.forEach(note => {
        note.missed = true; note.judged = true; note.sustainActive = false;
        this.run.counts.miss++;
        this.run.judgedNotes++;
        if (this.engine) this.engine.removeNote(note.id);
      });
      this.run.streak = 0;
      this.run.rock = clamp(this.run.rock - 10, 0, 100);
      this.audio.duckGuitar();
      if (this.engine) this.engine.missEffect(group.lanes[0]);
      this.showPopup('MISS!', 'miss');
      this.updateHUD();
      if (this.run.rock <= 0) this.showFailure();
    }

    registerOverstrum(lane) {
      if (!this.run || this.run.finished) return;
      this.run.streak = 0;
      this.run.rock = clamp(this.run.rock - 6, 0, 100);
      this.audio.duckGuitar();
      if (this.engine) this.engine.missEffect(lane);
      this.showPopup('MISS!', 'miss', 'OVERSTRUM');
      this.updateHUD();
      if (this.run.rock <= 0) this.showFailure();
    }

    checkCrowdStreak() {
      if ([50, 100, 200].indexOf(this.run.streak) !== -1) {
        this.audio.crowdSound(this.audio.ctx.currentTime, 2.2, 'cheer');
        this.showToast('CROWD GOES WILD! ' + this.run.streak + ' NOTE STREAK');
      }
    }

    /* ---- sustain notes ---------------------------------------------------- */
    activateSustain(note, group, t) {
      note.sustainActive = true;
      note.sustainEnd = note.time + note.sustain;
      this.run.activeSustains.set(note.id, { note, group, lane: note.lanes[0], nextTick: t + 0.1 });
      if (this.engine) this.engine.setSustainActive(note.lanes[0], true);
    }

    updateSustains(t) {
      if (!this.run) return;
      const entries = Array.from(this.run.activeSustains.values());
      entries.forEach(entry => {
        const note = entry.note;
        if (!this.held[entry.lane]) { this.breakSustain(entry); return; }
        if (t >= note.sustainEnd) { this.completeSustain(entry); return; }
        if (t >= entry.nextTick) {
          entry.nextTick = t + 0.1;
          this.run.score += 10 * this.currentMultiplier();
          this.run.rock = clamp(this.run.rock + 0.12, 0, 100);
          if (this.engine) this.engine.sustainSpark(entry.lane);
        }
      });
      if (this.engine) {
        for (let lane = 0; lane < 5; lane++) {
          const active = entries.some(entry => entry.lane === lane && this.run.activeSustains.has(entry.note.id));
          this.engine.setSustainActive(lane, active);
        }
      }
    }

    breakSustain(entry) {
      if (!this.run.activeSustains.has(entry.note.id)) return;
      this.run.activeSustains.delete(entry.note.id);
      entry.note.sustainActive = false;
      entry.note.sustainBroken = true;
      this.run.sustainBreaks++;
      this.run.streak = 0;
      this.run.rock = clamp(this.run.rock - 6, 0, 100);
      if (this.engine) { this.engine.removeNote(entry.note.id); this.engine.setSustainActive(entry.lane, false); }
      this.audio.duckGuitar();
      this.showPopup('SUSTAIN BREAK', 'miss');
      this.updateHUD();
      if (this.run.rock <= 0) this.showFailure();
    }

    completeSustain(entry) {
      if (!this.run.activeSustains.has(entry.note.id)) return;
      this.run.activeSustains.delete(entry.note.id);
      entry.note.sustainActive = false;
      this.run.score += 25 * this.currentMultiplier();
      this.run.rock = clamp(this.run.rock + 0.5, 0, 100);
      if (this.engine) { this.engine.removeNote(entry.note.id); this.engine.setSustainActive(entry.lane, false); }
    }

    /* ---- Star Power ------------------------------------------------------- */
    activateStarPower() {
      if (this.state !== 'game' || !this.run || this.run.starActive) return;
      if (this.run.starPower < 100) { this.showToast('Collect glowing star notes to fill Star Power.'); return; }
      this.run.starActive = true;
      this.run.starPower = 0;
      this.run.starEnd = this.audio.getSongTime() + this.run.offset + STAR_DURATION;
      document.body.classList.add('star-power');
      this.audio.setStarPower(true);
      if (this.engine) { this.engine.setStarPower(true); this.engine.starBurst(); }
      this.audio.crowdSound(this.audio.ctx.currentTime, 1.8, 'cheer');
      this.showPopup('STAR POWER!', 'star', '8x OVERDRIVE');
    }

    deactivateStarPower() {
      if (!this.run) return;
      this.run.starActive = false;
      document.body.classList.remove('star-power');
      this.audio.setStarPower(false);
      if (this.engine) this.engine.setStarPower(false);
    }

    /* ---- HUD -------------------------------------------------------------- */
    updateHUD() {
      if (!this.run || !this.el.score) return;
      const mult = this.currentMultiplier();
      const base = this.baseMultiplier();
      this.el.score.textContent = Math.round(this.run.score).toLocaleString('en-US');
      this.el.streak.textContent = this.run.streak + ' NOTE STREAK';
      this.el.multiplier.textContent = mult + 'x';
      this.el.multiplier.className = 'multiplier multiplier-' + base + (this.run.starActive ? ' overdrive' : '');
      this.el.starFill.style.width = this.run.starPower + '%';
      this.el.starValue.textContent = this.run.starActive ? 'OVERDRIVE' : Math.floor(this.run.starPower) + '%';
      this.el.starStatus.textContent = this.run.starActive ? Math.max(0, this.run.starEnd - this.run.currentTime).toFixed(1) + 's' : 'SPACE TO ACTIVATE';
      this.el.rockNeedle.style.left = this.run.rock + '%';
      const zone = this.run.rock < 25 ? 0 : this.run.rock < 60 ? 1 : 2;
      if (zone !== this.run.lastRockZone && this.audio.ctx && !this.run.failed) {
        if (zone === 0) this.audio.crowdSound(this.audio.ctx.currentTime, 1.25, 'boo');
        else if (this.run.lastRockZone === 0) this.audio.crowdSound(this.audio.ctx.currentTime, 1.1, 'cheer');
      }
      this.run.lastRockZone = zone;
      this.el.rockZone.textContent = zone === 0 ? 'BAD' : zone === 1 ? 'OKAY' : 'GOOD';
      this.el.rockValue.textContent = Math.round(this.run.rock) + '%';
      document.body.classList.toggle('danger', zone === 0);
      if (this.engine) this.engine.setRockZone(zone);
      const progress = clamp(this.run.currentTime / this.run.chart.durationSec * 100, 0, 100);
      this.el.songProgress.style.width = progress + '%';
    }

    showPopup(text, type, detail) {
      if (!this.el.popup) return;
      this.el.popup.textContent = text;
      this.el.popup.className = 'judgment-popup show ' + (type || 'okay');
      if (detail) {
        this.el.combo.textContent = detail;
        this.el.combo.hidden = false;
      } else this.el.combo.hidden = true;
      clearTimeout(this.popupTimer);
      this.popupTimer = setTimeout(() => {
        this.el.popup.classList.remove('show');
        this.el.combo.hidden = true;
      }, type === 'miss' ? 720 : 540);
    }

    /* ---- pause / failure / results --------------------------------------- */
    pauseGame() {
      if (this.state !== 'game') return;
      this.releaseAll();
      this.setState('pause');
      this.audio.pause();
    }

    resumeGame() {
      if (this.state !== 'pause') return;
      this.el.settings.hidden = true;
      this.setState('game');
      this.audio.resume();
      this.lastFrame = 0;
    }

    restartRun() {
      if (!this.run) { this.setState('setlist'); return; }
      const song = this.run.song;
      const chart = this.run.chart;
      this.startRun(song, chart);
    }

    exitToSetlist() {
      this.audio.stop();
      this.deactivateStarPower();
      this.run = null;
      this.renderSetlist();
      this.setState('setlist');
    }

    showFailure() {
      if (!this.run || this.run.failed || this.run.finished) return;
      this.run.failed = true;
      this.run.freezeTime = this.run.currentTime;
      this.releaseAll();
      this.deactivateStarPower();
      this.audio.stop();
      this.audio.crowdSound(this.audio.ctx.currentTime, 2.8, 'boo');
      this.audio.playDissonance(this.audio.ctx.currentTime);
      this.el.failScore.textContent = Math.round(this.run.score).toLocaleString('en-US');
      this.el.failMessage.textContent = 'THE CROWD BOOED YOU OFF STAGE';
      document.body.classList.add('danger');
      if (this.engine) this.engine.setRockZone(0);
      this.setState('failed');
    }

    finishRun(failed) {
      if (!this.run || this.run.finished) return;
      this.run.finished = true;
      this.run.failed = !!failed;
      this.run.freezeTime = this.run.currentTime;
      this.releaseAll();
      this.deactivateStarPower();
      this.audio.stop();
      if (!failed) this.audio.crowdSound(this.audio.ctx.currentTime, 2.5, 'cheer');
      const stats = this.calculateStats();
      this.saveResult(stats);
      this.renderResults(stats);
      this.setState('results');
    }

    calculateStats() {
      const run = this.run;
      const total = Math.max(1, run.totalNotes);
      const weighted = run.counts.perfect + run.counts.great * 0.75 + run.counts.okay * 0.5;
      const accuracy = clamp(weighted / total * 100, 0, 100);
      let stars = accuracy >= 95 ? 5 : accuracy >= 85 ? 4 : accuracy >= 70 ? 3 : accuracy >= 50 ? 2 : 1;
      if (run.failed) stars = Math.min(stars, 2);
      return {
        score: Math.round(run.score), accuracy, maxStreak: run.maxStreak,
        counts: Object.assign({}, run.counts), stars, failed: run.failed,
        sustainBreaks: run.sustainBreaks, totalNotes: run.totalNotes
      };
    }

    saveResult(stats) {
      if (!this.run) return;
      const key = this.recordKey(this.run.song.id, this.selectedDifficulty);
      const previous = this.records[key];
      if (!previous || stats.score > previous.score || (stats.score === previous.score && stats.accuracy > previous.accuracy)) {
        this.records[key] = {
          score: stats.score, accuracy: stats.accuracy, maxStreak: stats.maxStreak,
          stars: stats.stars, date: new Date().toISOString()
        };
        this.saveRecords();
      }
    }

    renderResults(stats) {
      const song = this.run.song;
      this.el.resultTitle.textContent = stats.failed ? 'SHOW CUT SHORT' : 'SHOW COMPLETE';
      this.el.resultSubtitle.textContent = song.artist + ' — ' + song.title + ' · ' + DIFFICULTY[this.selectedDifficulty].label;
      this.el.resultScore.textContent = stats.score.toLocaleString('en-US');
      this.el.resultAccuracy.textContent = stats.accuracy.toFixed(1) + '%';
      this.el.resultMaxStreak.textContent = stats.maxStreak;
      this.el.resultPerfect.textContent = stats.counts.perfect;
      this.el.resultGreat.textContent = stats.counts.great;
      this.el.resultOkay.textContent = stats.counts.okay;
      this.el.resultMiss.textContent = stats.counts.miss;
      this.el.resultStars.setAttribute('aria-label', stats.stars + ' out of 5 stars');
      this.el.resultStars.innerHTML = Array.from({ length: 5 }, (_, i) =>
        '<span class="result-star' + (i < stats.stars ? ' earned' : '') + '" style="animation-delay:' + (i * 0.12) + 's"></span>'
      ).join('');
    }

    /* ---- settings --------------------------------------------------------- */
    applySettings() {
      if (this.el.offset) this.el.offset.value = this.settings.offset;
      if (this.el.offsetValue) this.el.offsetValue.textContent = (this.settings.offset > 0 ? '+' : '') + this.settings.offset + ' ms';
      if (this.el.volume) this.el.volume.value = Math.round(this.settings.volume * 100);
      if (this.el.volumeValue) this.el.volumeValue.textContent = Math.round(this.settings.volume * 100) + '%';
      if (this.el.mute) this.el.mute.textContent = this.settings.muted ? 'UNMUTE' : 'MUTE';
      if (this.el.pauseSpeed) this.el.pauseSpeed.textContent = 'HYPERSPEED ' + this.settings.hyperspeed + 'x';
      Array.from(document.querySelectorAll('[data-speed]')).forEach(button => button.classList.toggle('selected', Number(button.dataset.speed) === this.settings.hyperspeed));
      this.audio.setVolume(this.settings.volume);
      this.audio.setMuted(this.settings.muted);
    }

    openSettings(returnState) {
      this.settingsReturnState = returnState || this.state;
      this.el.settings.hidden = false;
      this.applySettings();
    }

    closeSettings() {
      this.el.settings.hidden = true;
      this.stopMetronome();
      if (this.settingsReturnState === 'pause') this.setState('pause');
    }

    toggleMetronome() {
      if (this.metronomeOn) { this.stopMetronome(); return; }
      try {
        this.audio.startMetronome(120, this.settings.offset);
        this.metronomeOn = true;
        this.el.metronome.textContent = 'STOP METRONOME';
        this.el.settingsStatus.textContent = '120 BPM · adjust offset until the click feels centered';
      } catch (e) { this.showToast(e.message); }
    }

    stopMetronome() {
      this.audio.stopMetronome();
      this.metronomeOn = false;
      if (this.el.metronome) this.el.metronome.textContent = 'TEST METRONOME';
    }

    /* ---- custom local audio ---------------------------------------------- */
    async handleCustomFile(event) {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      this.customCharts = {};
      this.customChart = null;
      this.customSong = null;
      if (this.el.customStart) this.el.customStart.disabled = true;
      this.el.customStatus.textContent = 'DECODING ' + file.name + '…';
      this.el.customStatus.classList.add('working');
      try {
        const data = await file.arrayBuffer();
        const buffer = await this.audio.decodeUserTrack(data);
        this.el.customStatus.textContent = 'DETECTING BEATS AND PITCH…';
        // Let the status paint before the synchronous onset analysis.
        await new Promise(resolve => setTimeout(resolve, 30));
        const chart = this.audio.buildChartFromBuffer(buffer, this.selectedDifficulty);
        const song = {
          id: 'custom', title: file.name.replace(/\.[^.]+$/, ''), artist: 'YOUR TRACK',
          bpm: Math.round(60 / chart.beatDur), durationSec: chart.durationSec,
          skulls: 4, accent: '#ff8a00', custom: true, drumStyle: 'rock', roots: [45]
        };
        chart.song = song;
        this.customSong = song;
        this.customChart = chart;
        this.customCharts[this.selectedDifficulty] = chart;
        this.selectedSongId = 'custom';
        this.el.customStatus.textContent = 'READY · ' + chart.notes.length + ' EVENTS · ' + song.bpm + ' BPM';
        this.el.customStatus.classList.remove('working');
        this.renderSetlist();
      } catch (e) {
        this.el.customStatus.textContent = 'COULD NOT ANALYZE FILE · ' + (e.message || 'unsupported audio');
        this.el.customStatus.classList.remove('working');
        this.renderSetlist();
      }
    }

    /* ---- input and UI bindings ------------------------------------------- */
    releaseAll() {
      this.held.fill(false);
      if (this.engine) for (let l = 0; l < 5; l++) this.engine.setButtonPressed(l, false);
    }

    bindUI() {
      const click = (id, fn) => {
        const node = $(id);
        if (node) node.addEventListener('click', event => { event.preventDefault(); this.audio.uiClick(); fn(event); });
      };
      click('btn-start', () => { this.renderSetlist(); this.setState('setlist'); });
      click('btn-menu-setlist', () => { this.renderSetlist(); this.setState('setlist'); });
      click('btn-setlist-back', () => this.setState('menu'));
      click('btn-howto', () => { this.el.howto.hidden = false; });
      click('btn-howto-close', () => { this.el.howto.hidden = true; });
      click('btn-settings', () => this.openSettings('menu'));
      click('btn-settings-close', () => this.closeSettings());
      click('btn-pause-settings', () => this.openSettings('pause'));
      click('btn-resume', () => this.resumeGame());
      click('btn-restart', () => this.restartRun());
      click('btn-pause-exit', () => this.exitToSetlist());
      click('btn-pause-hyperspeed', () => {
        const speeds = [1, 1.25, 1.5];
        this.settings.hyperspeed = speeds[(speeds.indexOf(this.settings.hyperspeed) + 1) % speeds.length];
        this.saveSettings(); this.applySettings();
      });
      click('game-pause', () => this.pauseGame());
      click('btn-retry', () => this.restartRun());
      click('btn-results-setlist', () => this.exitToSetlist());
      click('btn-results-menu', () => { this.run = null; this.setState('menu'); });
      click('btn-fail-retry', () => this.restartRun());
      click('btn-fail-results', () => this.finishRun(true));
      click('btn-fail-setlist', () => this.exitToSetlist());
      click('custom-start', () => this.startSelected());
      click('btn-metronome', () => this.toggleMetronome());
      click('btn-mute', () => {
        this.settings.muted = !this.settings.muted;
        this.saveSettings(); this.applySettings();
      });

      if (this.el.songList) this.el.songList.addEventListener('click', event => {
        const card = event.target.closest('.song-card');
        if (card) this.selectSong(card.dataset.song);
      });
      if (this.el.difficultyList) this.el.difficultyList.addEventListener('click', event => {
        const button = event.target.closest('[data-difficulty]');
        if (button) this.selectDifficulty(button.dataset.difficulty);
      });
      Array.from(document.querySelectorAll('[data-speed]')).forEach(button => button.addEventListener('click', () => {
        this.settings.hyperspeed = Number(button.dataset.speed);
        this.saveSettings(); this.applySettings();
      }));
      if (this.el.offset) this.el.offset.addEventListener('input', () => {
        this.settings.offset = clamp(Number(this.el.offset.value), -200, 200);
        this.saveSettings(); this.applySettings();
        if (this.metronomeOn) this.audio.startMetronome(120, this.settings.offset);
      });
      if (this.el.volume) this.el.volume.addEventListener('input', () => {
        this.settings.volume = clamp(Number(this.el.volume.value) / 100, 0, 1);
        this.saveSettings(); this.applySettings();
      });
      if (this.el.customFile) this.el.customFile.addEventListener('change', event => this.handleCustomFile(event));

      Array.from(document.querySelectorAll('[data-lane]')).forEach(button => {
        const lane = Number(button.dataset.lane);
        button.addEventListener('pointerdown', event => { event.preventDefault(); this.pressLane(lane); });
        button.addEventListener('pointerup', event => { event.preventDefault(); this.releaseLane(lane); });
        button.addEventListener('pointercancel', () => this.releaseLane(lane));
        button.addEventListener('pointerleave', () => this.releaseLane(lane));
      });

      document.addEventListener('keydown', event => this.onKeyDown(event));
      document.addEventListener('keyup', event => this.onKeyUp(event));
      global.addEventListener('blur', () => { if (this.state === 'game') this.pauseGame(); });
      document.addEventListener('visibilitychange', () => { if (document.hidden && this.state === 'game') this.pauseGame(); });
    }

    onKeyDown(event) {
      const tag = event.target && event.target.tagName;
      if (event.code === 'Escape') {
        event.preventDefault();
        if (!this.el.settings.hidden) { this.closeSettings(); return; }
        if (!this.el.howto.hidden) { this.el.howto.hidden = true; return; }
        if (this.state === 'game') this.pauseGame();
        else if (this.state === 'pause') this.resumeGame();
        return;
      }
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (this.state === 'menu' && event.code === 'Enter') { event.preventDefault(); this.renderSetlist(); this.setState('setlist'); return; }
      if (this.state !== 'game') return;
      let lane = -1;
      if (/^[1-5]$/.test(event.key)) lane = Number(event.key) - 1;
      else if (/^Digit[1-5]$/.test(event.code)) lane = Number(event.code.slice(-1)) - 1;
      else if (/^Numpad[1-5]$/.test(event.code)) lane = Number(event.code.slice(-1)) - 1;
      if (lane >= 0) {
        event.preventDefault();
        if (!event.repeat) this.pressLane(lane);
        return;
      }
      if (event.code === 'Space') {
        event.preventDefault();
        if (!event.repeat) this.activateStarPower();
      }
    }

    onKeyUp(event) {
      let lane = -1;
      if (/^[1-5]$/.test(event.key)) lane = Number(event.key) - 1;
      else if (/^Digit[1-5]$/.test(event.code)) lane = Number(event.code.slice(-1)) - 1;
      else if (/^Numpad[1-5]$/.test(event.code)) lane = Number(event.code.slice(-1)) - 1;
      if (lane >= 0) { event.preventDefault(); this.releaseLane(lane); }
    }
  }

  function boot() {
    if (!global.BandHero || !global.BandHero.SONGS) return;
    global.bandHero = new BandHeroGame();
  }

  global.BandHero = global.BandHero || {};
  global.BandHero.Game = BandHeroGame;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

})(typeof window !== 'undefined' ? window : this);
