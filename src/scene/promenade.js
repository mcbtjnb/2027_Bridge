import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { assetUrl } from '../config.js';

const UP = new THREE.Vector3(0, 1, 0);

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function xf(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz),
  );
}

function strutGeo(p0, p1, r0, r1 = r0, radialSegs = 6) {
  const dir = new THREE.Vector3().subVectors(p1, p0);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(r1, r0, len, radialSegs, 1, false);
  geo.translate(0, len / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
  geo.applyMatrix4(new THREE.Matrix4().compose(p0, q, new THREE.Vector3(1, 1, 1)));
  return geo;
}

function prepPart(geo, color, matrix) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  geo.dispose();
  if (matrix) g.applyMatrix4(matrix);
  if (!g.attributes.normal) g.computeVertexNormals();
  const count = g.attributes.position.count;
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  for (const name of Object.keys(g.attributes)) {
    if (!['position', 'normal', 'uv', 'color'].includes(name)) g.deleteAttribute(name);
  }
  g.morphAttributes = {};
  g.clearGroups();

  const c = new THREE.Color(color ?? 0xffffff);
  if (g.attributes.color) {
    const attr = g.attributes.color;
    for (let i = 0; i < count; i++) {
      attr.setXYZ(i, attr.getX(i) * c.r, attr.getY(i) * c.g, attr.getZ(i) * c.b);
    }
  } else {
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  return g;
}

function mergeParts(parts, extraMatrix) {
  return mergeGeometries(
    parts.map(({ geo, color, matrix }) => {
      const m = extraMatrix ? (matrix ? extraMatrix.clone().multiply(matrix) : extraMatrix) : matrix;
      return prepPart(geo, color, m);
    }),
    false,
  );
}

function mergePlain(geos) {
  const list = geos.map((src) => {
    const g = src.index ? src.toNonIndexed() : src.clone();
    src.dispose();
    for (const name of Object.keys(g.attributes)) {
      if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    }
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    g.clearGroups();
    return g;
  });
  return mergeGeometries(list, false);
}

function planarUV(geo, tileSize = 3) {
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const s = 1 / tileSize;
  const uv = geo.attributes.uv || new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.abs(nor.getX(i));
    const ny = Math.abs(nor.getY(i));
    const nz = Math.abs(nor.getZ(i));
    if (ny >= nx && ny >= nz) uv.setXY(i, x * s, z * s);
    else if (nx >= nz) uv.setXY(i, z * s, y * s);
    else uv.setXY(i, x * s, y * s);
  }
  geo.setAttribute('uv', uv);
  return geo;
}

function withRoughness(mat, key, expr) {
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `float roughnessFactor = ${expr};`,
    );
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

function createMoundGeometry({
  rx,
  rz,
  height,
  rim = 0.004,
  bottom = -0.04,
  skew = 0,
  segments = 26,
  rings = 3,
  rng,
  flat = false,
  irregularity = 1,
  topColor = 0xe0ecf6,
  edgeColor = 0xa4b9cc,
  bottomColor = 0x6e8194,
}) {
  const p1 = rng() * Math.PI * 2;
  const p2 = rng() * Math.PI * 2;
  const p3 = rng() * Math.PI * 2;
  const a3 = (0.2 + rng() * 0.1) * irregularity;
  const a5 = (0.11 + rng() * 0.08) * irregularity;
  const a7 = (0.05 + rng() * 0.06) * irregularity;
  const twist = (rng() - 0.5) * 0.24;
  const noiseSeed = rng() * 20;
  const top = new THREE.Color(topColor);
  const edge = new THREE.Color(edgeColor);
  const low = new THREE.Color(bottomColor);
  const tmp = new THREE.Color();

  const positions = [];
  const colors = [];
  const pushVert = (x, y, z, c) => {
    positions.push(x, y, z);
    colors.push(c.r, c.g, c.b);
  };

  const profileY = (lx, lz, f) => {
    if (flat) return rim;
    const dome = Math.pow(Math.max(0, 1 - f * f), 1.35);
    const wave = 0.82 + 0.32 * Math.sin(lx * 2.1 + noiseSeed) * Math.cos(lz * 2.4 - noiseSeed);
    const lump = 0.14 * f * (1 - f) * Math.sin(lx * 9.3 + noiseSeed * 3.1) * Math.cos(lz * 8.7 - noiseSeed * 1.7);
    return rim + height * (dome * wave + lump);
  };

  pushVert(0, profileY(0, 0, 0), 0, top);
  for (let r = 1; r <= rings; r++) {
    const f = r / rings;
    for (let j = 0; j < segments; j++) {
      const theta = (j / segments) * Math.PI * 2;
      const lobe = 1 + a3 * Math.sin(3 * theta + p1) + a5 * Math.sin(5 * theta + p2) + a7 * Math.cos(7 * theta + p3)
        + irregularity * (0.05 * Math.sin(11 * theta + p1 * 1.7) + 0.032 * Math.cos(17 * theta - p3 * 2.1));
      const ragged = 1 + (Math.sin(theta * 13 + p1 * 3.7) * 0.6 + Math.cos(theta * 21 - p2 * 2.3) * 0.4) * (flat ? 0.06 : 0.1) * f;
      const jitter = (r === rings || flat ? 1 : 1 + (rng() - 0.5) * 0.08) * ragged;
      const rr = f * lobe * jitter;
      const ang = theta + twist * (1 - f);
      const lx = Math.cos(ang) * rx * rr;
      const lz = Math.sin(ang) * rz * rr + skew * Math.cos(ang) * rx * rr;
      tmp.copy(top).lerp(edge, Math.pow(f, 1.4) * 0.85);
      const shade = flat ? 1 : 0.91 + rng() * 0.15;
      pushVert(lx, profileY(lx, lz, f), lz, tmp.multiplyScalar(shade));
    }
  }
  const rimStart = 1 + (rings - 1) * segments;
  for (let j = 0; j < segments; j++) {
    const src = (rimStart + j) * 3;
    pushVert(positions[src], bottom, positions[src + 2], low);
  }

  const indices = [];
  for (let j = 0; j < segments; j++) {
    const jn = (j + 1) % segments;
    indices.push(0, 1 + jn, 1 + j);
  }
  for (let r = 2; r <= rings; r++) {
    const prev = 1 + (r - 2) * segments;
    const cur = 1 + (r - 1) * segments;
    for (let j = 0; j < segments; j++) {
      const jn = (j + 1) % segments;
      const a = prev + j;
      const an = prev + jn;
      const b = cur + j;
      const bn = cur + jn;
      indices.push(a, an, bn, a, bn, b);
    }
  }
  const botStart = 1 + rings * segments;
  for (let j = 0; j < segments; j++) {
    const jn = (j + 1) % segments;
    const p = rimStart + j;
    const pn = rimStart + jn;
    const q = botStart + j;
    const qn = botStart + jn;
    indices.push(p, pn, qn, p, qn, q);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function taperedBranchGeometry(points, r0, r1, tubularSegs = 14, radialSegs = 6) {
  const curve = new THREE.CatmullRomCurve3(points);
  const frames = curve.computeFrenetFrames(tubularSegs, false);
  const positions = [];
  const indices = [];
  const pt = new THREE.Vector3();
  for (let i = 0; i <= tubularSegs; i++) {
    const t = i / tubularSegs;
    curve.getPointAt(t, pt);
    const r = r1 + (r0 - r1) * Math.pow(1 - t, 0.9);
    const n = frames.normals[i];
    const b = frames.binormals[i];
    for (let j = 0; j <= radialSegs; j++) {
      const a = (j / radialSegs) * Math.PI * 2;
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      positions.push(
        pt.x + r * (cs * n.x + sn * b.x),
        pt.y + r * (cs * n.y + sn * b.y),
        pt.z + r * (cs * n.z + sn * b.z),
      );
    }
  }
  const ring = radialSegs + 1;
  for (let i = 0; i < tubularSegs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * ring + j;
      const b = (i + 1) * ring + j;
      const c = (i + 1) * ring + j + 1;
      const d = i * ring + j + 1;
      indices.push(a, d, b, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return { geo, curve };
}

function createLeafGeometry() {
  const outline = [
    [0, 0.55, 0.06],
    [0.24, 0.2, -0.03],
    [0.2, -0.15, -0.04],
    [0, -0.5, 0.04],
    [-0.2, -0.15, -0.04],
    [-0.24, 0.2, -0.03],
  ];
  const positions = [];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    positions.push(0, 0.05, 0.06, a[0], a[1], a[2], b[0], b[1], b[2]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

function chainLinkSegments(x0, x1, y0, y1, z, slope = 1.3, pitch = 0.12) {
  const out = [];
  for (const sign of [1, -1]) {
    const m = sign * slope;
    const corners = [y0 - m * x0, y0 - m * x1, y1 - m * x0, y1 - m * x1];
    const cMin = Math.min(...corners);
    const cMax = Math.max(...corners);
    for (let c = cMin; c <= cMax; c += pitch) {
      const xA = (y0 - c) / m;
      const xB = (y1 - c) / m;
      const xa = Math.max(x0, Math.min(xA, xB));
      const xb = Math.min(x1, Math.max(xA, xB));
      if (xb - xa > 0.02) {
        const zz = z + sign * 0.003;
        out.push(xa, m * xa + c, zz, xb, m * xb + c, zz);
      }
    }
  }
  return out;
}

function sstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function makeValueNoise(seed) {
  const rand = createRng(seed);
  const grid = new Float32Array(512 * 512);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  const noise = (x, z) => {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx);
    const uz = fz * fz * (3 - 2 * fz);
    const r0 = (ix & 511) * 512;
    const r1 = ((ix + 1) & 511) * 512;
    const j0 = iz & 511;
    const j1 = (iz + 1) & 511;
    const a = grid[r0 + j0] + (grid[r1 + j0] - grid[r0 + j0]) * ux;
    const b = grid[r0 + j1] + (grid[r1 + j1] - grid[r0 + j1]) * ux;
    return a + (b - a) * uz;
  };
  const fbm = (x, z, oct) => {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    for (let i = 0; i < oct; i++) {
      sum += noise(x, z) * amp;
      norm += amp;
      amp *= 0.5;
      x = x * 2.03 + 19.1;
      z = z * 2.03 - 7.7;
    }
    return sum / norm;
  };
  return { noise, fbm };
}

function createSnowFields(group, puddles) {
  const W = 1024;
  const H = 512;
  const n1 = makeValueNoise(41027);
  const n2 = makeValueNoise(91873);
  const srng = createRng(202703);
  const gauss = (v) => Math.exp(-v * v);

  const fieldBias = (x, z) => {
    const laneC = -0.5 + Math.sin(z * 0.15 + 0.3);
    const lane = gauss((x - laneC) / 3.4);
    const diag = gauss((x + 0.52 * z + 2.6) / 2.3) * gauss((z + 1.0) / 7.0);
    const carRing = gauss((Math.hypot(x - 6.4, z - 7.6) - 5.2) / 2.4);
    const benchZone = gauss((x - 3.2) / 4.2) * gauss((z + 3.8) / 3.6);
    const railDrift = gauss((z + 10.2) / 0.85) * (0.5 + 0.5 * n1.noise(x * 0.6, 3.7));
    return -0.08 - 0.11 * lane - 0.08 * diag + 0.09 * carRing + 0.085 * benchZone + 0.065 * sstep(0.5, 8.0, x) + 0.065 * railDrift;
  };

  const maskAt = (x, z) => {
    let m = sstep(-11.15, -10.95, z) * sstep(20, 18.4, Math.abs(x)) * sstep(15.9, 14.7, z);
    if (m <= 0) return 0;
    for (let i = 0; i < puddles.length; i++) {
      const [px, pz, prx, prz, rot] = puddles[i];
      if (Math.abs(x - px) > prx * 1.6 || Math.abs(z - pz) > prz * 1.6) continue;
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const dx = x - px;
      const dz = z - pz;
      const q = Math.hypot((dx * c - dz * s) / (prx * 1.04), (dx * s + dz * c) / (prz * 1.04));
      m *= sstep(0.96, 1.2, q);
    }
    return m;
  };

  const fieldNoise = (x, z, micro) => {
    const u = x * 0.9 + z * 0.43;
    const v = -x * 0.43 + z * 0.9;
    const drift = n1.fbm(u * 0.22, v * 0.62, 4);
    const breakup = n2.fbm(x * 1.1 + 17.3, z * 1.1 - 9.1, 3);
    const grain = micro ? (n2.noise(x * 5.6, z * 5.6) - 0.5) * 0.11 : 0;
    return { value: drift * 0.62 + breakup * 0.38 + grain, drift };
  };

  const snowCover = (x, z) => {
    const { value } = fieldNoise(x, z, false);
    const thr = 0.5 - fieldBias(x, z);
    return sstep(thr - 0.04, thr + 0.05, value) * maskAt(x, z);
  };

  const snowHeight = (x, z) => {
    const { drift } = fieldNoise(x, z, false);
    const cover = snowCover(x, z);
    const relief = (n2.fbm(x * 1.65 + 4.1, z * 1.65 - 7.2, 2) - 0.5) * 0.035 * cover;
    const bank = 0.065 * gauss((z + 10.2) / 1.05)
      + 0.035 * gauss((x - 3.2) / 4.2) * gauss((z + 3.8) / 3.6);
    return 0.002 + cover * (0.03 + 0.105 * drift + bank) + relief;
  };

  const footprints = [];
  const addTrail = (pointAt, steps) => {
    for (let i = 0; i < steps; i++) {
      const p0 = pointAt(i / steps);
      const p1 = pointAt((i + 1) / steps);
      const dx = p1[0] - p0[0];
      const dz = p1[1] - p0[1];
      const len = Math.hypot(dx, dz) || 1;
      const dirX = dx / len;
      const dirZ = dz / len;
      const side = i % 2 === 0 ? -1 : 1;
      footprints.push({
        x: p0[0] - dirZ * side * 0.11,
        z: p0[1] + dirX * side * 0.11,
        dx: dirX,
        dz: dirZ,
        s: 0.55 + srng() * 0.4,
      });
    }
  };
  addTrail((t) => [-1.6 - 2.7 * t + Math.sin(t * Math.PI) * 0.7, 13.2 - 16.6 * t], 27);
  addTrail((t) => [0.9 + 1.1 * t + Math.sin(t * Math.PI) * 0.5, 11.5 - 13.4 * t], 22);
  addTrail((t) => [-12.5 + 22 * t, -9.2 + 0.3 * t + Math.sin(t * Math.PI * 2) * 0.35], 35);
  addTrail((t) => {
    const a = -2.5 + t * 3.1;
    return [6.4 + Math.cos(a) * 4.75, 7.6 + Math.sin(a) * 4.75];
  }, 24);

  const footprintDepth = (x, z) => {
    let depth = 0;
    for (const fp of footprints) {
      const rx = x - fp.x;
      const rz = z - fp.z;
      if (Math.abs(rx) > 0.25 || Math.abs(rz) > 0.25) continue;
      const u = rx * fp.dx + rz * fp.dz;
      const v = rx * -fp.dz + rz * fp.dx;
      const r = Math.hypot(u / 0.14, v / 0.065);
      if (r < 1.15) depth = Math.max(depth, (1 - sstep(0.3, 1.15, r)) * 0.035 * fp.s);
    }
    return depth;
  };

  const specks = [];
  for (let i = 0; i < 2800; i++) {
    const big = srng() < 0.14;
    specks.push({
      x: -20 + srng() * 40,
      z: -11 + srng() * 26.5,
      r: big ? 0.05 + srng() * 0.09 : 0.014 + srng() * 0.022,
      big,
    });
  }

  const bands = [
    { x0: -20, z0: -11.1, w: 40, d: 9 },
    { x0: -20, z0: -2.1, w: 40, d: 9 },
    { x0: -20, z0: 6.9, w: 40, d: 9 },
  ];
  const GW = 257;
  const GH = 129;

  for (const { x0, z0, w, d } of bands) {
    const biasGrid = new Float32Array(GW * GH);
    const maskGrid = new Float32Array(GW * GH);
    for (let iy = 0; iy < GH; iy++) {
      const z = z0 + (iy / (GH - 1)) * d;
      for (let ix = 0; ix < GW; ix++) {
        const x = x0 + (ix / (GW - 1)) * w;
        const k = iy * GW + ix;
        biasGrid[k] = fieldBias(x, z);
        maskGrid[k] = maskAt(x, z);
      }
    }
    const sampleGrid = (g, px, py) => {
      const gx = Math.min(GW - 1.001, Math.max(0, ((px + 0.5) * (GW - 1)) / W));
      const gy = Math.min(GH - 1.001, Math.max(0, ((py + 0.5) * (GH - 1)) / H));
      const ix = gx | 0;
      const iy = gy | 0;
      const fx = gx - ix;
      const fy = gy - iy;
      const a = g[iy * GW + ix];
      const b = g[iy * GW + ix + 1];
      const c = g[(iy + 1) * GW + ix];
      const e = g[(iy + 1) * GW + ix + 1];
      return (a + (b - a) * fx) * (1 - fy) + (c + (e - c) * fx) * fy;
    };

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const img = ctx?.createImageData(W, H) || null;
    const data = img?.data || new Uint8ClampedArray(W * H * 4);

    for (let py = 0; py < H; py++) {
      const z = z0 + ((py + 0.5) / H) * d;
      for (let px = 0; px < W; px++) {
        const x = x0 + ((px + 0.5) / W) * w;
        const idx = (py * W + px) * 4;
        const mask = sampleGrid(maskGrid, px, py);
        if (mask < 0.004) {
          data[idx] = 214;
          data[idx + 1] = 226;
          data[idx + 2] = 238;
          data[idx + 3] = 0;
          continue;
        }
        const { value, drift } = fieldNoise(x, z, true);
        const thr = 0.5 - sampleGrid(biasGrid, px, py);
        const alpha = sstep(thr - 0.08, thr + 0.08, value) * mask;
        const wet = 1 - sstep(0.2, 0.9, alpha);
        const tone = 0.94 + (drift - 0.5) * 0.22 + (n2.noise(x * 13, z * 13) - 0.5) * 0.05;
        data[idx] = Math.min(255, (188 - wet * 24) * tone);
        data[idx + 1] = Math.min(255, (203 - wet * 22) * tone);
        data[idx + 2] = Math.min(255, (218 - wet * 18) * tone);
        data[idx + 3] = Math.round(alpha * 255);
      }
    }

    for (const fp of footprints) {
      if (fp.x < x0 - 0.3 || fp.x > x0 + w + 0.3 || fp.z < z0 - 0.3 || fp.z > z0 + d + 0.3) continue;
      const perpX = -fp.dz;
      const perpZ = fp.dx;
      const toPx = (x) => ((x - x0) / w) * W;
      const toPy = (z) => ((z - z0) / d) * H;
      const xMin = Math.max(0, Math.floor(toPx(fp.x - 0.2)));
      const xMax = Math.min(W - 1, Math.ceil(toPx(fp.x + 0.2)));
      const yMin = Math.max(0, Math.floor(toPy(fp.z - 0.2)));
      const yMax = Math.min(H - 1, Math.ceil(toPy(fp.z + 0.2)));
      for (let py = yMin; py <= yMax; py++) {
        const z = z0 + ((py + 0.5) / H) * d;
        for (let px = xMin; px <= xMax; px++) {
          const x = x0 + ((px + 0.5) / W) * w;
          const rx = x - fp.x;
          const rz = z - fp.z;
          const u = rx * fp.dx + rz * fp.dz;
          const v = rx * perpX + rz * perpZ;
          const hw = u < 0 ? 0.042 : 0.052;
          const r = Math.hypot(u / 0.125, v / hw) + (n2.noise(x * 28, z * 28) - 0.5) * 0.24;
          const im = (1 - sstep(0.5, 1.15, r)) * fp.s;
          if (im < 0.01) continue;
          const idx = (py * W + px) * 4;
          const k = im * 0.7;
          data[idx] += (52 - data[idx]) * k;
          data[idx + 1] += (66 - data[idx + 1]) * k;
          data[idx + 2] += (84 - data[idx + 2]) * k;
          data[idx + 3] *= 1 - im * 0.45;
        }
      }
    }

    for (const sp of specks) {
      if (sp.x < x0 || sp.x > x0 + w || sp.z < z0 || sp.z > z0 + d) continue;
      const toPx = (x) => ((x - x0) / w) * W;
      const toPy = (z) => ((z - z0) / d) * H;
      const reach = sp.r * 1.4;
      const xMin = Math.max(0, Math.floor(toPx(sp.x - reach)));
      const xMax = Math.min(W - 1, Math.ceil(toPx(sp.x + reach)));
      const yMin = Math.max(0, Math.floor(toPy(sp.z - reach)));
      const yMax = Math.min(H - 1, Math.ceil(toPy(sp.z + reach)));
      for (let py = yMin; py <= yMax; py++) {
        const z = z0 + ((py + 0.5) / H) * d;
        for (let px = xMin; px <= xMax; px++) {
          const x = x0 + ((px + 0.5) / W) * w;
          const dist = Math.hypot(x - sp.x, z - sp.z) / sp.r;
          if (dist > 1.3) continue;
          const idx = (py * W + px) * 4;
          if (data[idx + 3] < 60) continue;
          const s = (1 - sstep(0.2, 1.3, dist)) * (sp.big ? 0.5 : 0.78);
          const tr = sp.big ? 88 : 38;
          const tg = sp.big ? 102 : 47;
          const tb = sp.big ? 118 : 58;
          data[idx] += (tr - data[idx]) * s;
          data[idx + 1] += (tg - data[idx + 1]) * s;
          data[idx + 2] += (tb - data[idx + 2]) * s;
          if (sp.big) data[idx + 3] *= 1 - s * 0.25;
        }
      }
    }

    if (ctx) ctx.putImageData(img, 0, 0);
    const tex = ctx ? new THREE.CanvasTexture(canvas) : null;
    if (tex) {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
    }

    const geo = new THREE.PlaneGeometry(w, d, 180, 42).rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = x0 + pos.getX(i) + w / 2;
      const z = z0 + pos.getZ(i) + d / 2;
      pos.setY(i, Math.max(0.001, snowHeight(x, z) - footprintDepth(x, z)));
    }
    geo.computeVertexNormals();
    geo.translate(x0 + w / 2, 0, z0 + d / 2);

    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      bumpMap: tex,
      bumpScale: 0.012,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.3,
      transparent: true,
      alphaTest: 0.04,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'wind-snow-field';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    const coverage = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) coverage[i] = snowCover(pos.getX(i), pos.getZ(i));
    const edgePositions = [];
    const edgeColors = [];
    const edgeIndices = [];
    const topColor = new THREE.Color(0xb9cad8);
    const bottomColor = new THREE.Color(0x62717f);
    const pushEdgeVertex = (x, y, z, color) => {
      edgePositions.push(x, y, z);
      edgeColors.push(color.r, color.g, color.b);
    };
    const addSnowEdge = (a, b) => {
      if ((coverage[a] >= 0.18) === (coverage[b] >= 0.18)) return;
      const ha = pos.getY(a);
      const hb = pos.getY(b);
      if (Math.max(ha, hb) < 0.035) return;
      const ax = pos.getX(a);
      const az = pos.getZ(a);
      const bx = pos.getX(b);
      const bz = pos.getZ(b);
      const base = edgePositions.length / 3;
      pushEdgeVertex(ax, ha, az, topColor);
      pushEdgeVertex(bx, hb, bz, topColor);
      pushEdgeVertex(bx, 0.001, bz, bottomColor);
      pushEdgeVertex(ax, 0.001, az, bottomColor);
      edgeIndices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    };
    const rowSize = 181;
    for (let row = 0; row <= 42; row++) {
      for (let col = 0; col <= 180; col++) {
        const i = row * rowSize + col;
        if (col < 180) addSnowEdge(i, i + 1);
        if (row < 42) addSnowEdge(i, i + rowSize);
      }
    }
    if (edgeIndices.length) {
      const edgeGeo = new THREE.BufferGeometry();
      edgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3));
      edgeGeo.setAttribute('color', new THREE.Float32BufferAttribute(edgeColors, 3));
      edgeGeo.setIndex(edgeIndices);
      edgeGeo.computeVertexNormals();
      const edgeMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.98,
        metalness: 0,
        side: THREE.DoubleSide,
      });
      const edgeMesh = new THREE.Mesh(edgeGeo, edgeMat);
      edgeMesh.name = 'wind-snow-edge';
      edgeMesh.receiveShadow = true;
      group.add(edgeMesh);
    }
  }
}

function createLightBoxGeometries(x0, y0, z0, length = 1.34, bendX = 0.24) {
  const curve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(x0, y0, z0),
    new THREE.Vector3(x0, y0 + length, z0),
    new THREE.Vector3(x0 + bendX, y0 + length, z0),
  );
  const rect = (hw, hh) => {
    const s = new THREE.Shape();
    s.moveTo(-hw, -hh);
    s.lineTo(hw, -hh);
    s.lineTo(hw, hh);
    s.lineTo(-hw, hh);
    s.closePath();
    return s;
  };
  const housing = new THREE.ExtrudeGeometry(rect(0.065, 0.12), { steps: 24, bevelEnabled: false, extrudePath: curve });
  const lens = new THREE.ExtrudeGeometry(rect(0.006, 0.098), { steps: 24, bevelEnabled: false, extrudePath: curve });
  lens.translate(0, 0, 0.068);
  return { housing, lens };
}

export function createPromenade({ manager } = {}) {
  const group = new THREE.Group();
  group.name = 'promenade';
  const rng = createRng(20271227);
  const loader = new THREE.TextureLoader(manager);

  const loadTex = (url, srgb, rx = 1, ry = 1) => {
    const tex = loader.load(url);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(rx, ry);
    tex.anisotropy = 8;
    return tex;
  };

  const aggColor = loadTex(assetUrl('textures/aggregate-color.webp'), true);
  const aggNormal = loadTex(assetUrl('textures/aggregate-normal.webp'), false);
  const aggRough = loadTex(assetUrl('textures/aggregate-roughness.webp'), false);
  const oakColor = loadTex(assetUrl('textures/oak-color.webp'), true);
  const oakNormal = loadTex(assetUrl('textures/oak-normal.webp'), false);
  const oakRough = loadTex(assetUrl('textures/oak-roughness.webp'), false);
  const metalNormal = loadTex(assetUrl('textures/aged-metal-normal.webp'), false, 2, 2);
  const metalRough = loadTex(assetUrl('textures/aged-metal-roughness.webp'), false, 2, 2);

  const groundMat = new THREE.MeshPhysicalMaterial({
    map: aggColor,
    normalMap: aggNormal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughnessMap: aggRough,
    roughness: 0.93,
    metalness: 0,
    specularIntensity: 0.22,
    color: 0x6f7f91,
  });
  groundMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGroundWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvGroundWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vGroundWorld;
float groundHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float groundNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(groundHash(i), groundHash(i + vec2(1.0, 0.0)), f.x), mix(groundHash(i + vec2(0.0, 1.0)), groundHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float dampMacro = groundNoise(vGroundWorld.xz * 0.21) * 0.6 + groundNoise(vGroundWorld.xz * 0.73 + 17.3) * 0.4;
diffuseColor.rgb *= mix(0.84, 1.12, dampMacro);`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = clamp(0.925 + (texture2D(roughnessMap, vRoughnessMapUv).g - 0.6) * 1.5 + (dampMacro - 0.5) * 0.04, 0.88, 0.97);`);
  };
  groundMat.customProgramCacheKey = () => 'prom-ground';
  const groundGeo = planarUV(new THREE.PlaneGeometry(90, 33.5).rotateX(-Math.PI / 2));
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.position.set(0, 0, 5.25);
  ground.receiveShadow = true;
  group.add(ground);

  const aggregateDetail = { map: aggColor, normalMap: aggNormal, roughnessMap: aggRough, metalness: 0, specularIntensity: 0.2, roughness: 0.92 };
  const quayMat = withRoughness(
    new THREE.MeshPhysicalMaterial({ ...aggregateDetail, color: 0x667384, normalScale: new THREE.Vector2(0.65, 0.65) }),
    'prom-quay',
    'clamp(0.92 + (texture2D(roughnessMap, vRoughnessMapUv).g - 0.6) * 1.4, 0.88, 0.96)',
  );
  const quayParts = [
    new THREE.BoxGeometry(90, 0.14, 0.36).applyMatrix4(xf(0, 0.01, -11.34)),
    new THREE.BoxGeometry(90, 2.64, 0.34).applyMatrix4(xf(0, -1.32, -11.35)),
  ];
  const quayMesh = new THREE.Mesh(planarUV(mergePlain(quayParts)), quayMat);
  quayMesh.receiveShadow = true;
  quayMesh.castShadow = true;
  group.add(quayMesh);

  const snowParts = [];
  const metalParts = [];
  const addSnow = (params, matrix) => {
    snowParts.push({ geo: createMoundGeometry({ rng, ...params }), color: 0xffffff, matrix });
  };
  const addMetal = (geo, color, matrix) => {
    metalParts.push({ geo, color, matrix });
  };

  const railingMat = withRoughness(
    new THREE.MeshPhysicalMaterial({
      color: 0xd5e0ec,
      roughness: 0.56,
      metalness: 0,
      specularIntensity: 0.45,
      roughnessMap: metalRough,
      normalMap: metalNormal,
      normalScale: new THREE.Vector2(0.25, 0.25),
    }),
    'prom-railing',
    'clamp(0.56 + (texture2D(roughnessMap, vRoughnessMapUv).g - 0.354) * 0.6, 0.48, 0.64)',
  );
  const railZ = -11;
  const railY = (y) => y * 1.23;
  const postGeo = mergePlain([
    new THREE.BoxGeometry(0.16, railY(1.88), 0.16).applyMatrix4(xf(0, railY(0.94), 0)),
    new THREE.BoxGeometry(0.28, 0.04, 0.28).applyMatrix4(xf(0, 0.02, 0)),
    new THREE.BoxGeometry(0.2, 0.06, 0.2).applyMatrix4(xf(0, railY(1.91), 0)),
  ]);
  const postMesh = new THREE.InstancedMesh(postGeo, railingMat, 21);
  for (let i = 0; i < 21; i++) {
    const x = -40 + i * 4;
    postMesh.setMatrixAt(i, xf(x, 0, railZ));
    if (i % 5 < 3) {
      addSnow(
        { rx: 0.09, rz: 0.09, height: 0.012, rim: 0.0015, bottom: -0.012, irregularity: 0.6, segments: 12, rings: 2 },
        xf(x, railY(1.94), railZ),
      );
    }
  }
  postMesh.castShadow = true;
  postMesh.receiveShadow = true;
  group.add(postMesh);

  const picketGeo = new THREE.CylinderGeometry(0.02, 0.02, railY(1.75), 8);
  const picketsPerBay = 20;
  const picketMesh = new THREE.InstancedMesh(picketGeo, railingMat, picketsPerBay * 20);
  let pi = 0;
  for (let bay = 0; bay < 20; bay++) {
    const bx = -40 + bay * 4;
    for (let k = 0; k < picketsPerBay; k++) {
      const x = bx + 0.14 + (k / (picketsPerBay - 1)) * 3.72;
      picketMesh.setMatrixAt(pi++, xf(x, railY(1.055), railZ));
    }
  }
  picketMesh.castShadow = true;
  picketMesh.receiveShadow = true;
  group.add(picketMesh);

  const railsGeo = mergePlain([
    new THREE.BoxGeometry(80.2, 0.09, 0.135).applyMatrix4(xf(0, railY(1.96), railZ)),
    new THREE.BoxGeometry(80, 0.065, 0.07).applyMatrix4(xf(0, 0.165, railZ)),
  ]);
  const railsMesh = new THREE.Mesh(railsGeo, railingMat);
  railsMesh.castShadow = true;
  railsMesh.receiveShadow = true;
  group.add(railsMesh);

  for (let s = 0; s < 12; s++) {
    const x = -32 + s * 5.8 + (rng() - 0.5) * 1.6;
    addSnow(
      { rx: 1.3 + rng() * 0.9, rz: 0.28 + rng() * 0.14, height: 0.024 + rng() * 0.024, rim: 0.003, bottom: -0.03, skew: (rng() - 0.5) * 0.2, irregularity: 0.45, segments: 32, rings: 3 },
      xf(x, 0.005 + s * 0.001, -10.58 + (rng() - 0.5) * 0.22),
    );
  }
  for (let s = 0; s < 24; s++) {
    if (rng() < 0.2) continue;
    const x = -38 + s * 3.25 + (rng() - 0.5) * 0.7;
    addSnow(
      { rx: 0.6 + rng() * 0.5, rz: 0.03, height: 0.007 + rng() * 0.007, rim: 0.0015, bottom: -0.01, irregularity: 0.5, segments: 18, rings: 2 },
      xf(x, railY(2.0), railZ),
    );
  }

  const puddles = [
    [0.6, -9.4, 1.35, 0.85, 0.4],
    [7.2, -6.2, 1.5, 0.95, -0.3],
    [10.6, -8.2, 1.65, 1.05, 0.2],
    [12.2, -4.6, 1.15, 0.7, 0.7],
    [-2.4, -8.6, 1.1, 0.7, -0.5],
    [-4.8, -3.5, 1.4, 0.9, 0.3],
    [1.4, -1.0, 1.25, 0.8, 0.9],
    [-1.6, 4.2, 1.6, 1.0, -0.2],
    [5.8, 3.2, 1.3, 0.85, 0.5],
    [-11.8, -9.2, 1.45, 0.9, -0.4],
  ];
  const puddleParts = [];
  puddles.forEach(([x, z, rx, rz, rot], i) => {
    puddleParts.push({
      geo: createMoundGeometry({ rx: rx * 0.8, rz: rz * 0.8, height: 0, rim: 0, bottom: -0.03, skew: 0.2, segments: 30, rings: 2, rng, flat: true, topColor: 0xe4edf6, edgeColor: 0x5d6d7e, bottomColor: 0x5d6d7e }),
      color: 0xffffff,
      matrix: xf(x, 0.004 + i * 0.0012, z, 0, rot, 0),
    });
  });
  const puddleMat = new THREE.MeshPhysicalMaterial({
    color: 0x060c14,
    vertexColors: true,
    roughness: 0.12,
    metalness: 0,
    reflectivity: 0.35,
    specularIntensity: 0.8,
    clearcoat: 0.9,
    clearcoatRoughness: 0.06,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const puddleMesh = new THREE.Mesh(mergeParts(puddleParts), puddleMat);
  puddleMesh.receiveShadow = true;
  puddleMesh.renderOrder = 1;
  group.add(puddleMesh);

  createSnowFields(group, puddles);

  const benchCenter = new THREE.Vector3(2.2, 0, -3);
  const benchM = xf(benchCenter.x, benchCenter.y, benchCenter.z);
  const woodMat = withRoughness(
    new THREE.MeshPhysicalMaterial({
      map: oakColor,
      normalMap: oakNormal,
      normalScale: new THREE.Vector2(0.48, 0.48),
      roughnessMap: oakRough,
      roughness: 0.86,
      metalness: 0,
      specularIntensity: 0.2,
      color: new THREE.Color().setRGB(3.2, 1.5, 0.62),
    }),
    'prom-oak',
    'clamp(0.86 + (texture2D(roughnessMap, vRoughnessMapUv).g - 0.544) * 1.2, 0.78, 0.95)',
  );
  const boardGeo = (w, h, d, su, sv, matrix) => {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
    return g.applyMatrix4(matrix);
  };
  const tilt = 0.17;
  const benchWidth = 3.8;
  const seatY = 0.8;
  const backY = 1.38;
  const backHeight = 0.7;
  const legTop = 1.7;
  const backBoard = boardGeo(benchWidth, backHeight, 0.065, 10, 1.3, benchM.clone().multiply(xf(0, backY, 0.3, tilt, 0, 0)));
  const seatBoard = boardGeo(benchWidth, 0.065, 0.62, 10, 1.48, benchM.clone().multiply(xf(0, seatY - 0.0325, -0.05)));
  const woodMesh = new THREE.Mesh(mergePlain([backBoard, seatBoard]), woodMat);
  woodMesh.castShadow = true;
  woodMesh.receiveShadow = true;
  group.add(woodMesh);

  for (let s = 0; s < 8; s++) {
    const lx = -1.75 + s * 0.5 + (rng() - 0.5) * 0.22;
    const lz = -0.22 + rng() * 0.36;
    addSnow(
      { rx: 0.2 + rng() * 0.18, rz: 0.08 + rng() * 0.07, height: 0.006 + rng() * 0.006, rim: 0.001, bottom: -0.01, irregularity: 0.55, segments: 20, rings: 2 },
      benchM.clone().multiply(xf(lx, seatY + 0.002, lz, 0, (rng() - 0.5) * 0.4, 0)),
    );
  }

  const topY = backY + Math.cos(tilt) * backHeight / 2;
  const topZ = 0.3 + Math.sin(tilt) * backHeight / 2;
  for (let s = 0; s < 4; s++) {
    const lx = -1.5 + s * 1.02 + (rng() - 0.5) * 0.3;
    addSnow(
      { rx: 0.25 + rng() * 0.15, rz: 0.018, height: 0.007, rim: 0.001, bottom: -0.008, irregularity: 0.5, segments: 14, rings: 2 },
      benchM.clone().multiply(xf(lx, topY, topZ, tilt, 0, 0)),
    );
  }

  const legShape = new THREE.Shape();
  legShape.moveTo(-0.34, 0);
  legShape.lineTo(0.47, 0);
  legShape.lineTo(0.47, legTop);
  legShape.lineTo(0.3, legTop);
  legShape.lineTo(0.28, seatY - 0.035);
  legShape.lineTo(-0.34, seatY - 0.035);
  legShape.closePath();
  const legGeo = new THREE.ExtrudeGeometry(legShape, { depth: 0.5, steps: 1, bevelEnabled: false });
  legGeo.rotateY(-Math.PI / 2);
  legGeo.translate(0.25, 0, 0);
  planarUV(legGeo, 1.5);
  const benchConcreteMat = withRoughness(
    new THREE.MeshPhysicalMaterial({ ...aggregateDetail, color: 0xa8b2be, normalScale: new THREE.Vector2(0.65, 0.65) }),
    'prom-bench-concrete',
    'clamp(0.93 + (texture2D(roughnessMap, vRoughnessMapUv).g - 0.6) * 1.4, 0.89, 0.97)',
  );
  const legMesh = new THREE.InstancedMesh(legGeo, benchConcreteMat, 2);
  [-1.48, 1.48].forEach((lx, i) => {
    legMesh.setMatrixAt(i, benchM.clone().multiply(xf(lx, 0, 0)));
    addSnow(
      { rx: 0.3, rz: 0.42, height: 0.026, rim: 0.003, bottom: -0.03, irregularity: 0.5, segments: 24, rings: 3 },
      benchM.clone().multiply(xf(lx, 0.004 + i * 0.002, 0.06)),
    );
  });
  legMesh.castShadow = true;
  legMesh.receiveShadow = true;
  group.add(legMesh);

  const lampMatColor = 0x1d2630;
  const lx0 = 12;
  const lz0 = -8.5;
  addMetal(new THREE.BoxGeometry(0.6, 0.06, 0.6), lampMatColor, xf(lx0, 0.03, lz0));
  addMetal(new THREE.BoxGeometry(0.46, 0.44, 0.46), lampMatColor, xf(lx0, 0.27, lz0));
  addMetal(new THREE.CylinderGeometry(0.13, 0.2, 0.12, 4).rotateY(Math.PI / 4), lampMatColor, xf(lx0, 0.52, lz0));
  addMetal(new THREE.CylinderGeometry(0.07, 0.13, 8.45, 12), lampMatColor, xf(lx0, 0.57 + 4.225, lz0));
  addMetal(new THREE.CylinderGeometry(0.1, 0.085, 0.12, 10), lampMatColor, xf(lx0, 9.03, lz0));
  addMetal(new THREE.CylinderGeometry(0.396, 0.24, 0.2, 4).rotateY(Math.PI / 4), lampMatColor, xf(lx0, 9.1, lz0));

  const glassBottomY = 9.2;
  const glassH = 0.95;
  const glassTopY = glassBottomY + glassH;
  const glassGeo = new THREE.CylinderGeometry(0.645, 0.39, glassH - 0.01, 4, 1, true).rotateY(Math.PI / 4);
  const lanternGlassMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xd8ecff).multiplyScalar(0.85),
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    toneMapped: false,
  });
  const glassMesh = new THREE.Mesh(glassGeo, lanternGlassMat);
  glassMesh.position.set(lx0, glassBottomY + glassH / 2, lz0);
  group.add(glassMesh);

  const cornerXY = [
    [1, 1], [-1, 1], [-1, -1], [1, -1],
  ];
  for (const [sx, sz] of cornerXY) {
    addMetal(
      strutGeo(
        new THREE.Vector3(lx0 + sx * 0.276, glassBottomY, lz0 + sz * 0.276),
        new THREE.Vector3(lx0 + sx * 0.456, glassTopY, lz0 + sz * 0.456),
        0.02,
        0.022,
        6,
      ),
      lampMatColor,
    );
  }
  const addSquareRim = (y, halfW, thick, h, matColor) => {
    addMetal(new THREE.BoxGeometry(halfW * 2, h, thick), matColor, xf(lx0, y, lz0 - halfW + thick / 2));
    addMetal(new THREE.BoxGeometry(halfW * 2, h, thick), matColor, xf(lx0, y, lz0 + halfW - thick / 2));
    addMetal(new THREE.BoxGeometry(thick, h, halfW * 2 - thick * 2), matColor, xf(lx0 - halfW + thick / 2, y, lz0));
    addMetal(new THREE.BoxGeometry(thick, h, halfW * 2 - thick * 2), matColor, xf(lx0 + halfW - thick / 2, y, lz0));
  };
  addSquareRim(glassBottomY + 0.015, 0.3, 0.04, 0.045, lampMatColor);
  addSquareRim(glassTopY - 0.01, 0.48, 0.045, 0.05, lampMatColor);
  addMetal(new THREE.CylinderGeometry(0.31, 0.75, 0.16, 4).rotateY(Math.PI / 4), lampMatColor, xf(lx0, glassTopY + 0.075, lz0));
  addMetal(new THREE.BoxGeometry(0.44, 0.04, 0.44), lampMatColor, xf(lx0, 10.32, lz0));
  addMetal(new THREE.CylinderGeometry(0.015, 0.045, 0.13, 8), lampMatColor, xf(lx0, 10.4, lz0));

  addSnow(
    { rx: 0.2, rz: 0.2, height: 0.035, rim: 0.006, bottom: -0.04, segments: 16, rings: 2 },
    xf(lx0, 10.34, lz0),
  );
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.3;
    addSnow(
      { rx: 0.3 + rng() * 0.1, rz: 0.22 + rng() * 0.08, height: 0.022 + rng() * 0.018, rim: 0.003, bottom: -0.025, irregularity: 0.5, segments: 18, rings: 2 },
      xf(lx0 + Math.cos(a) * 0.42, 0.006 + i * 0.001, lz0 + Math.sin(a) * 0.42),
    );
  }

  const mainLight = new THREE.PointLight(0xdceaff, 100, 26, 2);
  mainLight.position.set(lx0, 9.6, lz0);
  mainLight.castShadow = false;
  group.add(mainLight);

  const coreParts = [
    { geo: new THREE.BoxGeometry(0.3, 0.46, 0.3), color: 0xffffff, matrix: xf(lx0, 9.67, lz0) },
  ];

  const clx = -13.3;
  const clz = -10.5;
  addMetal(new THREE.BoxGeometry(0.28, 0.36, 0.28), 0x5f6d7d, xf(clx, 0.18, clz));
  addMetal(new THREE.CylinderGeometry(0.04, 0.056, 5.26, 12), 0x8a98a8, xf(clx, 3.0, clz));
  addMetal(new THREE.CylinderGeometry(0.05, 0.056, 0.12, 12), 0x5f6d7d, xf(clx, 5.62, clz));
  const { housing, lens } = createLightBoxGeometries(clx, 5.62, clz, 1.34, 0.24);
  addMetal(housing, 0x6c7a8a);
  addMetal(new THREE.BoxGeometry(0.25, 0.08, 0.17), 0x5f6d7d, xf(clx, 5.63, clz + 0.012));
  coreParts.push({ geo: lens, color: 0xffffff });

  const leftLight = new THREE.PointLight(0xd6e8ff, 8, 14, 2);
  leftLight.position.set(clx + 0.16, 6.3, clz + 0.38);
  leftLight.castShadow = false;
  group.add(leftLight);

  for (let i = 0; i < 3; i++) {
    const a = i * 2.1 + 0.4;
    addSnow(
      { rx: 0.24, rz: 0.2, height: 0.022 + rng() * 0.012, rim: 0.003, bottom: -0.025, irregularity: 0.5, segments: 16, rings: 2 },
      xf(clx + Math.cos(a) * 0.24, 0.005 + i * 0.001, clz + Math.sin(a) * 0.24),
    );
  }

  const lampCoreMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xeaf4ff).multiplyScalar(1.05),
    toneMapped: false,
  });
  const coreMesh = new THREE.Mesh(mergeParts(coreParts), lampCoreMat);
  group.add(coreMesh);

  const buildFence = (x0, x1, z, lineArrays) => {
    const len = x1 - x0;
    const cx = (x0 + x1) / 2;
    const bays = Math.max(1, Math.round(len / 3));
    for (let i = 0; i <= bays; i++) {
      const px = x0 + (i / bays) * len;
      addMetal(new THREE.CylinderGeometry(0.035, 0.035, 1.86, 8), 0x4a5664, xf(px, 0.93, z));
      addMetal(new THREE.CylinderGeometry(0.04, 0.04, 0.03, 8), 0x4a5664, xf(px, 1.875, z));
      addMetal(strutGeo(new THREE.Vector3(px, 1.8, z), new THREE.Vector3(px, 1.98, z - 0.14), 0.016, 0.014, 5), 0x4a5664);
      addSnow({ rx: 0.045, rz: 0.045, height: 0.014, rim: 0.0015, bottom: -0.012, irregularity: 0.6, segments: 10, rings: 2 }, xf(px, 1.89, z));
    }
    addMetal(strutGeo(new THREE.Vector3(x0 - 0.05, 1.8, z), new THREE.Vector3(x1 + 0.05, 1.8, z), 0.022, 0.022, 8), 0x505d6b);
    addMetal(strutGeo(new THREE.Vector3(x0, 0.07, z), new THREE.Vector3(x1, 0.07, z), 0.011, 0.011, 6), 0x505d6b);

    lineArrays.push(...chainLinkSegments(x0 + 0.03, x1 - 0.03, 0.075, 1.78, z));

    const strips = Math.round(len / 2.4);
    for (let s = 0; s < strips; s++) {
      const sx = x0 + 0.8 + (s / strips) * (len - 1.6) + (rng() - 0.5) * 0.5;
      addSnow({ rx: 0.7 + rng() * 0.6, rz: 0.26 + rng() * 0.14, height: 0.02 + rng() * 0.02, rim: 0.003, bottom: -0.03, skew: (rng() - 0.5) * 0.2, irregularity: 0.5, segments: 24, rings: 3 },
        xf(sx, 0.006 + s * 0.001, z + (rng() - 0.5) * 0.14));
      if (rng() > 0.45) {
        addSnow({ rx: 0.5 + rng() * 0.4, rz: 0.018, height: 0.009, rim: 0.001, bottom: -0.01, irregularity: 0.5, segments: 14, rings: 2 },
          xf(sx, 1.822, z));
      }
    }
  };
  const fenceLines = [];
  buildFence(8, 32, -5.5, fenceLines);
  buildFence(-32, -17, -7, fenceLines);
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(fenceLines, 3));
  lineGeo.computeBoundingSphere();
  const fenceLineMat = new THREE.LineBasicMaterial({ color: 0x788695, transparent: true, opacity: 0.46 });
  const fenceMesh = new THREE.LineSegments(lineGeo, fenceLineMat);
  group.add(fenceMesh);

  const metalMat = withRoughness(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      color: 0xffffff,
      roughness: 0.64,
      metalness: 0.22,
      roughnessMap: metalRough,
      normalMap: metalNormal,
      normalScale: new THREE.Vector2(0.35, 0.35),
    }),
    'prom-dark-metal',
    'clamp(0.64 + (texture2D(roughnessMap, vRoughnessMapUv).g - 0.354) * 0.8, 0.56, 0.74)',
  );
  const metalMesh = new THREE.Mesh(mergeParts(metalParts), metalMat);
  metalMesh.castShadow = true;
  metalMesh.receiveShadow = true;
  group.add(metalMesh);

  const snowMat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    color: 0xffffff,
    roughness: 0.98,
    metalness: 0,
    specularIntensity: 0.12,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  snowMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSnowWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvSnowWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vSnowWorld;
float snowHash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float snowNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(snowHash(i), snowHash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(snowHash(i + vec3(0.0, 1.0, 0.0)), snowHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(snowHash(i + vec3(0.0, 0.0, 1.0)), snowHash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(snowHash(i + vec3(0.0, 1.0, 1.0)), snowHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z
  );
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 snowP = vSnowWorld;
float snowFootprint = length(fwidth(snowP));
float snowMidFade = clamp(1.0 - snowFootprint * 24.0, 0.0, 1.0);
float snowFineFade = clamp(1.0 - snowFootprint * 95.0, 0.0, 1.0);
float snowDrift = snowNoise(snowP * 0.55) * 0.6 + snowNoise(snowP * 1.45 + 11.7) * 0.4;
float snowClump = snowNoise(snowP * 8.0);
float snowGrain = snowNoise(snowP * 42.0);
float snowTone = 0.86 + snowDrift * 0.22 + (snowClump - 0.5) * 0.16 * snowMidFade + (snowGrain - 0.5) * 0.2 * snowFineFade;
diffuseColor.rgb *= snowTone;
diffuseColor.rgb = mix(diffuseColor.rgb * vec3(0.92, 0.97, 1.07), diffuseColor.rgb, clamp(snowDrift * 1.3, 0.0, 1.0));`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(0.975 + (snowClump - 0.5) * 0.04, 0.95, 1.0);')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  vec2 snowDH = (vec2(dFdx(snowClump), dFdy(snowClump)) * 0.6 * snowMidFade
    + vec2(dFdx(snowGrain), dFdy(snowGrain)) * 0.4 * snowFineFade) * 0.9;
  vec3 snowSx = normalize(dFdx(-vViewPosition));
  vec3 snowSy = normalize(dFdy(-vViewPosition));
  vec3 snowR1 = cross(snowSy, normal);
  vec3 snowR2 = cross(normal, snowSx);
  float snowDet = dot(snowSx, snowR1);
  normal = normalize(abs(snowDet) * normal - sign(snowDet) * (snowDH.x * snowR1 + snowDH.y * snowR2));
}`);
  };
  snowMat.customProgramCacheKey = () => 'prom-snow';
  const snowMesh = new THREE.Mesh(mergeParts(snowParts), snowMat);
  snowMesh.receiveShadow = true;
  snowMesh.castShadow = false;
  group.add(snowMesh);

  const barkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.05 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, metalness: 0.05, side: THREE.DoubleSide });
  const leafGeo = createLeafGeometry();
  const leafPalette = [0x3d2c1e, 0x4f3523, 0x2f251c, 0x5a3b26].map((c) => new THREE.Color(c));
  const swayClusters = [];

  const limbDefs = [
    { side: -1, pts: [[-20.5, 10.2, 1.4], [-16.5, 9.7, 1.8], [-12.8, 9.1, 2.2], [-9.8, 8.7, 2.5], [-7.6, 8.3, 2.8]], r0: 0.22, r1: 0.034 },
    { side: -1, pts: [[-19.5, 11.2, 0.8], [-15.8, 10.9, 1.4], [-12.6, 10.3, 1.9], [-10.0, 9.9, 2.3], [-8.6, 9.5, 2.6]], r0: 0.17, r1: 0.03 },
    { side: -1, pts: [[-19.0, 8.6, 3.2], [-15.4, 8.4, 3.5], [-12.6, 8.2, 3.7], [-10.6, 7.9, 3.8], [-9.0, 7.7, 3.8]], r0: 0.15, r1: 0.026 },
    { side: 1, pts: [[20.5, 10.4, 1.5], [16.4, 9.9, 1.9], [12.8, 9.4, 2.3], [10.0, 9.0, 2.6], [8.0, 8.6, 2.9]], r0: 0.23, r1: 0.034 },
    { side: 1, pts: [[19.5, 11.4, 0.9], [15.8, 11.0, 1.5], [12.8, 10.6, 2.0], [10.4, 10.1, 2.4], [9.0, 9.8, 2.7]], r0: 0.17, r1: 0.03 },
    { side: 1, pts: [[19.0, 8.8, 3.0], [15.8, 8.6, 3.3], [13.2, 8.4, 3.5], [11.2, 8.0, 3.8], [9.8, 7.8, 4.0]], r0: 0.14, r1: 0.026 },
  ];

  const clampCornerPoint = (v, side) => {
    v.x = side < 0 ? Math.min(v.x, -7.2) : Math.max(v.x, 7.2);
    v.y = Math.max(v.y, 7.45);
    return v;
  };

  for (const side of [-1, 1]) {
    const trunkPoints = [
      [side * 15.8, -0.05, 3],
      [side * 15.3, 3.8, 2.5],
      [side * 15.8, 7, 2],
      [side * 17.8, 9.2, 1.6],
      [side * 20.5, 10.4, 1.5],
    ].map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const trunk = taperedBranchGeometry(trunkPoints, 0.44, 0.16, 24, 8);
    const upperFork = taperedBranchGeometry([
      trunkPoints[3],
      new THREE.Vector3(side * 18.5, 10.4, 1.2),
      new THREE.Vector3(side * 19.5, 11.4, 0.9),
    ], 0.17, 0.09, 10, 7);
    const lowerFork = taperedBranchGeometry([
      trunkPoints[2],
      new THREE.Vector3(side * 17.2, 7.8, 2.5),
      new THREE.Vector3(side * 19, 8.8, 3),
    ], 0.2, 0.1, 12, 7);
    const trunkMesh = new THREE.Mesh(mergeParts([
      { geo: trunk.geo, color: 0x24201c },
      { geo: upperFork.geo, color: 0x24201c },
      { geo: lowerFork.geo, color: 0x24201c },
    ]), barkMat);
    trunkMesh.castShadow = true;
    trunkMesh.receiveShadow = true;
    group.add(trunkMesh);
  }

  limbDefs.forEach((def, idx) => {
    const side = def.side;
    const rawPts = def.pts.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const main = taperedBranchGeometry(rawPts, def.r0, def.r1, 18, 7);
    const pivot = main.curve.getPointAt(0.52);
    const parts = [{ geo: main.geo, color: 0x24201c }];
    const leafMatrices = [];
    const leafColors = [];

    const addTwig = (start, dir, length, rStart, rEnd, depth) => {
      const end = start.clone().addScaledVector(dir, length);
      clampCornerPoint(end, side);
      const mid = start.clone().lerp(end, 0.5);
      mid.x += (rng() - 0.5) * 0.18;
      mid.y += (rng() - 0.35) * 0.18;
      mid.z += (rng() - 0.5) * 0.18;
      clampCornerPoint(mid, side);
      const tw = taperedBranchGeometry([start, mid, end], rStart, rEnd, depth === 0 ? 5 : 3, depth === 0 ? 5 : 4);
      parts.push({ geo: tw.geo, color: 0x1f1b17 });

      if (depth < 2) {
        const forks = depth === 0 ? 2 : 1;
        for (let f = 0; f < forks; f++) {
          const ft = 0.45 + rng() * 0.4;
          const base = ft < 0.5 ? start.clone().lerp(mid, ft * 2) : mid.clone().lerp(end, (ft - 0.5) * 2);
          const tangent = end.clone().sub(start).normalize();
          const spread = new THREE.Vector3((rng() - 0.5) * 1.4, 0.2 + rng() * 0.6, (rng() - 0.5) * 1.4);
          const fdir = tangent.clone().multiplyScalar(0.7).add(spread).normalize();
          addTwig(base, fdir, length * (0.38 + rng() * 0.24), rStart * 0.55, 0.0035, depth + 1);
        }
      } else if (rng() < 0.42) {
        const leafPos = end.clone().sub(pivot);
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 3.14, rng() * 6.28, rng() * 3.14));
        const s = 0.13 + rng() * 0.08;
        leafMatrices.push(new THREE.Matrix4().compose(leafPos, q, new THREE.Vector3(s, s, s)));
        leafColors.push(leafPalette[Math.floor(rng() * leafPalette.length)]);
      }
    };

    const branchCount = 9;
    for (let b = 0; b < branchCount; b++) {
      const t = 0.24 + (b / branchCount) * 0.72 + rng() * 0.03;
      const start = main.curve.getPointAt(Math.min(t, 0.97));
      const tangent = main.curve.getTangentAt(Math.min(t, 0.97));
      const spread = new THREE.Vector3(side * (-0.2 - rng() * 0.4), 0.15 + rng() * 0.7, (rng() - 0.5) * 1.5);
      const dir = tangent.clone().multiplyScalar(0.8).add(spread).normalize();
      const len = (1.0 + rng() * 1.5) * (1.1 - t * 0.45);
      const rStart = Math.max(0.012, (def.r1 + (def.r0 - def.r1) * Math.pow(1 - t, 0.9)) * 0.42);
      addTwig(start, dir, len, rStart, 0.006, 0);
    }

    const pivotPos = pivot;
    const cluster = new THREE.Group();
    cluster.position.copy(pivotPos);

    const barkGeo = mergeParts(parts, new THREE.Matrix4().makeTranslation(-pivotPos.x, -pivotPos.y, -pivotPos.z));
    const barkMesh = new THREE.Mesh(barkGeo, barkMat);
    barkMesh.frustumCulled = false;
    cluster.add(barkMesh);

    if (leafMatrices.length > 0) {
      const leaves = new THREE.InstancedMesh(leafGeo, leafMat, leafMatrices.length);
      leafMatrices.forEach((m, i) => {
        leaves.setMatrixAt(i, m);
        leaves.setColorAt(i, leafColors[i]);
      });
      leaves.instanceMatrix.needsUpdate = true;
      leaves.instanceColor.needsUpdate = true;
      leaves.computeBoundingSphere();
      leaves.frustumCulled = false;
      cluster.add(leaves);
    }

    group.add(cluster);
    swayClusters.push({
      obj: cluster,
      phase: idx * 1.37 + rng() * 1.5,
      amp: 0.0065 + rng() * 0.004,
      freq: 0.5 + rng() * 0.3,
    });
  });

  let swaying = false;
  function update(delta, elapsed, reducedMotion) {
    if (reducedMotion) {
      if (swaying) {
        for (const c of swayClusters) c.obj.rotation.set(0, 0, 0);
        swaying = false;
      }
      return;
    }
    swaying = true;
    const t = elapsed || 0;
    for (const c of swayClusters) {
      c.obj.rotation.z = Math.sin(t * c.freq + c.phase) * c.amp + Math.sin(t * 1.37 + c.phase * 1.7) * c.amp * 0.35;
      c.obj.rotation.x = Math.sin(t * c.freq * 0.8 + c.phase + 1.1) * c.amp * 0.5;
    }
  }

  return { group, update, interactives: [], reflectiveMesh: puddleMesh };
}
