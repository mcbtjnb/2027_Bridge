import * as THREE from 'three';

const COLS = 32;
const ROWS = 32;
const TEX_W = 512;
const TEX_H = 512;
const WHITE = new THREE.Color(0xffffff);
const CITY_SX = 0.82;
const CITY_SY = 0.32;
const QUAY_Y = 0.45;
const TAN_HALF_FOV = Math.tan(THREE.MathUtils.degToRad(19));
const REF_ASPECT = 2940 / 1432;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash01(n) {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function screenYWorldY(sy, wz) {
  const dz = wz - 23;
  const k = (1 - 2 * sy) * TAN_HALF_FOV;
  return 4 + (dz * (0.0325 - 0.999471 * k)) / (0.999471 + 0.0325 * k);
}

function screenXWorldX(sx, wy, wz) {
  const zc = -0.0325 * (wy - 4) - 0.999471 * (wz - 23);
  return (2 * sx - 1) * TAN_HALF_FOV * REF_ASPECT * zc;
}

const T_BOX = new THREE.BoxGeometry(1, 1, 1);
const BP = T_BOX.attributes.position.array;
const BN = T_BOX.attributes.normal.array;
const BU = T_BOX.attributes.uv.array;
const BI = T_BOX.index.array;

class GeoBuilder {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.uv = [];
    this.col = [];
    this.idx = [];
    this.count = 0;
  }

  _pushVertex(x, y, z, nx, ny, nz, u, v, c) {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    this.col.push(c.r, c.g, c.b);
  }

  box(cx, cy, cz, sx, sy, sz, { color = WHITE, win = false, seed = 1, uScale = 1, vScale = 1, pitch = 0.78 } = {}) {
    const m = new THREE.Matrix4().makeScale(sx, sy, sz).setPosition(cx, cy, cz);
    const base = this.count;
    const v = new THREE.Vector3();
    for (let i = 0; i < 24; i++) {
      const f = i >> 2;
      v.set(BP[i * 3], BP[i * 3 + 1], BP[i * 3 + 2]).applyMatrix4(m);
      let u = BU[i * 2];
      let w = BU[i * 2 + 1];
      if (win) {
        if (f === 2 || f === 3) {
          u = 0.5 / TEX_W + (u - 0.5) * 0.0003;
          w = 1 - 0.5 / TEX_H + (w - 0.5) * 0.0003;
        } else {
          const fw = f < 2 ? sz : sx;
          const cols = Math.min(COLS - 1, Math.max(2, Math.round((fw * uScale) / pitch)));
          const rows = Math.min(ROWS - 1, Math.max(2, Math.round((sy * vScale) / pitch)));
          const u0 = Math.floor(hash01(seed + f * 13.37) * (COLS - cols)) / COLS;
          const v0 = Math.floor(hash01(seed * 1.7 + f * 7.91) * (ROWS - rows)) / ROWS;
          u = u0 + u * (cols / COLS);
          w = v0 + w * (rows / ROWS);
        }
      }
      this._pushVertex(v.x, v.y, v.z, BN[i * 3], BN[i * 3 + 1], BN[i * 3 + 2], u, w, color);
    }
    for (let k = 0; k < 36; k++) this.idx.push(base + BI[k]);
    this.count += 24;
  }

  beam(x0, y0, z0, x1, y1, z1, w, d, color = WHITE) {
    const dir = new THREE.Vector3(x1 - x0, y1 - y0, z1 - z0);
    const len = dir.length();
    if (len < 1e-5) return;
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.divideScalar(len));
    const mid = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(w, len, d));
    const base = this.count;
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i < 24; i++) {
      v.set(BP[i * 3], BP[i * 3 + 1], BP[i * 3 + 2]).applyMatrix4(m);
      n.set(BN[i * 3], BN[i * 3 + 1], BN[i * 3 + 2]).applyQuaternion(q);
      this._pushVertex(v.x, v.y, v.z, n.x, n.y, n.z, BU[i * 2], BU[i * 2 + 1], color);
    }
    for (let k = 0; k < 36; k++) this.idx.push(base + BI[k]);
    this.count += 24;
  }

  tube(points, radius, radial, color = WHITE) {
    const R = radial + 1;
    const segs = points.length - 1;
    for (let i = 0; i <= segs; i++) {
      const p = points[i];
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(segs, i + 1)];
      const t = new THREE.Vector3().subVectors(next, prev).normalize();
      const b = new THREE.Vector3(0, 0, 1).addScaledVector(t, -t.z).normalize();
      const n = new THREE.Vector3().crossVectors(b, t).normalize();
      for (let j = 0; j < R; j++) {
        const a = (j / radial) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const nx = ca * n.x + sa * b.x;
        const ny = ca * n.y + sa * b.y;
        const nz = ca * n.z + sa * b.z;
        this._pushVertex(p.x + nx * radius, p.y + ny * radius, p.z + nz * radius, nx, ny, nz, i / segs, j / radial, color);
      }
    }
    for (let i = 0; i < segs; i++) {
      for (let j = 0; j < radial; j++) {
        const a = i * R + j;
        const b = a + 1;
        const d = (i + 1) * R + j;
        const c = d + 1;
        this.idx.push(a, b, d, b, c, d);
      }
    }
    this.count += (segs + 1) * R;
  }

  build() {
    if (!this.idx.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }

  mesh(material) {
    const geo = this.build();
    if (!geo) return null;
    const m = new THREE.Mesh(geo, material);
    m.castShadow = false;
    m.receiveShadow = false;
    return m;
  }
}

function addTo(parent, mesh) {
  if (mesh) parent.add(mesh);
  return mesh;
}

function cssShade(hex, k) {
  const r = Math.min(255, Math.round(((hex >> 16) & 255) * k));
  const g = Math.min(255, Math.round(((hex >> 8) & 255) * k));
  const b = Math.min(255, Math.round((hex & 255) * k));
  return `rgb(${r},${g},${b})`;
}

let haloTextureCache = null;
function getHaloTexture() {
  if (haloTextureCache) return haloTextureCache;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.06, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.14, 'rgba(255,255,255,0.62)');
  g.addColorStop(0.28, 'rgba(255,255,255,0.28)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.085)');
  g.addColorStop(0.75, 'rgba(255,255,255,0.018)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  haloTextureCache = new THREE.CanvasTexture(canvas);
  haloTextureCache.minFilter = THREE.LinearMipmapLinearFilter;
  haloTextureCache.magFilter = THREE.LinearFilter;
  return haloTextureCache;
}

function createAviationHalos(points) {
  const positions = [];
  const uvs = [];
  const params = [];
  const indices = [];
  const quadUv = [[0, 0], [1, 0], [0, 1], [1, 1]];
  points.forEach((p, i) => {
    const b = i * 4;
    for (const [u, v] of quadUv) {
      positions.push(p.position.x, p.position.y, p.position.z);
      uvs.push(u, v);
      params.push(p.size, p.alpha);
    }
    indices.push(b, b + 1, b + 2, b + 2, b + 1, b + 3);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aParam', new THREE.Float32BufferAttribute(params, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();

  const material = new THREE.ShaderMaterial({
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uMap: { value: getHaloTexture() },
      uIntensity: { value: 0.88 },
      uColor: { value: new THREE.Color(0xff2014) },
      uCoreColor: { value: new THREE.Color(0xff2818) },
    },
    vertexShader: `
      attribute vec2 aParam;
      varying vec2 vUv;
      varying float vAlpha;
      #include <fog_pars_vertex>
      void main() {
        vUv = uv;
        vAlpha = aParam.y;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        mvPosition.xy += (uv - 0.5) * aParam.x;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uIntensity;
      uniform vec3 uColor;
      uniform vec3 uCoreColor;
      varying vec2 vUv;
      varying float vAlpha;
      #include <fog_pars_fragment>
      void main() {
        float falloff = texture2D(uMap, vUv).a;
        float core = pow(falloff, 5.0);
        vec3 color = mix(uColor, uCoreColor, core) * (1.1 + 0.6 * core);
        float attenuation = 1.0;
        #ifdef USE_FOG
          #ifdef FOG_EXP2
            attenuation = exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
          #else
            attenuation = 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
          #endif
        #endif
        gl_FragColor = vec4(color, falloff * vAlpha * uIntensity * attenuation);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
    fog: true,
  });
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return { mesh, material };
}

function lightBeam(builder, x0, y0, z0, x1, y1, z1, w, d, color, rnd, segments = 5) {
  for (let s = 0; s < segments; s++) {
    const t0 = s / segments - (s > 0 ? 0.003 : 0);
    const t1 = (s + 1) / segments + (s < segments - 1 ? 0.003 : 0);
    const c = color.clone().multiplyScalar(0.48 + Math.pow(rnd(), 0.85) * 0.85);
    builder.beam(
      x0 + (x1 - x0) * t0, y0 + (y1 - y0) * t0, z0 + (z1 - z0) * t0,
      x0 + (x1 - x0) * t1, y0 + (y1 - y0) * t1, z0 + (z1 - z0) * t1,
      w, d, c,
    );
  }
}

function verticalStrip(builder, x, y0, y1, z, w, color, rnd, pieces) {
  for (let i = 0; i < pieces; i++) {
    const a = y0 + ((y1 - y0) * i) / pieces - (i > 0 ? 0.015 : 0);
    const b = y0 + ((y1 - y0) * (i + 1)) / pieces + (i < pieces - 1 ? 0.015 : 0);
    builder.box(x, (a + b) / 2, z, w, b - a, w, { color: color.clone().multiplyScalar(0.5 + Math.pow(rnd(), 0.8) * 0.8) });
  }
}

function createFacadeMaterial(seed, warmMix, emissiveIntensity, style = 'office') {
  const rnd = mulberry32(seed);
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = TEX_W;
  albedoCanvas.height = TEX_H;
  const a = albedoCanvas.getContext('2d');
  const emissiveCanvas = document.createElement('canvas');
  emissiveCanvas.width = TEX_W;
  emissiveCanvas.height = TEX_H;
  const e = emissiveCanvas.getContext('2d');
  if (!a || !e) {
    return new THREE.MeshStandardMaterial({
      color: 0x6b7688,
      vertexColors: true,
      roughness: 0.84,
      metalness: 0.08,
    });
  }

  const cw = TEX_W / COLS;
  const ch = TEX_H / ROWS;
  a.fillStyle = 'rgb(118,128,144)';
  a.fillRect(0, 0, TEX_W, TEX_H);
  e.fillStyle = '#000000';
  e.fillRect(0, 0, TEX_W, TEX_H);

  const warmPalette = [0xffcf8e, 0xffe0b0, 0xffbc6e, 0xffd8a4];
  const coolPalette = [0xd4ecff, 0xb9dcff, 0xeaf6ff, 0xc6e4ff];
  const bayFactor = Array.from({ length: COLS }, (_, c) => {
    const group = Math.floor(c / (3 + Math.floor(rnd() * 3)));
    return 0.15 + hash01(seed * 3.1 + group * 17.7) * 1.15;
  });

  let darkRun = 0;
  for (let r = 0; r < ROWS; r++) {
    let floorBase;
    if (darkRun > 0) {
      floorBase = 0.03;
      darkRun--;
    } else if (rnd() < (style === 'dark' ? 0.32 : 0.2)) {
      floorBase = 0.04;
      darkRun = Math.floor(rnd() * 3);
    } else if (style === 'band') {
      floorBase = rnd() < 0.48 ? 0.88 : 0.18;
    } else if (style === 'podium') {
      floorBase = 0.42 + rnd() * 0.45;
    } else if (style === 'dark') {
      floorBase = rnd() < 0.14 ? 0.55 : 0.14 + rnd() * 0.14;
    } else {
      floorBase = rnd() < 0.18 ? 0.78 : 0.28 + rnd() * 0.32;
    }

    let prevLit = false;
    for (let c = 0; c < COLS; c++) {
      const x = c * cw;
      const y = r * ch;
      const pad = style === 'dark' ? 4 : style === 'band' ? 2 : 3;
      const paneW = cw - pad * 2 - (style === 'band' ? 0 : 1);
      const paneH = style === 'dark' ? ch - 8 : ch - 7;
      const py = y + (style === 'dark' ? 4 : 4);

      a.fillStyle = 'rgb(92,102,120)';
      a.fillRect(x, y, cw, ch);
      a.fillStyle = 'rgb(46,56,72)';
      a.fillRect(x + 1, y + 1, cw - 2, ch - 2);

      let p = floorBase * bayFactor[c];
      p *= prevLit ? 1.4 : 0.78;
      if (style === 'band' && floorBase > 0.6) p = 0.93;
      if (p > 0.98) p = 0.98;

      if (rnd() < p) {
        prevLit = true;
        const pick = rnd();
        const palette = pick < warmMix ? warmPalette : pick < 0.97 ? coolPalette : [0x8fe8dc];
        const hex = palette[Math.floor(rnd() * palette.length)];
        const tier = rnd();
        const bright = style === 'dark'
          ? tier < 0.7 ? 0.4 + rnd() * 0.3 : 0.85 + rnd() * 0.15
          : tier < 0.55 ? 0.42 + rnd() * 0.26 : tier < 0.88 ? 0.68 + rnd() * 0.2 : 0.95 + rnd() * 0.1;
        e.fillStyle = cssShade(hex, bright * 0.78);
        e.fillRect(x + pad, py, paneW, paneH);
        e.fillStyle = cssShade(hex, bright);
        e.fillRect(x + pad, py, paneW, Math.max(2, paneH * 0.52));
        if (rnd() < 0.22) {
          e.fillStyle = 'rgba(0,0,0,0.4)';
          e.fillRect(x + pad, py, paneW, Math.max(2, paneH * 0.3));
        }
        if (style !== 'band' && rnd() < 0.55) {
          e.fillStyle = 'rgba(0,0,0,0.45)';
          e.fillRect(x + Math.floor(cw / 2), py, 1, paneH);
        }
      } else {
        prevLit = false;
      }
    }
  }

  a.fillStyle = 'rgb(60,68,82)';
  a.fillRect(0, 0, 2, 2);
  e.fillStyle = '#000000';
  e.fillRect(0, 0, 2, 2);

  const map = new THREE.CanvasTexture(albedoCanvas);
  const emissiveMap = new THREE.CanvasTexture(emissiveCanvas);
  for (const t of [map, emissiveMap]) {
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
  }
  return new THREE.MeshStandardMaterial({
    map,
    emissiveMap,
    emissive: 0xffffff,
    emissiveIntensity,
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.08,
    toneMapped: false,
  });
}

function buildBridge(aviationMat) {
  const group = new THREE.Group();
  group.position.set(-20, 0, -202);
  group.rotation.y = 1.05;

  const X0 = -122;
  const X1 = 104;
  const MAIN_X = -25;
  const FAR_X = 46;
  const deckY = (x) => (x >= MAIN_X ? 14.6 : 14.6 + (9.0 * (MAIN_X - x)) / 100);

  const CONC = new THREE.Color(0x2f4258);
  const CONC_DARK = new THREE.Color(0x223042);
  const STEEL = new THREE.Color(0x3a5574);
  const STEEL_DARK = new THREE.Color(0x283c52);
  const COLD = new THREE.Color(0xd2eeff).multiplyScalar(1.35);
  const COLD_DIM = new THREE.Color(0xb4dcff).multiplyScalar(0.95);
  const COLD_FAR = new THREE.Color(0x9ed0f5).multiplyScalar(0.75);
  const DECK_LINE = new THREE.Color(0x7ab8f0).multiplyScalar(0.65);
  const BEAD = new THREE.Color(0xe4f5ff).multiplyScalar(1.25);
  const WARM = new THREE.Color(0xffd6a0).multiplyScalar(1.1);
  const lightRnd = mulberry32(48151);
  const steelTint = (c) => c.clone().multiplyScalar(0.88 + lightRnd() * 0.24);
  const beacons = [];

  const bConcrete = new GeoBuilder();
  const bSteel = new GeoBuilder();
  const bLight = new GeoBuilder();
  const bRed = new GeoBuilder();

  // Sloped roadway, curbs, stiffening truss and edge lines all driven by deckY(x)
  const panel = 2.6;
  const nPanels = Math.ceil((X1 - X0) / panel);
  const deckSeg = 4.4;
  const nDeckSeg = Math.ceil((X1 - X0) / deckSeg);
  for (let i = 0; i < nDeckSeg; i++) {
    const xa = X0 + ((X1 - X0) * i) / nDeckSeg;
    const xb = X0 + ((X1 - X0) * (i + 1)) / nDeckSeg;
    bConcrete.beam(xa, deckY(xa) - 0.18, 0, xb, deckY(xb) - 0.18, 0, 0.36, 5.8, CONC_DARK);
    for (const s of [-1, 1]) {
      bConcrete.beam(xa, deckY(xa) + 0.08, s * 2.66, xb, deckY(xb) + 0.08, s * 2.66, 0.2, 0.44, CONC);
    }
  }

  for (const s of [-1, 1]) {
    const z = s * 2.88;
    for (let i = 0; i < nPanels; i++) {
      const xa = X0 + ((X1 - X0) * i) / nPanels;
      const xb = X0 + ((X1 - X0) * (i + 1)) / nPanels;
      const ta = deckY(xa) - 0.38;
      const tb = deckY(xb) - 0.38;
      const ba = deckY(xa) - 3.45;
      const bb = deckY(xb) - 3.45;
      bSteel.beam(xa, ta, z, xb, tb, z, 0.3, 0.3, steelTint(STEEL));
      bSteel.beam(xa, ba, z, xb, bb, z, 0.34, 0.34, steelTint(STEEL));
      bSteel.beam(xa, ba, z, xa, ta, z, 0.2, 0.2, steelTint(STEEL_DARK));
      if (i % 2 === 0) bSteel.beam(xa, ba, z, xb, tb, z, 0.2, 0.2, steelTint(STEEL_DARK));
      else bSteel.beam(xa, ta, z, xb, bb, z, 0.2, 0.2, steelTint(STEEL_DARK));
      if (i % 2 === 0) bSteel.beam(xa, ba, -2.88, xa, ba, 2.88, 0.24, 0.24, STEEL_DARK);
      bLight.beam(xa, deckY(xa) - 3.32, s * 3.06, xb, deckY(xb) - 3.32, s * 3.06, 0.08, 0.08, DECK_LINE);
      bLight.beam(xa, deckY(xa) - 0.22, s * 3.05, xb, deckY(xb) - 0.22, s * 3.05, 0.05, 0.05, DECK_LINE.clone().multiplyScalar(0.62));
      if (i % 3 === 0) {
        bLight.box(xa, ba - 0.05, s * 3.12, 0.15, 0.15, 0.15, { color: COLD_FAR.clone().multiplyScalar(0.7 + lightRnd() * 0.4) });
      }
    }
  }

  // Main tower: 3 large X tiers above deck, 1 large X below deck, only 5 main struts
  const buildMainTower = () => {
    const x = MAIN_X;
    const legZ = 4.1;
    const top = 47.6;

    bConcrete.box(x, 0.1, 0, 6.8, 3.8, 14.2, { color: CONC });
    bConcrete.box(x, 2.05, 0, 7.3, 0.45, 14.8, { color: CONC_DARK });
    bLight.box(x - 3.44, 0.35, 0, 0.07, 0.08, 14.2, { color: DECK_LINE });
    for (const s of [-1, 1]) {
      bLight.box(x, 0.35, s * 7.12, 6.8, 0.08, 0.07, { color: DECK_LINE });
    }

    for (const s of [-1, 1]) {
      bSteel.box(x, (1.6 + top) / 2, s * legZ, 1.05, top - 1.6, 1.15, { color: steelTint(STEEL) });
      // Strong outer corner strip + softer inner leg edge on camera-facing side (-X)
      verticalStrip(bLight, x - 0.545, 2.25, deckY(x) - 0.6, s * (legZ + 0.58), 0.17, COLD.clone().multiplyScalar(0.88), lightRnd, 4);
      verticalStrip(bLight, x - 0.545, deckY(x) - 0.4, top - 0.2, s * (legZ + 0.58), 0.2, COLD, lightRnd, 13);
      verticalStrip(bLight, x - 0.545, 2.3, deckY(x) - 0.5, s * (legZ - 0.58), 0.11, COLD_DIM, lightRnd, 3);
      verticalStrip(bLight, x - 0.545, deckY(x) - 0.4, top - 0.3, s * (legZ - 0.58), 0.12, COLD_DIM, lightRnd, 9);
    }

    const struts = [
      { y: 2.1, sy: 0.8, lit: 0.7 },
      { y: 14.0, sy: 0.85, lit: 1.0 },
      { y: 24.9, sy: 0.68, lit: 0.9 },
      { y: 35.2, sy: 0.68, lit: 0.95 },
      { y: 46.6, sy: 1.0, lit: 1.12 },
    ];
    for (const st of struts) {
      const sz = legZ * 2 + 1.15;
      bSteel.box(x, st.y, 0, 1.0, st.sy, sz, { color: steelTint(STEEL) });
      bLight.box(x - 0.515, st.y + st.sy / 2 + 0.03, 0, 0.07, 0.1, sz - 0.15, { color: COLD.clone().multiplyScalar(st.lit) });
      bLight.box(x, st.y + st.sy / 2 + 0.03, legZ + 0.58, 1.0, 0.08, 0.08, { color: COLD_DIM.clone().multiplyScalar(st.lit) });
      bLight.box(x, st.y + st.sy / 2 + 0.03, -(legZ + 0.58), 1.0, 0.08, 0.08, { color: COLD_DIM.clone().multiplyScalar(st.lit) });
    }

    const xTiers = [
      [14.48, 24.55],
      [24.95, 34.85],
      [35.25, 46.0],
      [2.52, 13.54],
    ];
    xTiers.forEach(([yA, yB], idx) => {
      const below = idx === 3;
      const za = -3.65;
      const zb = 3.65;
      const thick = below ? 0.54 : 0.62;
      bSteel.beam(x, yA, za, x, yB, zb, thick, thick, steelTint(STEEL));
      bSteel.beam(x, yA, zb, x, yB, za, thick, thick, steelTint(STEEL));
      const xl = x - (thick / 2 + 0.03);
      const lc = below ? COLD_DIM : COLD;
      lightBeam(bLight, xl, yA + 0.1, za, xl, yB - 0.1, zb, 0.21, 0.21, lc, lightRnd, below ? 5 : 7);
      lightBeam(bLight, xl, yA + 0.1, zb, xl, yB - 0.1, za, 0.21, 0.21, lc, lightRnd, below ? 5 : 7);
    });

    for (const s of [-1, 1]) {
      bSteel.box(x, 47.6, s * 3.06, 0.85, 0.42, 0.85, { color: STEEL_DARK });
      bSteel.box(x, top + 0.45, s * legZ, 0.12, 1.15, 0.12, { color: STEEL_DARK });
      bRed.box(x, top + 1.05, s * legZ, 0.44, 0.44, 0.44);
      beacons.push({ position: new THREE.Vector3(x, top + 1.05, s * legZ), size: 4.6, alpha: 1.0 });
    }
  };
  buildMainTower();

  // Far tower: low, simplified portal so it melts into the receding bridge
  const buildFarTower = () => {
    const x = FAR_X;
    const legZf = 4.3;
    const top = 25.2;
    bConcrete.box(x, 0.1, 0, 5.2, 3.6, 11.8, { color: CONC_DARK });
    bConcrete.box(x, 1.95, 0, 5.6, 0.4, 12.4, { color: CONC });
    for (const s of [-1, 1]) {
      bSteel.box(x, (1.6 + top) / 2, s * legZf, 0.85, top - 1.6, 0.95, { color: steelTint(STEEL_DARK) });
      verticalStrip(bLight, x - 0.45, 2.1, top - 0.2, s * (legZf + 0.5), 0.1, COLD_FAR, lightRnd, 4);
    }
    for (const [by, sy] of [[2.0, 0.6], [14.0, 0.65], [24.7, 0.75]]) {
      bSteel.box(x, by, 0, 0.8, sy, legZf * 2 + 1, { color: STEEL_DARK });
      bLight.box(x - 0.42, by + sy / 2 + 0.02, 0, 0.06, 0.07, legZf * 2 + 0.8, { color: COLD_FAR });
    }
    for (const [yA, yB, w] of [[14.4, 24.28, 0.08], [2.35, 13.65, 0.065]]) {
      const za = -3.85;
      const zb = 3.85;
      bSteel.beam(x, yA, za, x, yB, zb, 0.42, 0.42, STEEL_DARK);
      bSteel.beam(x, yA, zb, x, yB, za, 0.42, 0.42, STEEL_DARK);
      lightBeam(bLight, x - 0.24, yA + 0.1, za, x - 0.24, yB - 0.1, zb, w, w, COLD_FAR, lightRnd, 3);
      lightBeam(bLight, x - 0.24, yA + 0.1, zb, x - 0.24, yB - 0.1, za, w, w, COLD_FAR, lightRnd, 3);
    }
  };
  buildFarTower();

  // Anchorages and intermediate bents (left ramp piers + receding right portal bents)
  for (const xa of [X0, X1]) {
    const dy = deckY(xa);
    const h = dy + 1.2;
    bConcrete.box(xa, (dy - 1.2) / 2, 0, 7.0, h, 8.6, { color: CONC_DARK });
    for (const s of [-1, 1]) {
      bConcrete.box(xa, dy + 0.7, s * 3.6, 4.5, 1.4, 1.4, { color: CONC });
    }
    if (xa === X1) {
      for (const s of [-1, 1]) bLight.box(xa - 2.3, dy + 1.42, s * 3.6, 0.35, 0.2, 0.35, { color: WARM });
    }
  }

  const bents = [-104, -84, -64, -45, -12, 2, 16, 30, 62, 80];
  const footprintsLocal = [
    { x: MAIN_X, lxHalf: 3.8, lzHalf: 7.6 },
    { x: FAR_X, lxHalf: 3.0, lzHalf: 6.4 },
    { x: X0, lxHalf: 3.6, lzHalf: 4.5 },
    { x: X1, lxHalf: 3.6, lzHalf: 4.5 },
  ];
  for (const bx of bents) {
    const topCh = deckY(bx) - 3.45;
    const legZb = 3.55;
    bConcrete.box(bx, -0.05, 0, 3.4, 2.7, 9.4, { color: CONC_DARK });
    bConcrete.box(bx, 1.35, 0, 3.8, 0.38, 10.0, { color: CONC });
    footprintsLocal.push({ x: bx, lxHalf: 2.2, lzHalf: 5.2 });

    for (const s of [-1, 1]) {
      const z = s * legZb;
      bSteel.box(bx, (1.3 + deckY(bx) - 0.3) / 2, z, 0.62, deckY(bx) - 0.3 - 1.3, 0.62, { color: steelTint(STEEL_DARK) });
      verticalStrip(bLight, bx - 0.34, 1.5, topCh - 0.1, s * (legZb + 0.34), 0.08, COLD_FAR.clone().multiplyScalar(0.78), lightRnd, 3);
    }
    bSteel.box(bx, 2.1, 0, 0.55, 0.5, legZb * 2 + 0.7, { color: STEEL_DARK });
    bSteel.box(bx, topCh, 0, 0.6, 0.45, legZb * 2 + 0.8, { color: STEEL_DARK });
    bSteel.beam(bx, 2.4, -legZb, bx, topCh - 0.2, legZb, 0.3, 0.3, STEEL_DARK);
    bSteel.beam(bx, 2.4, legZb, bx, topCh - 0.2, -legZb, 0.3, 0.3, STEEL_DARK);
    if (bx >= -20) {
      lightBeam(bLight, bx - 0.2, 2.5, -legZb, bx - 0.2, topCh - 0.3, legZb, 0.065, 0.065, COLD_FAR.clone().multiplyScalar(0.85), lightRnd, 2);

      // Small receding portal frame above roadway on right span
      const pz = 3.42;
      const py0 = deckY(bx);
      const py1 = py0 + 3.4;
      for (const s of [-1, 1]) {
        bSteel.box(bx, (py0 + py1) / 2, s * pz, 0.24, py1 - py0, 0.24, { color: STEEL_DARK });
        bLight.box(bx - 0.14, (py0 + py1) / 2, s * (pz + 0.14), 0.06, py1 - py0, 0.06, { color: COLD_FAR.clone().multiplyScalar(0.85) });
      }
      bSteel.box(bx, py1, 0, 0.26, 0.26, pz * 2 + 0.3, { color: STEEL_DARK });
      bSteel.beam(bx, py0 + 0.2, -pz, bx, py1 - 0.15, pz, 0.16, 0.16, STEEL_DARK);
      bSteel.beam(bx, py0 + 0.2, pz, bx, py1 - 0.15, -pz, 0.16, 0.16, STEEL_DARK);
      bLight.box(bx - 0.15, py1 + 0.14, 0, 0.06, 0.06, pz * 2, { color: COLD_FAR });
    }
  }

  // Main cables, necklace beads and suspenders anchored to deckY(x)
  const cableZ = 3.06;
  const lY0 = deckY(X0) + 1.6;
  const leftCableY = (x) => {
    const t = (x - X0) / (MAIN_X - X0);
    return lY0 + (47.6 - lY0) * t - 4.5 * 4 * t * (1 - t);
  };
  const mainCableY = (x) => {
    const t = (x - MAIN_X) / (FAR_X - MAIN_X);
    return 47.6 + (24.8 - 47.6) * t - 4.5 * 4 * t * (1 - t);
  };
  const rightCableY = (x) => {
    const t = (x - FAR_X) / (X1 - FAR_X);
    return 24.8 + (deckY(X1) + 1.6 - 24.8) * t - 2.2 * 4 * t * (1 - t);
  };
  const spans = [
    { x0: X0, x1: MAIN_X, yAt: leftCableY, segs: 38, beadStep: 3.0, subStep: 2.35, radius: 0.15, bright: 1.0 },
    { x0: MAIN_X, x1: FAR_X, yAt: mainCableY, segs: 40, beadStep: 3.1, subStep: 2.5, radius: 0.15, bright: 1.0 },
    { x0: FAR_X, x1: X1, yAt: rightCableY, segs: 24, beadStep: 3.5, subStep: 3.1, radius: 0.11, bright: 0.72 },
  ];
  for (const sp of spans) {
    for (const s of [-1, 1]) {
      const z = s * cableZ;
      const pts = [];
      for (let i = 0; i <= sp.segs; i++) {
        const x = sp.x0 + ((sp.x1 - sp.x0) * i) / sp.segs;
        pts.push(new THREE.Vector3(x, sp.yAt(x), z));
      }
      bSteel.tube(pts, sp.radius, 6, STEEL_DARK);

      for (let x = sp.x0 + 1.0; x <= sp.x1 - 0.8; x += sp.beadStep) {
        const t = (x - sp.x0) / (sp.x1 - sp.x0);
        const dy = sp.yAt(x + 0.1) - sp.yAt(x - 0.1);
        const slope = dy / 0.2;
        const len = Math.hypot(1, slope);
        const bs = (0.27 + lightRnd() * 0.07) * (sp.bright < 1 ? 0.85 : 1);
        bLight.box(x + (slope / len) * 0.12, sp.yAt(x) - (1 / len) * 0.12, z + s * 0.16, bs, bs, bs, {
          color: BEAD.clone().multiplyScalar(sp.bright * (0.74 + lightRnd() * 0.42)),
        });
      }

      for (let x = sp.x0 + 2.2; x < sp.x1 - 1.5; x += sp.subStep) {
        if (Math.abs(x - MAIN_X) < 1.6 || Math.abs(x - FAR_X) < 1.5) continue;
        const cy = sp.yAt(x);
        const bot = deckY(x) - 0.35;
        if (cy - bot < 1.3) continue;
        bSteel.box(x, (bot + cy) / 2, z, 0.065, cy - bot, 0.065, { color: STEEL_DARK });
      }
    }
  }

  // Street lamps following deckY(x)
  for (let x = X0 + 6; x <= X1 - 5; x += 8.5) {
    if (Math.abs(x - MAIN_X) < 3.2 || Math.abs(x - FAR_X) < 2.8) continue;
    for (const s of [-1, 1]) {
      bSteel.beam(x, deckY(x), s * 2.68, x, deckY(x) + 2.3, s * 2.68, 0.09, 0.09, STEEL_DARK);
      bSteel.box(x, deckY(x) + 2.3, s * 2.52, 0.08, 0.08, 0.5, { color: STEEL_DARK });
      bLight.box(x, deckY(x) + 2.24, s * 2.34, 0.32, 0.12, 0.24, { color: WARM });
    }
  }

  addTo(group, bConcrete.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0.02 })));
  addTo(group, bSteel.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.24 })));
  addTo(group, bLight.mesh(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false })));
  addTo(group, bRed.mesh(aviationMat));

  // Moving vehicles riding deckY(x) slope
  const rnd = mulberry32(70717);
  const CAR_N = 22;
  const SPAN_MIN = -114;
  const SPAN_LEN = 176;
  const cars = [];
  for (let i = 0; i < CAR_N; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const laneZ = dir > 0 ? (i % 4 === 0 ? 1.95 : 1.05) : i % 4 === 1 ? -1.95 : -1.05;
    cars.push({
      x: SPAN_MIN + (SPAN_LEN * (i + rnd() * 0.7)) / CAR_N,
      dir,
      laneZ,
      speed: 6.0 + rnd() * 4.6,
    });
  }
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const bodyMesh = new THREE.InstancedMesh(unitBox, new THREE.MeshStandardMaterial({ color: 0x1a2634, roughness: 0.6, metalness: 0.1 }), CAR_N);
  const headMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff0d6).multiplyScalar(1.45), toneMapped: false });
  const tailMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff3220).multiplyScalar(1.35), toneMapped: false });
  const headMesh = new THREE.InstancedMesh(unitBox, headMat, CAR_N * 2);
  const tailMesh = new THREE.InstancedMesh(unitBox, tailMat, CAR_N * 2);
  for (const m of [bodyMesh, headMesh, tailMesh]) {
    m.castShadow = false;
    m.receiveShadow = false;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(m);
  }

  const dummy = new THREE.Object3D();
  const placeCars = (dt) => {
    for (let i = 0; i < CAR_N; i++) {
      const c = cars[i];
      c.x += c.speed * c.dir * dt;
      if (c.x > SPAN_MIN + SPAN_LEN) c.x -= SPAN_LEN;
      if (c.x < SPAN_MIN) c.x += SPAN_LEN;

      const ang = Math.atan2(deckY(c.x + 0.8) - deckY(c.x - 0.8), 1.6);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      dummy.rotation.set(0, 0, ang);

      dummy.position.set(c.x, deckY(c.x) + 0.31, c.laneZ);
      dummy.scale.set(1.85, 0.62, 0.78);
      dummy.updateMatrix();
      bodyMesh.setMatrixAt(i, dummy.matrix);

      for (let k = 0; k < 2; k++) {
        const lz = c.laneZ + (k === 0 ? -0.24 : 0.24);
        const hOff = c.dir * 0.95;
        dummy.position.set(c.x + hOff * ca, deckY(c.x) + 0.3 + hOff * sa, lz);
        dummy.scale.set(0.14, 0.15, 0.17);
        dummy.updateMatrix();
        headMesh.setMatrixAt(i * 2 + k, dummy.matrix);

        const tOff = -c.dir * 0.95;
        dummy.position.set(c.x + tOff * ca, deckY(c.x) + 0.34 + tOff * sa, lz);
        dummy.scale.set(0.12, 0.13, 0.15);
        dummy.updateMatrix();
        tailMesh.setMatrixAt(i * 2 + k, dummy.matrix);
      }
    }
    bodyMesh.instanceMatrix.needsUpdate = true;
    headMesh.instanceMatrix.needsUpdate = true;
    tailMesh.instanceMatrix.needsUpdate = true;
  };
  placeCars(0);

  group.updateMatrixWorld(true);
  const cosY = Math.abs(Math.cos(group.rotation.y));
  const sinY = Math.abs(Math.sin(group.rotation.y));
  const avoidWorld = footprintsLocal.map((f) => {
    const hw = f.lxHalf * cosY + f.lzHalf * sinY;
    const hd = f.lxHalf * sinY + f.lzHalf * cosY;
    const wx = -22 + f.x * Math.cos(group.rotation.y);
    const wz = -202 - f.x * Math.sin(group.rotation.y);
    return { x0: wx - hw, x1: wx + hw, z0: wz - hd, z1: wz + hd };
  });

  return { group, placeCars, beacons, avoidWorld };
}

function buildCity(aviationMat, avoidWorld = []) {
  const group = new THREE.Group();
  group.scale.set(CITY_SX, CITY_SY, 1);
  const rnd = mulberry32(20261227);

  const QUAY = new THREE.Color(0x1c2a3b);
  const CAP = new THREE.Color(0x2a3c52);
  const concreteB = new GeoBuilder();
  const builders = {
    office: new GeoBuilder(),
    dark: new GeoBuilder(),
    band: new GeoBuilder(),
    podium: new GeoBuilder(),
  };
  const lightB = new GeoBuilder();
  const redB = new GeoBuilder();
  const beacons = [];
  const placedBoxes = [];
  const heroes = [];

  const L_WHITE = new THREE.Color(0xeaf6ff).multiplyScalar(1.55);
  const L_COOL = new THREE.Color(0xc2e4ff).multiplyScalar(1.35);
  const L_WARM = new THREE.Color(0xffcf92).multiplyScalar(1.25);
  const L_GOLD = new THREE.Color(0xffbe6e).multiplyScalar(1.15);
  const L_TEAL = new THREE.Color(0x4ef0be).multiplyScalar(1.2);
  const L_BLUE = new THREE.Color(0x4a78ff).multiplyScalar(1.4);
  const L_VIOLET = new THREE.Color(0x9b5cff).multiplyScalar(1.35);

  const shades = [0x2c425c, 0x24364c, 0x334d6b, 0x213044, 0x3b5775, 0x2a3e56].map((h) => new THREE.Color(h));

  // Convert world-space box dimensions to scaled city local coordinates
  const wbox = (b, wx, wy, wz, ww, wh, wd, opts = {}) => {
    const o = { ...opts };
    if (o.win) {
      o.uScale = CITY_SX;
      o.vScale = CITY_SY;
      o.pitch = o.pitch ?? 0.78;
    }
    b.box(wx / CITY_SX, wy / CITY_SY, wz, ww / CITY_SX, wh / CITY_SY, wd, o);
  };

  const frame = (sx0, sx1, topSy, zf, depth) => {
    const topY = screenYWorldY(topSy, zf);
    const wxL = screenXWorldX(sx0, topY, zf);
    const wxR = screenXWorldX(sx1, topY, zf);
    return { sx0, sx1, topSy, zf, depth, topY, w: wxR - wxL, cx: (wxL + wxR) / 2, cz: zf - depth / 2, h: topY - QUAY_Y };
  };

  const overlapsXZ = (x0, x1, z0, z1, box) => x0 < box.x1 && x1 > box.x0 && z0 < box.z1 && z1 > box.z0;
  const overlapsList = (b) => placedBoxes.some((p) => overlapsXZ(b.x0, b.x1, b.z0, b.z1, p)) || avoidWorld.some((p) => overlapsXZ(b.x0, b.x1, b.z0, b.z1, p));
  const recordBox = (f) => placedBoxes.push({ x0: f.cx - f.w / 2, x1: f.cx + f.w / 2, z0: f.zf - f.depth, z1: f.zf });
  const heroRecord = (f) => heroes.push({ sx0: f.sx0, sx1: f.sx1, zBack: f.zf - f.depth });

  const bodyBox = (bKey, f, y0, y1, tint, seed, pitch, cxOff = 0, wScale = 1) => {
    const ww = f.w * wScale;
    const cx = f.cx + cxOff;
    wbox(builders[bKey], cx, (y0 + y1) / 2, f.cz, ww, y1 - y0, f.depth, {
      color: tint,
      win: true,
      seed,
      pitch: pitch ?? (bKey === 'dark' ? 0.58 : bKey === 'podium' ? 0.66 : bKey === 'band' ? 0.72 : 0.78),
    });
  };

  const fullBody = (bKey, f, tint, seed, pitch) => {
    bodyBox(bKey, f, QUAY_Y, f.topY, tint, seed, pitch);
    wbox(concreteB, f.cx, f.topY - 0.12, f.cz, f.w + 0.14, 0.26, f.depth + 0.14, { color: CAP });
    recordBox(f);
  };

  const wStrip = (wx, wy0, wy1, wz, ww, color, pieces = 5, minK = 0.68, spanK = 0.5) => {
    for (let i = 0; i < pieces; i++) {
      const a = wy0 + ((wy1 - wy0) * i) / pieces;
      const b = wy0 + ((wy1 - wy0) * (i + 1)) / pieces;
      const gap = i > 0 && i < pieces - 1 ? Math.abs(wy1 - wy0) / pieces * 0.03 : 0;
      wbox(lightB, wx, (a + b) / 2, wz, ww, Math.max(0.05, b - a - gap), 0.12, {
        color: color.clone().multiplyScalar(minK + rnd() * spanK),
      });
    }
  };

  const hBar = (wx, wy, wz, ww, color, wh = 0.26) => {
    wbox(lightB, wx, wy, wz, ww, wh, 0.14, { color: color.clone().multiplyScalar(0.86 + rnd() * 0.26) });
  };

  // Quay landmass: top at QUAY_Y, front seawall at z=-187 rising straight from water
  wbox(concreteB, 0, QUAY_Y - 1.2, -222, 400, 2.4, 70, { color: QUAY });
  wbox(concreteB, 0, QUAY_Y + 0.03, -187.2, 400, 0.1, 0.45, { color: CAP });

  // Waterfront lamps and warm/cool wharf light clusters at shoreline y≈0.475
  const shoreWarm = new THREE.Color(0xffc880).multiplyScalar(1.4);
  const shoreCool = new THREE.Color(0xd8f0ff).multiplyScalar(1.3);
  for (let sx = -0.02, i = 0; sx <= 1.03; sx += 0.0046 + rnd() * 0.0014, i++) {
    const wz = -186.85;
    const wx = screenXWorldX(sx, 1.3, wz);
    wbox(concreteB, wx, 0.85, wz, 0.09, 0.8, 0.09, { color: QUAY });
    const col = i % 6 === 0 ? shoreCool : shoreWarm;
    wbox(lightB, wx, 1.32, wz, 0.28, 0.22, 0.28, { color: col.clone().multiplyScalar(0.75 + rnd() * 0.45) });
    if (rnd() < 0.42) {
      wbox(lightB, wx + (rnd() - 0.5) * 1.2, 0.68, wz - 0.5, 0.5 + rnd() * 1.3, 0.24, 0.18, {
        color: (rnd() < 0.68 ? L_GOLD : L_COOL).clone().multiplyScalar(0.7),
      });
    }
  }

  // 1) Central cluster (x≈0.57–0.62): twin bright crowns, dense vertical strips, blue/violet needles
  const addCrownTower = (sx0, sx1, topSy, zf, seed, warmCore) => {
    const f = frame(sx0, sx1, topSy, zf, 8.5);
    fullBody('office', f, new THREE.Color(0x25384f), seed, 0.62);
    heroRecord(f);

    wbox(concreteB, f.cx, f.topY + 0.14, f.cz, f.w + 0.26, 0.32, f.depth + 0.2, { color: CAP });
    wbox(lightB, f.cx, f.topY - 0.12, zf + 0.1, f.w + 0.16, 0.3, 0.14, { color: L_WHITE });
    wbox(lightB, f.cx, f.topY - 0.62, zf + 0.1, f.w * 0.94, 0.14, 0.12, { color: L_COOL });

    const fracs = [0.07, 0.27, 0.5, 0.73, 0.93];
    fracs.forEach((fr, i) => {
      const wx = f.cx + (fr - 0.5) * f.w;
      const col = warmCore && i === 2 ? L_WARM : i % 2 === 0 ? L_WHITE : L_COOL;
      wStrip(wx, f.topY - 0.7, QUAY_Y + f.h * 0.34, zf + 0.1, 0.2, col, 7, 0.62, 0.62);
    });
    if (warmCore) {
      for (const off of [-0.42, 0.42]) {
        const yA = screenYWorldY(0.388, zf);
        const yB = screenYWorldY(0.435, zf);
        wStrip(f.cx + off, yB, yA, zf + 0.14, 0.3, L_WARM, 4, 0.7, 0.5);
      }
    }
    for (const s of [-1, 1]) {
      wStrip(f.cx + s * (f.w / 2 + 0.02), QUAY_Y + f.h * 0.3, f.topY - 0.2, zf - 0.6, 0.13, L_COOL, 5, 0.45, 0.4);
    }
    return f;
  };

  addCrownTower(0.568, 0.578, 0.348, -198, 101, true);
  addCrownTower(0.581, 0.592, 0.347, -197, 211, false);

  // Left teal-crown neighbor group and slim flank tower
  const tealF = frame(0.547, 0.561, 0.375, -195, 7);
  fullBody('office', tealF, new THREE.Color(0x22364a), 307, 0.66);
  heroRecord(tealF);
  hBar(tealF.cx, screenYWorldY(0.3755, tealF.zf), tealF.zf + 0.1, tealF.w + 0.2, L_TEAL, 0.24);
  for (let i = 0; i < 5; i++) {
    const wx = tealF.cx + (i / 4 - 0.5) * tealF.w * 0.86;
    const len = 3.4 + hash01(i * 7.3) * 4.2;
    wStrip(wx, tealF.topY - 0.2 - len, tealF.topY - 0.3, tealF.zf + 0.1, 0.17, i % 2 === 0 ? L_COOL : L_TEAL, 3, 0.6, 0.5);
  }
  const signF = frame(0.562, 0.567, 0.392, -196, 5);
  fullBody('dark', signF, shades[1], 401, 0.6);
  wbox(lightB, signF.cx, screenYWorldY(0.383, signF.zf), signF.zf + 0.1, 0.75, 0.55, 0.14, { color: L_WHITE });

  const flankF = frame(0.594, 0.599, 0.358, -204, 5);
  fullBody('dark', flankF, shades[3], 419, 0.62);
  wStrip(flankF.cx - flankF.w * 0.3, QUAY_Y + 2, flankF.topY - 0.1, flankF.zf + 0.08, 0.16, L_COOL, 4, 0.6, 0.4);

  const needleSpecs = [
    [0.6005, 0.356, L_COOL, 0.18],
    [0.6055, 0.351, L_BLUE, 0.25],
    [0.6105, 0.355, L_VIOLET, 0.25],
    [0.615, 0.362, L_WHITE, 0.17],
  ];
  for (const [sx, topSy, col, lw] of needleSpecs) {
    const f = frame(sx - 0.0018, sx + 0.0018, topSy, -202.5, 5);
    fullBody('dark', f, new THREE.Color(0x1e2d42), Math.floor(sx * 1e5), 0.62);
    heroRecord(f);
    wStrip(f.cx, screenYWorldY(topSy + 0.068, f.zf), f.topY - 0.1, f.zf + 0.09, lw, col, 6, 0.78, 0.32);
    wbox(lightB, f.cx, f.topY - 0.06, f.zf + 0.1, 0.24, 0.2, 0.14, { color: col });
  }

  // 2) Twin slim red-beacon towers near x=0.625 / 0.638 (red lamps at screen y≈0.394)
  const addRedTower = (sxCenter, sx0, sx1, topSy, zf, seed, mirror) => {
    const f = frame(sx0, sx1, topSy, zf, 6.5);
    fullBody('dark', f, new THREE.Color(0x223246), seed, 0.58);
    heroRecord(f);
    const edgeX = f.cx + (mirror ? 1 : -1) * f.w * 0.34;
    wStrip(edgeX, QUAY_Y + 0.8, f.topY - 0.2, zf + 0.1, 0.18, L_WHITE, 6, 0.6, 0.6);
    for (let i = 0; i < 4; i++) {
      const wy = f.topY - 1.2 - i * 2.0;
      wbox(lightB, f.cx + (mirror ? -1 : 1) * f.w * 0.18, wy, zf + 0.1, 0.6, 0.24, 0.12, { color: L_COOL.clone().multiplyScalar(0.85) });
    }
    const wyRed = f.topY + 1.05;
    const wxRed = screenXWorldX(sxCenter, wyRed, f.cz);
    wbox(concreteB, wxRed, f.topY + 0.45, f.cz, 0.12, 1.0, 0.12, { color: CAP });
    wbox(redB, wxRed, wyRed, f.cz, 0.34, 0.34, 0.34);
    beacons.push({ position: new THREE.Vector3(wxRed / CITY_SX, wyRed / CITY_SY, f.cz), size: 2.3, alpha: 0.6, h: wyRed });
  };
  addRedTower(0.625, 0.620, 0.630, 0.402, -192, 509, false);
  addRedTower(0.638, 0.633, 0.643, 0.404, -193, 613, true);

  const midOffice = frame(0.645, 0.66, 0.407, -197, 8);
  fullBody('office', midOffice, shades[2], 701, 0.64);
  heroRecord(midOffice);

  const redPodium = frame(0.628, 0.652, 0.452, -188.4, 5.5);
  fullBody('podium', redPodium, shades[0], 719, 0.64);
  for (let i = 0; i < 14; i++) {
    const wx = redPodium.cx + (rnd() - 0.5) * redPodium.w * 0.9;
    const wy = QUAY_Y + 0.6 + rnd() * 1.8;
    wbox(lightB, wx, wy, redPodium.zf + 0.08, 0.35 + rnd() * 0.35, 0.3, 0.12, { color: (rnd() < 0.6 ? L_WARM : L_WHITE).clone().multiplyScalar(0.8) });
  }

  // 3) Narrow tower at x≈0.67 with crisp horizontal bright bands
  const bandF = frame(0.666, 0.681, 0.388, -191, 7);
  fullBody('band', bandF, new THREE.Color(0x283b52), 811, 0.8);
  heroRecord(bandF);
  for (const sy of [0.390, 0.3958, 0.4016, 0.4074]) {
    const wy = screenYWorldY(sy, bandF.zf + 0.1);
    hBar(bandF.cx, wy, bandF.zf + 0.1, bandF.w * 0.98, L_WHITE, 0.31);
    for (const s of [-1, 1]) {
      wbox(lightB, bandF.cx + s * (bandF.w / 2), wy, bandF.zf - 0.3, 0.1, 0.24, 0.8, { color: L_COOL.clone().multiplyScalar(0.85) });
    }
  }
  const warmBandSy = [0.420, 0.4265, 0.433, 0.4395, 0.446];
  warmBandSy.forEach((sy, i) => {
    const scale = [1.0, 0.86, 1.0, 0.92, 0.78][i];
    const off = (hash01(i * 31.7) - 0.5) * bandF.w * 0.12;
    hBar(bandF.cx + off, screenYWorldY(sy, bandF.zf + 0.1), bandF.zf + 0.09, bandF.w * scale, i % 2 === 0 ? L_WARM : L_GOLD, 0.27);
  });
  const bandMastTop = screenYWorldY(0.374, bandF.zf);
  wbox(concreteB, bandF.cx, (bandF.topY + bandMastTop) / 2, bandF.cz, 0.14, bandMastTop - bandF.topY, 0.14, { color: CAP });
  wbox(lightB, bandF.cx, bandMastTop, bandF.zf, 0.3, 0.3, 0.3, { color: L_WHITE });

  // 4) Dark vertical office with small window grid at x≈0.70–0.72
  const darkOfficeF = frame(0.699, 0.721, 0.394, -194, 9);
  fullBody('dark', darkOfficeF, new THREE.Color(0x192536), 907, 0.56);
  heroRecord(darkOfficeF);
  hBar(darkOfficeF.cx, darkOfficeF.topY - 0.05, darkOfficeF.zf + 0.06, darkOfficeF.w, L_COOL.clone().multiplyScalar(0.28), 0.1);
  for (let i = 0; i < 12; i++) {
    if (i === 3 || i === 8) continue;
    const sy = 0.402 + i * 0.0056;
    const wy = screenYWorldY(sy, darkOfficeF.zf + 0.08);
    const wx = screenXWorldX(0.7012, wy, darkOfficeF.zf + 0.08);
    wbox(lightB, wx, wy, darkOfficeF.zf + 0.08, 0.32, 0.27, 0.12, { color: L_WHITE.clone().multiplyScalar(0.55 + rnd() * 0.45) });
  }
  for (let i = 0; i < 8; i++) {
    const sy = 0.41 + i * 0.0075;
    const wy = screenYWorldY(sy, darkOfficeF.zf + 0.08);
    const wx = screenXWorldX(0.7135, wy, darkOfficeF.zf + 0.08);
    wbox(lightB, wx, wy, darkOfficeF.zf + 0.08, 0.28, 0.22, 0.12, { color: L_COOL.clone().multiplyScalar(0.4 + rnd() * 0.3) });
  }

  const notchF = frame(0.686, 0.698, 0.432, -189, 5);
  fullBody('podium', notchF, shades[3], 933, 0.64);
  heroRecord(notchF);

  // 5) Stepped and needle vertical-line towers across x=0.75–0.80 with distinct silhouettes
  const stepF = frame(0.747, 0.761, 0.395, -192, 8);
  const sMidY = screenYWorldY(0.412, stepF.zf);
  const sLowY = screenYWorldY(0.432, stepF.zf);
  bodyBox('office', stepF, QUAY_Y, sLowY, shades[1], 1001, 0.72, -stepF.w * 0.08, 1.16);
  bodyBox('dark', stepF, sLowY, sMidY, shades[0], 1013, 0.64, 0.05, 0.94);
  bodyBox('office', stepF, sMidY, stepF.topY, shades[4], 1027, 0.68, stepF.w * 0.06, 0.58);
  wbox(concreteB, stepF.cx - stepF.w * 0.08, sLowY, stepF.cz, stepF.w * 1.16, 0.2, stepF.depth, { color: CAP });
  wbox(concreteB, stepF.cx + 0.05, sMidY, stepF.cz, stepF.w * 0.94, 0.2, stepF.depth, { color: CAP });
  recordBox(stepF);
  heroRecord(stepF);
  const ledgeSy = [0.398, 0.411, 0.424, 0.437, 0.451];
  ledgeSy.forEach((sy, i) => {
    const wy = screenYWorldY(sy, stepF.zf + 0.1);
    const side = i % 2 === 0 ? -1 : 1;
    const wx = stepF.cx + side * stepF.w * (i < 2 ? 0.18 : 0.34);
    hBar(wx, wy, stepF.zf + 0.1, 0.75 + hash01(i * 5.1) * 0.65, L_WHITE, 0.24);
  });
  wStrip(screenXWorldX(0.7585, stepF.topY, stepF.zf), QUAY_Y + 0.3, screenYWorldY(0.418, stepF.zf), stepF.zf + 0.12, 0.36, L_WARM, 5, 0.72, 0.4);
  for (const sxDot of [0.7495, 0.7605]) {
    const wy = screenYWorldY(0.3925, stepF.zf);
    wbox(lightB, screenXWorldX(sxDot, wy, stepF.zf), wy, stepF.zf + 0.1, 0.32, 0.32, 0.3, { color: L_WHITE });
  }

  const nB1 = frame(0.760, 0.774, 0.374, -190, 7);
  fullBody('dark', nB1, new THREE.Color(0x243449), 1103, 0.64);
  heroRecord(nB1);
  for (const [fr, col, w] of [[0.06, L_WHITE, 0.17], [0.36, L_COOL, 0.15], [0.66, L_WHITE, 0.15], [0.94, L_WHITE, 0.17]]) {
    wStrip(nB1.cx + (fr - 0.5) * nB1.w, QUAY_Y + 0.4, nB1.topY - 0.1, nB1.zf + 0.1, w, col, 6, 0.65, 0.5);
  }
  [[0.404, 1.0, 0], [0.424, 0.66, -0.16], [0.445, 1.0, 0], [0.462, 0.62, 0.18]].forEach(([sy, sc, off]) => {
    hBar(nB1.cx + off * nB1.w, screenYWorldY(sy, nB1.zf + 0.1), nB1.zf + 0.11, nB1.w * sc, L_COOL, 0.2);
  });
  wStrip(nB1.cx, QUAY_Y + 0.3, screenYWorldY(0.43, nB1.zf), nB1.zf + 0.13, 0.42, L_WARM, 4, 0.7, 0.4);
  for (const [sxTip, syTip] of [[0.762, 0.358], [0.772, 0.360]]) {
    const yTip = screenYWorldY(syTip, nB1.zf - 1.2);
    const wxTip = screenXWorldX(sxTip, yTip, nB1.zf - 1.2);
    wbox(concreteB, wxTip, (nB1.topY + yTip) / 2, nB1.zf - 1.2, 0.13, yTip - nB1.topY, 0.13, { color: CAP });
    wbox(lightB, wxTip, yTip, nB1.zf - 1.2, 0.3, 0.3, 0.3, { color: L_WHITE });
  }

  const nB2 = frame(0.775, 0.786, 0.386, -192.5, 6.5);
  fullBody('office', nB2, new THREE.Color(0x2a3e58), 1217, 0.68);
  heroRecord(nB2);
  wStrip(nB2.cx - nB2.w * 0.45, QUAY_Y + 0.3, nB2.topY, nB2.zf + 0.1, 0.18, L_WHITE, 6, 0.75, 0.4);
  wStrip(nB2.cx + nB2.w * 0.05, QUAY_Y + 0.6, nB2.topY - 0.2, nB2.zf + 0.1, 0.15, L_COOL, 5, 0.55, 0.5);
  wStrip(nB2.cx + nB2.w * 0.45, QUAY_Y + 0.3, nB2.topY, nB2.zf + 0.1, 0.18, L_WHITE, 6, 0.7, 0.45);
  [[0.396, 0.65], [0.415, 0.9], [0.436, 0.7], [0.455, 0.95]].forEach(([sy, sc], i) => {
    hBar(nB2.cx + nB2.w * 0.14, screenYWorldY(sy, nB2.zf + 0.1), nB2.zf + 0.11, nB2.w * sc, i % 2 ? L_WHITE : L_COOL, 0.2);
  });
  const yMast2 = screenYWorldY(0.356, nB2.zf - 1);
  const wxMast2 = screenXWorldX(0.7805, yMast2, nB2.zf - 1);
  wbox(concreteB, wxMast2, (nB2.topY + yMast2) / 2, nB2.zf - 1, 0.14, yMast2 - nB2.topY, 0.14, { color: CAP });
  wbox(lightB, wxMast2, yMast2, nB2.zf - 1, 0.32, 0.32, 0.32, { color: L_WHITE });

  const tC = frame(0.787, 0.799, 0.410, -198, 6.5);
  fullBody('dark', tC, shades[0], 1301, 0.62);
  const tCStep = frame(0.791, 0.798, 0.404, -198, 5.5);
  bodyBox('dark', tCStep, tC.topY - 0.05, tCStep.topY, shades[2], 1319, 0.62);
  wbox(concreteB, tCStep.cx, tCStep.topY, tCStep.cz, tCStep.w, 0.18, tCStep.depth, { color: CAP });
  recordBox(tC);
  heroRecord(tC);
  for (const fr of [0.18, 0.52, 0.86]) {
    wStrip(tC.cx + (fr - 0.5) * tC.w, QUAY_Y + 0.4, tC.topY - 0.3, tC.zf + 0.1, 0.15, L_WHITE, 5, 0.55, 0.5);
  }
  for (const sy of [0.426, 0.446]) {
    hBar(tC.cx - tC.w * 0.15, screenYWorldY(sy, tC.zf + 0.1), tC.zf + 0.1, tC.w * 0.5, L_COOL, 0.2);
  }

  // 6) Distinct right-side and left-side accents from reference
  const rLit = frame(0.87, 0.89, 0.435, -190, 7);
  fullBody('podium', rLit, new THREE.Color(0x34465c), 1409, 0.62);
  heroRecord(rLit);
  for (const fr of [0.12, 0.38, 0.64, 0.88]) {
    wStrip(rLit.cx + (fr - 0.5) * rLit.w, QUAY_Y + 0.3, rLit.topY - 0.3, rLit.zf + 0.1, 0.17, L_WHITE, 4, 0.55, 0.45);
  }
  for (const [sxS, syS] of [[0.873, 0.425], [0.887, 0.428]]) {
    const yS = screenYWorldY(syS, rLit.zf - 1);
    const wxS = screenXWorldX(sxS, yS, rLit.zf - 1);
    wbox(concreteB, wxS, (rLit.topY + yS) / 2, rLit.zf - 1, 0.14, yS - rLit.topY, 0.14, { color: CAP });
    wbox(lightB, wxS, yS, rLit.zf - 1, 0.3, 0.3, 0.3, { color: L_WARM });
  }

  const farRightF = frame(0.958, 0.972, 0.448, -192, 6.5);
  fullBody('podium', farRightF, shades[4], 1511, 0.64);
  heroRecord(farRightF);

  const leftBoxF = frame(0.192, 0.204, 0.405, -189, 6.5);
  fullBody('office', leftBoxF, shades[2], 1601, 0.7);
  heroRecord(leftBoxF);
  wStrip(leftBoxF.cx - leftBoxF.w * 0.44, QUAY_Y + 0.3, leftBoxF.topY - 0.2, leftBoxF.zf + 0.1, 0.24, L_WHITE, 5, 0.8, 0.35);
  hBar(leftBoxF.cx, leftBoxF.topY - 0.85, leftBoxF.zf + 0.09, leftBoxF.w * 0.9, L_COOL.clone().multiplyScalar(0.55), 0.42);

  const leftGreenF = frame(0.272, 0.284, 0.412, -190, 7);
  fullBody('dark', leftGreenF, new THREE.Color(0x223346), 1709, 0.62);
  heroRecord(leftGreenF);
  wStrip(leftGreenF.cx - leftGreenF.w * 0.12, screenYWorldY(0.432, leftGreenF.zf), leftGreenF.topY - 0.1, leftGreenF.zf + 0.11, 0.3, L_TEAL, 3, 0.8, 0.3);
  wStrip(leftGreenF.cx - leftGreenF.w * 0.34, QUAY_Y + 0.3, screenYWorldY(0.428, leftGreenF.zf), leftGreenF.zf + 0.11, 0.22, L_WARM, 4, 0.7, 0.4);
  wStrip(leftGreenF.cx + leftGreenF.w * 0.28, QUAY_Y + 1.2, leftGreenF.topY - 1.4, leftGreenF.zf + 0.1, 0.16, L_COOL, 4, 0.45, 0.45);

  const leftRowsF = frame(0.308, 0.326, 0.416, -194, 8);
  fullBody('office', leftRowsF, new THREE.Color(0x283d56), 1801, 0.62);
  heroRecord(leftRowsF);

  const leftBarF = frame(0.344, 0.355, 0.405, -192, 6.5);
  fullBody('dark', leftBarF, shades[3], 1907, 0.64);
  heroRecord(leftBarF);
  hBar(leftBarF.cx, leftBarF.topY - 0.25, leftBarF.zf + 0.09, leftBarF.w * 0.88, L_WARM.clone().multiplyScalar(0.72), 0.22);

  // Explicit dense waterfront podiums in front of central cluster (y≈0.43–0.48)
  {
    const sxA = 0.542;
    const sxB = 0.624;
    const count = 6;
    for (let i = 0; i < count; i++) {
      const a = sxA + ((sxB - sxA) * i) / count;
      const b = sxA + ((sxB - sxA) * (i + 1)) / count - 0.0012;
      const zf = -188.2 - rnd() * 0.8;
      const topSy = 0.427 + rnd() * 0.016;
      const f = frame(a, b, topSy, zf, 5.5);
      fullBody('podium', f, shades[i % shades.length].clone().multiplyScalar(0.85), 2100 + i * 17, 0.6);
      for (let k = 0; k < 12; k++) {
        const wx = f.cx + (rnd() - 0.5) * f.w * 0.86;
        const wy = QUAY_Y + 0.5 + rnd() * (f.h - 0.9);
        wbox(lightB, wx, wy, f.zf + 0.08, 0.3 + rnd() * 0.32, 0.26, 0.12, {
          color: (rnd() < 0.58 ? L_WARM : L_WHITE).clone().multiplyScalar(0.65 + rnd() * 0.4),
        });
      }
    }
  }

  // Soft blue-grey industrial tanks near x≈0.515–0.535 seen behind receding spans
  for (const sxT of [0.515, 0.531]) {
    const topY = screenYWorldY(0.431, -191);
    const wx = screenXWorldX(sxT, topY, -193);
    const f = { cx: wx, w: 2.6, cz: -193, zf: -191, depth: 4, topY };
    wbox(concreteB, wx, (QUAY_Y + topY) / 2, -193, 2.6, topY - QUAY_Y, 4, { color: new THREE.Color(0x5f80a6) });
    wbox(concreteB, wx, topY + 0.2, -193, 2.1, 0.4, 3.4, { color: new THREE.Color(0x49688c) });
    recordBox(f);
  }

  // Low/mid filler buildings with 3D AABB collision checks and hero view protection
  const zoneMinTopSy = (sx) => {
    if (sx < 0.17) return 0.448;
    if (sx < 0.35) return 0.41;
    if (sx < 0.4) return 0.424;
    if (sx < 0.54) return 0.426;
    if (sx < 0.63) return 0.44;
    if (sx < 0.665) return 0.422;
    if (sx < 0.732) return 0.438;
    if (sx < 0.805) return 0.432;
    if (sx < 0.86) return 0.454;
    return 0.44;
  };

  const bandZs = [
    { zMin: -189.3, zMax: -187.6, dMin: 4.5, dMax: 6.5, target: 85 },
    { zMin: -203.0, zMax: -199.8, dMin: 6.5, dMax: 9.5, target: 85 },
    { zMin: -217.0, zMax: -212.5, dMin: 7.0, dMax: 10.0, target: 70 },
  ];
  const matKeys = ['office', 'dark', 'podium', 'office', 'dark', 'podium', 'band'];

  bandZs.forEach((band, bandIdx) => {
    let accepted = 0;
    for (let tries = 0; tries < band.target * 22 && accepted < band.target; tries++) {
      const zf = band.zMin + rnd() * (band.zMax - band.zMin);
      const depth = band.dMin + rnd() * (band.dMax - band.dMin);
      const swScreen = (bandIdx === 0 ? 0.014 + rnd() * 0.022 : 0.018 + rnd() * 0.028);
      const sxC = -0.03 + rnd() * 1.08;
      const sx0 = sxC - swScreen / 2;
      const sx1 = sxC + swScreen / 2;
      const minTop = zoneMinTopSy(sxC);
      const lowBias = bandIdx === 0 && rnd() < 0.55 ? 0.45 + rnd() * 0.018 : minTop;
      const topSy = Math.max(minTop, lowBias + (0.473 - lowBias) * Math.pow(rnd(), 0.85));
      const f = frame(sx0, sx1, topSy, zf, depth);

      const bAABB = { x0: f.cx - f.w / 2 - 0.2, x1: f.cx + f.w / 2 + 0.2, z0: f.zf - f.depth - 0.2, z1: f.zf + 0.2 };
      if (overlapsList(bAABB)) continue;

      let blocked = false;
      for (const h of heroes) {
        if (f.zf <= h.zBack - 0.3) continue; // strictly behind hero depth is fine
        if (sx1 > h.sx0 + 0.001 && sx0 < h.sx1 - 0.001) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const bKey = matKeys[Math.floor(rnd() * matKeys.length)];
      const tint = shades[Math.floor(rnd() * shades.length)].clone().multiplyScalar(0.85 + rnd() * 0.3);
      bodyBox(bKey, f, QUAY_Y, f.topY, tint, Math.floor(rnd() * 1e6) + bandIdx * 31, undefined);
      if (rnd() < 0.5) wbox(concreteB, f.cx, f.topY - 0.1, f.cz, f.w + 0.1, 0.22, f.depth + 0.1, { color: CAP });

      // Sparse, non-uniform crown accents on only a few buildings (never uniform frames everywhere)
      if (f.topY > screenYWorldY(0.432, zf) && rnd() < 0.16) {
        const side = rnd() < 0.5 ? -1 : 1;
        wbox(lightB, f.cx + side * f.w * 0.35, f.topY - 0.2, f.zf + 0.08, f.w * 0.28, 0.16, 0.12, {
          color: (rnd() < 0.6 ? L_COOL : L_WARM).clone().multiplyScalar(0.7),
        });
      }
      if (rnd() < 0.2) {
        wbox(lightB, f.cx - f.w * 0.45, f.topY - f.h * 0.3, f.zf + 0.08, 0.13, f.h * 0.6, 0.12, {
          color: L_COOL.clone().multiplyScalar(0.65),
        });
      }
      recordBox(f);
      accepted++;
    }
  });

  addTo(group, builders.office.mesh(createFacadeMaterial(9113, 0.34, 2.25, 'office')));
  addTo(group, builders.dark.mesh(createFacadeMaterial(4217, 0.28, 2.15, 'dark')));
  addTo(group, builders.band.mesh(createFacadeMaterial(7717, 0.48, 2.3, 'band')));
  addTo(group, builders.podium.mesh(createFacadeMaterial(3301, 0.62, 2.45, 'podium')));
  addTo(group, concreteB.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.02 })));
  addTo(group, lightB.mesh(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false })));
  addTo(group, redB.mesh(aviationMat));

  return { group, beacons };
}

export function createLandmarks({ manager } = {}) {
  void manager;
  const group = new THREE.Group();

  const aviationMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xff2c1c).multiplyScalar(1.55),
    toneMapped: false,
  });
  const aviationBase = aviationMat.color.clone();
  const mediumK = 0.88;
  aviationMat.color.copy(aviationBase).multiplyScalar(mediumK);

  const bridge = buildBridge(aviationMat);
  const city = buildCity(aviationMat, bridge.avoidWorld);
  bridge.group.updateMatrix();
  city.group.updateMatrix();
  group.add(bridge.group, city.group);

  group.updateMatrixWorld(true);
  const bridgeHaloPoints = bridge.beacons.map((b) => ({ ...b, position: b.position.clone().applyMatrix4(bridge.group.matrix) }));
  const cityCandidates = city.beacons
    .map((b) => ({ ...b, position: b.position.clone().applyMatrix4(city.group.matrix) }))
    .sort((a, b) => b.h - a.h);

  const refCam = new THREE.PerspectiveCamera(38, REF_ASPECT, 0.15, 650);
  refCam.position.set(0, 4, 23);
  refCam.lookAt(0, 4 - 0.0325 * 100, 23 - 0.9994710845 * 100);
  refCam.updateMatrixWorld();
  refCam.updateProjectionMatrix();
  const occluders = [];
  group.traverse((o) => {
    if (o.isMesh && !o.isInstancedMesh && o.material.isMeshStandardMaterial) occluders.push(o);
  });
  const raycaster = new THREE.Raycaster();
  const bridgeNdc = bridgeHaloPoints.map((b) => b.position.clone().project(refCam));
  const chosenCity = [];
  for (const c of cityCandidates) {
    if (chosenCity.length >= 6) break;
    const ndc = c.position.clone().project(refCam);
    if (bridgeNdc.some((b) => Math.hypot(b.x - ndc.x, b.y - ndc.y) < 0.045)) continue;
    if (chosenCity.some((p) => Math.hypot(p.ndc.x - ndc.x, p.ndc.y - ndc.y) < 0.016)) continue;
    const target = c.position.clone();
    target.y += 0.25;
    const dist = refCam.position.distanceTo(target);
    raycaster.set(refCam.position, target.clone().sub(refCam.position).normalize());
    raycaster.far = dist - 0.35;
    if (raycaster.intersectObjects(occluders, false).length) continue;
    chosenCity.push({ point: c, ndc });
  }
  const halos = createAviationHalos([...bridgeHaloPoints, ...chosenCity.map((c) => c.point)]);
  group.add(halos.mesh);

  return {
    group,
    update(delta = 0, elapsed = 0, reducedMotion = false) {
      if (reducedMotion) {
        aviationMat.color.copy(aviationBase).multiplyScalar(mediumK);
        halos.material.uniforms.uIntensity.value = mediumK;
        return;
      }
      const dt = Math.min(Math.max(delta || 0, 0), 0.05);
      bridge.placeCars(dt);
      const k = 0.88 + 0.14 * Math.sin((elapsed || 0) * 2.6);
      aviationMat.color.copy(aviationBase).multiplyScalar(k);
      halos.material.uniforms.uIntensity.value = k;
    },
    interactives: [],
  };
}
