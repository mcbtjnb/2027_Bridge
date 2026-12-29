import * as THREE from 'three';

const CARD_W = 0.72;
const CARD_H = 0.45;
const CARD_T = 0.012;
const ENTRY_SCALE = 0.6;
const ENTRY_PITCH = -1.5;
const SLOT_Y = 1.474;

const NORMAL_OPEN = 0.3;
const NORMAL_FLY = 1.38;
const NORMAL_INSERT = 0.25;
const REDUCED_OPEN = 0.16;
const REDUCED_FLY = 0.26;

const STAGES = [
  '信箱投递口正在打开',
  '贺卡正在飞向信箱',
  '贺卡已放入，投递口正在关闭',
  '贺卡已投入信箱',
];

const UI_FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif';
const SERIF_FONT = 'Georgia, "Times New Roman", serif';

const easeOutCubic = (x) => 1 - (1 - x) ** 3;
const easeInOutSine = (x) => -(Math.cos(Math.PI * x) - 1) / 2;
const cubic = (a, b, c, d, t) => {
  const s = 1 - t;
  return s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
};

function parseHex(value) {
  if (typeof value !== 'string') return [0xee, 0xe5, 0xd2];
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match) return [0xee, 0xe5, 0xd2];
  const hex = match[1].length === 3 ? match[1].replace(/./g, (c) => c + c) : match[1];
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

const toCss = (rgb) => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;

function drawSnowflake(ctx, cx, cy, r) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + cos * r, cy + sin * r);
    const bx = cx + cos * r * 0.58;
    const by = cy + sin * r * 0.58;
    for (const da of [-0.65, 0.65]) {
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(a + da) * r * 0.32, by + Math.sin(a + da) * r * 0.32);
    }
  }
  ctx.stroke();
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

function drawPaperBase(ctx, w, h, rgb, pattern) {
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  const lightInk = lum < 0.45;
  ctx.fillStyle = toCss(rgb);
  ctx.fillRect(0, 0, w, h);

  const sheen = ctx.createRadialGradient(w * 0.46, h * 0.38, 30, w * 0.5, h * 0.5, w * 0.72);
  sheen.addColorStop(0, lightInk ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.12)');
  sheen.addColorStop(1, lightInk ? 'rgba(0,0,0,0.1)' : 'rgba(80,60,35,0.06)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, w, h);

  let seed = 97;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 3600; i++) {
    const light = rand() > 0.5;
    ctx.fillStyle = lightInk
      ? (light ? `rgba(255,250,238,${0.03 + rand() * 0.04})` : `rgba(0,0,0,${0.02 + rand() * 0.03})`)
      : (light ? `rgba(255,252,244,${0.08 + rand() * 0.1})` : `rgba(92,74,48,${0.02 + rand() * 0.035})`);
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 1.6, 1 + rand() * 1.6);
  }
  ctx.lineWidth = 0.8;
  for (let i = 0; i < 140; i++) {
    const x = rand() * w;
    const y = rand() * h;
    ctx.strokeStyle = lightInk ? 'rgba(255,250,238,0.05)' : 'rgba(96,78,52,0.045)';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 10, y + (rand() - 0.5) * 6);
    ctx.stroke();
  }

  if (pattern === 'lines') {
    ctx.strokeStyle = lightInk ? 'rgba(250, 245, 232, 0.16)' : 'rgba(74, 62, 46, 0.12)';
    ctx.lineWidth = 1.5;
    for (let y = 140; y < h - 92; y += 40) {
      ctx.beginPath();
      ctx.moveTo(44, y);
      ctx.lineTo(w - 44, y);
      ctx.stroke();
    }
  } else if (pattern === 'snow') {
    ctx.lineCap = 'round';
    for (let i = 0; i < 130; i++) {
      const x = 34 + rand() * (w - 68);
      const y = 34 + rand() * (h - 68);
      const inText = x > 90 && x < w - 90 && y > 125 && y < h - 95;
      if (inText && rand() < 0.72) continue;
      const r = 1.6 + rand() * 2.1;
      ctx.fillStyle = lightInk ? `rgba(250, 246, 234, ${0.22 + rand() * 0.2})` : `rgba(70, 96, 112, ${0.16 + rand() * 0.14})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.lineWidth = 1.8;
    for (const [fx, fy, fr] of [[92, 168, 15], [w - 92, 168, 13], [80, h - 150, 12], [w - 84, h - 150, 15], [w * 0.5, 44, 10]]) {
      ctx.strokeStyle = lightInk ? 'rgba(250,246,234,0.3)' : 'rgba(70, 96, 112, 0.24)';
      drawSnowflake(ctx, fx, fy, fr);
    }
  }

  ctx.strokeStyle = lightInk ? 'rgba(250, 245, 230, 0.42)' : 'rgba(78, 64, 46, 0.28)';
  ctx.lineWidth = 2.4;
  ctx.strokeRect(18, 18, w - 36, h - 36);
  ctx.strokeStyle = lightInk ? 'rgba(250, 245, 230, 0.2)' : 'rgba(78, 64, 46, 0.15)';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(26, 26, w - 52, h - 52);
}

function drawCardFace(ctx, w, h, card) {
  const paper = card?.paper || {};
  const rgb = parseHex(paper.color);
  const pattern = ['plain', 'lines', 'snow'].includes(paper.pattern) ? paper.pattern : 'plain';
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  const lightInk = lum < 0.45;
  const ink = lightInk ? '#f7f1e2' : '#20333b';
  const bodyInk = lightInk ? 'rgba(247, 241, 226, 0.92)' : '#2d4048';
  const softInk = lightInk ? 'rgba(247, 241, 226, 0.76)' : '#5d6c70';
  const accent = lightInk ? '#e3b778' : '#8f4137';
  const accentBar = lightInk ? '#d8a464' : '#2f5646';

  drawPaperBase(ctx, w, h, rgb, pattern);

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = accent;
  ctx.fillRect(68, 60, 6, 24);
  ctx.fillStyle = lightInk ? '#f4ead4' : '#2f5646';
  ctx.font = `bold 27px ${SERIF_FONT}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
  ctx.fillText('NEW YEAR 2027', 88, 73);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  ctx.textAlign = 'right';
  ctx.fillStyle = softInk;
  ctx.font = `21px ${UI_FONT}`;
  ctx.fillText('新年贺卡', w - 68, 73);

  ctx.fillStyle = lightInk ? 'rgba(247,241,226,0.24)' : 'rgba(62, 76, 80, 0.2)';
  ctx.fillRect(68, 106, w - 136, 2);

  ctx.textAlign = 'left';
  ctx.fillStyle = ink;
  ctx.font = `bold 34px ${UI_FONT}`;
  ctx.fillText(fitText(ctx, `致 ${String(card?.recipient ?? '').trim() || '朋友'}`, w - 136), 68, 158);

  ctx.fillStyle = accentBar;
  ctx.fillRect(68, 196, 5, 32);
  ctx.fillStyle = ink;
  ctx.font = `bold 30px ${UI_FONT}`;
  ctx.fillText(fitText(ctx, String(card?.subject ?? '').trim() || '新年快乐', w - 154), 86, 213);

  ctx.fillStyle = bodyInk;
  ctx.font = `26px ${UI_FONT}`;
  const bodyLines = wrapLines(ctx, card?.body, w - 136, 5);
  bodyLines.forEach((line, i) => {
    ctx.fillText(line, 68, 274 + i * 42);
  });

  ctx.fillStyle = lightInk ? 'rgba(247,241,226,0.22)' : 'rgba(62, 76, 80, 0.16)';
  ctx.fillRect(68, 524, w - 136, 1.5);

  ctx.textAlign = 'right';
  ctx.fillStyle = ink;
  ctx.font = `bold 24px ${UI_FONT}`;
  ctx.fillText(card?.anonymous ? '匿名' : card?.authorName || '河畔来信者', w - 68, 567);
  ctx.textAlign = 'left';
}

export function createCardDelivery({ mailbox, mailPivot, mbFrontZ, openAngle, setMailOpen, snapMailClosed }) {
  let mesh = null;
  let frontMat = null;
  let edgeMat = null;
  let cardTex = null;

  let delivering = false;
  let phase = 'idle';
  let phaseReduced = false;
  let phaseTime = 0;
  let reduced = false;
  let activePromise = null;
  let resolveDone = null;
  let onStageCb = () => {};

  const startWorld = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const upVec = new THREE.Vector3(0, 1, 0);
  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const p3 = new THREE.Vector3();
  const pEnd = new THREE.Vector3();
  const switchPos = new THREE.Vector3();
  const switchQuat = new THREE.Quaternion();
  let switchScale = ENTRY_SCALE;
  let switchViaApproach = false;
  let switchApproachDur = 0;
  const mailboxWorldInv = new THREE.Matrix4();
  const lookMat = new THREE.Matrix4();
  const qMailWorld = new THREE.Quaternion();
  const qStartWorld = new THREE.Quaternion();
  const qStart = new THREE.Quaternion();
  const qFront = new THREE.Quaternion();
  const qInsert = new THREE.Quaternion().setFromEuler(new THREE.Euler(ENTRY_PITCH, 0, 0));

  const emit = (text) => {
    try {
      onStageCb(text);
    } catch (error) {
      console.error(error);
    }
  };

  const setOpacity = (alpha) => {
    if (!frontMat || !edgeMat) return;
    const fade = alpha < 1;
    for (const mat of [frontMat, edgeMat]) {
      if (mat.transparent !== fade) {
        mat.transparent = fade;
        mat.depthWrite = !fade;
        mat.needsUpdate = true;
      }
      mat.opacity = alpha;
    }
  };

  const cleanupCard = () => {
    if (mesh) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh = null;
    }
    if (frontMat) {
      frontMat.dispose();
      frontMat = null;
    }
    if (edgeMat) {
      edgeMat.dispose();
      edgeMat = null;
    }
    if (cardTex) {
      cardTex.dispose();
      cardTex = null;
    }
  };

  const buildCard = (card) => {
    if (typeof document === 'undefined') throw new Error('Card canvas requires a browser document');
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 640;
    const ctx = canvas.getContext('2d');
    const edgeColor = toCss(parseHex(card?.paper?.color));
    if (ctx) {
      drawCardFace(ctx, canvas.width, canvas.height, card);
      cardTex = new THREE.CanvasTexture(canvas);
      cardTex.colorSpace = THREE.SRGBColorSpace;
      cardTex.anisotropy = 4;
    }
    frontMat = new THREE.MeshStandardMaterial({
      map: cardTex,
      color: cardTex ? 0xffffff : edgeColor,
      roughness: 0.84,
      metalness: 0,
      emissive: cardTex ? 0xffffff : edgeColor,
      emissiveMap: cardTex,
      emissiveIntensity: cardTex ? 0.3 : 0.1,
    });
    edgeMat = new THREE.MeshStandardMaterial({
      color: edgeColor,
      roughness: 0.86,
      metalness: 0,
      emissive: edgeColor,
      emissiveIntensity: 0.1,
    });
    mesh = new THREE.Mesh(new THREE.BoxGeometry(CARD_W, CARD_H, CARD_T), [edgeMat, edgeMat, edgeMat, edgeMat, frontMat, edgeMat]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  };

  const isDelivering = () => delivering;

  const enterReducedInsert = (viaApproach = false) => {
    switchPos.copy(mesh.position);
    switchQuat.copy(mesh.quaternion);
    switchScale = mesh.scale.x;
    const approachDist = switchPos.distanceTo(p3);
    switchViaApproach = viaApproach && approachDist > 1e-3;
    switchApproachDur = switchViaApproach
      ? THREE.MathUtils.clamp((approachDist * Math.PI) / 12, 0.12, 1.2)
      : 0;
    phaseReduced = true;
    phase = 'inserting';
    phaseTime = 0;
    setOpacity(1);
  };

  const beginFlight = (reducedMode, viaApproach = false) => {
    if (reducedMode) {
      enterReducedInsert(viaApproach);
    } else {
      phaseReduced = false;
      phase = 'flying';
      phaseTime = 0;
    }
    emit(STAGES[1]);
  };

  const finishInsert = () => {
    cleanupCard();
    setMailOpen(false);
    phase = 'closing';
    phaseTime = 0;
    emit(STAGES[2]);
  };

  const finishDelivery = () => {
    cleanupCard();
    delivering = false;
    phase = 'idle';
    phaseTime = 0;
    const resolve = resolveDone;
    resolveDone = null;
    activePromise = null;
    emit(STAGES[3]);
    onStageCb = () => {};
    if (resolve) resolve(true);
  };

  const deliverCard = (card, options = {}) => {
    if (delivering) return activePromise;
    const { camera, reducedMotion = false, onStage = () => {} } = options || {};
    onStageCb = typeof onStage === 'function' ? onStage : () => {};
    reduced = Boolean(reducedMotion);

    try {
      if (!camera || typeof camera.localToWorld !== 'function' || !camera.matrixWorld?.isMatrix4) {
        throw new Error('deliverCard requires a valid THREE camera');
      }
      cleanupCard();
      camera.updateWorldMatrix(true, false);
      mailbox.updateWorldMatrix(true, false);

      startWorld.set(0, -0.35, -2.8);
      camera.localToWorld(startWorld);
      camera.getWorldPosition(camPos);
      if (!Number.isFinite(startWorld.x + startWorld.y + startWorld.z) ||
          !Number.isFinite(camPos.x + camPos.y + camPos.z) ||
          startWorld.distanceToSquared(camPos) < 0.25) {
        throw new Error('Invalid camera transform for card delivery');
      }

      mailboxWorldInv.copy(mailbox.matrixWorld).invert();
      mailbox.getWorldQuaternion(qMailWorld).invert();
      lookMat.lookAt(camPos, startWorld, upVec);
      qStartWorld.setFromRotationMatrix(lookMat);
      qStart.copy(qStartWorld).premultiply(qMailWorld);
      qFront.identity();

      p0.copy(startWorld).applyMatrix4(mailboxWorldInv);
      p0.z = Math.max(p0.z, mbFrontZ + 2.4);

      p3.set(0, SLOT_Y, mbFrontZ + 0.42);
      mailbox.localToWorld(p3).applyMatrix4(mailboxWorldInv);

      pEnd.set(0, SLOT_Y, mbFrontZ - 0.113);
      mailbox.localToWorld(pEnd).applyMatrix4(mailboxWorldInv);

      p2.set(0, SLOT_Y, mbFrontZ + 0.42 + 2.1);
      mailbox.localToWorld(p2).applyMatrix4(mailboxWorldInv);

      p1.lerpVectors(p0, p3, 0.22);
      p1.y = p0.y + 0.85;

      buildCard(card);
      mailbox.add(mesh);
      if (reduced) {
        mesh.position.copy(p3);
        mesh.quaternion.copy(qInsert);
        mesh.scale.setScalar(ENTRY_SCALE);
        setOpacity(0);
      } else {
        mesh.position.copy(p0);
        mesh.quaternion.copy(qStart);
        mesh.scale.setScalar(0.55);
      }

      activePromise = new Promise((resolve) => { resolveDone = resolve; });
      delivering = true;
      phase = 'opening';
      phaseReduced = reduced;
      phaseTime = 0;
      setMailOpen(true);
      emit(STAGES[0]);
      return activePromise;
    } catch (error) {
      cleanupCard();
      delivering = false;
      phase = 'idle';
      phaseTime = 0;
      activePromise = null;
      resolveDone = null;
      onStageCb = () => {};
      setMailOpen(false);
      if (snapMailClosed) snapMailClosed();
      return Promise.reject(error);
    }
  };

  const update = (delta, updateReduced = false) => {
    if (!delivering) return;
    const dt = Math.min(Math.max(delta || 0, 0), 0.1);
    const isReduced = reduced || updateReduced;
    phaseTime += dt;

    if (phase === 'opening') {
      if (isReduced && !phaseReduced) {
        beginFlight(true, true);
      } else if (isReduced) {
        const k = Math.min(phaseTime / REDUCED_OPEN, 1);
        mesh.position.copy(p3);
        mesh.quaternion.copy(qInsert);
        mesh.scale.setScalar(ENTRY_SCALE);
        setOpacity(easeOutCubic(k));
        if (phaseTime >= REDUCED_OPEN && mailPivot.rotation.x <= openAngle * 0.5) {
          beginFlight(true);
        }
      } else {
        const k = Math.min(phaseTime / NORMAL_OPEN, 1);
        mesh.position.copy(p0);
        mesh.quaternion.copy(qStart);
        mesh.scale.setScalar(0.55 + 0.45 * easeOutCubic(k));
        if (phaseTime >= NORMAL_OPEN && mailPivot.rotation.x <= openAngle * 0.88) {
          beginFlight(false);
        }
      }
    } else if (phase === 'flying') {
      if (isReduced) {
        enterReducedInsert(true);
        return;
      }
      const u = easeInOutSine(Math.min(phaseTime / NORMAL_FLY, 1));
      mesh.position.set(cubic(p0.x, p1.x, p2.x, p3.x, u), cubic(p0.y, p1.y, p2.y, p3.y, u), cubic(p0.z, p1.z, p2.z, p3.z, u));
      if (u <= 0.6) {
        mesh.quaternion.slerpQuaternions(qStart, qFront, THREE.MathUtils.smoothstep(u, 0, 0.6));
      } else {
        mesh.quaternion.slerpQuaternions(qFront, qInsert, THREE.MathUtils.smoothstep(u, 0.6, 1));
      }
      mesh.scale.setScalar(1 - (1 - ENTRY_SCALE) * THREE.MathUtils.smoothstep(u, 0.55, 1));
      if (phaseTime >= NORMAL_FLY) {
        phase = 'inserting';
        phaseReduced = false;
        phaseTime = 0;
      }
    } else if (phase === 'inserting') {
      if (isReduced && !phaseReduced) enterReducedInsert(false);
      if (phaseReduced && switchViaApproach) {
        if (phaseTime < switchApproachDur) {
          const u = phaseTime / switchApproachDur;
          const k = easeInOutSine(u);
          const s = THREE.MathUtils.smoothstep(u, 0, 1);
          mesh.position.lerpVectors(switchPos, p3, k);
          mesh.quaternion.slerpQuaternions(switchQuat, qInsert, s);
          mesh.scale.setScalar(THREE.MathUtils.lerp(switchScale, ENTRY_SCALE, s));
        } else {
          const k = easeInOutSine(Math.min((phaseTime - switchApproachDur) / REDUCED_FLY, 1));
          mesh.position.lerpVectors(p3, pEnd, k);
          mesh.quaternion.copy(qInsert);
          mesh.scale.setScalar(ENTRY_SCALE);
        }
        if (phaseTime >= switchApproachDur + REDUCED_FLY) finishInsert();
      } else if (phaseReduced) {
        const t = Math.min(phaseTime / REDUCED_FLY, 1);
        mesh.position.lerpVectors(switchPos, pEnd, easeInOutSine(t));
        mesh.quaternion.slerpQuaternions(switchQuat, qInsert, THREE.MathUtils.smoothstep(t, 0, 0.65));
        mesh.scale.setScalar(THREE.MathUtils.lerp(switchScale, ENTRY_SCALE, t));
        if (t >= 1) finishInsert();
      } else {
        const t = Math.min(phaseTime / NORMAL_INSERT, 1);
        mesh.position.lerpVectors(p3, pEnd, easeInOutSine(t));
        mesh.quaternion.copy(qInsert);
        mesh.scale.setScalar(ENTRY_SCALE);
        if (t >= 1) finishInsert();
      }
    } else if (phase === 'closing') {
      if (mailPivot.rotation.x !== 0) phaseTime = 0;
      else if (phaseTime >= 0.06) finishDelivery();
    }
  };

  return { deliverCard, isDelivering, update };
}
