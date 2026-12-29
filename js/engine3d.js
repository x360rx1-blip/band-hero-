/* ============================================================================
 * band hero — engine3d.js
 * Three.js concert stage, perspective fretboard, note pucks, physical fret
 * buttons, particles, sustain arcs, Star Power lightning, spotlights and crowd.
 * Three.js and the post-processing passes are vendored locally in /vendor.
 * ==========================================================================*/

(function (global) {
  'use strict';

  const LANE_W = 1.55;
  const HIT_Z = 0;
  const SPAWN_Z = -46;
  const SPAWN_DIST = HIT_Z - SPAWN_Z;
  const NOTE_Y = 0.58;
  const HIGHWAY_LEN = 52;
  const HIGHWAY_CENTER = -21;

  function laneX(lane) { return (lane - 2) * LANE_W; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function makeFretboardTexture() {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 1024;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 512, 0);
    g.addColorStop(0, '#24150f'); g.addColorStop(0.48, '#543220'); g.addColorStop(1, '#24150f');
    x.fillStyle = g; x.fillRect(0, 0, 512, 1024);
    for (let i = 0; i < 300; i++) {
      x.strokeStyle = 'rgba(18,8,5,' + (0.04 + Math.random() * 0.13) + ')';
      x.lineWidth = 0.5 + Math.random() * 1.6;
      x.beginPath();
      const y = Math.random() * 1024;
      x.moveTo(0, y);
      x.bezierCurveTo(160, y + Math.random() * 30 - 15, 350, y + Math.random() * 30 - 15, 512, y);
      x.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    return tex;
  }

  function makeBeatTexture() {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 256;
    const x = c.getContext('2d');
    x.clearRect(0, 0, 64, 256);
    for (let i = 0; i < 4; i++) {
      const y = i * 64 + 30;
      const grad = x.createLinearGradient(0, y - 7, 0, y + 7);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(0.5, 'rgba(180,220,255,0.65)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = grad; x.fillRect(0, y - 7, 64, 14);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  function makeCrowdTexture() {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const x = c.getContext('2d');
    x.clearRect(0, 0, 64, 64);
    x.fillStyle = '#ffffff';
    x.beginPath(); x.arc(32, 15, 8, 0, Math.PI * 2); x.fill();
    x.beginPath();
    x.moveTo(19, 27); x.lineTo(45, 27); x.lineTo(52, 61); x.lineTo(12, 61); x.closePath(); x.fill();
    x.strokeStyle = '#ffffff'; x.lineWidth = 6; x.lineCap = 'round';
    x.beginPath(); x.moveTo(20, 32); x.lineTo(5, 17); x.moveTo(44, 32); x.lineTo(59, 15); x.stroke();
    return new THREE.CanvasTexture(c);
  }

  function makeStarShape(size) {
    const shape = new THREE.Shape();
    const spikes = 5, outer = size, inner = size * 0.45;
    for (let i = 0; i < spikes * 2; i++) {
      const r = i % 2 === 0 ? outer : inner;
      const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI / 2;
      const px = Math.cos(a) * r, py = Math.sin(a) * r;
      if (i === 0) shape.moveTo(px, py); else shape.lineTo(px, py);
    }
    shape.closePath();
    return shape;
  }

  function makeLabelSprite(text, color) {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 128;
    const x = c.getContext('2d');
    x.clearRect(0, 0, 128, 128);
    x.font = '900 82px Arial Black, Arial, sans-serif';
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.shadowColor = color; x.shadowBlur = 18;
    x.fillStyle = '#ffffff'; x.fillText(text, 64, 66);
    const tex = new THREE.CanvasTexture(c);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(0.72, 0.72, 0.72);
    return sprite;
  }

  class ParticlePool {
    constructor(scene, capacity, size) {
      this.capacity = capacity;
      this.pos = new Float32Array(capacity * 3);
      this.col = new Float32Array(capacity * 3);
      this.base = new Float32Array(capacity * 3);
      this.vel = new Float32Array(capacity * 3);
      this.life = new Float32Array(capacity);
      this.maxLife = new Float32Array(capacity);
      this.grav = new Float32Array(capacity);
      this.head = 0;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
      const mat = new THREE.PointsMaterial({
        size: size || 0.42, vertexColors: true, transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true
      });
      this.points = new THREE.Points(geo, mat);
      this.points.frustumCulled = false;
      scene.add(this.points);
    }

    spawn(x, y, z, vx, vy, vz, r, g, b, life, grav) {
      const i = this.head;
      this.head = (this.head + 1) % this.capacity;
      const i3 = i * 3;
      this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
      this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
      this.base[i3] = r; this.base[i3 + 1] = g; this.base[i3 + 2] = b;
      this.col[i3] = r; this.col[i3 + 1] = g; this.col[i3 + 2] = b;
      this.life[i] = life; this.maxLife[i] = life; this.grav[i] = grav || 0;
    }

    update(dt) {
      for (let i = 0; i < this.capacity; i++) {
        const i3 = i * 3;
        if (this.life[i] <= 0) {
          this.col[i3] = this.col[i3 + 1] = this.col[i3 + 2] = 0;
          continue;
        }
        this.life[i] -= dt;
        if (this.life[i] <= 0) {
          this.col[i3] = this.col[i3 + 1] = this.col[i3 + 2] = 0;
          continue;
        }
        this.vel[i3 + 1] -= this.grav[i] * dt;
        this.pos[i3] += this.vel[i3] * dt;
        this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
        this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
        const f = clamp(this.life[i] / this.maxLife[i], 0, 1);
        this.col[i3] = this.base[i3] * f;
        this.col[i3 + 1] = this.base[i3 + 1] * f;
        this.col[i3 + 2] = this.base[i3 + 2] * f;
      }
      this.points.geometry.attributes.position.needsUpdate = true;
      this.points.geometry.attributes.color.needsUpdate = true;
    }

    clear() { this.life.fill(0); this.col.fill(0); }
  }

  class Engine3D {
    constructor() {
      this.noteMeshes = new Map();
      this.noteById = new Map();
      this.buttons = [];
      this.pressed = [false, false, false, false, false];
      this.sustainLanes = [false, false, false, false, false];
      this.starPower = false;
      this.rockZone = 1;
      this.shake = 0;
      this.time = 0;
      this.approach = 2.4;
      this.accent = 0x39ff14;
      this.beatDur = 0.5;
      this.notes = [];
      this.spawnIdx = 0;
    }

    init(canvas) {
      if (!global.THREE) throw new Error('Three.js failed to load.');
      this.canvas = canvas;
      const w = canvas.clientWidth || global.innerWidth || 1280;
      const h = canvas.clientHeight || global.innerHeight || 720;
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
      this.renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
      this.renderer.setSize(w, h, false);
      this.renderer.setClearColor(0x05030a, 1);
      this.softwareRenderer = false;
      try {
        const gl = this.renderer.getContext();
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        const rendererName = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
        this.softwareRenderer = /swiftshader|llvmpipe|software/i.test(rendererName || '');
        if (this.softwareRenderer) this.renderer.setPixelRatio(0.5);
      } catch (e) { /* renderer info is optional */ }
      if ('outputEncoding' in this.renderer) this.renderer.outputEncoding = THREE.sRGBEncoding;

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x05030a);
      this.scene.fog = new THREE.Fog(0x05030a, 30, 76);
      this.camera = new THREE.PerspectiveCamera(61, w / h, 0.1, 220);
      this.cameraBase = new THREE.Vector3(0, 5.4, 11.8);
      this.camera.position.copy(this.cameraBase);
      this.camera.lookAt(0, 1.1, -13);

      this._buildLights();
      this._buildStage();
      this._buildHighway();
      this._buildButtons();
      this._buildEdgeFX();
      this._buildCrowd();
      this._buildSpotlights();

      this.fire = new ParticlePool(this.scene, 2400, 0.46);
      this.sparks = new ParticlePool(this.scene, 2400, 0.28);
      this.starFX = new ParticlePool(this.scene, 1600, 0.38);
      this._applyQuality();
      this._setupComposer(w, h);
      this._onResize = () => this.resize();
      global.addEventListener('resize', this._onResize);
    }

    _applyQuality() {
      if (!this.softwareRenderer) return;
      // Forward lighting with ten lights is needlessly expensive on a software
      // rasterizer. Keep the geometry and animation, but use unlit materials
      // and hide the dynamic lights and light cones in this fallback mode.
      const replacements = new Map();
      this.scene.traverse(object => {
        if (!object.isMesh || !object.material || !object.material.isMeshStandardMaterial) return;
        const old = object.material;
        let basic = replacements.get(old);
        if (!basic) {
          basic = new THREE.MeshBasicMaterial({
            color: old.color ? old.color.clone() : 0xffffff,
            map: old.map || null,
            transparent: old.transparent,
            opacity: old.opacity,
            side: old.side,
            blending: old.blending,
            depthWrite: old.depthWrite
          });
          replacements.set(old, basic);
        }
        object.material = basic;
      });
      this.buttons.forEach(button => {
        button.padMat = replacements.get(button.padMat) || button.pad.material;
        button.light.visible = false;
      });
      this.spots.forEach(spot => { spot.light.visible = false; spot.cone.visible = false; });
      this.fire.capacity = 700;
      this.sparks.capacity = 700;
      this.starFX.capacity = 300;
      this.crowd.geometry.setDrawRange(0, 300);
    }

    _setupComposer(w, h) {
      if (this.softwareRenderer) { this.composer = null; return; }
      if (THREE.EffectComposer && THREE.RenderPass && THREE.UnrealBloomPass) {
        try {
          this.composer = new THREE.EffectComposer(this.renderer);
          this.composer.addPass(new THREE.RenderPass(this.scene, this.camera));
          this.bloom = new THREE.UnrealBloomPass(new THREE.Vector2(w, h), 0.72, 0.5, 0.82);
          this.composer.addPass(this.bloom);
          return;
        } catch (e) {
          this.composer = null;
        }
      }
      this.composer = null;
    }

    _buildLights() {
      this.scene.add(new THREE.AmbientLight(0x332244, 0.72));
      const key = new THREE.DirectionalLight(0xffffff, 0.65);
      key.position.set(0, 20, 8);
      this.scene.add(key);
      const rim = new THREE.DirectionalLight(0x6688ff, 0.35);
      rim.position.set(-10, 8, -30);
      this.scene.add(rim);
    }

    _buildStage() {
      const wall = new THREE.Mesh(
        new THREE.PlaneGeometry(130, 58),
        new THREE.MeshBasicMaterial({ color: 0x080818 })
      );
      wall.position.set(0, 15, -67);
      this.scene.add(wall);

      const trussMat = new THREE.MeshStandardMaterial({ color: 0x282832, metalness: 0.9, roughness: 0.35 });
      [-1, 1].forEach(side => {
        const tower = new THREE.Mesh(new THREE.BoxGeometry(0.45, 25, 0.45), trussMat);
        tower.position.set(side * 15, 12, -39);
        this.scene.add(tower);
        const speaker = new THREE.Mesh(
          new THREE.BoxGeometry(3.2, 5.5, 2.2),
          new THREE.MeshStandardMaterial({ color: 0x111117, metalness: 0.4, roughness: 0.7 })
        );
        speaker.position.set(side * 11, 3.2, -36);
        this.scene.add(speaker);
        for (let j = 0; j < 2; j++) {
          const cone = new THREE.Mesh(
            new THREE.CylinderGeometry(0.75, 0.75, 0.15, 24),
            new THREE.MeshStandardMaterial({ color: 0x08080c, metalness: 0.2, roughness: 0.8 })
          );
          cone.rotation.x = Math.PI / 2;
          cone.position.set(side * 11, 2.1 + j * 2.1, -34.85);
          this.scene.add(cone);
        }
      });
      const truss = new THREE.Mesh(new THREE.BoxGeometry(31, 0.4, 0.4), trussMat);
      truss.position.set(0, 23, -39);
      this.scene.add(truss);
      for (let i = 0; i < 9; i++) {
        const lamp = new THREE.Mesh(
          new THREE.BoxGeometry(0.65, 0.18, 0.25),
          new THREE.MeshBasicMaterial({ color: i % 2 ? 0xff3366 : 0x33aaff })
        );
        lamp.position.set(-12 + i * 3, 22.7, -38.7);
        this.scene.add(lamp);
      }
    }

    _buildHighway() {
      const fbTex = makeFretboardTexture();
      fbTex.repeat.set(1, 7);
      const hw = new THREE.Mesh(
        new THREE.BoxGeometry(LANE_W * 5 + 0.65, 0.38, HIGHWAY_LEN),
        new THREE.MeshStandardMaterial({ map: fbTex, roughness: 0.72, metalness: 0.12 })
      );
      hw.position.set(0, -0.2, HIGHWAY_CENTER);
      this.scene.add(hw);
      this.highway = hw;
      this.laneStrips = [];

      for (let l = 0; l < 5; l++) {
        const strip = new THREE.Mesh(
          new THREE.PlaneGeometry(LANE_W * 0.96, HIGHWAY_LEN),
          new THREE.MeshBasicMaterial({
            color: global.LANE_COLORS[l], transparent: true, opacity: 0.075,
            blending: THREE.AdditiveBlending, depthWrite: false
          })
        );
        strip.rotation.x = -Math.PI / 2;
        strip.position.set(laneX(l), 0.015, HIGHWAY_CENTER);
        this.scene.add(strip);
        this.laneStrips.push(strip);
      }

      const fretMat = new THREE.MeshStandardMaterial({ color: 0xd5d5df, metalness: 0.96, roughness: 0.22, emissive: 0x111118 });
      const fretGeo = new THREE.BoxGeometry(LANE_W * 5 + 0.65, 0.065, 0.11);
      for (let z = 3; z >= SPAWN_Z; z -= 2) {
        const fret = new THREE.Mesh(fretGeo, fretMat);
        fret.position.set(0, 0.055, z);
        this.scene.add(fret);
      }
      for (let l = 0; l <= 5; l++) {
        const divider = new THREE.Mesh(
          new THREE.BoxGeometry(0.035, 0.025, HIGHWAY_LEN),
          new THREE.MeshBasicMaterial({ color: 0x777788, transparent: true, opacity: 0.45 })
        );
        divider.position.set((l - 2.5) * LANE_W, 0.035, HIGHWAY_CENTER);
        this.scene.add(divider);
      }

      const beatTex = makeBeatTexture();
      beatTex.repeat.set(1, 8);
      this.beatTex = beatTex;
      const beat = new THREE.Mesh(
        new THREE.PlaneGeometry(LANE_W * 5 + 0.65, HIGHWAY_LEN),
        new THREE.MeshBasicMaterial({
          map: beatTex, transparent: true, opacity: 0.42,
          blending: THREE.AdditiveBlending, depthWrite: false
        })
      );
      beat.rotation.x = -Math.PI / 2;
      beat.position.set(0, 0.06, HIGHWAY_CENTER);
      this.scene.add(beat);
      this.beatPlane = beat;

      const hit = new THREE.Mesh(
        new THREE.BoxGeometry(LANE_W * 5 + 0.65, 0.09, 0.22),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
      );
      hit.position.set(0, 0.13, HIT_Z);
      this.scene.add(hit);
      this.hitLine = hit;

      [-1, 1].forEach(side => {
        const rail = new THREE.Mesh(
          new THREE.BoxGeometry(0.16, 0.42, HIGHWAY_LEN),
          new THREE.MeshStandardMaterial({ color: 0x22222c, metalness: 0.85, roughness: 0.3 })
        );
        rail.position.set(side * (LANE_W * 2.5 + 0.38), 0.05, HIGHWAY_CENTER);
        this.scene.add(rail);
      });
    }

    _buildButtons() {
      for (let l = 0; l < 5; l++) {
        const grp = new THREE.Group();
        const color = global.LANE_COLORS[l];
        const ringMat = new THREE.MeshStandardMaterial({ color: 0x15151d, metalness: 0.85, roughness: 0.26, emissive: 0x000000 });
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.64, 0.14, 12, 32), ringMat);
        ring.rotation.x = Math.PI / 2; ring.position.y = 0.28;
        const padMat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.25, metalness: 0.4, roughness: 0.36 });
        const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.54, 0.18, 28), padMat);
        pad.position.y = 0.13;
        const center = new THREE.Mesh(
          new THREE.CylinderGeometry(0.34, 0.34, 0.04, 24),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.65 })
        );
        center.position.y = 0.235;
        const light = new THREE.PointLight(color, 0, 9, 2);
        light.position.set(0, 1.0, 0);
        const label = makeLabelSprite(String(l + 1), global.LANE_CSS[l]);
        label.position.set(0, 1.12, 0.1);
        grp.add(ring); grp.add(pad); grp.add(center); grp.add(light); grp.add(label);
        grp.position.set(laneX(l), 0, HIT_Z + 0.35);
        this.scene.add(grp);
        this.buttons.push({ grp, ring, pad, center, light, label, color, padMat });
      }
    }

    _buildEdgeFX() {
      this.edges = [];
      [-1, 1].forEach(side => {
        const edge = new THREE.Mesh(
          new THREE.BoxGeometry(0.12, 0.48, HIGHWAY_LEN),
          new THREE.MeshBasicMaterial({ color: 0x33ccff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })
        );
        edge.position.set(side * (LANE_W * 2.5 + 0.3), 0.22, HIGHWAY_CENTER);
        this.scene.add(edge);
        this.edges.push(edge);
      });
      this.lightning = [];
      for (let i = 0; i < 2; i++) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(14 * 3), 3));
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({
          color: 0x66ddff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false
        }));
        line.frustumCulled = false;
        this.scene.add(line);
        this.lightning.push(line);
      }
      this.arcLines = [];
      for (let l = 0; l < 5; l++) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(18 * 3), 3));
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({
          color: global.LANE_COLORS[l], transparent: true, opacity: 0.85,
          blending: THREE.AdditiveBlending, depthWrite: false
        }));
        line.visible = false; line.frustumCulled = false;
        this.scene.add(line);
        this.arcLines.push(line);
      }
    }

    _buildCrowd() {
      const count = 620;
      const pos = new Float32Array(count * 3);
      const col = new Float32Array(count * 3);
      this.crowdBase = new Float32Array(count * 3);
      this.crowdPhase = new Float32Array(count);
      const palette = [[1, 0.25, 0.35], [0.25, 0.65, 1], [1, 0.82, 0.25], [0.55, 1, 0.45], [1, 1, 1]];
      for (let i = 0; i < count; i++) {
        const x = (Math.random() - 0.5) * 66;
        const z = SPAWN_Z - 5 - Math.random() * 19;
        const y = 1 + Math.random() * 9;
        pos[i * 3] = this.crowdBase[i * 3] = x;
        pos[i * 3 + 1] = this.crowdBase[i * 3 + 1] = y;
        pos[i * 3 + 2] = this.crowdBase[i * 3 + 2] = z;
        const p = palette[(Math.random() * palette.length) | 0];
        col[i * 3] = p[0]; col[i * 3 + 1] = p[1]; col[i * 3 + 2] = p[2];
        this.crowdPhase[i] = Math.random() * Math.PI * 2;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      const mat = new THREE.PointsMaterial({
        size: 1.45, map: makeCrowdTexture(), vertexColors: true, transparent: true,
        opacity: 0.88, alphaTest: 0.12, depthWrite: false, sizeAttenuation: true
      });
      this.crowd = new THREE.Points(geo, mat);
      this.crowd.frustumCulled = false;
      this.scene.add(this.crowd);

      const standMat = new THREE.MeshStandardMaterial({ color: 0x11111c, metalness: 0.2, roughness: 0.9 });
      for (let i = 0; i < 4; i++) {
        const stand = new THREE.Mesh(new THREE.BoxGeometry(68, 0.5, 4), standMat);
        stand.position.set(0, 1 + i * 2.2, SPAWN_Z - 7 - i * 4);
        this.scene.add(stand);
      }
    }

    _buildSpotlights() {
      this.spots = [];
      const colors = [0xff3366, 0x33aaff, 0xffcc33];
      for (let i = 0; i < 3; i++) {
        const light = new THREE.SpotLight(colors[i], 2.1, 90, Math.PI / 7, 0.42, 1.2);
        light.position.set((i - 1) * 10, 25, -20);
        const target = new THREE.Object3D();
        target.position.set((i - 1) * 8, 0, -10);
        light.target = target;
        this.scene.add(light); this.scene.add(target);
        const cone = new THREE.Mesh(
          new THREE.ConeGeometry(3.4, 27, 32, 1, true),
          new THREE.MeshBasicMaterial({
            color: colors[i], transparent: true, opacity: 0.075,
            side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false
          })
        );
        this.scene.add(cone);
        this.spots.push({ light, target, cone, color: colors[i], phase: i * 2.1 });
      }
    }

    setSong(song) {
      const parsed = song && song.accent ? parseInt(song.accent.replace('#', ''), 16) : 0x39ff14;
      this.accent = Number.isFinite(parsed) ? parsed : 0x39ff14;
      this.beatDur = song && song.bpm ? 60 / song.bpm : 0.5;
    }

    reset() {
      Array.from(this.noteMeshes.values()).forEach(mesh => this.scene.remove(mesh));
      this.noteMeshes.clear();
      this.noteById.clear();
      this.notes = [];
      this.spawnIdx = 0;
      this.pressed.fill(false);
      this.sustainLanes.fill(false);
      this.setStarPower(false);
      if (this.fire) { this.fire.clear(); this.sparks.clear(); this.starFX.clear(); }
    }

    setNotes(notes) {
      Array.from(this.noteMeshes.values()).forEach(mesh => this.scene.remove(mesh));
      this.noteMeshes.clear();
      this.noteById.clear();
      this.notes = notes || [];
      this.notes.forEach(note => this.noteById.set(note.id, note));
      this.spawnIdx = 0;
    }

    _makeNoteMesh(note) {
      const grp = new THREE.Group();
      const color = global.LANE_COLORS[note.lanes[0]];
      const c = new THREE.Color(color);
      let gem;
      if (note.star) {
        const geo = new THREE.ExtrudeGeometry(makeStarShape(0.52), {
          depth: 0.16, bevelEnabled: true, bevelThickness: 0.055, bevelSize: 0.055, bevelSegments: 2
        });
        geo.center();
        const gemMaterial = this.softwareRenderer
          ? new THREE.MeshBasicMaterial({ color: 0x66ccff })
          : new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x66ccff, emissiveIntensity: 1.5, metalness: 0.3, roughness: 0.25 });
        gem = new THREE.Mesh(geo, gemMaterial);
        gem.rotation.x = -Math.PI / 2;
      } else {
        const gemMaterial = this.softwareRenderer
          ? new THREE.MeshBasicMaterial({ color: c })
          : new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 1.15, metalness: 0.38, roughness: 0.3 });
        gem = new THREE.Mesh(new THREE.CylinderGeometry(0.57, 0.57, 0.23, 28), gemMaterial);
        const rim = new THREE.Mesh(
          new THREE.TorusGeometry(0.59, 0.055, 8, 28),
          new THREE.MeshBasicMaterial({ color: c })
        );
        rim.rotation.x = Math.PI / 2; rim.position.y = 0.14;
        grp.add(rim);
      }
      grp.add(gem);
      const halo = new THREE.Mesh(
        new THREE.PlaneGeometry(1.35, 1.35),
        new THREE.MeshBasicMaterial({ color: note.star ? 0x66ccff : c, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false })
      );
      halo.rotation.x = -Math.PI / 2; halo.position.y = -0.16;
      grp.add(halo);

      if (note.sustain > 0) {
        const fullLength = Math.max(0.35, note.sustain / this.approach * SPAWN_DIST);
        const trail = new THREE.Mesh(
          new THREE.BoxGeometry(0.42, 0.09, fullLength),
          new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.58, blending: THREE.AdditiveBlending, depthWrite: false })
        );
        trail.position.z = -fullLength / 2 - 0.25;
        trail.userData.fullLength = fullLength;
        grp.add(trail);
        grp.userData.trail = trail;
      }
      grp.userData.noteId = note.id;
      this.scene.add(grp);
      return grp;
    }

    removeNote(id) {
      const mesh = this.noteMeshes.get(id);
      if (mesh) { this.scene.remove(mesh); this.noteMeshes.delete(id); }
    }

    _updateNotes(songTime, approachTime) {
      const notes = this.notes;
      while (this.spawnIdx < notes.length && notes[this.spawnIdx].time <= songTime + approachTime) {
        const note = notes[this.spawnIdx];
        if (!note.judged && !note.missed && !this.noteMeshes.has(note.id)) {
          this.noteMeshes.set(note.id, this._makeNoteMesh(note));
        }
        this.spawnIdx++;
      }
      Array.from(this.noteMeshes.entries()).forEach(entry => {
        const id = entry[0], mesh = entry[1];
        const note = this.noteById.get(id);
        if (!note || (((note.judged || note.missed) && !note.sustainActive) || (note.time < songTime - 1 && !note.sustainActive))) {
          this.scene.remove(mesh); this.noteMeshes.delete(id); return;
        }
        const lane = note.lanes[0];
        if (note.sustainActive) {
          const remaining = Math.max(0, (note.sustainEnd || note.time + note.sustain) - songTime);
          mesh.position.set(laneX(lane), NOTE_Y, HIT_Z);
          const trail = mesh.userData.trail;
          if (trail) {
            const full = trail.userData.fullLength || 1;
            const current = remaining / approachTime * SPAWN_DIST;
            trail.scale.z = Math.max(0.001, current / full);
            trail.position.z = -current / 2 - 0.25;
            trail.material.opacity = 0.42 + Math.sin(this.time * 22) * 0.16;
          }
          mesh.rotation.y = 0;
        } else {
          const progress = (note.time - songTime) / approachTime;
          const z = HIT_Z - SPAWN_DIST * progress;
          mesh.position.set(laneX(lane), NOTE_Y, z);
          mesh.rotation.y = note.star ? this.time * 2.2 : 0;
        }
      });
    }

    _updateLightning() {
      const active = this.starPower;
      this.lightning.forEach((line, sideIndex) => {
        line.visible = active;
        if (!active) return;
        const attr = line.geometry.attributes.position;
        const side = sideIndex === 0 ? -1 : 1;
        for (let i = 0; i < 14; i++) {
          const t = i / 13;
          attr.array[i * 3] = side * (LANE_W * 2.5 + 0.3) + (Math.random() - 0.5) * 0.65;
          attr.array[i * 3 + 1] = 0.35 + Math.random() * 0.7;
          attr.array[i * 3 + 2] = 4 - t * (HIGHWAY_LEN - 4);
        }
        attr.needsUpdate = true;
        line.material.opacity = 0.35 + Math.random() * 0.55;
      });
      this.arcLines.forEach((line, lane) => {
        const on = this.sustainLanes[lane];
        line.visible = on;
        if (!on) return;
        const attr = line.geometry.attributes.position;
        for (let i = 0; i < 18; i++) {
          const t = i / 17;
          attr.array[i * 3] = laneX(lane) + (Math.random() - 0.5) * 0.5;
          attr.array[i * 3 + 1] = 0.55 + Math.random() * 0.45;
          attr.array[i * 3 + 2] = 0.15 - t * 12;
        }
        attr.needsUpdate = true;
        line.material.opacity = 0.55 + Math.random() * 0.4;
      });
    }

    update(songTime, approachTime, dt, attract) {
      dt = Math.min(0.05, Math.max(0.001, dt || 0.016));
      this.time += dt;
      this.approach = approachTime || 2.4;

      for (let l = 0; l < 5; l++) {
        const b = this.buttons[l];
        const targetY = this.pressed[l] ? -0.18 : 0;
        b.grp.position.y += (targetY - b.grp.position.y) * Math.min(1, dt * 20);
        const targetI = this.pressed[l] ? 2.5 : 0;
        b.light.intensity += (targetI - b.light.intensity) * Math.min(1, dt * 18);
        const emI = this.pressed[l] ? (this.starPower ? 2.1 : 1.0) : (this.starPower ? 0.65 : 0.25);
        if (b.padMat.emissive && b.padMat.emissiveIntensity != null) {
          b.padMat.emissiveIntensity += (emI - b.padMat.emissiveIntensity) * Math.min(1, dt * 18);
        }
        const color = this.starPower ? 0x66ddff : b.color;
        b.padMat.color.set(color); if (b.padMat.emissive) b.padMat.emissive.set(color);
        b.center.material.color.set(color);
      }

      if (this.beatTex) this.beatTex.offset.y = -((attract ? this.time : songTime) / this.beatDur) * 0.25;
      this.spots.forEach((spot, i) => {
        const base = (i - 1) * 8;
        spot.target.position.x = base + Math.sin(this.time * 0.72 + spot.phase) * 6;
        spot.target.position.z = -10 + Math.cos(this.time * 0.45 + i) * 3;
        spot.light.intensity = 1.8 + Math.sin(this.time * 2 + i) * 0.55;
        const start = spot.light.position;
        const end = spot.target.position;
        const mid = start.clone().add(end).multiplyScalar(0.5);
        spot.cone.position.copy(mid);
        const direction = start.clone().sub(end).normalize();
        spot.cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
      });

      const cp = this.crowd.geometry.attributes.position;
      const energy = this.rockZone === 0 ? 0.35 : this.rockZone === 2 ? 1.25 : 0.8;
      for (let i = 0; i < this.crowdPhase.length; i++) {
        cp.array[i * 3] = this.crowdBase[i * 3] + Math.sin(this.time * 1.7 + this.crowdPhase[i]) * 0.12;
        cp.array[i * 3 + 1] = this.crowdBase[i * 3 + 1] + Math.sin(this.time * 3.2 + this.crowdPhase[i]) * 0.22 * energy;
      }
      cp.needsUpdate = true;
      this.crowd.material.opacity = this.rockZone === 0 ? 0.42 : 0.88;

      const edgeOp = this.starPower ? 0.48 + Math.sin(this.time * 30) * 0.25 : 0;
      this.edges.forEach(e => { e.material.opacity += (edgeOp - e.material.opacity) * Math.min(1, dt * 10); });
      this.hitLine.material.color.set(this.starPower ? 0x66ddff : 0xffffff);
      this.laneStrips.forEach((strip, i) => {
        strip.material.color.set(this.starPower ? 0x33ccff : global.LANE_COLORS[i]);
        strip.material.opacity = (this.starPower ? 0.18 : 0.075) + (this.pressed[i] ? 0.12 : 0);
      });
      const fogCol = this.rockZone === 0 ? 0x200005 : this.rockZone === 2 ? 0x05102a : 0x05030a;
      this.scene.fog.color.lerp(new THREE.Color(fogCol), Math.min(1, dt * 4));

      this._updateLightning();
      this.fire.update(dt); this.sparks.update(dt); this.starFX.update(dt);
      this._updateNotes(songTime, this.approach);

      if (this.shake > 0) {
        this.shake -= dt * 2.7;
        const m = Math.max(0, this.shake) * 0.42;
        this.camera.position.x = this.cameraBase.x + (Math.random() - 0.5) * m;
        this.camera.position.y = this.cameraBase.y + (Math.random() - 0.5) * m;
      } else if (attract) {
        this.camera.position.x = this.cameraBase.x + Math.sin(this.time * 0.18) * 0.7;
        this.camera.position.y = this.cameraBase.y + Math.sin(this.time * 0.23) * 0.18;
      } else {
        this.camera.position.copy(this.cameraBase);
      }
      this.camera.lookAt(0, 1.1, -13);
      if (this.composer) this.composer.render(); else this.renderer.render(this.scene, this.camera);
    }

    hitEffect(lane, star) {
      const x = laneX(lane);
      const color = new THREE.Color(global.LANE_COLORS[lane]);
      for (let i = 0; i < 28; i++) {
        const a = Math.random() * Math.PI * 2;
        this.fire.spawn(x, 0.3, HIT_Z + 0.2, Math.cos(a) * 0.45, 3 + Math.random() * 3.5, Math.sin(a) * 0.45,
          star ? 0.55 : color.r, star ? 0.9 : color.g, star ? 1 : color.b, 0.3 + Math.random() * 0.28, -5);
      }
      for (let i = 0; i < 20; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 3 + Math.random() * 4;
        this.sparks.spawn(x, 0.5, HIT_Z + 0.2, Math.cos(a) * sp, 2 + Math.random() * 4, Math.sin(a) * sp,
          1, 0.88, 0.45, 0.4 + Math.random() * 0.3, 5);
      }
    }

    sustainSpark(lane) {
      const x = laneX(lane);
      const color = new THREE.Color(global.LANE_COLORS[lane]);
      for (let i = 0; i < 3; i++) {
        this.sparks.spawn(x + (Math.random() - 0.5) * 0.4, 0.6, HIT_Z + 0.2,
          (Math.random() - 0.5) * 1.5, 2 + Math.random() * 2, (Math.random() - 0.5) * 1.5,
          color.r, color.g, color.b, 0.25, 4);
      }
    }

    missEffect(lane) {
      const x = laneX(lane);
      for (let i = 0; i < 12; i++) {
        const a = Math.random() * Math.PI * 2;
        this.sparks.spawn(x, 0.4, HIT_Z + 0.2, Math.cos(a) * 1.5, 1 + Math.random() * 2, Math.sin(a) * 1.5,
          1, 0.1, 0.1, 0.3, 4);
      }
    }

    starBurst() {
      this.shake = 1;
      for (let l = 0; l < 5; l++) {
        const x = laneX(l);
        for (let i = 0; i < 24; i++) {
          this.starFX.spawn(x, 0.4, HIT_Z + 0.2, (Math.random() - 0.5) * 6, 2 + Math.random() * 5, (Math.random() - 0.5) * 6,
            0.4, 0.8, 1, 0.5 + Math.random() * 0.4, 2);
        }
      }
    }

    setStarPower(on) {
      this.starPower = !!on;
      if (!this.buttons.length) return;
      this.buttons.forEach(b => {
        const color = on ? 0x66ddff : b.color;
        b.padMat.color.set(color); if (b.padMat.emissive) b.padMat.emissive.set(color);
      });
    }

    setRockZone(z) { this.rockZone = z; }
    setButtonPressed(lane, p) { if (lane >= 0 && lane < 5) this.pressed[lane] = !!p; }
    setSustainActive(lane, active) { if (lane >= 0 && lane < 5) this.sustainLanes[lane] = !!active; }

    resize() {
      if (!this.renderer) return;
      const w = this.canvas.clientWidth || global.innerWidth || 1280;
      const h = this.canvas.clientHeight || global.innerHeight || 720;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      if (this.composer) this.composer.setSize(w, h);
    }

    dispose() {
      if (this._onResize) global.removeEventListener('resize', this._onResize);
      if (this.renderer) this.renderer.dispose();
    }
  }

  global.BandHero = global.BandHero || {};
  global.BandHero.Engine3D = Engine3D;
  global.Engine3D = Engine3D;

})(typeof window !== 'undefined' ? window : this);
