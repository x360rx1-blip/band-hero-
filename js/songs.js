/* ============================================================================
 * band hero — songs.js
 * Song metadata and deterministic, playable charts for all four difficulties.
 * The music is synthesized at runtime; no copyrighted audio files are bundled.
 * ==========================================================================*/

(function (global) {
  'use strict';

  const LANE_COLORS = [0x39ff14, 0xff2222, 0xffe000, 0x1e90ff, 0xff8a00];
  const LANE_CSS = ['#39ff14', '#ff2222', '#ffe000', '#1e90ff', '#ff8a00'];
  const LANE_KEYS = ['1', '2', '3', '4', '5'];
  const LANE_NAMES = ['GREEN', 'RED', 'YELLOW', 'BLUE', 'ORANGE'];
  const ALL16 = Array.from({ length: 16 }, (_, i) => i);
  const QUARTER = [0, 4, 8, 12];
  const EIGHTH = [0, 2, 4, 6, 8, 10, 12, 14];
  const _ = null;

  const DIFFICULTY = {
    easy:   { key: 'easy',   label: 'EASY',   steps: QUARTER, maxLane: 2, chords: false, sustain: false, extra: false, score: 1 },
    medium: { key: 'medium', label: 'MEDIUM', steps: EIGHTH,  maxLane: 3, chords: false, sustain: false, extra: false, score: 2 },
    hard:   { key: 'hard',   label: 'HARD',   steps: ALL16,   maxLane: 4, chords: true,  sustain: true,  extra: false, score: 3 },
    expert: { key: 'expert', label: 'EXPERT', steps: ALL16,   maxLane: 4, chords: true,  sustain: true,  extra: true,  score: 4 }
  };
  const DIFFICULTY_ORDER = ['easy', 'medium', 'hard', 'expert'];

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function chord() { return Array.prototype.slice.call(arguments); }
  function sus(lanes, steps) {
    return { l: typeof lanes === 'number' ? [lanes] : lanes.slice(), s: steps };
  }

  /*
   * Each bar is a 16-step pattern. A number is one lane, an array is a chord,
   * and {l:[...],s:n} is a sustain lasting n sixteenth-note steps.
   * These are original procedural arrangements inspired by the listed styles,
   * not recordings of the original compositions.
   */
  const SONG_DEFS = [
    {
      id: 'drainyou', title: 'Drain You', artist: 'Nirvana', bpm: 133,
      durationSec: 112, skulls: 2, drumStyle: 'rock', roots: [41, 41, 46, 48],
      accent: '#39ff14',
      bars: [
        [2, _, 2, _, 1, _, 1, _, 3, _, 3, _, 2, _, 2, _],
        [1, _, 1, _, 3, _, 3, _, chord(1, 3), _, chord(1, 3), _, 0, _, 4, _],
        [sus(2, 4), _, _, _, sus(1, 4), _, _, _, sus(3, 4), _, _, _, sus(chord(0, 4), 6), _, _, _]
      ],
      arrangement: [0, 0, 1, 0, 1, 1, 0, 0, 2, 0, 1, 1, 0, 1, 0, 1, 0, 0, 1, 1]
    },
    {
      id: 'whereismymind', title: 'Where Is My Mind?', artist: 'Pixies', bpm: 81,
      durationSec: 108, skulls: 2, drumStyle: 'half', roots: [40, 43, 38, 45],
      accent: '#1e90ff',
      bars: [
        [0, _, 2, _, 1, _, 3, _, 0, _, 2, _, 1, _, 3, _],
        [chord(0, 1), _, chord(2, 3), _, chord(1, 2), _, chord(3, 4), _, chord(0, 2), _, chord(1, 3), _, chord(2, 4), _, chord(3, 4), _],
        [sus(0, 6), _, _, _, _, _, sus(3, 6), _, _, _, _, _, sus(chord(1, 2), 8), _, _, _]
      ],
      arrangement: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 1, 2, 0, 1, 1]
    },
    {
      id: 'sayitaintso', title: "Say It Ain't So", artist: 'Weezer', bpm: 76,
      durationSec: 116, skulls: 3, drumStyle: 'rock', roots: [45, 45, 43, 41],
      accent: '#ff2222',
      bars: [
        [0, _, 2, _, 3, _, 2, _, 0, _, 2, _, 4, _, 3, _],
        [chord(0, 2), _, chord(1, 3), _, chord(0, 2), _, chord(2, 4), _, chord(0, 2), _, chord(1, 3), _, chord(3, 4), _, chord(4, 4), _],
        [sus(2, 6), _, _, _, sus(0, 4), _, _, _, sus(3, 6), _, _, _, sus(chord(1, 4), 6), _, _, _]
      ],
      arrangement: [0, 0, 1, 0, 1, 1, 0, 0, 2, 0, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1]
    },
    {
      id: 'everlong', title: 'Everlong', artist: 'Foo Fighters', bpm: 158,
      durationSec: 120, skulls: 4, drumStyle: 'busy', roots: [40, 40, 45, 43],
      accent: '#ffe000',
      bars: [
        [0, _, 2, _, 0, _, 2, _, 3, _, 4, _, 3, _, 4, _],
        [chord(0, 2), 3, chord(1, 3), 4, chord(0, 2), 3, chord(1, 3), 4, chord(2, 4), 3, chord(2, 4), 3, chord(4, 4), 3, chord(4, 4), 3],
        [sus(0, 4), _, sus(2, 4), _, sus(3, 4), _, sus(4, 6), _, sus(chord(1, 3), 6), _, _, _, sus(4, 4), _, _, _]
      ],
      arrangement: [0, 0, 1, 0, 1, 1, 0, 0, 2, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1]
    },
    {
      id: 'giveitaway', title: 'Give It Away', artist: 'Red Hot Chili Peppers', bpm: 92,
      durationSec: 110, skulls: 3, drumStyle: 'funk', roots: [40, 40, 45, 43],
      accent: '#ff8a00',
      bars: [
        [2, _, _, 1, 2, _, 3, _, 2, _, _, 1, 4, _, 3, _],
        [chord(1, 2), _, 3, chord(2, 4), chord(1, 2), _, 3, chord(2, 4), chord(0, 2), _, 4, chord(3, 4), chord(1, 3), _, 4, _],
        [sus(2, 6), _, _, _, sus(4, 4), _, _, _, sus(0, 6), _, _, _, sus(chord(1, 3), 6), _, _, _]
      ],
      arrangement: [0, 0, 1, 0, 1, 1, 0, 0, 2, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1]
    },
    {
      id: 'painkiller', title: 'Painkiller', artist: 'Judas Priest', bpm: 103,
      durationSec: 132, skulls: 5, drumStyle: 'thrash', roots: [45, 45, 43, 40],
      accent: '#ff2222',
      bars: [
        [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 4],
        [chord(0, 1, 2), 3, 4, chord(2, 3, 4), chord(0, 1, 2), 3, 4, chord(2, 3, 4), chord(1, 2, 3), 4, 0, chord(3, 4, 0), chord(1, 2, 4), 3, 4, chord(0, 1, 2)],
        [sus(chord(0, 1), 4), 2, 3, sus(chord(2, 3), 4), 4, 3, sus(chord(1, 2), 6), _, _, _, sus(chord(3, 4), 6), _, _, _, _, _]
      ],
      arrangement: [0, 0, 1, 0, 1, 1, 0, 0, 2, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1]
    }
  ];

  function restrictLane(lane, maxLane) {
    lane = Math.max(0, Math.min(4, Number(lane) || 0));
    if (lane <= maxLane) return lane;
    return (lane * 7 + 3) % (maxLane + 1);
  }

  function processEvent(ev, cfg) {
    if (ev === null || ev === undefined) return null;
    const isSustain = typeof ev === 'object' && !Array.isArray(ev);
    let lanes = isSustain ? ev.l.slice() : (Array.isArray(ev) ? ev.slice() : [ev]);
    lanes = lanes.map(l => restrictLane(l, cfg.maxLane));
    lanes = Array.from(new Set(lanes)).sort((a, b) => a - b);
    if (!cfg.chords && lanes.length > 1) lanes = [lanes[0]];
    if (!lanes.length) return null;
    return {
      lanes,
      sustain: isSustain && cfg.sustain ? Math.max(1, ev.s) : 0
    };
  }

  function makeNote(id, time, lanes, sustain, star, rootMidi, group) {
    return {
      id, time, lanes: lanes.slice(), sustain, star: !!star, rootMidi,
      group, hit: false, missed: false, judged: false,
      sustainActive: false, sustainEnd: time + sustain
    };
  }

  function buildRootTimeline(def, startOffset, barDur, totalBars) {
    const timeline = [];
    for (let b = 0; b < totalBars; b++) {
      timeline.push({ time: startOffset + b * barDur, root: def.roots[b % def.roots.length] });
    }
    return timeline;
  }

  function buildChart(def, diffKey) {
    const cfg = DIFFICULTY[diffKey] || DIFFICULTY.medium;
    const rng = mulberry32(hashString(def.id + ':' + diffKey));
    const beatDur = 60 / def.bpm;
    const stepDur = beatDur / 4;
    const barDur = beatDur * 4;
    // Two beats of intro after the four-click count-in. The audio scheduler
    // starts the first full bar at this same chart time.
    const startOffset = beatDur * 2;
    const totalBars = Math.max(1, Math.floor((def.durationSec - startOffset - 0.25) / barDur));
    const notes = [];
    let starPool = 0;

    for (let b = 0; b < totalBars; b++) {
      const patIdx = def.arrangement[b % def.arrangement.length];
      const pattern = def.bars[patIdx];
      const isStarSection = patIdx === 1 || patIdx === 2;
      const rootMidi = def.roots[b % def.roots.length];
      let sustainUntil = -1;

      for (let s = 0; s < 16; s++) {
        const inSustain = s < sustainUntil;
        const allowedStep = cfg.steps.indexOf(s) !== -1;
        let ev = pattern[s];

        // Hard keeps the full sixteenth-note grid but leaves a few ghost
        // positions empty. Expert plays the complete grid and adds fills in
        // the rests, making it genuinely denser rather than a duplicate chart.
        if (diffKey === 'hard' && s % 2 === 1 && ev !== null && rng() < 0.22) continue;
        if (!allowedStep) continue;
        if (cfg.extra && !inSustain && ev === null && rng() < (s % 2 === 1 ? 0.32 : 0.07)) {
          const lane = Math.floor(rng() * (cfg.maxLane + 1));
          ev = rng() < 0.12 ? [lane, (lane + 2) % (cfg.maxLane + 1)] : lane;
        }
        if (inSustain && ev === null) continue;
        const processed = processEvent(ev, cfg);
        if (!processed) continue;

        const time = startOffset + (b * 16 + s) * stepDur;
        const sustainSteps = processed.sustain ? Math.min(processed.sustain, 16 - s) : 0;
        if (isStarSection) {
          starPool++;
          // A steady supply of star notes makes the meter usable on every song.
          if (starPool % 4 === 0) processed.star = true;
        }
        const note = makeNote(notes.length, time, processed.lanes, sustainSteps * stepDur,
          processed.star, rootMidi, notes.length);
        notes.push(note);
        if (sustainSteps) sustainUntil = s + sustainSteps;
      }
    }

    notes.sort((a, b) => a.time - b.time || a.id - b.id);
    // Groups are shared by simultaneous lanes. Most procedural events already
    // contain their chord lanes in one object; this also covers custom charts.
    let group = 0;
    for (let i = 0; i < notes.length; i++) {
      if (i > 0 && Math.abs(notes[i].time - notes[i - 1].time) > 0.001) group++;
      notes[i].group = group;
    }

    return {
      notes, beatDur, stepDur, barDur, startOffset,
      durationSec: def.durationSec,
      rootTimeline: buildRootTimeline(def, startOffset, barDur, totalBars),
      difficulty: diffKey
    };
  }

  const SONGS = SONG_DEFS.map(def => {
    const song = Object.assign({}, def);
    song.charts = {};
    song.noteCounts = {};
    song.eventCounts = {};
    DIFFICULTY_ORDER.forEach(d => {
      song.charts[d] = buildChart(def, d);
      song.eventCounts[d] = song.charts[d].notes.length;
      song.noteCounts[d] = song.charts[d].notes.reduce((sum, n) => sum + n.lanes.length, 0);
    });
    return song;
  });

  function getSong(id) { return SONGS.find(s => s.id === id) || null; }
  function getChart(song, difficulty) {
    if (!song) return null;
    return song.charts && song.charts[difficulty] ? song.charts[difficulty] : null;
  }

  global.BandHero = global.BandHero || {};
  Object.assign(global.BandHero, {
    SONGS, getSong, getChart, DIFFICULTY, DIFFICULTY_ORDER,
    LANE_COLORS, LANE_CSS, LANE_KEYS, LANE_NAMES, mulberry32
  });
  // Classic-script globals keep the project easy to embed and debug.
  Object.assign(global, {
    SONGS, getSong, getChart, DIFFICULTY, DIFFICULTY_ORDER,
    LANE_COLORS, LANE_CSS, LANE_KEYS, LANE_NAMES
  });

})(typeof window !== 'undefined' ? window : this);
