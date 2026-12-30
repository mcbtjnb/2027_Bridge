import * as THREE from 'three';

const PALETTES = [
  [1.9, 1.24, 0.56],
  [0.62, 1.22, 1.9],
  [1.85, 0.68, 0.56],
];

function randomGenerator(seed) {
  return () => {
    seed |= 0;
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function createFireworks({ coarse = false } = {}) {
  const random = randomGenerator(20270101);
  const maxRockets = coarse ? 5 : 8;
  const particlesPerBurst = coarse ? 64 : 96;
  const trailLength = 3;
  const rocketTrailLength = 14;
  const maxPoints = maxRockets * (particlesPerBurst * trailLength + rocketTrailLength + 1);
  const positions = new Float32Array(maxPoints * 3);
  const colors = new Float32Array(maxPoints * 3);
  const sizes = new Float32Array(maxPoints);
  const alphas = new Float32Array(maxPoints);
  const geometry = new THREE.BufferGeometry();
  for (const [name, values, itemSize] of [
    ['position', positions, 3],
    ['aColor', colors, 3],
    ['aSize', sizes, 1],
    ['aAlpha', alphas, 1],
  ]) {
    geometry.setAttribute(name, new THREE.BufferAttribute(values, itemSize).setUsage(THREE.DynamicDrawUsage));
  }
  geometry.setDrawRange(0, 0);

  const material = new THREE.ShaderMaterial({
    uniforms: { uPixelRatio: { value: Math.min(globalThis.devicePixelRatio || 1, 2) } },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float depth = max(-mv.z, 0.1);
        gl_PointSize = clamp(aSize * uPixelRatio * (300.0 / depth), 1.0, 12.0);
        vColor = aColor;
        vAlpha = aAlpha;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float alpha = (1.0 - smoothstep(0.08, 0.5, d)) * vAlpha;
        if (alpha < 0.012) discard;
        gl_FragColor = vec4(vColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  const group = new THREE.Group();
  group.add(points);
  group.visible = false;

  const rockets = [];
  const bursts = [];
  let active = false;
  let time = 0;
  let nextLaunch = 0;
  let staticRendered = false;
  let pointCount = 0;

  function writePoint(x, y, z, color, size, alpha) {
    if (pointCount >= maxPoints) return;
    const p = pointCount * 3;
    positions[p] = x;
    positions[p + 1] = y;
    positions[p + 2] = z;
    colors[p] = color[0];
    colors[p + 1] = color[1];
    colors[p + 2] = color[2];
    sizes[pointCount] = size;
    alphas[pointCount] = alpha;
    pointCount += 1;
  }

  function launch() {
    const targetX = (random() - 0.5) * (coarse ? 110 : 190);
    rockets.push({
      fromX: targetX + (random() - 0.5) * 20,
      fromY: 1.2,
      fromZ: -242 - random() * 20,
      x: targetX,
      y: 36 + random() * 37,
      z: -268 - random() * 34,
      age: 0,
      duration: 1.05 + random() * 0.4,
      drift: (random() - 0.5) * 12,
      palette: Math.floor(random() * PALETTES.length),
      ring: random() > 0.62,
    });
  }

  function createBurst(rocket) {
    if (bursts.length >= maxRockets) bursts.shift();
    const particles = [];
    const baseColor = PALETTES[rocket.palette ?? Math.floor(random() * PALETTES.length)];
    for (let i = 0; i < particlesPerBurst; i += 1) {
      const angle = random() * Math.PI * 2;
      const speed = 8 + random() * 12;
      const vertical = random() * 2 - 1;
      const radial = Math.sqrt(1 - vertical * vertical);
      const ring = rocket.ring ?? random() > 0.62;
      particles.push({
        vx: Math.cos(angle) * speed * (ring ? 1 : radial),
        vy: ring ? Math.sin(angle) * speed : vertical * speed,
        vz: ring ? (random() - 0.5) * 2.4 : Math.sin(angle) * speed * radial * 0.72,
        life: 1.9 + random() * 1.35,
        size: 1.7 + random() * 1.8,
        drag: 0.32 + random() * 0.34,
        color: baseColor.map((value, channel) => value * (0.82 + random() * 0.28) + (channel === 1 ? 0.08 : 0)),
      });
    }
    bursts.push({ x: rocket.x, y: rocket.y, z: rocket.z, particles, age: 0, flash: 0.14 });
  }

  function updateRockets(delta) {
    for (let i = rockets.length - 1; i >= 0; i -= 1) {
      const rocket = rockets[i];
      rocket.age += delta;
      const progress = rocket.age / rocket.duration;
      if (progress >= 1) {
        createBurst(rocket);
        rockets.splice(i, 1);
        continue;
      }
      const eased = 1 - Math.pow(1 - progress, 1.35);
      for (let trail = 0; trail < rocketTrailLength; trail += 1) {
        const t = eased - trail * 0.012;
        if (t < 0) continue;
        const fade = 1 - trail / rocketTrailLength;
        writePoint(
          THREE.MathUtils.lerp(rocket.fromX, rocket.x, t) + Math.sin(t * Math.PI) * rocket.drift,
          THREE.MathUtils.lerp(rocket.fromY, rocket.y, t),
          THREE.MathUtils.lerp(rocket.fromZ, rocket.z, t),
          [1.8, 1.18, 0.56],
          trail === 0 ? 3.2 : 1.35,
          fade * 0.9,
        );
      }
    }
  }

  function updateBursts(delta) {
    for (let i = bursts.length - 1; i >= 0; i -= 1) {
      const burst = bursts[i];
      burst.age += delta;
      burst.flash -= delta;
      if (burst.particles.every((particle) => burst.age >= particle.life)) {
        bursts.splice(i, 1);
        continue;
      }
      if (burst.flash > 0) {
        const strength = burst.flash / 0.14;
        writePoint(burst.x, burst.y, burst.z, [2.2, 2.1, 1.9], 8 + (1 - strength) * 16, strength);
      }
      for (const particle of burst.particles) {
        const t = burst.age / particle.life;
        if (t >= 1) continue;
        const fade = Math.pow(1 - t, 1.45);
        for (let trail = 0; trail < trailLength; trail += 1) {
          const age = Math.max(0, burst.age - trail * 0.055);
          const trailTravel = (1 - Math.exp(-particle.drag * age)) / particle.drag;
          const trailGravity = 2.8 * age * age;
          const trailFade = trail === 0 ? 1 : trail === 1 ? 0.36 : 0.13;
          writePoint(
            burst.x + particle.vx * trailTravel,
            burst.y + particle.vy * trailTravel - trailGravity,
            burst.z + particle.vz * trailTravel,
            particle.color,
            particle.size * (1 - t * 0.35) * (trail === 0 ? 1 : 0.72),
            fade * trailFade,
          );
        }
      }
    }
  }

  function renderFrame() {
    pointCount = 0;
    updateRockets(0);
    updateBursts(0);
    geometry.setDrawRange(0, pointCount);
    for (const name of ['position', 'aColor', 'aSize', 'aAlpha']) geometry.attributes[name].needsUpdate = true;
  }

  function showStatic() {
    rockets.length = 0;
    bursts.length = 0;
    createBurst({ x: -52, y: 52, z: -278, palette: 0, ring: false });
    createBurst({ x: 56, y: 66, z: -292, palette: 1, ring: true });
    for (const burst of bursts) {
      burst.age = 0.58;
      burst.flash = 0;
    }
    renderFrame();
    staticRendered = true;
  }

  return {
    group,
    start() {
      if (active) return;
      active = true;
      group.visible = true;
      time = 0;
      nextLaunch = 0;
      staticRendered = false;
      createBurst({ x: -44, y: 56, z: -276, palette: 0, ring: false });
      createBurst({ x: 48, y: 64, z: -286, palette: 1, ring: true });
      bursts[0].age = 0.3;
      bursts[1].age = 0.45;
      for (let i = 0; i < 4; i += 1) launch();
      rockets.forEach((rocket, index) => {
        rocket.age = 0.2 + index * 0.18;
        rocket.duration = 0.95;
      });
      renderFrame();
    },
    resize(pixelRatio) { material.uniforms.uPixelRatio.value = pixelRatio; },
    update(delta, elapsed, reducedMotion) {
      if (!active) return;
      if (reducedMotion) {
        if (!staticRendered) showStatic();
        return;
      }
      staticRendered = false;
      time += Math.min(delta, 0.05);
      if (time >= nextLaunch) {
        if (rockets.length < maxRockets) launch();
        if (random() > 0.76 && rockets.length < maxRockets) launch();
        nextLaunch = time + 0.62 + random() * 0.78;
      }
      updateRockets(delta);
      updateBursts(delta);
      renderFrame();
    },
    isActive() { return active; },
    dispose() {
      geometry.dispose();
      material.dispose();
      group.removeFromParent();
      rockets.length = 0;
      bursts.length = 0;
    },
  };
}
