import './auth/frameGuard.js';
import './style.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { WORLD, PALETTE } from './config.js';
import { createLandmarks } from './scene/landmarks.js';
import { createPromenade } from './scene/promenade.js';
import { createKiosk } from './scene/kiosk.js';
import { createPlayground } from './scene/playground.js';
import { createRiver, createSky, createSnow } from './scene/effects.js';
import { createFireworks } from './scene/fireworks.js';
import { installNightEnvironment, createContactShadows, linkPuddleReflection } from './scene/details.js';
import { createCardComposer } from './cards/composer.js';
import { createCardLibrary } from './cards/cardLibrary.js';
import { NEW_YEAR_AT, newYearPreviewRequested, scheduleNewYearUnlock } from './cards/newYear.js';
import { createNewYearCountdown } from './cards/countdown.js';
import { createCardSession } from './auth/session.js';
import { createAuthUI } from './auth/login.js';
import { createAdminPanel } from './auth/admin.js';

const app = document.querySelector('#app');
const loading = document.querySelector('#loading');
const label = document.querySelector('#scene-label');
const hint = document.querySelector('#hint');
const hintText = hint.querySelector('span');
const announcement = document.querySelector('#announcement');
 const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarseQuery = window.matchMedia('(pointer: coarse)');
let reducedMotion = reducedQuery.matches;
let coarse = coarseQuery.matches;
const PORTRAIT_YAW = { min: -0.34, max: 0.22, initial: 0.22 };

function showError(error) {
  console.error(error);
  loading.hidden = true;
  const panel = document.querySelector('#error');
  panel.hidden = false;
  panel.textContent = '场景暂时无法启动，请刷新页面重试。详细原因请查看浏览器控制台。';
}

function init() {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '三维雪景。写一张新年贺卡并投入信箱，跨年后点击小邮局打开贺卡墙。手机可单指拖动环顾。');
  app.prepend(canvas);
  renderer.setClearColor(PALETTE.night);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.86;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  RectAreaLightUniformsLib.init();

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PALETTE.night);
  scene.fog = new THREE.Fog(PALETTE.fog, 72, 340);
  const environment = installNightEnvironment(renderer, scene);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.15, 650);
  camera.position.fromArray(WORLD.cameraPosition);

  const hemisphere = new THREE.HemisphereLight(0x87a9d1, 0x071019, 1.25);
  scene.add(hemisphere);
  const moonlight = new THREE.DirectionalLight(0x8fb5dc, 2.1);
  moonlight.position.set(-22, 32, 18);
  moonlight.castShadow = true;
  moonlight.shadow.mapSize.set(coarse ? 1024 : 2048, coarse ? 1024 : 2048);
  Object.assign(moonlight.shadow.camera, { left: -32, right: 32, top: 28, bottom: -25, near: 1, far: 95 });
  moonlight.shadow.bias = -0.0004;
  moonlight.shadow.normalBias = 0.035;
  scene.add(moonlight);
  const softFill = new THREE.RectAreaLight(0xa9bed4, 5.5, 13, 9);
  softFill.position.set(-6, 7, 9);
  softFill.lookAt(-6, 2, -3);
  scene.add(softFill);

  let assetsReady = false;
  const loadDeadline = performance.now() + 8000;
  const manager = new THREE.LoadingManager();
  manager.onLoad = () => { assetsReady = true; };
  manager.onError = (url) => console.warn(`素材加载失败：${url}`);

  scene.add(createSky({ manager }));
  const river = createRiver({ coarse });
  const promenade = createPromenade({ manager });
  const previewUnlocked = newYearPreviewRequested();
  const kiosk = createKiosk({ manager, unlocked: previewUnlocked || Date.now() >= NEW_YEAR_AT });
  linkPuddleReflection(river.water, promenade.reflectiveMesh);
  const modules = [
    createLandmarks({ manager }),
    river,
    promenade,
    kiosk,
    createPlayground({ manager }),
  ];
  const snow = createSnow({ coarse });
  const fireworks = createFireworks({ coarse });
  modules.push(snow, fireworks);
  modules.forEach((module) => scene.add(module.group));
  if (previewUnlocked || Date.now() >= NEW_YEAR_AT) fireworks.start();
  scene.add(createContactShadows());

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), coarse ? 0.24 : 0.32, 0.35, 0.9);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  composer.addPass(new ShaderPass({
    uniforms: { tDiffuse: { value: null } },
    vertexShader: `varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform sampler2D tDiffuse;
      varying vec2 vUv;
      void main() {
        vec4 source = texture2D(tDiffuse, vUv);
        float luma = dot(source.rgb, vec3(0.2126, 0.7152, 0.0722));
        vec3 color = mix(vec3(luma), source.rgb, 0.86) * vec3(0.98, 1.0, 1.025);
        gl_FragColor = vec4(clamp(color + vec3(0.002, 0.003, 0.005), 0.0, 1.0), source.a);
      }`,
  }));

  const interactions = new Map();
  const interactiveRoots = [];
  modules.forEach((module) => {
    module.interactives?.forEach((entry) => {
      interactiveRoots.push(entry.object);
      entry.object.traverse((object) => interactions.set(object, entry));
    });
  });
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const mouse = new THREE.Vector2();
  const smoothMouse = new THREE.Vector2();
  let hovered = null;
  let hoverRaf = 0;
  let pendingPointer = null;
  let down = null;
  let targetYaw = 0;
  let yaw = 0;
  let portrait = false;
  let hintTimer;
  let quietTimer;
  let hintQuietAfter = true;
  let needsRender = true;
  const defaultHint = () => coarse
    ? '单指拖动环顾 · 轻点售卖窗、信箱与转盘'
    : '移动鼠标环顾 · 点击邮局售卖窗、信箱与转盘';

  function showHint(text = defaultHint(), quietAfter = true) {
    if (hintText.textContent === text && hintQuietAfter === quietAfter && !hint.classList.contains('is-quiet')) return;
    hintQuietAfter = quietAfter;
    clearTimeout(hintTimer);
    clearTimeout(quietTimer);
    hintText.textContent = text;
    hint.classList.remove('is-quiet');
    if (quietAfter) quietTimer = setTimeout(() => hint.classList.add('is-quiet'), 7000);
  }

  let countdownBadge = null;
  const syncCountdownBadge = (modalOpen = false) => countdownBadge?.setSuppressed(modalOpen || !authenticated || !sceneReady);
  const cardLibrary = createCardLibrary({
    root: app,
    onOpen: () => { syncCountdownBadge(true); showHint('正在查看全部贺卡', false); },
    onClose: () => { needsRender = true; syncCountdownBadge(false); showHint(); },
  });
  if (!previewUnlocked && Date.now() < NEW_YEAR_AT) {
    countdownBadge = createNewYearCountdown({ root: app });
    countdownBadge.setSuppressed(true);
  }
  const syncCards = (cards) => {
    kiosk.setCards(cards);
    cardLibrary.update(cards);
    needsRender = true;
  };
  syncCards([]);
  let sceneReady = false;
  let authenticated = false;
  let pendingSync = null;
  let sessionSequence = 0;
  let activeGroupId = '';
  let authUI;
  let cardSession;
  let adminPanel;
  function syncEntrance() {
    const ready = sceneReady && authenticated;
    cardComposer.trigger.classList.toggle('is-ready', ready);
    cardLibrary.trigger.classList.toggle('is-ready', ready && kiosk.isUnlocked());
  }
  const cancelUnlock = kiosk.isUnlocked() ? () => {} : scheduleNewYearUnlock(() => {
    fireworks.start();
    kiosk.unlock();
    syncEntrance();
    announcement.textContent = '小邮局已开放，点击查看新年贺卡';
    showHint('小邮局已开放，点击查看新年贺卡', false);
    renderer.shadowMap.needsUpdate = true;
    needsRender = true;
  });

  const cardComposer = createCardComposer({
    root: app,
    announce: (message) => { announcement.textContent = message; },
    onOpen: () => { syncCountdownBadge(true); showHint('写下此刻想说的话', false); },
    onClose: () => { syncCountdownBadge(false); showHint(); },
    onDeliver: async (card) => {
      const current = cardSession?.current;
      if (!current) throw new Error('请先进入分组');
      const boundary = sessionSequence;
      const userId = current.user.id;
      const groupId = current.group.id;
      const active = () => boundary === sessionSequence && cardSession?.current?.user.id === userId && cardSession?.current?.group.id === groupId;
      const draft = { ...card };
      const signature = JSON.stringify(draft);
      hovered = null;
      down = null;
      mouse.set(0, 0);
      targetYaw = portrait ? PORTRAIT_YAW.initial : 0;
      canvas.style.cursor = 'default';
      clearTimeout(hintTimer);
      clearTimeout(quietTimer);
      canvas.focus({ preventScroll: true });
      try {
        if (pendingSync?.signature !== signature) {
          const delivered = await kiosk.deliverCard(draft, {
            camera,
            reducedMotion,
            onStage: (message) => {
              if (!active()) return;
              announcement.textContent = message;
              showHint(message, false);
            },
          });
          if (!active()) return false;
          if (!delivered) return false;
          pendingSync = {
            signature,
            clientId: globalThis.crypto?.randomUUID?.() || `card-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
          };
        }
        await cardSession.saveCard(draft, pendingSync.clientId);
        if (!active()) return false;
        pendingSync = null;
        showHint(`贺卡已同步到「${current.group.name}」`, false);
        hintTimer = setTimeout(() => showHint(), 3200);
        return true;
      } catch (error) {
        if (!active()) throw error;
        if (pendingSync?.signature === signature) error.syncPending = true;
        console.error('贺卡投递失败：', error);
        showHint(error.syncPending ? '贺卡已投入，等待同步到本组' : '投递未完成，请重试', false);
        throw error;
      }
    },
  });

  function enterSession(current) {
    if (activeGroupId !== current.group.id) {
      sessionSequence += 1;
      pendingSync = null;
      activeGroupId = current.group.id;
      cardComposer.reset();
    }
    cardComposer.setUsername(current.user.name);
    authenticated = true;
    adminPanel?.setSession(current);
    needsRender = true;
    syncEntrance();
    syncCountdownBadge();
  }

  function leaveSession() {
    sessionSequence += 1;
    activeGroupId = '';
    authenticated = false;
    adminPanel?.setSession(null);
    if (!previewUnlocked && Date.now() < NEW_YEAR_AT) kiosk.lock();
    pendingSync = null;
    cardComposer.reset();
    cardComposer.setUsername('河畔来信者');
    cardLibrary.close();
    authUI?.setSession(null);
    syncCountdownBadge();
    needsRender = true;
    syncEntrance();
  }

  cardSession = createCardSession({
    onCards: syncCards,
    onStatus: (status) => authUI?.setConnection(status),
    onExpired: (profile) => {
      leaveSession();
      authUI.showLogin(profile, '登录会话已失效，请重新连接分组。');
    },
    onExternalSession: (current) => {
      enterSession(current);
      authUI.completeLogin(current);
    },
    onExternalLogout: (profile, switching = false) => {
      leaveSession();
      authUI.showLogin(profile, switching ? '正在同步其他标签页的登录状态…' : '已在其他标签页退出登录。');
    },
  });

  adminPanel = createAdminPanel({
    root: app,
    session: cardSession,
    onSession: (current) => {
      enterSession(current);
      authUI?.setSession(current);
    },
    onOpen: () => { syncCountdownBadge(true); showHint('正在管理邮局', false); },
    onClose: () => { needsRender = true; syncCountdownBadge(false); showHint(); },
  });

  authUI = createAuthUI({
    root: app,
    onLogin: async (details) => {
      const current = await cardSession.login(details);
      if (!current) throw new Error('页面正在关闭，请稍后重试');
      if (current.mfaRequired || current.groupSelectionRequired) return current;
      enterSession(current);
      return current;
    },
    onRegister: (details) => cardSession.register(details),
    onGetAuthConfig: () => cardSession.getAuthConfig(),
    onSendSms: (details) => cardSession.sendSmsCode(details),
    onResetPassword: (details) => cardSession.resetPasswordBySms(details),
    onBindPhone: (details) => cardSession.updatePhone(details),
    onRefreshSession: () => cardSession.refresh(),
    onUpdateProfile: async (displayName) => {
      const current = await cardSession.updateProfile(displayName);
      cardComposer.setUsername(current.user.name);
      return current;
    },
    onUpdatePassword: async (details) => {
      const next = await cardSession.updatePassword(details);
      enterSession(next);
      return next;
    },
    onSwitchGroup: async (groupId) => {
      const next = await cardSession.switchGroup(groupId);
      enterSession(next);
      return next;
    },
    onJoinGroup: async (inviteCode) => {
      const next = await cardSession.joinGroup(inviteCode);
      enterSession(next);
      return next;
    },
    onSetupTotp: (currentPassword) => cardSession.setupTotp(currentPassword),
    onEnableTotp: async (code) => {
      const result = await cardSession.enableTotp(code);
      enterSession(result.session);
      return result;
    },
    onDisableTotp: async (details) => {
      const next = await cardSession.disableTotp(details);
      enterSession(next);
      return next;
    },
    onRotateInvite: (currentPassword) => cardSession.rotateInvite(currentPassword),
    onLogout: () => {
      cardSession.logout();
      leaveSession();
      authUI.showLogin();
      return true;
    },
    onEntered: () => {
      canvas.focus({ preventScroll: true });
      showHint();
    },
  });

  async function restoreSession() {
    const hadToken = cardSession.hasToken;
    try {
      const current = await cardSession.restore();
      if (current) {
        enterSession(current);
        authUI.completeLogin(current);
      } else if (!hadToken) {
        leaveSession();
        authUI.showLogin();
      }
    } catch (error) {
      if (error.code === 'STALE_REQUEST') return;
      leaveSession();
      authUI.showLogin(null, error.message);
    }
  }
  restoreSession();

  function entryAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    pointer.set((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(interactiveRoots, true);
    for (const hit of hits) {
      const entry = interactions.get(hit.object);
      if (entry) return entry;
    }
    return null;
  }

  function activate(entry) {
    if (!entry || kiosk.isDelivering()) return;
    if (entry.id === 'kiosk-shutter' && kiosk.isUnlocked()) {
      cardLibrary.open();
      announcement.textContent = '正在打开新年贺卡墙';
      return;
    }
    const message = entry.action();
    announcement.textContent = message;
    showHint(message, false);
    hintTimer = setTimeout(() => showHint(), 2200);
    renderer.shadowMap.needsUpdate = true;
    needsRender = true;
  }

  function updateHover() {
    if (!pendingPointer || down || kiosk.isDelivering()) return;
    const next = entryAt(pendingPointer.clientX, pendingPointer.clientY);
    if (next === hovered) return;
    hovered = next;
    canvas.style.cursor = hovered ? 'pointer' : 'default';
    if (hovered) showHint(hovered.label, false);
    else showHint();
  }

  function scheduleHover(event) {
    pendingPointer = { clientX: event.clientX, clientY: event.clientY };
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      updateHover();
    });
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (kiosk.isDelivering()  || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    down = { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY, distance: 0, type: event.pointerType };
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = event.pointerType === 'touch' ? 'grabbing' : canvas.style.cursor;
    showHint(defaultHint(), false);
  });

  canvas.addEventListener('pointermove', (event) => {
    if (kiosk.isDelivering() ) return;
    if (event.pointerType === 'mouse') {
      mouse.set(event.clientX / window.innerWidth * 2 - 1, -(event.clientY / window.innerHeight * 2 - 1));
    }
    if (!down || down.id !== event.pointerId) {
      scheduleHover(event);
      return;
    }
    const dx = event.clientX - down.lastX;
    const dy = event.clientY - down.lastY;
    down.distance += Math.hypot(dx, dy);
    down.lastX = event.clientX;
    down.lastY = event.clientY;
    if (down.type !== 'mouse' || portrait) {
      targetYaw = THREE.MathUtils.clamp(targetYaw - dx * 0.0032, PORTRAIT_YAW.min, PORTRAIT_YAW.max);
      needsRender = true;
    }
  });

  function finishPointer(event) {
    if (!down || down.id !== event.pointerId) return;
    const gesture = down;
    down = null;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    canvas.style.cursor = 'default';
    if (gesture.distance < (gesture.type === 'touch' ? 10 : 6)) activate(entryAt(event.clientX, event.clientY));
    else showHint();
  }
  canvas.addEventListener('pointerup', finishPointer);
  canvas.addEventListener('pointercancel', () => { down = null; if (!kiosk.isDelivering()) showHint(); });
  canvas.addEventListener('pointerleave', () => {
    mouse.set(0, 0);
    pendingPointer = null;
    cancelAnimationFrame(hoverRaf);
    hoverRaf = 0;
    hovered = null;
    canvas.style.cursor = 'default';
    if (!down && !kiosk.isDelivering()) showHint();
  });

  canvas.addEventListener('keydown', (event) => {
    if (kiosk.isDelivering()) return;
     const index = Number(event.key) - 1;
    const entries = modules.flatMap((module) => module.interactives || []);
    if (index >= 0 && index < entries.length) {
      event.preventDefault();
      activate(entries[index]);
    }
    if (event.key.toLowerCase() === 'r') {
      targetYaw = portrait ? PORTRAIT_YAW.initial : 0;
      needsRender = true;
      showHint('视角已复位');
    }
  });

  const MAX_RENDER_PIXELS = 2400000;
  let qualityScale = 1;
  let pixelRatio = 0;
  function updatePixelRatio(width = app.clientWidth, height = app.clientHeight) {
    const cap = coarse ? 1.3 : 1.7;
    const budgetRatio = Math.sqrt(MAX_RENDER_PIXELS / Math.max(1, width * height));
    const ratio = Math.min((window.devicePixelRatio || 1) * qualityScale, cap, budgetRatio);
    if (Math.abs(ratio - pixelRatio) < 0.001) return;
    pixelRatio = ratio;
    renderer.setPixelRatio(ratio);
    composer.setPixelRatio(ratio);
    snow.resize(ratio);
    fireworks.resize(ratio);
    needsRender = true;
  }

  function resize() {
    const width = Math.max(1, app.clientWidth);
    const height = Math.max(1, app.clientHeight);
    const wasPortrait = portrait;
    portrait = width / height < 0.82;
    updatePixelRatio(width, height);
    renderer.setSize(width, height);
    composer.setSize(width, height);
    camera.aspect = width / height;
    camera.fov = portrait ? 54 : 38;
    camera.updateProjectionMatrix();
    if (wasPortrait !== portrait) {
      targetYaw = portrait ? PORTRAIT_YAW.initial : 0;
      if (!wasPortrait) yaw = targetYaw;
    }
    needsRender = true;
  }
  let resizeRaf = 0;
  function scheduleResize() {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; resize(); });
  }
  const resizeObserver = new ResizeObserver(scheduleResize);
  resizeObserver.observe(app);
  resize();

  function updateCamera(delta) {
     yaw = reducedMotion ? targetYaw : THREE.MathUtils.damp(yaw, targetYaw, 9, delta);
    smoothMouse.x = reducedMotion || coarse ? 0 : THREE.MathUtils.damp(smoothMouse.x, mouse.x, 5, delta);
    smoothMouse.y = reducedMotion || coarse ? 0 : THREE.MathUtils.damp(smoothMouse.y, mouse.y, 5, delta);
    const viewYaw = yaw - smoothMouse.x * 0.018;
    const pitch = -0.03246 + smoothMouse.y * 0.006;
    camera.position.x = reducedMotion || coarse ? 0 : THREE.MathUtils.damp(camera.position.x, smoothMouse.x * 0.16, 5, delta);
    camera.position.y = WORLD.cameraPosition[1] + smoothMouse.y * 0.055;
    const direction = new THREE.Vector3(-Math.sin(viewYaw), pitch, -Math.cos(viewYaw));
    camera.lookAt(camera.position.clone().addScaledVector(direction, 80));
  }

  const clock = new THREE.Clock();
  let animationId = 0;
  let elapsed = 0;
  let presentedFrames = 0;
  let perfSeconds = 0;
  let perfFrames = 0;
  function animate() {
    animationId = requestAnimationFrame(animate);
    const rawDelta = clock.getDelta();
    const delta = Math.min(rawDelta, 0.05);
    const animated = !reducedMotion || !sceneReady || kiosk.isDelivering() || modules.some((module) => module.isAnimating?.());
    if (!document.hidden && !cardLibrary.isOpen && !adminPanel?.isOpen && (animated || needsRender)) {
      needsRender = false;
      elapsed += delta;
      updateCamera(delta);
      modules.forEach((module) => module.update(delta, elapsed, reducedMotion));
      if (modules.some((module) => module.isAnimating?.())) renderer.shadowMap.needsUpdate = true;
      composer.render();
      presentedFrames++;
      if (presentedFrames > 60) {
        perfSeconds += rawDelta;
        perfFrames++;
        if (perfFrames >= 120) {
          const floor = coarse ? 0.75 : 0.85;
          if (perfSeconds / perfFrames > 0.028 && qualityScale > floor) {
            qualityScale = Math.max(floor, qualityScale - 0.15);
            updatePixelRatio();
          }
          perfSeconds = 0;
          perfFrames = 0;
        }
      }
      if ((assetsReady || performance.now() > loadDeadline) && presentedFrames > 3 && !loading.classList.contains('is-ready')) {
        sceneReady = true;
        loading.classList.add('is-ready');
        label.classList.add('is-ready');
        hint.classList.add('is-ready');
        syncEntrance();
        syncCountdownBadge();
        showHint();
        setTimeout(() => { loading.style.display = 'none'; }, 550);
      }
    }
  }
  document.addEventListener('visibilitychange', () => { clock.getDelta(); needsRender = true; });
  reducedQuery.addEventListener('change', (event) => { reducedMotion = event.matches; needsRender = true; });
  coarseQuery.addEventListener('change', (event) => { coarse = event.matches; scheduleResize(); showHint(); });
  animate();

  let disposed = false;
  window.addEventListener('pagehide', (event) => {
    if (event.persisted || disposed) return;
    disposed = true;
    cancelAnimationFrame(animationId);
    cancelAnimationFrame(resizeRaf);
    cancelAnimationFrame(hoverRaf);
    clearTimeout(hintTimer);
    clearTimeout(quietTimer);
    cancelUnlock();
    countdownBadge?.destroy();
    resizeObserver.disconnect();
    cardSession.destroy();
    adminPanel.destroy();
    authUI.destroy();
    cardLibrary.destroy();
    cardComposer.destroy();
    fireworks.dispose();
    environment.dispose();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload();
  });
}

try {
  init();
} catch (error) {
  showError(error);
}
