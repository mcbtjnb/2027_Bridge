import * as THREE from 'three';
import { createCardDelivery } from './cardDelivery.js';
import { createCardWall } from './cardWall.js';
import { assetUrl } from '../config.js';

const OPEN_SHUTTER_ANGLE = -1.45;
const OPEN_MAIL_ANGLE = -0.85;

function box(w, h, d, mat) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function place(parent, mesh, x, y, z, rx = 0, ry = 0, rz = 0) {
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  parent.add(mesh);
  return mesh;
}

function b(parent, w, h, d, mat, x, y, z, rx = 0, ry = 0, rz = 0) {
  return place(parent, box(w, h, d, mat), x, y, z, rx, ry, rz);
}

function makeSignTexture() {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 140;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#15241d';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#cbb78f';
  ctx.lineWidth = 3;
  ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(14, 14, canvas.width - 28, canvas.height - 28);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f1e3c2';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '6px';
  ctx.font = 'bold 58px Georgia, "Times New Roman", serif';
  ctx.fillText('POST OFFICE', canvas.width / 2, 56);
  ctx.fillStyle = '#cbb78f';
  ctx.font = 'bold 26px Georgia, "Times New Roman", serif';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '8px';
  ctx.fillText('RIVER POST', canvas.width / 2, 108);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeLabelTexture(w, h, bg, fg, lines, border = true) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  if (border) {
    ctx.strokeStyle = fg;
    ctx.lineWidth = Math.max(2, w * 0.015);
    ctx.strokeRect(w * 0.04, h * 0.04, w * 0.92, h * 0.92);
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach(([text, size, y, weight = 'bold']) => {
    ctx.font = `${weight} ${size}px "Arial", "Helvetica", sans-serif`;
    ctx.fillText(text, w / 2, y * h);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeCorkTexture() {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#98764d';
  ctx.fillRect(0, 0, 512, 512);
  let seed = 83;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 9000; i++) {
    const light = rand() > 0.52;
    ctx.fillStyle = light ? `rgba(211,181,133,${0.15 + rand() * 0.28})` : `rgba(73,49,28,${0.12 + rand() * 0.3})`;
    ctx.fillRect(rand() * 512, rand() * 512, 1 + rand() * 3.8, 1 + rand() * 3.2);
  }
  for (let i = 0; i < 700; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    ctx.strokeStyle = `rgba(63,43,25,${0.08 + rand() * 0.15})`;
    ctx.lineWidth = 0.5 + rand();
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 9, y + (rand() - 0.5) * 5);
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1.4, 1);
  texture.anisotropy = 4;
  return texture;
}

function makeMailboxPaintTexture() {
  if (typeof document === 'undefined') return { map: null, roughnessMap: null };
  const canvas = document.createElement('canvas');
  const roughCanvas = document.createElement('canvas');
  canvas.width = canvas.height = roughCanvas.width = roughCanvas.height = 512;
  const ctx = canvas.getContext('2d');
  const rctx = roughCanvas.getContext('2d');
  if (!ctx || !rctx) return { map: null, roughnessMap: null };
  ctx.fillStyle = '#1b5135';
  ctx.fillRect(0, 0, 512, 512);
  rctx.fillStyle = '#c2c2c2';
  rctx.fillRect(0, 0, 512, 512);
  let seed = 17;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 2600; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const w = 1 + rand() * 3;
    const h = 2 + rand() * 14;
    const light = rand() > 0.5;
    ctx.fillStyle = light ? 'rgba(42,102,66,0.16)' : 'rgba(11,42,26,0.2)';
    ctx.fillRect(x, y, w, h);
    rctx.fillStyle = light ? 'rgba(214,214,214,0.28)' : 'rgba(174,174,174,0.28)';
    rctx.fillRect(x, y, w, h);
  }
  for (let i = 0; i < 90; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const dx = (rand() - 0.5) * 26;
    const dy = (rand() - 0.5) * 8;
    const width = 0.6 + rand() * 1.1;
    ctx.strokeStyle = `rgba(126,146,132,${0.12 + rand() * 0.2})`;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + dy);
    ctx.stroke();
    rctx.strokeStyle = 'rgba(242,242,242,0.6)';
    rctx.lineWidth = width + 0.8;
    rctx.beginPath();
    rctx.moveTo(x, y);
    rctx.lineTo(x + dx, y + dy);
    rctx.stroke();
  }
  for (let i = 0; i < 45; i++) {
    const x = rand() * 512;
    const y = 430 + rand() * 82;
    const w = 2 + rand() * 6;
    const h = 1 + rand() * 3;
    ctx.fillStyle = `rgba(118,136,124,${0.2 + rand() * 0.22})`;
    ctx.fillRect(x, y, w, h);
    rctx.fillStyle = 'rgba(248,248,248,0.85)';
    rctx.fillRect(x, y, w + 1, h + 1);
  }
  const toTexture = (source, srgb) => {
    const tex = new THREE.CanvasTexture(source);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    return tex;
  };
  return { map: toTexture(canvas, true), roughnessMap: toTexture(roughCanvas, false) };
}

function makeCrate(w, h, d, wood, dark, snow, snowCap = true) {
  const g = new THREE.Group();
  const p = 0.055;
  b(g, w - 0.04, h - 0.04, d - 0.04, dark, 0, h / 2 - 0.01, 0);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      b(g, p, h, p, wood, sx * (w / 2 - p / 2), h / 2, sz * (d / 2 - p / 2));
    }
  }
  const sh = (h - 0.17) / 3;
  for (let i = 0; i < 3; i++) {
    const y = 0.075 + i * ((h - 0.15) / 2);
    for (const s of [-1, 1]) {
      b(g, w - 2 * p, sh, 0.022, wood, 0, y, s * (d / 2 - 0.011));
      b(g, 0.022, sh, d - 2 * p, wood, s * (w / 2 - 0.011), y, 0);
    }
  }
  b(g, w + 0.01, 0.035, d + 0.01, wood, 0, h + 0.0175, 0);
  if (snowCap) b(g, w - 0.04, 0.026, d - 0.04, snow, 0, h + 0.048, 0);
  return g;
}

export function createKiosk({ manager, unlocked = false } = {}) {
  const group = new THREE.Group();
  group.name = 'kiosk-module';

  const canLoadTextures = typeof document !== 'undefined' && typeof Image !== 'undefined';
  const loadingManager = manager && typeof manager.itemStart === 'function' ? manager : undefined;
  const loader = new THREE.TextureLoader(loadingManager);
  const loadTex = (file, srgb = false, roughMean = 0, roughSpread = 0.85) => {
    if (!canLoadTextures) return null;
    const tex = loader.load(assetUrl(`textures/${file}`), roughMean ? (loaded) => {
      const img = loaded.image;
      if (!img || !img.width) return;
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const px = data.data;
      let sum = 0;
      for (let i = 1; i < px.length; i += 4) sum += px[i];
      const mean = sum / (px.length / 4) / 255;
      for (let i = 0; i < px.length; i += 4) {
        const v = Math.min(1, Math.max(0.4, roughMean + (px[i + 1] / 255 - mean) * roughSpread)) * 255;
        px[i] = px[i + 1] = px[i + 2] = v;
      }
      ctx.putImageData(data, 0, 0);
      loaded.image = canvas;
      loaded.needsUpdate = true;
    } : undefined);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };
  const oakColor = loadTex('oak-color.webp', true);
  const oakNormal = loadTex('oak-normal.webp');
  const oakRough = loadTex('oak-roughness.webp', false, 0.92, 0.5);
  const agedMetalColor = loadTex('aged-metal-color.webp', true);
  const agedMetalNormal = loadTex('aged-metal-normal.webp');
  const agedMetalRough = loadTex('aged-metal-roughness.webp', false, 0.78, 0.85);

  const oakMat = (color, roughness, normalScale, specularIntensity) =>
    new THREE.MeshPhysicalMaterial({
      map: oakColor,
      normalMap: oakNormal,
      roughnessMap: oakRough,
      color,
      roughness,
      metalness: 0,
      specularIntensity,
      normalScale: new THREE.Vector2(normalScale, normalScale),
    });

  const oakWall = oakMat(0xcbbba9, 0.89, 0.38, 0.23);
  const oakPlank = oakMat(0xd3c1ad, 0.91, 0.44, 0.22);
  const oakFrame = oakMat(0xbda890, 0.86, 0.34, 0.29);
  const oakCounter = oakMat(0xdccbb6, 0.83, 0.3, 0.33);
  const oakCrate = oakMat(0xbcae9c, 0.94, 0.48, 0.2);
  const oakEnd = oakMat(0xb59f88, 0.85, 0.32, 0.26);

  const snowMat = new THREE.MeshPhysicalMaterial({
    color: 0xc5d3e0,
    roughness: 0.95,
    metalness: 0,
    specularIntensity: 0.16,
  });
  const roofMat = new THREE.MeshPhysicalMaterial({
    color: 0x252f38,
    roughness: 0.88,
    metalness: 0.08,
    specularIntensity: 0.3,
    normalMap: agedMetalNormal,
    normalScale: new THREE.Vector2(0.8, 0.8),
  });
  const steelMat = new THREE.MeshStandardMaterial({
    map: agedMetalColor,
    roughnessMap: agedMetalRough,
    normalMap: agedMetalNormal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    color: 0xffffff,
    roughness: 0.72,
    metalness: 0.84,
  });
  const wornSteel = new THREE.MeshStandardMaterial({
    color: 0xa7b1ab,
    roughness: 0.62,
    roughnessMap: agedMetalRough,
    normalMap: agedMetalNormal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    metalness: 0.9,
  });
  const iceMat = new THREE.MeshPhysicalMaterial({
    color: 0xdcebf2,
    roughness: 0.2,
    metalness: 0,
    ior: 1.31,
    specularIntensity: 0.85,
    clearcoat: 0.25,
    clearcoatRoughness: 0.2,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  });
  const darkBacking = new THREE.MeshStandardMaterial({ color: 0x1c140f, roughness: 0.98, metalness: 0 });

  // ---------------- Kiosk (dark oak post office) ----------------
  const kiosk = new THREE.Group();
  kiosk.name = 'river-post-kiosk';
  kiosk.position.set(-6.8, 0, -6);
  group.add(kiosk);

  b(kiosk, 6.26, 0.12, 4.26, oakFrame, 0, 0.06, 0);

  // Slanted single-pitch roof: high at back, sloping down toward +Z front.
  const pitch = 0.14;
  const roofY = 4.9;
  const roofZ = 0.05;
  const roofGroup = new THREE.Group();
  roofGroup.position.set(0, roofY, roofZ);
  roofGroup.rotation.x = pitch;
  kiosk.add(roofGroup);

  b(roofGroup, 6.75, 0.12, 5.3, roofMat, 0, 0, 0);
  b(roofGroup, 6.66, 0.065, 5.2, snowMat, 0, 0.094, -0.02);
  for (let i = -5; i <= 5; i++) {
    b(roofGroup, 0.028, 0.07, 5.26, roofMat, i * 0.61, 0.098, 0);
  }
  b(roofGroup, 6.78, 0.19, 0.05, roofMat, 0, -0.045, 2.665);
  b(roofGroup, 6.8, 0.09, 0.07, roofMat, 0, -0.12, 2.67);
  b(roofGroup, 0.07, 0.16, 5.32, roofMat, -3.39, -0.05, 0);
  b(roofGroup, 0.07, 0.16, 5.32, roofMat, 3.39, -0.05, 0);
  b(roofGroup, 6.06, 0.04, 4.15, oakFrame, 0, -0.088, -0.12);
  b(roofGroup, 0.09, 0.18, 4.25, oakFrame, -3.1, -0.11, -0.1);
  b(roofGroup, 0.09, 0.18, 4.25, oakFrame, 3.1, -0.11, -0.1);

  const roofBottomYAtZ = (z) =>
    roofY + (-0.06) * Math.cos(pitch) - ((z - roofZ + 0.06 * Math.sin(pitch)) / Math.cos(pitch)) * Math.sin(pitch);

  // Side walls with sloped top.
  const sideShape = new THREE.Shape();
  sideShape.moveTo(-2.1, 0.12);
  sideShape.lineTo(2.1, 0.12);
  sideShape.lineTo(2.1, roofBottomYAtZ(2.1));
  sideShape.lineTo(-2.1, roofBottomYAtZ(-2.1));
  sideShape.closePath();
  const sideGeo = new THREE.ExtrudeGeometry(sideShape, { depth: 0.14, bevelEnabled: false });
  sideGeo.rotateY(-Math.PI / 2);
  {
    const uv = sideGeo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.45, uv.getY(i) * 0.45);
  }
  const sideGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x16242f,
    roughness: 0.16,
    metalness: 0,
    ior: 1.5,
    specularIntensity: 0.9,
    clearcoat: 0.15,
    clearcoatRoughness: 0.2,
  });
  for (const sx of [-1, 1]) {
    const geo = sideGeo.clone();
    geo.translate(sx * 3.03 + 0.07, 0, 0);
    const wall = new THREE.Mesh(geo, oakWall);
    wall.castShadow = wall.receiveShadow = true;
    kiosk.add(wall);
    for (let i = 0; i < 8; i++) {
      const z = -1.85 + i * (3.7 / 7);
      if (z > -1.12 && z < 0.42) continue;
      const top = roofBottomYAtZ(z) - 0.03;
      b(kiosk, 0.04, top - 0.12, 0.075, oakFrame, sx * 3.115, (top + 0.12) / 2, z);
    }
    // Side framed window (closed, dark glass) for exterior detail.
    b(kiosk, 0.02, 0.94, 1.3, sideGlassMat, sx * 3.105, 3.05, -0.35);
    b(kiosk, 0.05, 0.07, 1.44, oakFrame, sx * 3.12, 3.555, -0.35);
    b(kiosk, 0.05, 0.07, 1.44, oakFrame, sx * 3.12, 2.545, -0.35);
    b(kiosk, 0.05, 0.94, 0.07, oakFrame, sx * 3.12, 3.05, -1.035);
    b(kiosk, 0.05, 0.94, 0.07, oakFrame, sx * 3.12, 3.05, 0.335);
    b(kiosk, 0.022, 1.02, 0.04, oakFrame, sx * 3.121, 3.05, -0.35);
    b(kiosk, 0.016, 0.04, 1.38, oakFrame, sx * 3.116, 3.05, -0.35);
  }

  // Back wall.
  b(kiosk, 6.2, roofBottomYAtZ(-2.1) - 0.12, 0.14, oakWall, 0, (roofBottomYAtZ(-2.1) + 0.12) / 2, -2.03);

  // Front plank walls (light-tight backing + bevelled plank relief).
  const plankBand = (y0, y1, count) => {
    b(kiosk, 6.2, y1 - y0, 0.04, darkBacking, 0, (y0 + y1) / 2, 1.98).castShadow = false;
    const step = (y1 - y0) / count;
    for (let i = 0; i < count; i++) {
      const jitter = ((i * 7) % 3 - 1) * 0.003;
      const m = b(kiosk, 5.98, step - 0.009, 0.08, oakPlank, 0, y0 + (i + 0.5) * step, 2.055 + jitter);
      m.castShadow = i % 2 === 0;
      const uv = m.geometry.attributes.uv;
      const uOff = (i * 0.37 + y0 * 0.13) % 1;
      const vOff = (i * 0.23 + y0 * 0.07) % 1;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * 1.35 + uOff, uv.getY(k) * 0.28 + vOff);
    }
  };
  plankBand(0.13, 2.28, 10);
  plankBand(3.96, roofBottomYAtZ(2.1), 4);

  // Side infill panels flanking the 5.1m serving opening.
  for (const sx of [-1, 1]) {
    b(kiosk, 0.55, 1.68, 0.14, oakWall, sx * 2.825, 3.12, 2.03);
  }

  // Corner posts, rails, jambs and knee braces.
  for (const sx of [-1, 1]) {
    b(kiosk, 0.24, 4.6, 0.24, oakFrame, sx * 3.08, 2.32, 2.02);
    const bh = roofBottomYAtZ(-2.02);
    b(kiosk, 0.24, bh, 0.24, oakFrame, sx * 3.08, 0.02 + bh / 2, -2.02);
    b(kiosk, 0.1, 0.56, 0.11, oakFrame, sx * 2.84, 4.3, 2.13, 0, 0, sx * 0.62);
    b(kiosk, 0.15, 1.72, 0.22, oakFrame, sx * 2.62, 3.09, 2.01);
  }
  b(kiosk, 6.1, 0.14, 0.15, oakFrame, 0, 0.13, 2.05);
  b(kiosk, 6.24, 0.1, 0.06, oakFrame, 0, 2.21, 2.12);
  b(kiosk, 6.26, 0.12, 0.2, oakFrame, 0, 4.01, 2.02);
  for (const x of [-2.35, -1.18, 0, 1.18, 2.35]) {
    b(kiosk, 0.075, 2.02, 0.035, oakFrame, x, 1.21, 2.11);
  }

  // Serving counter (top y = 2.34, slightly below shutter bottom y = 2.35).
  b(kiosk, 5.86, 0.1, 1.06, oakCounter, 0, 2.29, 1.77);
  b(kiosk, 5.88, 0.084, 0.03, oakEnd, 0, 2.29, 2.305);
  for (const x of [-2.3, -0.8, 0.8, 2.3]) {
    b(kiosk, 0.05, 0.2, 0.26, steelMat, x, 2.15, 2.16);
  }

  // Signboard with POST OFFICE / RIVER POST.
  const signTex = makeSignTexture();
  const signMat = new THREE.MeshStandardMaterial({
    map: signTex,
    roughness: 0.8,
    metalness: 0,
    emissive: 0xffdca8,
    emissiveMap: signTex,
    emissiveIntensity: 0.18,
  });
  const signBoard = box(3.4, 0.46, 0.08, oakFrame);
  signBoard.material = [oakFrame, oakFrame, oakFrame, oakFrame, signMat, oakFrame];
  place(kiosk, signBoard, 0, 4.3, 2.12);

  // Icicles hanging from front eave (vertical despite roof pitch).
  const icicleXs = [-2.95, -2.3, -1.45, -0.92, -0.18, 0.58, 1.34, 2.12, 2.86];
  icicleXs.forEach((x, i) => {
    const h = 0.13 + ((i * 37) % 7) * 0.032;
    const geo = new THREE.ConeGeometry(0.022 + (i % 3) * 0.004, h, 7);
    geo.rotateX(Math.PI);
    const m = new THREE.Mesh(geo, iceMat);
    const p = new THREE.Vector3(x, -0.07, 2.68).applyEuler(roofGroup.rotation).add(roofGroup.position);
    m.position.set(p.x, p.y - h / 2 + 0.008, p.z);
    kiosk.add(m);
  });

  const corkTexture = makeCorkTexture();
  const corkMat = new THREE.MeshStandardMaterial({
    map: corkTexture,
    bumpMap: corkTexture,
    bumpScale: 0.028,
    roughness: 0.96,
    metalness: 0,
  });
  b(kiosk, 5.25, 1.72, 0.035, corkMat, 0, 2.95, -1.94).castShadow = false;
  for (const x of [-2.67, 2.67]) b(kiosk, 0.09, 1.86, 0.06, oakFrame, x, 2.95, -1.91);
  for (const y of [2.02, 3.88]) b(kiosk, 5.43, 0.09, 0.06, oakFrame, 0, y, -1.91);

  const twineMat = new THREE.MeshStandardMaterial({ color: 0x594834, roughness: 1 });
  const cordCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-2.3, 3.73, -1.88),
    new THREE.Vector3(-1.15, 3.64, -1.88),
    new THREE.Vector3(0, 3.61, -1.88),
    new THREE.Vector3(1.15, 3.64, -1.88),
    new THREE.Vector3(2.3, 3.73, -1.88),
  ]);
  const cord = new THREE.Mesh(new THREE.TubeGeometry(cordCurve, 36, 0.009, 5, false), twineMat);
  kiosk.add(cord);

  const cardWall = createCardWall({ parent: kiosk });

  const stripGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffd8a6,
    emissive: 0xffb65e,
    emissiveIntensity: 0.22,
    roughness: 0.45,
  });
  const headerStrip = b(kiosk, 4.8, 0.026, 0.04, stripGlowMat, 0, 3.915, 1.88);
  headerStrip.castShadow = headerStrip.receiveShadow = false;

  // Warm pendant shades inside.
  const shadeMat = new THREE.MeshPhysicalMaterial({
    color: 0x1d3a2b,
    roughness: 0.58,
    metalness: 0.05,
    specularIntensity: 0.4,
    side: THREE.DoubleSide,
  });
  for (const x of [-1.9, 1.9]) {
    b(kiosk, 0.014, 0.72, 0.014, steelMat, x, 4.42, -0.35).castShadow = false;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.16, 16, 1, true), shadeMat);
    place(kiosk, cone, x, 4.04, -0.35);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), stripGlowMat);
    place(kiosk, bulb, x, 4.0, -0.35).castShadow = false;
  }

  const letterPaperMat = new THREE.MeshStandardMaterial({ color: 0xe8dfc9, roughness: 0.93, metalness: 0 });
  const kraftMat = new THREE.MeshStandardMaterial({ color: 0x9b7c52, roughness: 0.95, metalness: 0 });
  const inkMat = new THREE.MeshStandardMaterial({ color: 0x182c35, roughness: 0.82, metalness: 0 });

  for (const trayY of [2.43, 2.59]) {
    b(kiosk, 1.05, 0.035, 0.55, oakCounter, -1.45, trayY, -0.62).castShadow = false;
    for (const sx of [-1, 1]) {
      b(kiosk, 0.035, 0.12, 0.55, oakFrame, -1.45 + sx * 0.51, trayY + 0.06, -0.62).castShadow = false;
    }
    b(kiosk, 1.05, 0.12, 0.035, oakFrame, -1.45, trayY + 0.06, -0.36).castShadow = false;
    for (let i = 0; i < 4; i++) {
      b(kiosk, 0.76, 0.25, 0.012, letterPaperMat, -1.45, trayY + 0.16, -0.76 + i * 0.075, -0.12).castShadow = false;
    }
  }

  for (let i = 0; i < 6; i++) {
    b(kiosk, 0.66, 0.008, 0.38, letterPaperMat, -1.45, 2.347 + i * 0.009, 1.57, 0, (i - 2.5) * 0.012, 0).castShadow = false;
  }
  const counterLetter = new THREE.Mesh(
    new THREE.PlaneGeometry(0.64, 0.4),
    letterPaperMat,
  );
  place(kiosk, counterLetter, -1.45, 2.399, 1.57, -Math.PI / 2, 0, 0.025).castShadow = false;

  b(kiosk, 0.28, 0.035, 0.2, inkMat, 0.25, 2.36, 1.66).castShadow = false;
  b(kiosk, 0.19, 0.03, 0.14, inkMat, -0.2, 2.36, 1.65).castShadow = false;
  const stampHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.055, 0.15, 12), oakEnd);
  place(kiosk, stampHandle, -0.2, 2.45, 1.65).castShadow = false;
  const stampTop = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 8), oakEnd);
  stampTop.scale.y = 0.65;
  place(kiosk, stampTop, -0.2, 2.535, 1.65).castShadow = false;

  b(kiosk, 0.62, 0.09, 0.48, steelMat, 1.5, 2.385, 1.52);
  b(kiosk, 0.055, 0.28, 0.055, wornSteel, 1.5, 2.52, 1.45).castShadow = false;
  b(kiosk, 0.48, 0.025, 0.36, wornSteel, 1.5, 2.665, 1.45).castShadow = false;
  const dialMat = new THREE.MeshStandardMaterial({
    map: makeLabelTexture(256, 256, '#dedbcc', '#263d45', [
      ['RIVER POST', 23, 0.27],
      ['2   4   6', 23, 0.48],
      ['kg', 38, 0.72],
    ]),
    roughness: 0.72,
  });
  const dial = new THREE.Mesh(new THREE.CircleGeometry(0.14, 24), dialMat);
  place(kiosk, dial, 1.5, 2.51, 1.766).castShadow = false;
  const dialNeedle = b(kiosk, 0.008, 0.09, 0.006, inkMat, 1.5, 2.525, 1.77, 0, 0, -0.45);
  dialNeedle.castShadow = false;

  const makeParcel = (w, h, d, x, y, z) => {
    const parcel = new THREE.Group();
    parcel.position.set(x, y, z);
    b(parcel, w, h, d, kraftMat, 0, h / 2, 0).castShadow = false;
    b(parcel, 0.016, h + 0.008, d + 0.012, twineMat, 0, h / 2, 0).castShadow = false;
    b(parcel, w + 0.012, h + 0.008, 0.016, twineMat, 0, h / 2, 0).castShadow = false;
    kiosk.add(parcel);
  };
  makeParcel(0.34, 0.2, 0.27, 1.5, 2.68, 1.45);
  makeParcel(0.58, 0.36, 0.46, 1.65, 2.34, -0.55);
  makeParcel(0.42, 0.27, 0.35, 0.9, 2.34, -0.62);

  // Wooden crates beside kiosk (left side, clear of mailbox on +X side).
  const crate1 = makeCrate(0.62, 0.5, 0.62, oakCrate, darkBacking, snowMat, false);
  crate1.position.set(-3.62, 0, 1.02);
  crate1.rotation.y = 0.08;
  const crate2 = makeCrate(0.52, 0.42, 0.52, oakCrate, darkBacking, snowMat);
  crate2.position.set(-3.6, 0.535, 1.03);
  crate2.rotation.y = -0.18;
  const crate3 = makeCrate(0.5, 0.38, 0.5, oakCrate, darkBacking, snowMat);
  crate3.position.set(-3.56, 0, 1.76);
  crate3.rotation.y = -0.24;
  kiosk.add(crate1, crate2, crate3);

  // Snow drifts tucked against kiosk base (non-coplanar with ground).
  for (const [x, z, sx, sz] of [[-2.6, 2.24, 0.9, 0.34], [1.9, 2.22, 1.1, 0.3], [3.22, 0.9, 0.32, 0.85]]) {
    const drift = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), snowMat);
    drift.scale.set(sx, 0.13, sz);
    drift.position.set(x, 0.02, z);
    drift.receiveShadow = true;
    kiosk.add(drift);
  }

  // Interior warm lighting: non-shadow interior point lights placed so cutoff + N·L never
  // illuminate exterior walls, roof snow or ground; shadowed spotlight spills out the window.
  const interiorLight = new THREE.PointLight(0xffb168, 1, 2.8, 2);
  interiorLight.position.set(0, 3.5, -0.85);
  const counterLight = new THREE.PointLight(0xffc27d, 0.12, 1.9, 2);
  counterLight.position.set(0, 3.45, 1.2);
  const windowSpill = new THREE.SpotLight(0xffbf75, 0.35, 11, 0.92, 0.65, 2);
  windowSpill.position.set(0, 3.76, 1.6);
  windowSpill.castShadow = true;
  windowSpill.shadow.mapSize.set(512, 512);
  windowSpill.shadow.camera.near = 0.2;
  windowSpill.shadow.camera.far = 12;
  windowSpill.shadow.bias = -0.0015;
  windowSpill.shadow.normalBias = 0.02;
  windowSpill.target.position.set(0, 0.1, 6.2);
  kiosk.add(interiorLight, counterLight, windowSpill, windowSpill.target);

  // Garage-style upward-flipping shutter (whole panel, wood frame & divisions, top hinge).
  const shutterPivot = new THREE.Group();
  shutterPivot.name = 'kiosk-shutter-hinge';
  shutterPivot.position.set(0, 3.95, 2.16);
  kiosk.add(shutterPivot);

  b(shutterPivot, 5.06, 1.6, 0.06, oakPlank, 0, -0.8, 0);
  b(shutterPivot, 5.24, 0.11, 0.03, oakFrame, 0, -0.06, 0.042);
  b(shutterPivot, 5.24, 0.11, 0.03, oakFrame, 0, -1.54, 0.042);
  b(shutterPivot, 0.11, 1.37, 0.03, oakFrame, -2.565, -0.8, 0.042);
  b(shutterPivot, 0.11, 1.37, 0.03, oakFrame, 2.565, -0.8, 0.042);
  for (const x of [-1.255, 0, 1.255]) {
    b(shutterPivot, 0.07, 1.37, 0.02, oakFrame, x, -0.8, 0.038);
  }
  for (const [x0, x1] of [[-2.51, -1.29], [-1.22, -0.035], [0.035, 1.22], [1.29, 2.51]]) {
    b(shutterPivot, x1 - x0, 0.07, 0.02, oakFrame, (x0 + x1) / 2, -0.8, 0.038);
  }
  // Underside battens (visible when awning is open).
  for (const y of [-0.18, -0.49, -0.8, -1.11, -1.42]) {
    b(shutterPivot, 5.04, 0.075, 0.024, oakFrame, 0, y, -0.041);
  }
  // Steel pull handle, hinge straps and hinge barrels.
  b(shutterPivot, 0.32, 0.028, 0.026, wornSteel, 0, -1.5, 0.068);
  for (const x of [-1.8, 0, 1.8]) {
    b(shutterPivot, 0.06, 0.26, 0.012, steelMat, x, -0.14, 0.062);
  }
  const barrelGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.24, 10);
  barrelGeo.rotateZ(Math.PI / 2);
  for (const x of [-1.8, 0, 1.8]) {
    place(shutterPivot, new THREE.Mesh(barrelGeo, wornSteel), x, 0, 0.02);
  }

  // ---------------- Green standing mailbox ----------------
  const mailbox = new THREE.Group();
  mailbox.name = 'green-mailbox';
  mailbox.position.set(-2.8, 0, -4.8);
  group.add(mailbox);

  const { map: greenPaintTex, roughnessMap: greenRoughTex } = makeMailboxPaintTexture();
  const greenBodyMat = new THREE.MeshPhysicalMaterial({
    map: greenPaintTex,
    roughnessMap: greenRoughTex,
    bumpMap: greenRoughTex,
    bumpScale: -0.25,
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0,
    specularIntensity: 0.48,
    clearcoat: 0.2,
    clearcoatRoughness: 0.68,
  });
  const greenDarkMat = new THREE.MeshPhysicalMaterial({
    color: 0x133d28,
    roughness: 0.74,
    metalness: 0,
    specularIntensity: 0.4,
    clearcoat: 0.1,
    clearcoatRoughness: 0.65,
  });
  const greenTrimMat = new THREE.MeshPhysicalMaterial({
    color: 0x1b5135,
    roughness: 0.66,
    metalness: 0,
    specularIntensity: 0.48,
    clearcoat: 0.2,
    clearcoatRoughness: 0.68,
  });
  const slotDarkMat = new THREE.MeshStandardMaterial({ color: 0x040706, roughness: 1, metalness: 0 });

  b(mailbox, 0.8, 0.06, 0.68, greenDarkMat, 0, 0.03, 0);
  b(mailbox, 0.74, 0.07, 0.62, greenDarkMat, 0, 0.09, 0);

  const mbShape = new THREE.Shape();
  mbShape.moveTo(-0.36, 0);
  mbShape.lineTo(0.36, 0);
  mbShape.lineTo(0.36, 1.36);
  mbShape.absarc(0, 1.36, 0.36, 0, Math.PI, false);
  mbShape.lineTo(-0.36, 0);
  const mbGeo = new THREE.ExtrudeGeometry(mbShape, {
    depth: 0.6,
    bevelEnabled: true,
    bevelThickness: 0.028,
    bevelSize: 0.025,
    bevelSegments: 4,
    curveSegments: 24,
  });
  mbGeo.computeBoundingBox();
  const mbFrontZ = (mbGeo.boundingBox.max.z - mbGeo.boundingBox.min.z) / 2;
  mbGeo.translate(0, 0, -(mbGeo.boundingBox.min.z + mbGeo.boundingBox.max.z) / 2);
  const mbBody = new THREE.Mesh(mbGeo, greenBodyMat);
  mbBody.position.set(0, 0.12, 0);
  mbBody.castShadow = mbBody.receiveShadow = true;
  mailbox.add(mbBody);

  // Thin snow crescent on top arch.
  const capShape = new THREE.Shape();
  capShape.absarc(0, 0, 0.406, 0.25, Math.PI - 0.25, false);
  capShape.absarc(0, 0, 0.378, Math.PI - 0.25, 0.25, true);
  capShape.closePath();
  const capGeo = new THREE.ExtrudeGeometry(capShape, {
    depth: 0.4,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 2,
    curveSegments: 20,
  });
  capGeo.translate(0, 0, -0.2);
  const mbSnow = new THREE.Mesh(capGeo, snowMat);
  mbSnow.position.set(0, 0.12 + 1.36, 0);
  mbSnow.castShadow = mbSnow.receiveShadow = true;
  mailbox.add(mbSnow);

  // Lower access door seam, worn metallic edge strips, hinges, lock and rivets.
  b(mailbox, 0.6, 0.94, 0.014, greenTrimMat, 0, 0.72, mbFrontZ + 0.004);
  for (const sx of [-1, 1]) {
    b(mailbox, 0.01, 0.93, 0.016, wornSteel, sx * 0.302, 0.72, mbFrontZ + 0.008);
    b(mailbox, 0.016, 0.08, 0.022, wornSteel, sx * 0.295, 0.48, mbFrontZ + 0.012);
    b(mailbox, 0.016, 0.08, 0.022, wornSteel, sx * 0.295, 0.98, mbFrontZ + 0.012);
  }
  b(mailbox, 0.584, 0.008, 0.016, wornSteel, 0, 1.19, mbFrontZ + 0.008);
  b(mailbox, 0.07, 0.09, 0.028, steelMat, 0.18, 0.94, mbFrontZ + 0.018);
  b(mailbox, 0.028, 0.04, 0.016, wornSteel, 0.18, 0.95, mbFrontZ + 0.036);

  // POST nameplate and collection schedule card.
  const postLabelMat = new THREE.MeshPhysicalMaterial({
    map: makeLabelTexture(512, 176, '#11351f', '#efe3c2', [['POST', 108, 0.54]]),
    roughness: 0.52,
    metalness: 0,
    specularIntensity: 0.45,
    clearcoat: 0.15,
    clearcoatRoughness: 0.55,
  });
  const postPlate = box(0.44, 0.155, 0.014, greenDarkMat);
  postPlate.material = [greenDarkMat, greenDarkMat, greenDarkMat, greenDarkMat, postLabelMat, greenDarkMat];
  place(mailbox, postPlate, 0, 1.29, mbFrontZ + 0.007);

  const cardMat = new THREE.MeshStandardMaterial({
    map: makeLabelTexture(256, 320, '#e8e4d4', '#1d3c2a', [
      ['COLLECTION', 24, 0.14],
      ['TIMES', 26, 0.24],
      ['MON-FRI', 22, 0.44],
      ['5:00 PM', 24, 0.53],
      ['SAT', 22, 0.68],
      ['12:00 PM', 24, 0.77],
    ], false),
    roughness: 0.86,
    metalness: 0,
  });
  const schedule = box(0.28, 0.35, 0.01, greenDarkMat);
  schedule.material = [greenDarkMat, greenDarkMat, greenDarkMat, greenDarkMat, cardMat, greenDarkMat];
  place(mailbox, schedule, -0.06, 0.68, mbFrontZ + 0.015).castShadow = false;

  // Mail slot mouth & metal bezel (slot x [-0.26,0.26], y [1.44,1.58]).
  b(mailbox, 0.52, 0.14, 0.024, slotDarkMat, 0, 1.51, mbFrontZ + 0.022).castShadow = false;
  b(mailbox, 0.62, 0.03, 0.028, wornSteel, 0, 1.595, mbFrontZ + 0.024);
  b(mailbox, 0.62, 0.03, 0.028, wornSteel, 0, 1.425, mbFrontZ + 0.024);
  b(mailbox, 0.05, 0.14, 0.028, wornSteel, -0.285, 1.51, mbFrontZ + 0.024);
  b(mailbox, 0.05, 0.14, 0.028, wornSteel, 0.285, 1.51, mbFrontZ + 0.024);
  b(mailbox, 0.64, 0.055, 0.012, steelMat, 0, 1.632, mbFrontZ + 0.004);

  // Mail slot flap with top hinge (opens outward to -0.85 rad).
  const mailPivot = new THREE.Group();
  mailPivot.name = 'mail-slot-hinge';
  mailPivot.position.set(0, 1.635, mbFrontZ + 0.046);
  mailbox.add(mailPivot);

  b(mailPivot, 0.62, 0.2, 0.012, greenTrimMat, 0, -0.096, 0);
  b(mailPivot, 0.6, 0.01, 0.014, wornSteel, 0, -0.194, 0.002).castShadow = false;
  b(mailPivot, 0.22, 0.024, 0.026, greenDarkMat, 0, -0.175, 0.015);
  const knuckleGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.08, 8);
  knuckleGeo.rotateZ(Math.PI / 2);
  for (const x of [-0.2, 0.2]) {
    place(mailPivot, new THREE.Mesh(knuckleGeo, wornSteel), x, 0, -0.006);
  }

  // Transparent mobile-friendly hit proxies (never overlap in X or screen space).
  const proxyMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const makeProxy = (w, h, d, x, y, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), proxyMat);
    m.position.set(x, y, z);
    m.visible = true;
    m.castShadow = false;
    m.receiveShadow = false;
    return m;
  };
  const LOCKED_TEXT = '小屋将在 2027 年 1 月 1 日 0 点开放 · 0 点以后可以打开邮局查看贺卡';
  const UNLOCKED_TEXT = '进入小邮局查看新年贺卡';
  const shutterProxy = makeProxy(5.4, 2.2, 0.8, 0, 3.15, 2.3);
  shutterProxy.name = 'kiosk-shutter-hit';
  shutterProxy.userData.interactiveId = 'kiosk-shutter';
  kiosk.add(shutterProxy);

  const mailProxy = makeProxy(0.9, 0.7, 0.7, 0, 1.45, mbFrontZ + 0.12);
  mailProxy.name = 'mail-slot-hit';
  mailProxy.userData.interactiveId = 'mail-slot';
  mailProxy.userData.label = '打开或关闭信箱投递口';
  mailbox.add(mailProxy);

  let unlockedState = Boolean(unlocked);
  let shutterOpen = unlockedState;
  let mailOpen = false;
  let shutterAngle = unlockedState ? OPEN_SHUTTER_ANGLE : 0;
  let mailAngle = 0;
  shutterPivot.rotation.x = shutterAngle;

  const applyWarmth = (openAmount) => {
    const glow = openAmount * openAmount * (3 - 2 * openAmount);
    interiorLight.intensity = 0.7 + glow * 2.1;
    counterLight.intensity = 0.12 + glow * 2.5;
    windowSpill.intensity = 0.28 + glow * 16;
    stripGlowMat.emissiveIntensity = 0.22 + glow * 0.85;
  };
  applyWarmth(THREE.MathUtils.clamp(shutterAngle / OPEN_SHUTTER_ANGLE, 0, 1));

  const delivery = createCardDelivery({
    mailbox,
    mailPivot,
    mbFrontZ,
    openAngle: OPEN_MAIL_ANGLE,
    setMailOpen: (open) => { mailOpen = open; },
    snapMailClosed: () => {
      mailAngle = 0;
      mailPivot.rotation.x = 0;
    },
  });

  const shutterInteractive = {
    id: 'kiosk-shutter',
    object: shutterProxy,
    label: unlockedState ? UNLOCKED_TEXT : LOCKED_TEXT,
    action: () => {
      if (!unlockedState) return LOCKED_TEXT;
      shutterOpen = true;
      return UNLOCKED_TEXT;
    },
  };
  shutterProxy.userData.label = shutterInteractive.label;

  const unlock = () => {
    unlockedState = true;
    shutterOpen = true;
    shutterInteractive.label = UNLOCKED_TEXT;
    shutterProxy.userData.label = UNLOCKED_TEXT;
  };

  const lock = () => {
    unlockedState = false;
    shutterOpen = false;
    shutterInteractive.label = LOCKED_TEXT;
    shutterProxy.userData.label = LOCKED_TEXT;
  };

  const interactives = [
    shutterInteractive,
    {
      id: 'mail-slot',
      object: mailProxy,
      label: '打开或关闭信箱投递口',
      action: () => {
        if (delivery.isDelivering()) return '贺卡正在投递，请稍候';
        mailOpen = !mailOpen;
        return mailOpen ? '信箱投递口已打开' : '信箱投递口已关闭';
      },
    },
  ];

  const update = (delta, elapsed, reducedMotion = false) => {
    const dt = Math.min(Math.max(delta || 0, 0), 0.1);
    const targetShutter = shutterOpen ? OPEN_SHUTTER_ANGLE : 0;
    const targetMail = mailOpen ? OPEN_MAIL_ANGLE : 0;
    if (reducedMotion) {
      shutterAngle = targetShutter;
      mailAngle = targetMail;
    } else {
      shutterAngle = THREE.MathUtils.damp(shutterAngle, targetShutter, 5.2, dt);
      mailAngle = THREE.MathUtils.damp(mailAngle, targetMail, 7.5, dt);
      if (Math.abs(targetShutter - shutterAngle) < 0.0005) shutterAngle = targetShutter;
      if (Math.abs(targetMail - mailAngle) < 0.0005) mailAngle = targetMail;
    }
    shutterPivot.rotation.x = shutterAngle;
    mailPivot.rotation.x = mailAngle;
    delivery.update(dt, reducedMotion);
    applyWarmth(THREE.MathUtils.clamp(shutterAngle / OPEN_SHUTTER_ANGLE, 0, 1));
  };

  const isAnimating = () =>
    delivery.isDelivering() ||
    shutterAngle !== (shutterOpen ? OPEN_SHUTTER_ANGLE : 0) ||
    mailAngle !== (mailOpen ? OPEN_MAIL_ANGLE : 0);

  return {
    group,
    interactives,
    update,
    isAnimating,
    deliverCard: delivery.deliverCard,
    isDelivering: delivery.isDelivering,
    unlock,
    lock,
    isUnlocked: () => unlockedState,
    setCards: cardWall.setCards,
  };
}
