import * as THREE from 'three';

const MAX_CARDS = 8;
const CARD_W = 0.99;
const CARD_H = 0.66;
const BOARD_Z = -1.9;

const SLOTS = [
  [-1.8, 3.38, -0.028],
  [-0.6, 3.36, 0.022],
  [0.6, 3.38, -0.02],
  [1.8, 3.37, 0.03],
  [-1.8, 2.58, 0.024],
  [-0.6, 2.57, -0.026],
  [0.6, 2.58, 0.018],
  [1.8, 2.57, -0.022],
];

const UI_FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif';
const SERIF_FONT = 'Georgia, "Times New Roman", serif';

function parseHex(value, fallback = [0xee, 0xe5, 0xd2]) {
  if (typeof value !== 'string') return fallback;
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match) return fallback;
  const hex = match[1].length === 3 ? match[1].replace(/./g, (c) => c + c) : match[1];
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

function fitText(ctx, text, maxWidth) {
  const str = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (ctx.measureText(str).width <= maxWidth) return str;
  const chars = Array.from(str);
  while (chars.length > 1) {
    chars.pop();
    const candidate = chars.join('');
    if (ctx.measureText(`${candidate}…`).width <= maxWidth) return `${candidate}…`;
  }
  return '…';
}

function wrapLines(ctx, text, maxWidth, maxLines) {
  const chars = Array.from(String(text ?? '').replace(/\s+/g, ' ').trim());
  if (!chars.length) return [];
  const lines = [];
  let line = '';
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (line && ctx.measureText(line + ch).width > maxWidth) {
      if (lines.length === maxLines - 1) {
        let short = line;
        while (Array.from(short).length > 1 && ctx.measureText(`${short}…`).width > maxWidth) {
          short = Array.from(short).slice(0, -1).join('');
        }
        lines.push(`${short}…`);
        return lines;
      }
      lines.push(line);
      line = '';
      while (i < chars.length && chars[i] === ' ') i++;
      continue;
    }
    line += ch;
    i++;
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

function makeSurface(w, h) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  return ctx ? { canvas, ctx } : null;
}

function drawPaperSurface(ctx, w, h, color, pattern) {
  const rgb = parseHex(color);
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  const lightInk = lum < 0.45;
  ctx.fillStyle = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  ctx.fillRect(0, 0, w, h);

  let seed = 53;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = rand() > 0.5
      ? `rgba(255,252,244,${0.05 + rand() * 0.08})`
      : (lightInk ? `rgba(0,0,0,${0.02 + rand() * 0.03})` : `rgba(90,72,46,${0.02 + rand() * 0.03})`);
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 1.4, 1 + rand() * 1.4);
  }

  if (pattern === 'lines') {
    ctx.strokeStyle = lightInk ? 'rgba(250,245,232,0.16)' : 'rgba(74,62,46,0.12)';
    ctx.lineWidth = 1.2;
    for (let y = 88; y < h - 52; y += 36) {
      ctx.beginPath();
      ctx.moveTo(24, y);
      ctx.lineTo(w - 24, y);
      ctx.stroke();
    }
  } else if (pattern === 'snow') {
    for (let i = 0; i < 60; i++) {
      const x = 18 + rand() * (w - 36);
      const y = 20 + rand() * (h - 40);
      ctx.fillStyle = lightInk ? 'rgba(250,246,234,0.28)' : 'rgba(70,96,112,0.18)';
      ctx.beginPath();
      ctx.arc(x, y, 1.2 + rand() * 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.strokeStyle = lightInk ? 'rgba(250,245,230,0.4)' : 'rgba(78,64,46,0.26)';
  ctx.lineWidth = 2;
  ctx.strokeRect(9, 9, w - 18, h - 18);
  return { lightInk };
}

function makeCardTexture(card) {
  const surface = makeSurface(480, 320);
  if (!surface) return null;
  const { canvas, ctx } = surface;
  const paper = card?.paper || {};
  const { lightInk } = drawPaperSurface(ctx, canvas.width, canvas.height, paper.color, paper.pattern);
  const ink = lightInk ? '#f7f1e2' : '#20333b';
  const softInk = lightInk ? 'rgba(247,241,226,0.78)' : '#5d6c70';

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = lightInk ? '#e3b778' : '#8f4137';
  ctx.font = `bold 16px ${SERIF_FONT}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '2px';
  ctx.fillText('NEW YEAR 2027', 28, 40);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  ctx.fillStyle = ink;
  ctx.font = `bold 30px ${UI_FONT}`;
  ctx.fillText(fitText(ctx, `致 ${String(card?.recipient ?? '').trim() || '朋友'}`, 424), 28, 86);

  ctx.fillStyle = lightInk ? '#f4ead4' : '#2f5646';
  ctx.font = `bold 26px ${UI_FONT}`;
  wrapLines(ctx, String(card?.subject ?? '').trim() || '新年快乐', 424, 2)
    .forEach((line, i) => ctx.fillText(line, 28, 134 + i * 34));

  ctx.fillStyle = lightInk ? 'rgba(247,241,226,0.22)' : 'rgba(62,76,80,0.18)';
  ctx.fillRect(28, 236, 424, 1.5);

  ctx.textAlign = 'right';
  ctx.fillStyle = ink;
  ctx.font = `bold 20px ${UI_FONT}`;
  ctx.fillText(fitText(ctx, card?.anonymous ? '匿名' : card?.authorName || '河畔来信者', 240), 452, 270);
  ctx.textAlign = 'left';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeEmptyTexture() {
  const surface = makeSurface(480, 320);
  if (!surface) return null;
  const { canvas, ctx } = surface;
  drawPaperSurface(ctx, canvas.width, canvas.height, '#f3ecdc', 'plain');
  ctx.strokeStyle = 'rgba(47, 86, 70, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(20, 20, 440, 280);

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#8f4137';
  ctx.font = `bold 19px ${SERIF_FONT}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
  ctx.fillText('NEW YEAR 2027', 240, 86);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  ctx.fillStyle = '#24463a';
  ctx.font = `bold 54px ${UI_FONT}`;
  ctx.fillText('新年贺卡', 240, 152);

  ctx.fillStyle = '#5d6c70';
  ctx.font = `26px ${UI_FONT}`;
  ctx.fillText('等待第一张贺卡', 240, 218);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createCardWall({ parent, z = BOARD_Z } = {}) {
  const group = new THREE.Group();
  group.name = 'kiosk-card-wall';
  if (parent) parent.add(group);

  const sharedGeo = (geo) => {
    geo.userData.shared = true;
    return geo;
  };
  const sharedMat = (mat) => {
    mat.userData.shared = true;
    return mat;
  };

  const cardGeo = sharedGeo(new THREE.PlaneGeometry(CARD_W, CARD_H));
  const clipGeo = sharedGeo(new THREE.BoxGeometry(0.048, 0.11, 0.036));
  const loopGeo = sharedGeo(new THREE.TorusGeometry(0.022, 0.0045, 6, 14));
  const clipMat = sharedMat(new THREE.MeshStandardMaterial({ color: 0xc4a171, roughness: 0.82, metalness: 0 }));
  const loopMat = sharedMat(new THREE.MeshStandardMaterial({ color: 0x5c4a34, roughness: 1, metalness: 0 }));

  const releaseItems = () => {
    const textures = new Set();
    const materials = new Set();
    const geometries = new Set();
    group.traverse((obj) => {
      if (!obj.isMesh) return;
      if (obj.geometry && !obj.geometry.userData.shared) geometries.add(obj.geometry);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat || mat.userData.shared) continue;
        materials.add(mat);
        for (const value of Object.values(mat)) {
          if (value && value.isTexture) textures.add(value);
        }
      }
    });
    group.clear();
    textures.forEach((tex) => tex.dispose());
    materials.forEach((mat) => mat.dispose());
    geometries.forEach((geo) => geo.dispose());
  };

  const addItem = (texture, x, y, angle, scale = 1) => {
    const holder = new THREE.Group();
    holder.position.set(x, y, z);
    holder.rotation.set(0, 0, angle);

    const paper = new THREE.Mesh(cardGeo, new THREE.MeshStandardMaterial({
      map: texture,
      color: texture ? 0xffffff : 0xf3ecdc,
      emissive: texture ? 0xffffff : 0x000000,
      emissiveMap: texture,
      emissiveIntensity: 0.12,
      roughness: 0.9,
      metalness: 0,
    }));
    paper.name = 'wall-card';
    paper.scale.setScalar(scale);
    paper.receiveShadow = true;
    paper.castShadow = false;

    const clip = new THREE.Mesh(clipGeo, clipMat);
    clip.position.set(0, (CARD_H / 2 - 0.01) * scale, 0.012);
    clip.receiveShadow = true;

    const loop = new THREE.Mesh(loopGeo, loopMat);
    loop.position.set(0, (CARD_H / 2 + 0.012) * scale, 0.004);

    holder.add(paper, clip, loop);
    group.add(holder);
  };

  let cardsSignature = null;
  const setCards = (cards) => {
    const list = Array.isArray(cards) ? cards.slice(0, MAX_CARDS) : [];
    const signature = JSON.stringify(list.map((card) => [
      card?.recipient, card?.subject, card?.body, card?.anonymous, card?.authorName,
      card?.paper?.color, card?.paper?.pattern,
    ]));
    if (signature === cardsSignature) return;
    cardsSignature = signature;
    releaseItems();
    if (!list.length) {
      addItem(makeEmptyTexture(), 0, 2.95, -0.018, 1.24);
      return;
    }
    list.forEach((card, i) => {
      const [x, y, angle] = SLOTS[i];
      addItem(makeCardTexture(card), x, y, angle);
    });
  };

  setCards([]);

  return { group, setCards };
}
